/**
 * "Send feedback": a short note to the HORMACHUELOS team, and the way to the
 * Facebook page where updates to the app, the website and the phone remote
 * are posted. The note goes through submit_feedback() in the database, which
 * keeps it and pings the team's Telegram.
 *
 * Under the form, the client's conversations with the team: each note, the
 * team's replies under it (written in Telegram), and a Reply on the latest
 * one that answers it from here - that answer lands in the team's Telegram
 * under their own message (reply_to_team in the database).
 */

import "./feedback-convo.css";
import type { FeedbackMessage } from "../cloud";

/** Where updates are announced. */
export const FACEBOOK_URL = "https://www.facebook.com/profile.php?id=61590623278001";

export interface FeedbackHandlers {
  /** Sends the note; resolves with null when it went, or why it did not. */
  send: (message: string) => Promise<string | null>;
  openExternal: (url: string) => void;
  /** The client's conversations with the team; omitted, the section stays out. */
  thread?: () => Promise<FeedbackMessage[]>;
  /** Answers one of the team's replies; null when it went, or why it did not. */
  replyToTeam?: (replyId: number, message: string) => Promise<string | null>;
  /** The team's replies now on screen have been seen. */
  markRead?: (ids: number[]) => Promise<void>;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function when(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** One message: who, when, and the words. */
function bubble(kind: FeedbackMessage["kind"], at: string, body: string, fresh: boolean): HTMLElement {
  const node = el("div", `fb-msg fb-msg-${kind}`);
  const head = el("div", "fb-msg-head");
  head.append(
    el("span", "fb-msg-who", kind === "team" ? "HORMACHUELOS team" : "You"),
    el("span", "fb-msg-when", when(at))
  );
  if (fresh) head.appendChild(el("span", "fb-msg-new", "New"));
  node.append(head, el("div", "fb-msg-body", body));
  return node;
}

/**
 * The conversations under the form, newest first. The latest message of a
 * conversation, when it is the team's, offers Reply: a small box that sends
 * from right here.
 */
function conversations(handlers: FeedbackHandlers): HTMLElement {
  const section = el("div", "feedback-convo");
  section.hidden = true;
  if (!handlers.thread) return section;

  void handlers.thread().then(
    (messages) => {
      if (!messages.length) return;
      const threads = new Map<number, FeedbackMessage[]>();
      for (const message of messages) threads.set(message.thread, [...(threads.get(message.thread) ?? []), message]);
      const ordered = Array.from(threads.values())
        .map((items) => items.sort((a, b) => a.at.localeCompare(b.at) || (a.kind === b.kind ? a.id - b.id : a.kind === "you" ? -1 : 1)))
        .sort((a, b) => b[b.length - 1]!.at.localeCompare(a[a.length - 1]!.at));

      section.appendChild(el("div", "feedback-convo-title", "Your conversations"));
      const list = el("div", "feedback-convo-list");
      for (const items of ordered) {
        const thread = el("div", "fb-thread");
        for (const message of items) thread.appendChild(bubble(message.kind, message.at, message.body, message.kind === "team" && !message.read));
        const last = items[items.length - 1]!;
        if (last.kind === "team" && handlers.replyToTeam) thread.appendChild(replyBox(handlers, last.id, thread));
        list.appendChild(thread);
      }
      section.appendChild(list);
      section.hidden = false;

      const unseen = messages.filter((message) => message.kind === "team" && !message.read).map((message) => message.id);
      if (unseen.length) void handlers.markRead?.(unseen).catch(() => {});
    },
    () => {
      /* offline: the form still works; the conversations show next time */
    }
  );
  return section;
}

/** "↩ Reply" under the team's latest message, opening into a small box. */
function replyBox(handlers: FeedbackHandlers, replyId: number, thread: HTMLElement): HTMLElement {
  const wrap = el("div", "fb-reply-area");
  const open = el("button", "fb-reply-open", "↩ Reply");
  open.type = "button";
  wrap.appendChild(open);

  open.addEventListener("click", () => {
    open.hidden = true;
    const box = el("div", "fb-reply-box");
    const field = el("textarea", "text-input fb-reply-input");
    field.placeholder = "Write your reply to the team";
    field.maxLength = 2000;
    field.rows = 2;
    const status = el("div", "feedback-status");
    status.setAttribute("role", "status");
    const buttons = el("div", "fb-reply-buttons");
    const cancel = el("button", "btn secondary fb-reply-btn", "Cancel");
    cancel.type = "button";
    const send = el("button", "btn primary fb-reply-btn", "Send reply");
    send.type = "button";
    send.disabled = true;
    buttons.append(cancel, send);
    box.append(field, status, buttons);
    wrap.appendChild(box);
    field.focus();
    // The box opens at the foot of the scrolling list: bring its Send in view.
    box.scrollIntoView({ block: "end", behavior: "smooth" });

    const close = () => {
      box.remove();
      open.hidden = false;
    };
    const submit = async () => {
      const text = field.value.trim();
      if (!text || send.disabled) return;
      send.disabled = true;
      field.disabled = true;
      status.className = "feedback-status";
      status.textContent = "Sending...";
      const problem = await handlers.replyToTeam!(replyId, text);
      if (problem) {
        status.className = "feedback-status error";
        status.textContent = problem;
        field.disabled = false;
        send.disabled = false;
        return;
      }
      // Sent: it joins the conversation, and the team answers from Telegram.
      wrap.replaceWith(bubble("you", new Date().toISOString(), text, false));
      thread.appendChild(el("div", "fb-sent-note", "Sent - the team's answer will show here."));
    };
    field.addEventListener("input", () => {
      send.disabled = field.value.trim() === "";
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        void submit();
      }
    });
    cancel.addEventListener("click", close);
    send.addEventListener("click", () => void submit());
  });
  return wrap;
}

/** The blue HORMACHUELOS link to the Facebook page. */
export function facebookLink(openExternal: (url: string) => void, className = "fb-link"): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = className;
  link.href = FACEBOOK_URL;
  link.textContent = "HORMACHUELOS";
  link.title = "Updates on the app, website and phone remote - on Facebook";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openExternal(FACEBOOK_URL);
  });
  return link;
}

