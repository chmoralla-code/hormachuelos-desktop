import {
  createGroup,
  createGroupInvite,
  currentSession,
  deleteGroup,
  deleteGroupMessage,
  editGroupMessage,
  joinGroup,
  leaveGroup,
  listGroups,
  loadGroupMembers,
  loadGroupMessages,
  markGroupRead,
  myUserId,
  removeGroupMember,
  renameGroup,
  reportGroupMessage,
  sendGroupMessage,
  setGroupMuted,
  watchGroupMessages,
  type ChatGroup,
  type GroupMember,
  type GroupMessage
} from "../cloud";
import { api } from "../ipc";
import { askText, confirmAction, editNotes } from "./confirm";
import { icon } from "./icons";
import { showRichMenu, showRichMenuAt, type RichMenuEntry } from "./rich-menu";
import "./groups.css";


/** Off until the group chat migration is applied live; true brings the page back. */
export const GROUPS_ENABLED = false;
const NAME_MAX = 40;
const BODY_MAX = 4000;
/** Fallback refresh, for a realtime event lost while asleep or offline. */
const POLL_MS = 2 * 60_000;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Code fences, `code`, **bold**, *italic* and https links; everything else is plain text. */
export function renderGroupText(text: string): string {
  return text
    .split(/```[\w-]*\n?([\s\S]*?)```/g)
    .map((part, index) => {
      if (index % 2) return `<pre><code>${escapeHtml(part.replace(/\n$/, ""))}</code></pre>`;
      const code: string[] = [];
      let out = escapeHtml(part).replace(/`([^`\n]+)`/g, (_m, body: string) => {
        code.push(body);
        return `\u0000${code.length - 1}\u0000`;
      });
      out = out
        .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^\w*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/https:\/\/[^\s<"]+[^\s<".,;:!?)\]]/g, (url) => `<a href="${url}" data-group-link>${url}</a>`)
        .replace(/\n/g, "<br>");
      return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${code[Number(i)]}</code>`);
    })
    .join("");
}

/** "3:05 PM" today, "Mon 3:05 PM" this week, "Nov 2" before that. */
function when(iso: string): string {
  const date = new Date(iso);
  const age = Date.now() - date.getTime();
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (age < 86_400_000 && date.getDate() === new Date().getDate()) return time;
  if (age < 6 * 86_400_000) return `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

async function defaultName(): Promise<string> {
  const email = (await currentSession())?.user.email ?? "";
  return email.split("@")[0].slice(0, NAME_MAX);
}

async function askName(title: string): Promise<string | null> {
  return askText({
    title,
    message: "The name the others in this group see. Your email is never shown to them.",
    value: await defaultName(),
    confirmLabel: "Continue",
    validate: async (value) => (value.trim() && value.trim().length <= NAME_MAX ? null : `1 to ${NAME_MAX} characters.`)
  });
}

function toast(message: string) {
  const note = document.createElement("div");
  note.className = "group-toast";
  note.setAttribute("role", "status");
  note.textContent = message;
  document.body.appendChild(note);
  setTimeout(() => note.remove(), 3500);
}

// ── the open group ─────────────────────────────────────────────────────────

class GroupView {
  node: HTMLElement;
  group: ChatGroup | null = null;
  onClose: () => void = () => {};
  onChanged: () => void = () => {};
  private title: HTMLElement;
  private subtitle: HTMLElement;
  private list: HTMLElement;
  private input: HTMLTextAreaElement;
  private replyChip: HTMLElement;
  private replyTo: GroupMessage | null = null;
  private messages: GroupMessage[] = [];
  private members = new Map<string, GroupMember>();
  private me: string | null = null;
  private olderButton: HTMLButtonElement;
  private sending = false;

  constructor() {
    this.node = document.createElement("section");
    this.node.className = "group-view";
    this.node.hidden = true;
    this.node.setAttribute("aria-label", "Group chat");

    const head = document.createElement("header");
    head.className = "group-head";
    const back = this.button("Back to the chat", "x", () => this.onClose());
    const names = document.createElement("div");
    names.className = "group-head-names";
    this.title = document.createElement("div");
    this.title.className = "group-title";
    this.subtitle = document.createElement("button");
    this.subtitle.className = "group-subtitle";
    this.subtitle.addEventListener("click", () => this.showMembers(this.subtitle));
    names.append(this.title, this.subtitle);
    const invite = this.button("Invite people", "user", () => void this.invite());
    const more = this.button("Group options", "more", () => this.showOptions(more));
    head.append(back, names, invite, more);

    this.list = document.createElement("div");
    this.list.className = "group-messages";
    this.list.setAttribute("role", "log");
    this.list.setAttribute("aria-live", "polite");
    this.list.addEventListener("click", (event) => {
      const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[data-group-link]");
      if (!link) return;
      event.preventDefault();
      void api.openExternal(link.href).catch(() => {});
    });
    this.olderButton = document.createElement("button");
    this.olderButton.className = "group-older";
    this.olderButton.textContent = "Show earlier messages";
    this.olderButton.addEventListener("click", () => void this.loadOlder());

    const composer = document.createElement("div");
    composer.className = "group-composer";
    this.replyChip = document.createElement("div");
    this.replyChip.className = "group-reply-chip";
    this.replyChip.hidden = true;
    this.input = document.createElement("textarea");
    this.input.className = "group-input";
    this.input.rows = 1;
    this.input.maxLength = BODY_MAX;
    this.input.placeholder = "Message the group";
    this.input.setAttribute("aria-label", "Message the group");
    this.input.addEventListener("input", () => this.fitInput());
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void this.send();
      } else if (event.key === "Escape" && this.replyTo) {
        this.setReply(null);
      }
    });
    const send = this.button("Send", "send", () => void this.send());
    send.classList.add("group-send");
    const row = document.createElement("div");
    row.className = "group-composer-row";
    row.append(this.input, send);
    composer.append(this.replyChip, row);

    this.node.append(head, this.list, composer);
  }

  private button(label: string, iconName: string, run: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "group-icon-btn";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.appendChild(icon(iconName, 16));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      run();
    });
    return button;
  }

  async open(group: ChatGroup) {
    const same = this.group?.id === group.id;
    this.group = group;
    this.node.hidden = false;
    this.paintHead();
    if (same) return;
    this.messages = [];
    this.setReply(null);
    this.input.value = "";
    this.list.replaceChildren(Object.assign(document.createElement("div"), { className: "group-empty", textContent: "Loading…" }));
    try {
      const [me, members, messages] = await Promise.all([myUserId(), loadGroupMembers(group.id), loadGroupMessages(group.id)]);
      if (this.group?.id !== group.id) return;
      this.me = me;
      this.members = new Map(members.map((member) => [member.userId, member]));
      this.messages = messages;
      this.olderButton.hidden = messages.length < 50;
      this.paintHead();
      this.paint(true);
      void this.markRead();
    } catch (error) {
      this.list.replaceChildren(
        Object.assign(document.createElement("div"), { className: "group-empty", textContent: (error as Error).message })
      );
    }
    this.input.focus();
  }

  close() {
    this.node.hidden = true;
    this.group = null;
  }

  /** A live message for this group: new, edited or deleted. */
  take(message: GroupMessage) {
    if (!this.group || message.groupId !== this.group.id) return;
    const index = this.messages.findIndex((known) => known.id === message.id);
    if (index >= 0) this.messages[index] = message;
    else this.messages.push(message);
    // Someone new spoke: their name arrives with the members list.
    if (message.authorId && !this.members.has(message.authorId)) void this.reloadMembers();
    const nearEnd = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 80;
    this.paint(index < 0 && (nearEnd || message.authorId === this.me));
    if (document.hasFocus()) void this.markRead();
  }

  private async reloadMembers() {
    if (!this.group) return;
    const members = await loadGroupMembers(this.group.id).catch(() => null);
    if (!members) return;
    this.members = new Map(members.map((member) => [member.userId, member]));
    this.paintHead();
    this.paint(false);
  }

  private async markRead() {
    if (!this.group) return;
    await markGroupRead(this.group.id).catch(() => {});
    this.onChanged();
  }

  private paintHead() {
    if (!this.group) return;
    this.title.textContent = this.group.name;
    const count = this.members.size || this.group.memberCount;
    this.subtitle.textContent = `${count} ${count === 1 ? "member" : "members"}${this.group.muted ? " · muted" : ""}`;
  }

  private nameOf(authorId: string | null): string {
    if (!authorId) return "Deleted account";
    return this.members.get(authorId)?.displayName ?? "Former member";
  }

  private paint(toEnd: boolean) {
    const keep = this.list.scrollHeight - this.list.scrollTop;
    const rows: HTMLElement[] = [];
    if (!this.olderButton.hidden) rows.push(this.olderButton);
    if (!this.messages.length) {
      rows.push(
        Object.assign(document.createElement("div"), {
          className: "group-empty",
          textContent: "No messages yet. Say hello, or invite people with the person button above."
        })
      );
    }
    let previous: GroupMessage | null = null;
    for (const message of this.messages) {
      // Consecutive messages from one person within 5 minutes share a header.
      const grouped =
        previous &&
        previous.authorId === message.authorId &&
        new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() < 5 * 60_000;
      rows.push(this.row(message, !grouped));
      previous = message;
    }
    this.list.replaceChildren(...rows);
    this.list.scrollTop = toEnd ? this.list.scrollHeight : this.list.scrollHeight - keep;
  }

  private row(message: GroupMessage, withHead: boolean): HTMLElement {
    const row = document.createElement("div");
    row.className = "group-msg";
    row.classList.toggle("mine", message.authorId === this.me);
    row.classList.toggle("continued", !withHead);
    if (withHead) {
      const head = document.createElement("div");
      head.className = "group-msg-head";
      const name = document.createElement("span");
      name.className = "group-msg-name";
      name.textContent = this.nameOf(message.authorId);
      const time = document.createElement("time");
      time.dateTime = message.createdAt;
      time.textContent = when(message.createdAt);
      time.title = new Date(message.createdAt).toLocaleString();
      head.append(name, time);
      row.appendChild(head);
    }
    if (message.replyTo) {
      const quoted = this.messages.find((known) => known.id === message.replyTo);
      const quote = document.createElement("div");
      quote.className = "group-msg-quote";
      quote.textContent = quoted
        ? `${this.nameOf(quoted.authorId)}: ${quoted.deletedAt ? "Message deleted" : quoted.body.slice(0, 120)}`
        : "Reply to an earlier message";
      row.appendChild(quote);
    }
    const body = document.createElement("div");
    body.className = "group-msg-body";
    if (message.deletedAt) {
      body.classList.add("deleted");
      body.textContent = "Message deleted";
    } else {
      body.innerHTML = renderGroupText(message.body);
      if (message.editedAt) {
        const edited = document.createElement("span");
        edited.className = "group-msg-edited";
        edited.textContent = " (edited)";
        body.appendChild(edited);
      }
    }
    row.appendChild(body);
    if (!message.deletedAt) {
      const tools = this.button("Message options", "more", () => this.showMessageMenu(message, tools));
      tools.classList.add("group-msg-tools");
      row.appendChild(tools);
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        showRichMenu(event.clientX, event.clientY, this.messageEntries(message), "Message options");
      });
    }
    return row;
  }

  private messageEntries(message: GroupMessage): RichMenuEntry[] {
    const mine = message.authorId === this.me;
    const owner = this.group?.role === "owner";
    const entries: RichMenuEntry[] = [
      { label: "Reply", icon: "arrowUp", run: () => this.setReply(message) },
      { label: "Copy text", icon: "copy", run: () => void navigator.clipboard.writeText(message.body).catch(() => {}) }
    ];
    if (mine) entries.push({ label: "Edit", icon: "edit", run: () => void this.edit(message) });
    if (mine || owner) entries.push({ label: "Delete", icon: "trash", danger: true, run: () => void this.remove(message) });
    if (!mine) entries.push({ divider: true }, { label: "Report", icon: "shield", run: () => void this.report(message) });
    return entries;
  }

  private showMessageMenu(message: GroupMessage, anchor: HTMLElement) {
    showRichMenuAt(anchor, this.messageEntries(message), "Message options");
  }

  private setReply(message: GroupMessage | null) {
    this.replyTo = message;
    this.replyChip.hidden = !message;
    if (!message) return;
    const label = document.createElement("span");
    label.textContent = `Replying to ${this.nameOf(message.authorId)}: ${message.body.slice(0, 80)}`;
    const cancel = this.button("Cancel reply", "x", () => this.setReply(null));
    this.replyChip.replaceChildren(label, cancel);
    this.input.focus();
  }

  private fitInput() {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(this.input.scrollHeight, 180)}px`;
  }

  private async send() {
    const body = this.input.value.trim();
    if (!body || !this.group || this.sending) return;
    this.sending = true;
    try {
      const sent = await sendGroupMessage(this.group.id, body, this.replyTo?.id ?? null);
      this.input.value = "";
      this.fitInput();
      this.setReply(null);
      this.take(sent);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      this.sending = false;
    }
  }

  private async loadOlder() {
    if (!this.group || !this.messages.length) return;
    const older = await loadGroupMessages(this.group.id, this.messages[0].createdAt).catch((error: Error) => {
      toast(error.message);
      return null;
    });
    if (!older) return;
    this.olderButton.hidden = older.length < 50;
    this.messages = [...older, ...this.messages];
    this.paint(false);
  }

  private async edit(message: GroupMessage) {
    const next = await editNotes({ title: "Edit message", message: "Everyone in the group sees it marked as edited.", value: message.body, limit: BODY_MAX });
    if (next === null || !next.trim() || next.trim() === message.body) return;
    await editGroupMessage(message.id, next).catch((error: Error) => toast(error.message));
  }

  private async remove(message: GroupMessage) {
    const ok = await confirmAction({
      title: "Delete this message?",
      message: "Everyone in the group sees “Message deleted” in its place.",
      confirmLabel: "Delete message"
    });
    if (ok) await deleteGroupMessage(message.id).catch((error: Error) => toast(error.message));
  }

  private async report(message: GroupMessage) {
    const reason = await askText({
      title: "Report this message?",
      message: "The HORMACHUELOS team reviews reports. Say what is wrong (optional).",
      value: "",
      confirmLabel: "Report"
    });
    if (reason === null) return;
    await reportGroupMessage(message.id, reason)
      .then(() => toast("Thanks. The team will look at it."))
      .catch((error: Error) => toast(error.message));
  }

  private async invite() {
    if (!this.group) return;
    try {
      const code = await createGroupInvite(this.group.id);
      await navigator.clipboard.writeText(code).catch(() => {});
      await confirmAction({
        title: "Invite code copied",
        message: `Send ${code} to the people you want in “${this.group.name}”. They open Groups, press +, and pick Join with a code. It works for 7 days, up to 20 people.`,
        confirmLabel: "Done",
        tone: "primary"
      });
    } catch (error) {
      toast((error as Error).message);
    }
  }

  private showMembers(anchor: HTMLElement) {
    if (!this.group) return;
    const owner = this.group.role === "owner";
    const entries: RichMenuEntry[] = [{ heading: "Members" }];
    for (const member of this.members.values()) {
      const label = `${member.displayName}${member.role === "owner" ? " (owner)" : ""}${member.userId === this.me ? " · you" : ""}`;
      entries.push(
        owner && member.userId !== this.me
          ? { label: `Remove ${member.displayName}`, icon: "user", danger: true, run: () => void this.removeMember(member) }
          : { label, icon: "user", run: () => {} }
      );
    }
    showRichMenuAt(anchor, entries, "Members");
  }

  private async removeMember(member: GroupMember) {
    if (!this.group) return;
    const ok = await confirmAction({
      title: `Remove ${member.displayName}?`,
      message: "They stop seeing this group at once. They can come back only with a new invite code.",
      confirmLabel: "Remove"
    });
    if (!ok) return;
    await removeGroupMember(this.group.id, member.userId).catch((error: Error) => toast(error.message));
    await this.reloadMembers();
    this.onChanged();
  }

  private showOptions(anchor: HTMLElement) {
    const group = this.group;
    if (!group) return;
    const owner = group.role === "owner";
    const entries: RichMenuEntry[] = [
      {
        label: group.muted ? "Unmute" : "Mute",
        icon: group.muted ? "volume" : "volumeOff",
        run: () =>
          void setGroupMuted(group.id, !group.muted)
            .then(() => {
              group.muted = !group.muted;
              this.paintHead();
              this.onChanged();
            })
            .catch((error: Error) => toast(error.message))
      }
    ];
    if (owner) entries.push({ label: "Rename group", icon: "edit", run: () => void this.rename() });
    entries.push({ divider: true }, { label: "Leave group", icon: "logout", danger: true, run: () => void this.leave() });
    if (owner) entries.push({ label: "Delete group", icon: "trash", danger: true, run: () => void this.deleteGroup() });
    showRichMenuAt(anchor, entries, "Group options");
  }

  private async rename() {
    const group = this.group;
    if (!group) return;
    const name = await askText({
      title: "Rename group",
      message: "Everyone in the group sees the new name.",
      value: group.name,
      confirmLabel: "Rename",
      validate: async (value) => (value.trim() && value.trim().length <= 60 ? null : "1 to 60 characters.")
    });
    if (!name) return;
    await renameGroup(group.id, name)
      .then(() => {
        group.name = name;
        this.paintHead();
        this.onChanged();
      })
      .catch((error: Error) => toast(error.message));
  }

  private async leave() {
    const group = this.group;
    if (!group) return;
    const ok = await confirmAction({
      title: `Leave “${group.name}”?`,
      message:
        group.role === "owner"
          ? "The longest-standing member becomes the owner. If you are the last one, the group is deleted."
          : "You stop seeing this group. You can come back only with a new invite code.",
      confirmLabel: "Leave group"
    });
    if (!ok) return;
    try {
      await leaveGroup(group.id);
      this.onClose();
      this.onChanged();
    } catch (error) {
      toast((error as Error).message);
    }
  }

  private async deleteGroup() {
    const group = this.group;
    if (!group) return;
    const ok = await confirmAction({
      title: `Delete “${group.name}”?`,
      message: "Every message is deleted for everyone in the group. This cannot be undone.",
      confirmLabel: "Delete group"
    });
    if (!ok) return;
    try {
      await deleteGroup(group.id);
      this.onClose();
      this.onChanged();
    } catch (error) {
      toast((error as Error).message);
    }
  }
}