export function openFeedback(handlers: FeedbackHandlers): void {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  const modal = document.createElement("div");
  modal.className = "modal confirm-modal feedback-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "Send feedback");

  const title = document.createElement("div");
  title.className = "confirm-title";
  title.textContent = "Send feedback";

  const input = document.createElement("textarea");
  input.className = "text-input feedback-input";
  input.placeholder = "Describe the issue, or an idea you'd like to see";
  input.maxLength = 2000;

  const note = document.createElement("p");
  note.className = "feedback-note";
  note.textContent = "Goes to the HORMACHUELOS team with your account email and app version.";

  const follow = document.createElement("p");
  follow.className = "feedback-follow";
  follow.append("Follow ", facebookLink(handlers.openExternal), " on Facebook for updates on the app, website and phone remote.");

  const status = document.createElement("div");
  status.className = "feedback-status";
  status.setAttribute("role", "status");

  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const cancel = document.createElement("button");
  cancel.className = "btn secondary";
  cancel.textContent = "Cancel";
  const send = document.createElement("button");
  send.className = "btn primary";
  send.textContent = "Send";
  send.disabled = true;
  actions.append(cancel, send);

  modal.append(title, input, note, follow, status, actions, conversations(handlers));
  overlay.appendChild(modal);

  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
  };
  const submit = async () => {
    const message = input.value.trim();
    if (!message || send.disabled) return;
    send.disabled = true;
    input.disabled = true;
    status.className = "feedback-status";
    status.textContent = "Sending...";
    const problem = await handlers.send(message);
    if (problem) {
      status.className = "feedback-status error";
      status.textContent = problem;
      input.disabled = false;
      send.disabled = false;
      return;
    }
    status.className = "feedback-status good";
    status.textContent = "Thank you! Your feedback was sent.";
    window.setTimeout(close, 1400);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && event.target === input) {
      // Ctrl+Enter sends the box the keys were typed in: here the new note,
      // in a conversation's reply box that reply.
      event.preventDefault();
      void submit();
    }
  };
  input.addEventListener("input", () => {
    send.disabled = input.value.trim() === "";
  });
  cancel.addEventListener("click", close);
  send.addEventListener("click", () => void submit());
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(overlay);
  input.focus();
}