// ── the sidebar page ───────────────────────────────────────────────────────

export class GroupsPage {
  node: HTMLElement;
  /** The total unread count changed (the sidebar marks its page switch). */
  onUnread: (total: number) => void = () => {};
  private view = new GroupView();
  private host: HTMLElement | null = null;
  private groups: ChatGroup[] = [];
  private stopWatching: (() => void) | null = null;
  private refreshTimer = 0;
  private signedIn = false;
  private loadError = "";

  constructor() {
    this.node = document.createElement("div");
    this.node.className = "groups-page";
    this.node.hidden = true;
    this.view.onClose = () => this.closeView();
    this.view.onChanged = () => this.scheduleRefresh();
    // Hidden: never polls, so no request reaches tables that may not exist yet.
    if (!GROUPS_ENABLED) return;
    window.addEventListener("focus", () => this.scheduleRefresh());
    setInterval(() => this.scheduleRefresh(), POLL_MS);
    this.scheduleRefresh();
  }

  /** Where an open group is drawn: over the chat column. */
  attachView(host: HTMLElement) {
    this.host = host;
    host.appendChild(this.view.node);
  }

  show(on: boolean) {
    this.node.hidden = !on;
    if (on) this.scheduleRefresh();
  }

  closeView() {
    const seen = this.groups.find((group) => group.id === this.view.group?.id);
    if (seen) seen.unread = 0;
    this.view.close();
    this.host?.classList.remove("group-open");
    this.paint();
  }

  /** The page's + button: make a group or join one. */
  showAdd(anchor: HTMLElement) {
    showRichMenuAt(
      anchor,
      [
        { label: "New group", icon: "plusCircle", run: () => void this.create() },
        { label: "Join with a code", icon: "user", run: () => void this.join() }
      ],
      "Groups"
    );
  }

  private openGroup(group: ChatGroup) {
    this.host?.classList.add("group-open");
    void this.view.open(group);
    this.paint();
  }

  private async create() {
    const name = await askText({
      title: "New group",
      message: "A name everyone in the group sees. You can invite people next.",
      value: "",
      confirmLabel: "Next",
      validate: async (value) => (value.trim() && value.trim().length <= 60 ? null : "1 to 60 characters.")
    });
    if (!name) return;
    const displayName = await askName("Your name in this group");
    if (!displayName) return;
    try {
      const id = await createGroup(name, displayName);
      await this.refresh();
      const group = this.groups.find((known) => known.id === id);
      if (group) this.openGroup(group);
    } catch (error) {
      toast((error as Error).message);
    }
  }

  private async join() {
    const code = await askText({
      title: "Join a group",
      message: "Type the invite code someone in the group sent you.",
      value: "",
      confirmLabel: "Next",
      validate: async (value) => (/^[0-9a-f]{10}$/i.test(value.trim()) ? null : "Invite codes are 10 letters and numbers.")
    });
    if (!code) return;
    const displayName = await askName("Your name in this group");
    if (!displayName) return;
    try {
      const id = await joinGroup(code, displayName);
      await this.refresh();
      const group = this.groups.find((known) => known.id === id);
      if (group) this.openGroup(group);
    } catch (error) {
      toast((error as Error).message);
    }
  }

  private scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), 300);
  }

  private async refresh() {
    const signedIn = Boolean(await currentSession());
    if (signedIn !== this.signedIn) {
      this.signedIn = signedIn;
      this.stopWatching?.();
      this.stopWatching = signedIn ? watchGroupMessages((message) => this.onMessage(message)) : null;
      if (!signedIn) this.closeView();
    }
    try {
      this.groups = signedIn ? await listGroups() : [];
      this.loadError = "";
    } catch (error) {
      // Offline: keep the last list; with none yet, say why the page is empty.
      this.loadError = (error as Error).message;
      if (this.groups.length) return;
    }
    const open = this.view.group;
    if (open) {
      const fresh = this.groups.find((group) => group.id === open.id);
      if (!fresh) this.closeView(); // removed, left or deleted
      else Object.assign(open, { name: fresh.name, muted: fresh.muted, role: fresh.role, memberCount: fresh.memberCount });
    }
    this.paint();
  }

  private onMessage(message: GroupMessage) {
    this.view.take(message);
    this.scheduleRefresh();
    void this.notify(message);
  }

  /** A desktop notification for someone else's new message while the app is in the background. */
  private async notify(message: GroupMessage) {
    if (document.hasFocus() || message.editedAt || message.deletedAt) return;
    const me = await myUserId();
    const group = this.groups.find((known) => known.id === message.groupId);
    if (!group || group.muted || message.authorId === me) return;
    try {
      const { isPermissionGranted, requestPermission, sendNotification } = await import("@tauri-apps/plugin-notification");
      let allowed = await isPermissionGranted();
      if (!allowed) allowed = (await requestPermission()) === "granted";
      if (allowed) sendNotification({ title: group.name, body: message.body.length > 140 ? `${message.body.slice(0, 137)}…` : message.body });
    } catch {
      /* notifications blocked: the unread count still shows */
    }
  }

  /** Unread messages across every group but the open one, as last drawn. */
  unreadTotal = 0;

  private paint() {
    this.unreadTotal = this.groups.reduce((sum, group) => sum + (group.id === this.view.group?.id ? 0 : group.unread), 0);
    this.onUnread(this.unreadTotal);
    if (!this.signedIn) {
      this.node.replaceChildren(
        Object.assign(document.createElement("div"), {
          className: "groups-empty",
          textContent: "Sign in to your account (bottom of the sidebar) to chat in groups."
        })
      );
      return;
    }
    if (!this.groups.length && this.loadError) {
      this.node.replaceChildren(
        Object.assign(document.createElement("div"), {
          className: "groups-empty",
          textContent: `Can't load your groups right now (${this.loadError}). They come back when the connection does.`
        })
      );
      return;
    }
    if (!this.groups.length) {
      const empty = document.createElement("div");
      empty.className = "groups-empty";
      const text = document.createElement("p");
      text.textContent = "Chat with your team or friends inside HORMACHUELOS. Make a group, or join one with an invite code.";
      const create = document.createElement("button");
      create.className = "groups-cta";
      create.textContent = "New group";
      create.addEventListener("click", () => void this.create());
      const join = document.createElement("button");
      join.className = "groups-cta secondary";
      join.textContent = "Join with a code";
      join.addEventListener("click", () => void this.join());
      empty.append(text, create, join);
      this.node.replaceChildren(empty);
      return;
    }
    this.node.replaceChildren(
      ...this.groups.map((group) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "group-row";
        row.classList.toggle("active", group.id === this.view.group?.id);
        const name = document.createElement("span");
        name.className = "group-row-name";
        name.textContent = group.name;
        row.appendChild(name);
        if (group.muted) row.appendChild(icon("volumeOff", 12));
        const unread = group.id === this.view.group?.id ? 0 : group.unread;
        if (unread) {
          const badge = document.createElement("span");
          badge.className = "group-row-badge";
          badge.textContent = unread > 99 ? "99+" : String(unread);
          row.appendChild(badge);
        }
        row.setAttribute("aria-label", `${group.name}${unread ? `, ${unread} unread` : ""}`);
        row.addEventListener("click", () => this.openGroup(group));
        return row;
      })
    );
  }
}
