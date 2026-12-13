import type { ChatGroup, ProjectInfo, ThreadHit, ThreadMeta } from "../ipc";
import { byFolder, folderKey, folderName } from "./bridge-folders";
import { bridgeMark } from "./bridge-picker";
import type { Side } from "../side";
import { icon } from "./icons";
import { sticker } from "./stickers";
import { byGroup, chatSticker, sectionLabels, splitAtMatch, stampLabel, elapsedLabel } from "./sidebar-sections";
import { showRichMenu, showRichMenuAt, type RichMenuEntry } from "./rich-menu";
import type { UsageSummary, UsageWindow } from "../ipc";
import type { InspectorTab } from "./workspace";
import { Checklist } from "./checklist";
import { GROUPS_ENABLED, GroupsPage } from "./groups";
import "./sidebar.css";

export interface AppCallbacks {
  /** The Chat / Code toggle was pressed; main switches and calls setSide back. */
  onSideChange: (side: Side) => void;
  onNewChat: () => void;
  /** Open a temporary private chat (Chat side only, never saved or added to memory). */
  onNewPrivateChat?: () => void;
  /** A chat in the open workspace was picked. */
  onSelectThread: (id: string) => void;
  onDeleteAllThreads: () => void;
  onOpenProjectBrowser: (mode: "open" | "create") => void;
  onOpenProject: (path: string) => void;
  /** "+" on a workspace (or on "Ungrouped"): a new chat there. */
  onNewChatIn: (path: string | null) => void;
  /** "+" on a Bridge project folder: a new Bridge chat working in that folder; null asks which folder. */
  onNewBridgeChatIn: (folder: string | null) => void;
  /** The name a folder shows: the one given it (from the phone too), else its own. */
  folderLabel?: (path: string) => string;
  /** A chat picked under a workspace that is not the open one. */
  onOpenProjectThread: (path: string | null, id: string) => void;
  /** The chats saved under a workspace, for a group opened in the list. */
  onLoadProjectThreads: (path: string | null) => Promise<ThreadMeta[]>;
  /** The Chat or Bridge side's chats whose messages hold the search text. */
  onSearchChats?: (query: string, side: "chat" | "bridge") => Promise<ThreadHit[]>;
  /** Something from a workspace's menu (right-click or the ⋯ button). */
  onProjectAction: (action: ProjectAction, project: ProjectInfo) => void;
  /** A workspace's shown name, edited in place; empty goes back to the folder's. */
  onRenameProject: (path: string, name: string) => void;
  /** Pin, archive, fork or delete a chat in any workspace. */
  onThreadAction: (path: string | null, id: string, action: ThreadAction) => void;
  /** A chat's title, edited in place, in any workspace. */
  onRenameThreadIn: (path: string | null, id: string, title: string) => void;
  /** The Chat side's groups: make, rename or delete one, or move a chat in or out. */
  onChatGroup: (intent: ChatGroupIntent) => void;
  /** Something from the account menu (the name and plan at the bottom). */
  onAccountAction: (action: AccountAction) => void;
  /** The Chat side's Archived folder: delete these chats (main asks first). */
  onDeleteArchivedChats: (ids: string[]) => void;
  onOpenSettings: () => void;
  /** The Bridge footer's connected agents: open Settings at Providers. */
  onOpenProviders: () => void;
  /** Settings: the look, computer use, permissions, Customize, account and more. */
  onOpenSettingsWindow: () => void;
  /** The slim usage row was pressed: show the full tracker. */
  onOpenUsage: () => void;
  onOpenInspector: (tab: InspectorTab) => void;
  /** When false the inspector launchers are omitted; the panel is hidden. */
  showInspector?: boolean;
  /** A "Done" row on the status board was waved away (×). */
  onBoardDismiss?: (id: string) => void;
}

/**
 * One chat on the status board at the top of the sidebar: what it needs from
 * the user right now, in any workspace. `answer` and `approve` are blocked on
 * the user; `done` finished while the user was looking elsewhere.
 */
export interface BoardItem {
  id: string;
  title: string;
  scope: string | null;
  state: "answer" | "approve" | "working" | "done";
  /** When a working chat's run began (ms), for the time on its tag. */
  since?: number;
}

/** The board's order, most urgent first. */
const BOARD_ORDER: BoardItem["state"][] = ["answer", "approve", "working", "done"];

export type ProjectAction =
  | "open"
  | "pin"
  | "unpin"
  | "reveal"
  | "copy"
  | "remove"
  | "delete"
  | "locate"
  | "close"
  | "rename-folder"
  | "verify"
  | "test-command"
  | "protect"
  | "project-memory"
  | "personal-memory";

export type ThreadAction =
  | "pin"
  | "unpin"
  | "archive"
  | "unarchive"
  | "fork"
  | "delete"
  | "split"
  | "export"
  | "export-word"
  | "export-pdf"
  | "to-code";

/** The account menu's actions, on both sides. */
export type AccountAction =
  | "settings"
  | "usage"
  | "plan"
  | "boosting"
  | "balance"
  | "whatsNew"
  | "feedback"
  | "logout";

/** What the user asked of the Chat side's groups. `move` with a null group takes the chat out. */
export type ChatGroupIntent =
  | { kind: "move"; id: string; group: string | null }
  | { kind: "new"; moveId?: string }
  | { kind: "rename"; group: ChatGroup }
  | { kind: "instructions"; group: ChatGroup }
  | { kind: "files"; group: ChatGroup }
  | { kind: "newChat"; group: string }
  | { kind: "delete"; group: ChatGroup };

/** The drag type of a session row; the chat column opens a dropped one beside the chat on screen. */
export const SESSION_DRAG = "application/x-hormachuelos-session";
/** What a Chat-side chat row carries while dragged onto a group. */
const CHAT_DRAG = "application/x-hormachuelos-chat";

/** The list's key for "chats without a workspace". */
const NO_PROJECT = "";

/** How many chats a group lists before folding the rest behind "Show more". */
const CHATS_SHOWN = 8;
/** "In one list" shows more before folding: it is the whole history. */
const LIST_SHOWN = 30;

type GroupBy = "workspace" | "tree" | "list";
type OrderBy = "manual" | "updated";
type Filter = "active" | "all" | "archived";
interface View {
  group: GroupBy;
  order: OrderBy;
  filter: Filter;
}
type SidebarPage = "workspaces" | "checklist" | "groups";
const PAGE_KEY = "horma.sidebarPage";
const PAGE_NAMES: Record<SidebarPage, string> = { workspaces: "Workspaces", checklist: "Checklist", groups: "Groups" };

function readPage(): SidebarPage {
  try {
    const saved = localStorage.getItem(PAGE_KEY);
    return saved === "checklist" || (saved === "groups" && GROUPS_ENABLED) ? saved : "workspaces";
  } catch {
    return "workspaces";
  }
}

const VIEW_KEY = "horma.sidebarView";
const BRIDGE_FOLDS_KEY = "horma.bridgeFolds";
const DEFAULT_VIEW: View = { group: "workspace", order: "updated", filter: "active" };

function readBridgeFolds(): Map<string, boolean> {
  const map = new Map<string, boolean>();
  try {
    const parsed = JSON.parse(localStorage.getItem(BRIDGE_FOLDS_KEY) ?? "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "boolean") map.set(k, v);
      }
    }
  } catch {
    /* ignore malformed fold state */
  }
  return map;
}

function saveBridgeFolds(expanded: Map<string, boolean>): void {
  try {
    const out: Record<string, boolean> = {};
    for (const [k, v] of expanded.entries()) {
      if (k.startsWith("bridge:")) out[k] = v;
    }
    localStorage.setItem(BRIDGE_FOLDS_KEY, JSON.stringify(out));
  } catch {
    /* blocked storage: keeps folds in memory */
  }
}

function readView(): View {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Partial<View>;
    return {
      group: (["workspace", "tree", "list"] as const).includes(saved.group as GroupBy) ? (saved.group as GroupBy) : DEFAULT_VIEW.group,
      order: (["manual", "updated"] as const).includes(saved.order as OrderBy) ? (saved.order as OrderBy) : DEFAULT_VIEW.order,
      filter: (["active", "all", "archived"] as const).includes(saved.filter as Filter) ? (saved.filter as Filter) : DEFAULT_VIEW.filter
    };
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

/** The folder above a path ("C:\Users\me\Documents" for ...\Documents\site). */
function parentOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return cut > 0 ? path.slice(0, cut) : path;
}

/** The words around a search match under a chat's title, the match in bold. */
function snippetLine(snippet: string, query: string): HTMLElement {
  const line = document.createElement("span");
  line.className = "ws-chat-snippet";
  const [before, match, after] = splitAtMatch(snippet, query);
  const mark = document.createElement("mark");
  mark.textContent = match;
  line.append(before, ...(match ? [mark, after] : []));
  return line;
}

export class Sidebar {
  node: HTMLElement;
  /** Where the workspaces and their chats are drawn. */
  private usageRow!: HTMLButtonElement;
  private usageFiveBlock!: HTMLElement;
  private usageFivePct!: HTMLElement;
  private usageFiveFill!: HTMLElement;
  private usageWideLabel!: HTMLElement;
  private usageWidePct!: HTMLElement;
  private usageWideFill!: HTMLElement;
  projectsList: HTMLElement;
  private searchRow!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchButton!: HTMLButtonElement;
  /** New chat and the search box, on the Workspaces page only. */
  private topRow!: HTMLElement;
  private privateChatButton!: HTMLButtonElement;
  /** The account row's usage ring and the plan line beside the avatar. */
  private accountRing!: HTMLButtonElement;
  /** The bottom bar, and its Bridge-side row of connected agents. */
  private foot?: HTMLElement;
  private bridgeAgentsRow!: HTMLButtonElement;
  private accountRingText!: HTMLElement;
  private accountPlan!: HTMLElement;
  private accountName!: HTMLElement;
  private accountAvatar!: HTMLElement;
  /** The ring's hover card: each usage window's bar and reset time. */
  private usageCard!: HTMLElement;
  private searchClear!: HTMLButtonElement;
  /** New group, in the search row, on the Chat side only. */
  private newGroupButton!: HTMLButtonElement;
  /** The Chat side's groups, in the order its list shows them. */
  private chatGroups: ChatGroup[] = [];
  private callbacks: AppCallbacks;
  /** The open workspace's chats, as main last handed them in. */
  private threads: ThreadMeta[] = [];
  private activeId: string | null = null;
  private runningIds: ReadonlySet<string> = new Set();
  /** The chats whose run is blocked on the user: a question or an OK. */
  private askingIds: ReadonlySet<string> = new Set();
  /** The live search text, lower-cased; empty shows every chat. */
  private query = "";
  /** Chat side: chats whose messages hold the search text, with the words around it. */
  private textHits = new Map<string, string>();
  /** A message search is waiting on the pause in typing or on its answer. */
  private searching = false;
  private searchSeq = 0;
  private searchTimer: number | undefined;
  private projects: ProjectInfo[] = [];
  private currentProject: string | null = null;
  /** Workspaces with a chat still working, by path ("" for Ungrouped). */
  private runningScopes: ReadonlySet<string> = new Set();
  /**
   * The sort time a workspace or chat had when its run started, kept until the
   * run ends. A working chat saves every few seconds, so ordering by its live
   * time made two running workspaces trade places on every save (Oct 13).
   */
  private frozenTimes = new Map<string, number>();
  /** Groups the user opened or closed; the open workspace starts open. */
  private expanded = readBridgeFolds();
  /** Chats of workspaces that are not the open one, as last read. */
  private otherChats = new Map<string, ThreadMeta[]>();
  /** Groups whose full chat list is unfolded past the usual count. */
  private showAll = new Set<string>();
  private view: View = readView();
  /** The status board's chats, as main last handed them in. */
  private board: BoardItem[] = [];
  /** Each board row's state at the last draw, so only a change slides in. */
  private boardDrawn = new Map<string, BoardItem["state"]>();
  /** Ticks the working chats' times while any is on the board. */
  private boardTick = 0;
  /** A session row is held for a drop on the chat; the list waits to redraw. */
  private dragging = false;
  private redrawAfterDrag = false;
  /** The Chat-side chat being dragged, and the group it is in now. */
  private draggedChat: { id: string; group: string | null } | null = null;
  /** Which page the sidebar shows under its header. */
  private page: SidebarPage = readPage();
  private pageSwitch!: HTMLButtonElement;
  private checklist = new Checklist();
  private checklistFilter!: HTMLButtonElement;
  /** Group chat: the third page, and the group view main draws over the chat. */
  groups = new GroupsPage();
  private groupsAdd!: HTMLButtonElement;
  /** Search, Options and Add: the Workspaces page's own tools. */
  private workspaceTools: HTMLButtonElement[] = [];
  /**
   * The side on screen. On the Chat side the list holds the Chat side's own
   * chats (main hands them in through setThreads), with no workspaces, pages,
   * Options or Add workspace.
   */
  private side: Side = "code";
  private sideButtons: HTMLButtonElement[] = [];

  constructor(callbacks: AppCallbacks) {
    this.callbacks = callbacks;
    this.node = document.createElement("aside");
    this.node.className = "sidebar sidebar-workspaces";
    this.projectsList = document.createElement("div");
    this.projectsList.className = "projects-list";
    this.build();
    document.addEventListener("keydown", this.onShortcut);
    this.grip = this.buildGrip();
  }

  /**
   * The grab bar on the sidebar's right edge, which main places right after the
   * sidebar (inside it, it would scroll away with the list). Drag to resize,
   * double-click for the default width; the width is remembered, like the
   * preview panel's.
   */
  grip: HTMLElement;
  private buildGrip(): HTMLElement {
    const KEY = "hormachuelos.sidebar.width";
    const grip = document.createElement("div");
    grip.className = "sidebar-resize";
    grip.title = "Drag to resize · double-click to reset";
    // 240: narrower, the Chat | Code | Bridge switch runs past the edge (needs 232).
    const MIN = 240;
    const clamp = (px: number) => Math.round(Math.min(Math.max(px, MIN), Math.max(MIN, Math.min(520, window.innerWidth * 0.45))));
    const apply = (px: number) => {
      this.node.style.width = px > 0 ? `${clamp(px)}px` : "";
    };
    const saved = Number(localStorage.getItem(KEY));
    if (saved > 0) apply(saved);
    let startX = 0;
    let startWidth = 0;
    const onMove = (event: PointerEvent) => apply(startWidth + event.clientX - startX);
    // Tracked on the window, not captured on the grip: a capture never released
    // swallowed every later click (the preview panel's lesson).
    const onUp = () => {
      if (!grip.classList.contains("resizing")) return;
      grip.classList.remove("resizing");
      document.body.classList.remove("sidebar-resizing");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (this.node.style.width) localStorage.setItem(KEY, String(parseInt(this.node.style.width, 10)));
      // The preview panel and its native page refit to the room that is left.
      window.dispatchEvent(new Event("resize"));
    };
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      startX = event.clientX;
      startWidth = this.node.getBoundingClientRect().width;
      grip.classList.add("resizing");
      document.body.classList.add("sidebar-resizing");
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
    grip.addEventListener("dblclick", () => {
      apply(0);
      localStorage.removeItem(KEY);
      window.dispatchEvent(new Event("resize"));
    });
    window.addEventListener("blur", onUp);
    // A smaller window keeps the remembered width inside its new bounds.
    window.addEventListener("resize", () => {
      if (this.node.style.width) apply(parseInt(this.node.style.width, 10));
    });
    return grip;
  }

  // ── frame ─────────────────────────────────────────────────────────────────

  private build() {
    this.searchButton = this.tool("Search", "search", () => this.toggleSearch(), "Ctrl + K");
    const options = this.tool("Options", "sliders", () => this.showOptions(options));
    const add = this.tool("Add workspace", "folderPlus", () => this.callbacks.onOpenProjectBrowser("open"), "Ctrl + O");
    // The checklist's own filter, shown in place of the three above on its page.
    this.checklistFilter = this.tool("Filter", "sliders", () => this.checklist.showFilter(this.checklistFilter));
    this.checklist.onFilterChange = (active) => this.checklistFilter.classList.toggle("active", active);
    this.checklistFilter.classList.toggle("active", this.checklist.filterActive());
    this.groupsAdd = this.tool("New or join a group", "plus", () => this.groups.showAdd(this.groupsAdd));
    this.groups.onUnread = (total) => this.pageSwitch.classList.toggle("has-group-unread", total > 0 && this.page !== "groups");
    // Search is now an always-visible box under New chat; the icon stays for its
    // shortcut wiring but is no longer shown in the header.
    this.searchButton.hidden = true;
    this.workspaceTools = [options, add];
    const head = document.createElement("div");
    head.className = "sidebar-header ws-header";
    // First, the Chat / Code toggle: two sides, each with its own chats.
    const sideToggle = document.createElement("div");
    sideToggle.className = "side-toggle";
    sideToggle.setAttribute("role", "group");
    sideToggle.setAttribute("aria-label", "Chat, Code or Bridge");
    const SIDE_LOOK: Record<Side, [icon: string, name: string]> = {
      chat: ["chatSearch", "Chat"],
      code: ["code", "Code"],
      bridge: ["plug", "Bridge"]
    };
    this.sideButtons = (["chat", "code", "bridge"] as const).map((side) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset["side"] = side;
      button.setAttribute("aria-pressed", String(side === this.side));
      if (side === "bridge") button.title = "Use the Claude Code, Codex or Antigravity subscription you already have, right here";
      button.append(
        icon(SIDE_LOOK[side][0], 14),
        Object.assign(document.createElement("span"), { textContent: SIDE_LOOK[side][1] })
      );
      button.addEventListener("click", () => {
        if (side !== this.side) this.callbacks.onSideChange(side);
      });
      return button;
    });
    sideToggle.append(...this.sideButtons);
    head.appendChild(sideToggle);
    // The title is the page switch: Workspaces or Checklist.
    this.pageSwitch = document.createElement("button");
    this.pageSwitch.type = "button";
    this.pageSwitch.className = "ws-title ws-switch";
    this.pageSwitch.setAttribute("aria-haspopup", "menu");
    this.pageSwitch.addEventListener("click", () => this.showPages());
    const tools = document.createElement("div");
    tools.className = "sidebar-tools ws-tools";
    tools.append(this.searchButton, options, add, this.checklistFilter, this.groupsAdd);
    head.append(this.pageSwitch, tools);
    this.node.appendChild(head);

    // The top of the Workspaces page: a New chat button, then the search box.
    this.topRow = document.createElement("div");
    this.topRow.className = "ws-top";
    const newChat = document.createElement("button");
    newChat.type = "button";
    newChat.className = "ws-new-chat";
    newChat.append(icon("plus", 15), Object.assign(document.createElement("span"), { textContent: "New chat" }));
    newChat.title = "New chat";
    newChat.addEventListener("click", () => {
      this.closeSearch();
      this.callbacks.onNewChat();
    });

    const newRow = document.createElement("div");
    newRow.className = "ws-new-row";
    newRow.appendChild(newChat);
    this.privateChatButton = document.createElement("button");
    this.privateChatButton.type = "button";
    this.privateChatButton.className = "ws-private-chat";
    this.privateChatButton.appendChild(icon("eyeOff", 15));
    this.privateChatButton.title = "New temporary private chat (not saved, no AI memory)";
    this.privateChatButton.setAttribute("aria-label", "New temporary private chat");
    this.privateChatButton.addEventListener("click", () => {
      this.closeSearch();
      this.callbacks.onNewPrivateChat?.();
    });
    newRow.appendChild(this.privateChatButton);

    this.searchRow = document.createElement("div");
    this.searchRow.className = "threads-search";
    this.searchInput = document.createElement("input");
    this.searchInput.className = "threads-search-input";
    this.searchInput.type = "text";
    this.searchInput.placeholder = "Search chats";
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;
    this.searchInput.setAttribute("aria-label", "Search chats");
    this.searchInput.addEventListener("input", () => this.setQuery(this.searchInput.value));
    // Escape drops the text first and the field second, so one key always
    // leads back to the whole list.
    this.searchInput.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (this.searchInput.value) {
        this.searchInput.value = "";
        this.setQuery("");
      } else {
        this.closeSearch();
      }
    });
    this.searchClear = this.tool("Clear search", "x", () => {
      this.searchInput.value = "";
      this.setQuery("");
      this.searchInput.focus();
    });
    this.searchClear.hidden = true;
    const glyph = icon("search", 14);
    glyph.classList.add("threads-search-glyph");
    const hint = document.createElement("kbd");
    hint.className = "threads-search-kbd";
    hint.textContent = "Ctrl K";
    this.newGroupButton = this.tool("New group", "folderPlus", () => this.callbacks.onChatGroup({ kind: "new" }));
    this.newGroupButton.classList.add("ws-new-group");
    this.searchRow.append(glyph, this.searchInput, hint, this.searchClear, this.newGroupButton);
    this.searchRow.addEventListener("click", () => this.searchInput.focus());
    this.topRow.append(newRow, this.searchRow);
    this.node.appendChild(this.topRow);

    this.node.appendChild(this.projectsList);
    this.node.appendChild(this.checklist.node);
    this.node.appendChild(this.groups.node);
    this.setPage(this.page);

    // Quiet lines above the bottom bar: how much of the plan is left in each
    // window, the same pair Settings -> Account shows - the rolling 5-hour
    // cap while the account has it on, and the plan window under it.
    this.usageRow = document.createElement("button");
    this.usageRow.type = "button";
    this.usageRow.className = "ws-usage";
    this.usageRow.hidden = true;
    const fiveWin = this.usageWindowRow("5h");
    this.usageFiveBlock = fiveWin.block;
    this.usageFivePct = fiveWin.pct;
    this.usageFiveFill = fiveWin.fill;
    const wideWin = this.usageWindowRow("Weekly");
    this.usageWideLabel = wideWin.label;
    this.usageWidePct = wideWin.pct;
    this.usageWideFill = wideWin.fill;
    this.usageRow.append(fiveWin.block, wideWin.block);
    this.usageRow.addEventListener("click", () => this.callbacks.onOpenUsage());
    // The two bars are no longer shown; they keep their numbers for the ring's tooltip.

    // The bottom bar: one account row. The left part opens More (the rarer
    // actions), the ring shows how much of the plan is left and opens the
    // full tracker, and the gear opens Settings.
    const foot = document.createElement("div");
    foot.className = "ws-foot ws-account";
    const more = document.createElement("button");
    more.type = "button";
    more.className = "ws-more ws-account-main";
    more.title = "Account";
    // Your initial (or photo) in an orange circle; a paid plan adds a gold ring.
    this.accountAvatar = document.createElement("span");
    this.accountAvatar.className = "ws-avatar";
    this.accountAvatar.appendChild(icon("user", 15));
    const words = document.createElement("span");
    words.className = "ws-account-words";
    this.accountName = document.createElement("span");
    this.accountName.className = "ws-account-name";
    this.accountName.textContent = "Account";
    this.accountPlan = document.createElement("span");
    this.accountPlan.className = "ws-account-plan";
    this.accountPlan.textContent = "More options";
    words.append(this.accountName, this.accountPlan);
    more.append(this.accountAvatar, words);
    more.addEventListener("click", () => this.showMore(more));

    this.accountRing = document.createElement("button");
    this.accountRing.type = "button";
    this.accountRing.className = "ws-ring";
    this.accountRing.hidden = true;
    this.accountRingText = document.createElement("span");
    this.accountRingText.className = "ws-ring-text";
    this.accountRing.appendChild(this.accountRingText);
    this.accountRing.addEventListener("click", () => this.callbacks.onOpenUsage());
    // Hovering the ring shows each window's bar and when it resets.
    this.usageCard = document.createElement("div");
    this.usageCard.className = "ws-usage-card";
    this.usageCard.setAttribute("role", "tooltip");
    this.usageCard.hidden = true;
    const showCard = (on: boolean) => {
      this.usageCard.hidden = !on || !this.usageCard.childElementCount;
    };
    this.accountRing.addEventListener("pointerenter", () => showCard(true));
    this.accountRing.addEventListener("pointerleave", () => showCard(false));
    this.accountRing.addEventListener("focus", () => showCard(true));
    this.accountRing.addEventListener("blur", () => showCard(false));

    // The Bridge side runs the user's own agents, not this account: its footer
    // shows which agents are connected instead of the account and plan ring.
    this.bridgeAgentsRow = document.createElement("button");
    this.bridgeAgentsRow.type = "button";
    this.bridgeAgentsRow.className = "ws-bridge-agents";
    this.bridgeAgentsRow.addEventListener("click", () => this.callbacks.onOpenProviders());
    this.setBridgeAgents([]);

    const gear = this.tool("Settings", "settings", () => this.callbacks.onOpenSettingsWindow());
    gear.classList.add("ws-gear");
    foot.append(more, this.accountRing, this.bridgeAgentsRow, gear, this.usageCard);
    this.foot = foot;
    this.node.appendChild(foot);
  }

  /** The agents the Bridge footer shows as connected (their logos and names). */
  setBridgeAgents(agents: Array<{ driver: string; name: string }>) {
    const row = this.bridgeAgentsRow;
    const marks = document.createElement("span");
    marks.className = "ws-bridge-marks";
    // The same agent set up twice shows its logo once.
    const drivers = [...new Set(agents.map((agent) => agent.driver))];
    for (const driver of drivers.slice(0, 3)) {
      const chip = document.createElement("span");
      chip.className = "ws-bridge-mark";
      chip.appendChild(bridgeMark(driver, 14));
      marks.appendChild(chip);
    }
    if (drivers.length > 3) {
      marks.appendChild(Object.assign(document.createElement("span"), { className: "ws-bridge-mark ws-bridge-more", textContent: `+${drivers.length - 3}` }));
    }
    if (!drivers.length) {
      const chip = document.createElement("span");
      chip.className = "ws-bridge-mark ws-bridge-none";
      chip.appendChild(icon("plug", 13));
      marks.appendChild(chip);
    }
    const words = document.createElement("span");
    words.className = "ws-bridge-words";
    const count = document.createElement("span");
    count.className = "ws-bridge-count";
    count.textContent = agents.length ? `${agents.length} ${agents.length === 1 ? "agent" : "agents"}` : "No agents yet";
    // Second line: a green dot (ready) and who they are, cut to fit.
    const status = document.createElement("span");
    status.className = "ws-bridge-status";
    if (agents.length) status.appendChild(Object.assign(document.createElement("span"), { className: "ws-bridge-live" }));
    const names = document.createElement("span");
    names.className = "ws-bridge-names";
    names.textContent = agents.length ? agents.map((agent) => agent.name).join(", ") : "Set one up in Providers";
    status.appendChild(names);
    words.append(count, status);
    row.replaceChildren(marks, words);
    row.title = agents.length ? `${agents.map((agent) => agent.name).join("\n")}\n\nManage in Providers` : "Set up an agent in Providers";
  }

  /**
   * Who is signed in: their name (or the part of the email before the @) and
   * their initial, or their photo when the sign-in brought one. Null when
   * signed out puts the plain "Account" row back.
   */
  /** Which of Boosting and Balance the account menu offers (the owner's switches). */
  private wallet = { balance: false, boosts: false };

  setWallet(features: { balance: boolean; boosts: boolean }) {
    this.wallet = features;
  }

  setAccount(account: { name: string; email: string; avatarUrl: string | null } | null) {
    const name = account?.name.trim() || account?.email.split("@")[0] || "";
    this.accountName.textContent = name || "Account";
    this.accountName.title = account?.email ?? "";
    this.accountAvatar.replaceChildren();
    this.accountAvatar.classList.toggle("has-initial", !!name);
    if (!name) {
      this.accountAvatar.appendChild(icon("user", 15));
      return;
    }
    this.accountAvatar.textContent = name.charAt(0).toUpperCase();
    if (account?.avatarUrl && /^https:\/\//.test(account.avatarUrl)) {
      const photo = document.createElement("img");
      photo.alt = "";
      photo.referrerPolicy = "no-referrer";
      photo.src = account.avatarUrl;
      // A photo that fails to load leaves the initial showing.
      photo.addEventListener("load", () => this.accountAvatar.replaceChildren(photo), { once: true });
    }
  }

  /** The account row's ring: the tighter of the plan windows, as % left, with every window on the hover card. */
  private paintRing(
    pct: number | null,
    title: string,
    plan?: { label: string; paid: boolean },
    windows: Array<{ name: string; pct: number; resets: string }> = []
  ) {
    this.accountRing.hidden = false;
    this.accountRing.title = "";
    this.accountRing.setAttribute("aria-label", title);
    this.accountRing.style.setProperty("--ring", `${pct ?? 0}%`);
    this.accountRing.dataset["level"] = pct === null ? "ok" : pct <= 5 ? "empty" : pct <= 20 ? "low" : "ok";
    this.accountRingText.textContent = pct === null ? "…" : String(pct);
    if (plan) {
      // A paid plan wears a gold badge and a gold ring on the avatar; free stays quiet text.
      this.accountAvatar.classList.toggle("premium", plan.paid);
      this.accountPlan.replaceChildren();
      if (plan.paid) {
        const badge = document.createElement("span");
        badge.className = "ws-plan-badge";
        badge.textContent = `★ ${plan.label}`;
        this.accountPlan.appendChild(badge);
      } else {
        this.accountPlan.textContent = /plan$/i.test(plan.label) ? plan.label : `${plan.label} plan`;
      }
    }
    this.usageCard.replaceChildren();
    if (pct === null) {
      this.usageCard.append(Object.assign(document.createElement("b"), { textContent: "Syncing usage…" }));
      return;
    }
    this.usageCard.append(Object.assign(document.createElement("b"), { textContent: "Usage left" }));
    for (const window of windows) {
      const line = document.createElement("div");
      line.className = "ws-usage-card-line";
      line.append(
        Object.assign(document.createElement("span"), { textContent: window.name }),
        Object.assign(document.createElement("span"), { textContent: `${window.pct}%` })
      );
      const bar = document.createElement("div");
      bar.className = "ws-usage-card-bar";
      const fill = document.createElement("i");
      fill.style.width = `${window.pct}%`;
      fill.dataset["level"] = window.pct <= 5 ? "empty" : window.pct <= 20 ? "low" : "ok";
      bar.appendChild(fill);
      const resets = window.resets ? Object.assign(document.createElement("small"), { textContent: window.resets }) : null;
      this.usageCard.append(line, bar, ...(resets ? [resets] : []));
    }
    this.usageCard.append(Object.assign(document.createElement("small"), { className: "ws-usage-card-hint", textContent: "Click for details" }));
  }

  /** One window in the slim usage block: its name and percentage on top, a
   *  thin bar under them - the same shape the Settings rows take. */
  private usageWindowRow(label: string) {
    const block = document.createElement("span");
    block.className = "ws-usage-win";
    const top = document.createElement("span");
    top.className = "ws-usage-top";
    const name = document.createElement("span");
    name.className = "ws-usage-label";
    name.textContent = label;
    const pct = document.createElement("span");
    pct.className = "ws-usage-pct";
    top.append(name, pct);
    const track = document.createElement("span");
    track.className = "ws-usage-track";
    const fill = document.createElement("span");
    fill.className = "ws-usage-fill";
    track.appendChild(fill);
    block.append(top, track);
    return { block, label: name, pct, fill };
  }

  /**
   * The slim usage block: one thin bar per window, the rolling 5-hour cap on
   * top while the account has it switched on and the plan window (Daily,
   * Weekly or Monthly) under it - mirroring the Settings -> Account panel.
   * Hidden until the first numbers arrive; the token counts, per-model
   * breakdown and refill picker still live in the full tracker.
   */
  /** The slim rows while the account's numbers are still on the way. */
  setUsageSyncing() {
    this.usageRow.hidden = false;
    this.usageFiveBlock.hidden = true;
    this.usageWideLabel.textContent = "Usage";
    this.usageWidePct.textContent = "Syncing…";
    this.usageWideFill.style.width = "0%";
    this.usageWideFill.dataset["level"] = "ok";
    this.usageRow.title = "Syncing usage with your account…";
    this.usageRow.setAttribute("aria-label", this.usageRow.title);
    this.paintRing(null, this.usageRow.title);
  }

  setUsage(summary: UsageSummary, refill: string | null = null, windowKind: "day" | "week" | "month" = "week") {
    const { fiveHour, weekly } = summary;
    const levelFor = (remainingPct: number) => (remainingPct <= 5 ? "empty" : remainingPct <= 20 ? "low" : "ok");
    const pctOf = (window: UsageWindow) => Math.round(Math.min(100, Math.max(0, window.remainingPct)));
    this.usageRow.hidden = false;

    // The 5-hour cap only has a row while the account has it switched on, the
    // same rule the Settings panel follows.
    const fiveOn = fiveHour.limit > 0;
    this.usageFiveBlock.hidden = !fiveOn;
    let fiveTip = "";
    if (fiveOn) {
      const pct = pctOf(fiveHour);
      this.usageFivePct.textContent = `${pct}%`;
      this.usageFiveFill.style.width = `${pct}%`;
      this.usageFiveFill.dataset["level"] = levelFor(pct);
      const resets = fiveHour.resetsAt
        ? new Date(fiveHour.resetsAt).toLocaleString([], { hour: "numeric", minute: "2-digit" })
        : "";
      const holder = { day: "daily", week: "weekly", month: "monthly" }[windowKind] ?? "weekly";
      fiveTip = fiveHour.heldBy
        ? `5-hour: ${pct}% left - held back by the ${holder} limit`
        : `5-hour: ${pct}% left${resets ? `, resets ${resets}` : ""}`;
    }

    // The account's own window names the meter. The summary's `window` is the
    // app's local label ("Weekly" for every account), which matched none of
    // these keys, so the meter used to read a bare "Plan".
    const kind = { day: "Daily", week: "Weekly", month: "Monthly" }[windowKind] ?? "Weekly";
    const pct = pctOf(weekly);
    this.usageWideLabel.textContent = kind;
    this.usageWidePct.textContent = `${pct}%`;
    this.usageWideFill.style.width = `${pct}%`;
    this.usageWideFill.dataset["level"] = levelFor(pct);
    const resets = weekly.resetsAt
      ? new Date(weekly.resetsAt).toLocaleString([], { month: "short", day: "numeric" })
      : "";
    const wideTip = `${kind}: ${pct}% left${refill ? ` - ${refill}` : resets ? `, resets ${resets}` : ""}`;
    this.usageRow.title = `${[fiveTip, wideTip].filter(Boolean).join(" · ")}. Click for details.`;
    this.usageRow.setAttribute("aria-label", this.usageRow.title);
    // The ring shows whichever window has less left, since that is the one that stops a run.
    const ringPct = fiveOn ? Math.min(pctOf(fiveHour), pct) : pct;
    const fiveResets = fiveHour.resetsAt
      ? new Date(fiveHour.resetsAt).toLocaleString([], { hour: "numeric", minute: "2-digit" })
      : "";
    const windows = [
      ...(fiveOn
        ? [{ name: "5-hour", pct: pctOf(fiveHour), resets: fiveHour.heldBy ? "Held back by the plan limit" : fiveResets ? `Resets ${fiveResets}` : "" }]
        : []),
      { name: kind, pct, resets: refill ? refill : resets ? `Resets ${resets}` : "" }
    ];
    const paid = !/^free/i.test(summary.plan) && !/^free/i.test(summary.planLabel);
    this.paintRing(ringPct, this.usageRow.title, { label: summary.planLabel, paid }, windows);
  }

  /** A small icon button with a styled tooltip (and its shortcut). */
  private tool(label: string, iconName: string, handler: () => void, kbd?: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sidebar-action ws-tool";
    button.setAttribute("aria-label", kbd ? `${label} (${kbd})` : label);
    button.dataset["tip"] = label;
    if (kbd) button.dataset["kbd"] = kbd;
    button.appendChild(icon(iconName, 16));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      handler();
    });
    return button;
  }

  /** The header's page menu: the workspaces and their chats, or the checklist. */
  private showPages() {
    const go = (page: SidebarPage) => () => this.setPage(page);
    showRichMenuAt(
      this.pageSwitch,
      [
        { label: "Workspaces", icon: "folder", checked: this.page === "workspaces", run: go("workspaces") },
        { label: "Checklist", icon: "check", checked: this.page === "checklist", run: go("checklist") },
        ...(GROUPS_ENABLED ? [{ label: "Groups", icon: "user" as const, checked: this.page === "groups", run: go("groups") }] : [])
      ],
      "Sidebar page"
    );
  }

  private setPage(page: SidebarPage) {
    this.page = page;
    try {
      localStorage.setItem(PAGE_KEY, page);
    } catch {
      /* the choice lasts for this session */
    }
    // The Chat and Bridge sides have no pages: New chat, search and their chats, in the list.
    const chatSide = this.side === "chat";
    const flat = this.side !== "code";
    const checklist = !flat && page === "checklist";
    const groups = !flat && page === "groups";
    const workspaces = !flat && page === "workspaces";
    this.pageSwitch.replaceChildren(document.createTextNode(PAGE_NAMES[page]), icon("down", 14));
    this.pageSwitch.setAttribute("aria-label", `${PAGE_NAMES[page]}: switch page`);
    this.pageSwitch.hidden = flat;
    this.newGroupButton.hidden = !chatSide;
    this.privateChatButton.hidden = !chatSide;
    if (!workspaces && !flat) this.closeSearch();
    for (const tool of this.workspaceTools) tool.hidden = !workspaces;
    this.topRow.hidden = !workspaces && !flat;
    this.checklistFilter.hidden = !checklist;
    this.groupsAdd.hidden = !groups;
    this.pageSwitch.classList.toggle("has-group-unread", !groups && this.groups.unreadTotal > 0);
    this.projectsList.hidden = !workspaces && !flat;
    this.checklist.setWorkspaces(this.workspaces(), this.currentProject);
    this.checklist.show(checklist);
    this.groups.show(groups);
  }

  /** Show the Chat or the Code side: main calls this once it has switched. */
  setSide(side: Side) {
    this.side = side;
    this.foot?.classList.toggle("ws-foot-bridge", side === "bridge");
    for (const button of this.sideButtons) button.setAttribute("aria-pressed", String(button.dataset["side"] === side));
    // A search typed on one side means nothing on the other.
    this.closeSearch();
    this.setPage(this.page);
    this.render();
  }

  private showOptions(anchor: HTMLElement) {
    const set = (patch: Partial<View>) => () => {
      this.view = { ...this.view, ...patch };
      try {
        localStorage.setItem(VIEW_KEY, JSON.stringify(this.view));
      } catch {
        /* the choice lasts for this session */
      }
      if (this.needsAllChats()) this.loadAllChats();
      this.render();
    };
    const v = this.view;
    const entries: RichMenuEntry[] = [
      { heading: "Group by" },
      { label: "Workspace", icon: "folder", checked: v.group === "workspace", run: set({ group: "workspace" }) },
      { label: "Workspace tree", icon: "git", checked: v.group === "tree", run: set({ group: "tree" }) },
      { label: "In one list", icon: "list", checked: v.group === "list", run: set({ group: "list" }) },
      { divider: true },
      { heading: "Order by" },
      { label: "Manual", icon: "sort", checked: v.order === "manual", run: set({ order: "manual" }) },
      { label: "Last updated", icon: "clock", checked: v.order === "updated", run: set({ order: "updated" }) },
      { divider: true },
      { heading: "Filter sessions" },
      { label: "Hide archived", icon: "archive", checked: v.filter === "active", run: set({ filter: "active" }) },
      { label: "All conversations (show archived)", icon: "chat", checked: v.filter === "all", run: set({ filter: "all" }) },
      { label: "Archived only", icon: "archive", checked: v.filter === "archived", run: set({ filter: "archived" }) }
    ];
    showRichMenuAt(anchor, entries, "Sidebar options");
  }

  private showMore(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    // The account button's menu: the account first (who, settings, usage, the
    // plan, help, log out), then on the Code side its workspace tools.
    const account = (action: AccountAction) => () => this.callbacks.onAccountAction(action);
    const name = this.accountName.textContent?.trim();
    const entries: RichMenuEntry[] = [
      ...(name && name !== "Account" ? [{ heading: name }] : []),
      { label: "Settings", icon: "settings", run: account("settings") },
      { label: "Usage and plan", icon: "clock", run: account("usage") },
      { label: "Manage plan", icon: "external", run: account("plan") },
      ...(this.wallet.boosts ? [{ label: "Boosting", icon: "zap", run: account("boosting") }] : []),
      ...(this.wallet.balance ? [{ label: "Balance", icon: "book", run: account("balance") }] : []),
      { divider: true },
      { label: "What's new", icon: "spark", run: account("whatsNew") },
      { label: "Send feedback", icon: "chat", run: account("feedback") },
      { divider: true },
      { label: "Log out", icon: "logout", run: account("logout") }
    ];
    // Workspaces are the Code side's; the Chat and Bridge sides have none.
    if (this.side !== "code") {
      showRichMenu(rect.left, rect.top - 6, entries, "Account", true, anchor);
      return;
    }
    entries.push(
      { divider: true },
      { label: "New chat", icon: "plus", run: () => { this.closeSearch(); this.callbacks.onNewChat(); } },
      { label: "New workspace...", icon: "folderPlus", run: () => this.callbacks.onOpenProjectBrowser("create") },
      { label: "Open workspace...", icon: "folder", kbd: "Ctrl + O", run: () => this.callbacks.onOpenProjectBrowser("open") },
      { divider: true },
      { label: "Fold every workspace but the open one", icon: "up", run: () => this.collapseOthers() }
    );
    if (this.callbacks.showInspector !== false) {
      entries.push(
        { divider: true },
        { label: "Files", icon: "folder", run: () => this.callbacks.onOpenInspector("files") },
        { label: "Changes", icon: "check", run: () => this.callbacks.onOpenInspector("changes") },
        { label: "Console", icon: "terminal", run: () => this.callbacks.onOpenInspector("console") },
        { label: "Preview", icon: "eye", run: () => this.callbacks.onOpenInspector("preview") }
      );
    }
    entries.push(
      { divider: true },
      { label: "Delete all chats in the open workspace", icon: "trash", danger: true, run: () => this.callbacks.onDeleteAllThreads() }
    );
    // The bar sits at the bottom: the menu opens upward from it.
    showRichMenu(rect.left, rect.top - 6, entries, "More", true, anchor);
  }

  // ── what main hands in ────────────────────────────────────────────────────

  setThreads(
    threads: ThreadMeta[],
    activeId: string | null,
    runningIds: ReadonlySet<string> = new Set(),
    askingIds: ReadonlySet<string> = new Set()
  ) {
    this.threads = threads;
    this.activeId = activeId;
    this.runningIds = runningIds;
    this.askingIds = askingIds;
    this.render();
  }

  setChatGroups(groups: ChatGroup[]) {
    this.chatGroups = groups;
    this.render();
  }

  /** Open a Chat-side group in the list (a new one, so its place shows). */
  openChatGroup(id: string) {
    this.expanded.set(`group:${id}`, true);
    this.render();
  }

  setProjects(projects: ProjectInfo[], current: string | null) {
    this.projects = projects;
    this.currentProject = current;
    if (this.needsAllChats()) this.loadAllChats();
    this.render();
  }

  /** The status board's chats; redraws only when something on it changed. */
  setBoard(items: BoardItem[]) {
    if (JSON.stringify(items) === JSON.stringify(this.board)) return;
    this.board = items;
    this.render();
  }

  /** Which workspaces have a chat working; redraws only when it changed. */
  setRunningScopes(scopes: ReadonlySet<string>) {
    const same =
      scopes.size === this.runningScopes.size && Array.from(scopes).every((scope) => this.runningScopes.has(scope));
    this.runningScopes = scopes;
    if (!same) this.render();
  }

  /** A workspace's saved chats changed on disk (a background chat saved). */
  refreshProjectChats(path: string | null) {
    const key = path ?? NO_PROJECT;
    if (key === this.currentKey()) return;
    if (this.expanded.get(key) || this.needsAllChats() || this.otherChats.has(key)) void this.loadChats(key);
  }

  /** Re-read one workspace's chats now (after a pin, an archive, a fork...). */
  reloadScope(path: string | null) {
    const key = path ?? NO_PROJECT;
    if (key !== this.currentKey()) void this.loadChats(key);
  }

  // ── search ────────────────────────────────────────────────────────────────

  /** Open the filter field, or bring the caret back to it if it is open. */
  openSearch() {
    // Search looks through chats, so it brings the Workspaces page back.
    if (this.side === "code" && this.page !== "workspaces") this.setPage("workspaces");
    this.searchInput.focus();
    this.searchInput.select();
  }

  /** Empty the box and drop the filter, so every chat shows again. The box itself stays. */
  closeSearch() {
    if (!this.searchInput.value && !this.query) return;
    this.searchInput.value = "";
    this.setQuery("");
    this.searchInput.blur();
  }

  private toggleSearch() {
    if (document.activeElement === this.searchInput) this.closeSearch();
    else this.openSearch();
  }

  private setQuery(value: string) {
    this.searchClear.hidden = !value;
    const next = value.trim().toLowerCase();
    if (next === this.query) return;
    this.query = next;
    // A search reaches every workspace on the Code side, so each one's chats are read once.
    if (next && this.side === "code") this.loadAllChats();
    this.searchMessages(next);
    this.render();
  }

  /**
   * The Chat and Bridge sides' search also looks inside the messages, on the app side,
   * once typing pauses. The last hits stay up until the new ones arrive.
   */
  private searchMessages(query: string) {
    window.clearTimeout(this.searchTimer);
    const seq = ++this.searchSeq;
    const search = this.callbacks.onSearchChats;
    if (!query || this.side === "code" || !search) {
      this.textHits.clear();
      this.searching = false;
      return;
    }
    const targetSide: "chat" | "bridge" = this.side === "bridge" ? "bridge" : "chat";
    this.searching = true;
    this.searchTimer = window.setTimeout(async () => {
      const hits = await search(query, targetSide).catch(() => []);
      if (seq !== this.searchSeq || query !== this.query || this.side !== targetSide) return;
      this.textHits = new Map(hits.map((hit) => [hit.id, hit.snippet]));
      this.searching = false;
      this.render();
    }, 200);
  }

  // ── keyboard ──────────────────────────────────────────────────────────────

  private onShortcut = (event: KeyboardEvent) => {
    if (document.querySelector(".modal-overlay:not(.hidden), .settings-overlay, .uw-backdrop, .bp-dialog-backdrop")) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey && !event.altKey && !event.shiftKey && key === "k") {
      event.preventDefault();
      this.openSearch();
    } else if (event.ctrlKey && !event.altKey && !event.shiftKey && key === "o") {
      event.preventDefault();
      // Workspaces are the Code side's; the Chat side has none to open.
      if (this.side === "code") this.callbacks.onOpenProjectBrowser("open");
    } else if (this.activeId && event.ctrlKey && event.altKey && !event.shiftKey && key === "g") {
      event.preventDefault();
      const row = this.projectsList.querySelector<HTMLElement>(`.thread-row[data-id="${CSS.escape(this.activeId)}"]`);
      const thread = this.threads.find((item) => item.id === this.activeId);
      const button = row?.querySelector<HTMLButtonElement>(".thread-btn");
      if (row && thread && button) this.beginRename(row, thread, button, this.currentKey());
    } else if (this.side !== "bridge" && this.activeId && event.ctrlKey && event.altKey && !event.shiftKey && key === "f") {
      event.preventDefault();
      this.callbacks.onThreadAction(this.pathOf(this.currentKey()), this.activeId, "fork");
    } else if (this.side !== "chat" && this.activeId && event.ctrlKey && event.shiftKey && !event.altKey && key === "a") {
      // Code and Bridge archive from the keyboard; the Chat side does not.
      // Ctrl+Shift+A in a text field is the field's own business (select all
      // is Ctrl+A; this leaves typing alone).
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      const thread = this.threads.find((item) => item.id === this.activeId);
      this.callbacks.onThreadAction(this.pathOf(this.currentKey()), this.activeId, thread?.archived ? "unarchive" : "archive");
    }
  };

  // ── data helpers ──────────────────────────────────────────────────────────

  private currentKey(): string {
    return this.currentProject ?? NO_PROJECT;
  }

  private pathOf(key: string): string | null {
    return key === NO_PROJECT ? null : key;
  }

  /** The chats of a workspace, or undefined while they are still being read. */
  private chatsFor(key: string): ThreadMeta[] | undefined {
    return key === this.currentKey() ? this.threads : this.otherChats.get(key);
  }

  private matches(thread: ThreadMeta): boolean {
    if (thread.title.toLowerCase().includes(this.query)) return true;
    if (this.side === "bridge" && thread.folder) {
      const q = this.query;
      return thread.folder.toLowerCase().includes(q) || folderName(thread.folder).toLowerCase().includes(q);
    }
    return false;
  }

  /**
   * Archived filter, search, then order: pinned first. Within a workspace the
   * order is the one main hands in - newest first, and held steady while a run
   * keeps saving, so the list never jumps under the pointer. Only the one-list
   * view, which merges workspaces, sorts by time itself (`byTime`).
   */
  private shape(chats: ThreadMeta[], nameMatched = false, byTime = false): ThreadMeta[] {
    const filter = this.view.filter;
    const kept = chats.filter((chat) => {
      if (filter === "active" && chat.archived) return chat.id === this.activeId;
      if (filter === "archived" && !chat.archived) return false;
      return !this.query || nameMatched || this.matches(chat);
    });
    return kept
      .map((chat, index) => ({ chat, index }))
      .sort((a, b) => {
        const pin = Number(!!b.chat.pinned) - Number(!!a.chat.pinned);
        if (pin) return pin;
        if (!byTime) return a.index - b.index;
        const time = (chat: ThreadMeta) =>
          this.steadyTime(`chat:${chat.id}`, chat.updatedMs, this.runningIds.has(chat.id));
        return time(b.chat) - time(a.chat);
      })
      .map((entry) => entry.chat);
  }

  /** The tree and the one-list view both need every workspace's chats. */
  private needsAllChats(): boolean {
    return this.view.group === "list" || this.view.order === "updated" || !!this.query;
  }

  private loadAllChats() {
    for (const project of this.projects) {
      if (project.path !== this.currentProject && project.exists && !this.otherChats.has(project.path)) {
        void this.loadChats(project.path);
      }
    }
    if (this.currentProject && !this.otherChats.has(NO_PROJECT)) void this.loadChats(NO_PROJECT);
  }

  private async loadChats(key: string) {
    try {
      const chats = await this.callbacks.onLoadProjectThreads(this.pathOf(key));
      const before = JSON.stringify(this.otherChats.get(key) ?? null);
      this.otherChats.set(key, chats);
      if (JSON.stringify(chats) !== before) this.render();
    } catch {
      /* the group simply shows no chats */
    }
  }

  /** The newest chat time in a workspace, for "Last updated" ordering. */
  private latest(key: string): number {
    return (this.chatsFor(key) ?? []).reduce((max, chat) => Math.max(max, chat.updatedMs || 0), 0);
  }

  /** Whether a chat is working in this workspace right now. */
  private workspaceRunning(key: string): boolean {
    if (this.runningScopes.has(key)) return true;
    return key === this.currentKey() && this.threads.some((chat) => this.runningIds.has(chat.id));
  }

  /**
   * A time to sort by that holds still while a run goes on: the live time
   * until the run starts, then the time it had at that moment until it ends.
   * A run that starts still lifts its workspace once; the saves after it do
   * not move anything.
   */
  private steadyTime(id: string, live: number, running: boolean): number {
    if (!running) {
      this.frozenTimes.delete(id);
      return live;
    }
    const held = this.frozenTimes.get(id);
    if (held !== undefined) return held;
    this.frozenTimes.set(id, live);
    return live;
  }

  /** Every workspace, the open one included even before it is saved to the list. */
  private workspaces(): ProjectInfo[] {
    const list = [...this.projects];
    const current = this.currentProject;
    if (current && !list.some((item) => item.path === current)) {
      const name = current.split(/[\\/]/).pop() || current;
      list.unshift({
        path: current,
        name,
        folder: name,
        exists: true,
        pinned: false,
        renamed: false,
        prefs: { verify: false, testCommand: null, protected: [] }
      });
    }
    if (this.view.order === "updated") {
      return list
        .map((project, index) => ({ project, index }))
        .sort((a, b) => {
          const pin = Number(b.project.pinned) - Number(a.project.pinned);
          if (pin) return pin;
          const time = (path: string) =>
            this.steadyTime(`ws:${path}`, this.latest(path), this.workspaceRunning(path));
          return time(b.project.path) - time(a.project.path) || a.index - b.index;
        })
        .map((entry) => entry.project);
    }
    return list;
  }

  // ── drawing ───────────────────────────────────────────────────────────────

  /** Chat ids already shown once, so only truly new chats get the entrance. */
  private seenIds = new Set<string>();
  private seenReady = false;
  /** The chat the user just chose to delete, and when (it crumples once it is really gone). */
  private pendingDelete: { id: string; at: number } | null = null;

  /**
   * Redraw the list, then animate what changed: a chat created in the last few
   * seconds drops in like a falling leaf, and the one the user deleted crumples
   * and blows away from where it was. Nothing else moves, so opening a project
   * or searching never sets off a shower of cards.
   */
  private render() {
    // A working chat saves every few seconds and each save redraws the list; a
    // row replaced mid-drag ends the drag, so the redraw waits for the drop.
    if (this.dragging) {
      this.redrawAfterDrag = true;
      return;
    }
    const deleting = this.pendingDelete && Date.now() - this.pendingDelete.at < 15_000 ? this.pendingDelete.id : null;
    const before = deleting ? this.projectsList.querySelector<HTMLElement>(`.thread-row[data-id="${CSS.escape(deleting)}"]`) : null;
    const ghost = before ? { node: before.cloneNode(true) as HTMLElement, rect: before.getBoundingClientRect() } : null;
    this.renderList();
    const rows = [...this.projectsList.querySelectorAll<HTMLElement>(".thread-row[data-id]")];
    const now = Date.now();
    for (const row of rows) {
      const id = row.dataset["id"]!;
      if (this.seenReady && !this.seenIds.has(id) && now - Number(row.dataset["updated"] || 0) < 10_000) {
        row.classList.add("ws-enter");
        row.addEventListener("animationend", () => row.classList.remove("ws-enter"), { once: true });
      }
      this.seenIds.add(id);
    }
    if (rows.length) this.seenReady = true;
    if (deleting && !rows.some((row) => row.dataset["id"] === deleting)) {
      this.pendingDelete = null;
      if (ghost && ghost.rect.width > 0) this.crumple(ghost.node, ghost.rect);
    }
  }

  /** A copy of the deleted card, crumpling and blowing away where it stood. */
  private crumple(node: HTMLElement, rect: DOMRect) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    node.classList.add("ws-crumple");
    node.classList.remove("active", "menu-open");
    Object.assign(node.style, {
      position: "fixed",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: "0",
      zIndex: "50",
      pointerEvents: "none"
    });
    node.setAttribute("aria-hidden", "true");
    this.node.appendChild(node);
    node.addEventListener("animationend", () => node.remove(), { once: true });
    window.setTimeout(() => node.remove(), 1200);
  }

  private renderList() {
    // The checklist keeps one list per workspace, so it follows the same list.
    this.checklist.setWorkspaces(this.workspaces(), this.currentProject);
    // An inline rename in progress must not be wiped by a redraw.
    if (this.projectsList.querySelector(".thread-rename, .project-rename")) return;
    this.projectsList.replaceChildren();
    if (this.side !== "code") {
      this.renderChatList();
      return;
    }
    // The status board leads, above every workspace - but not over a search
    // or the archive, where the user is looking for something else.
    const board = this.query || this.view.filter === "archived" ? null : this.boardNode();
    if (board) this.projectsList.appendChild(board);
    const boardRows = this.projectsList.children.length;
    if (this.view.group === "list") {
      this.renderOneList();
      return;
    }
    const workspaces = this.workspaces().filter((project) => this.groupMatches(project.path, project.name));
    if (this.view.group === "tree") {
      // Workspaces under the folder that holds them, one level deep.
      const byParent = new Map<string, ProjectInfo[]>();
      for (const project of workspaces) {
        const parent = parentOf(project.path);
        byParent.set(parent, [...(byParent.get(parent) ?? []), project]);
      }
      for (const [parent, members] of byParent) {
        const branch = document.createElement("div");
        branch.className = "ws-branch";
        const label = document.createElement("div");
        label.className = "ws-branch-label";
        label.title = parent;
        label.append(icon("folder", 13), Object.assign(document.createElement("span"), { textContent: parent }));
        branch.appendChild(label);
        for (const project of members) branch.appendChild(this.group(project));
        this.projectsList.appendChild(branch);
      }
    } else {
      for (const project of workspaces) this.projectsList.appendChild(this.group(project));
    }
    if (this.groupMatches(NO_PROJECT, "ungrouped")) this.projectsList.appendChild(this.ungroupedGroup());
    if (this.projectsList.children.length === boardRows) {
      this.projectsList.appendChild(this.emptyNote(this.query ? "Nothing matches" : "No workspaces yet"));
    }
  }

  // ── status board ──────────────────────────────────────────────────────────

  /**
   * What the chats are doing, at a glance: one short list, the ones waiting on
   * the user first, then the ones working, then the ones that finished out of
   * sight, each with a tag saying which. Nothing at all when every chat is
   * idle, so a quiet sidebar stays quiet.
   */
  private boardNode(): HTMLElement | null {
    if (!this.board.length) {
      this.boardDrawn.clear();
      return null;
    }
    const wrap = document.createElement("div");
    wrap.className = "ws-board";
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "What your chats are doing");
    const head = document.createElement("div");
    head.className = "ws-board-head";
    head.append(
      Object.assign(document.createElement("span"), { textContent: "Activity" }),
      Object.assign(document.createElement("span"), { className: "ws-board-count", textContent: String(this.board.length) })
    );
    wrap.appendChild(head);
    const drawn = new Map<string, BoardItem["state"]>();
    const items = [...this.board].sort((a, b) => BOARD_ORDER.indexOf(a.state) - BOARD_ORDER.indexOf(b.state));
    for (const item of items) {
      wrap.appendChild(this.boardRow(item, this.boardDrawn.get(item.id) !== item.state));
      drawn.set(item.id, item.state);
    }
    this.boardDrawn = drawn;
    this.armBoardTick();
    return wrap;
  }

  /** Keep the working tags' times current; stops once none is left. */
  private armBoardTick() {
    if (this.boardTick || !this.board.some((item) => item.state === "working" && item.since)) return;
    this.boardTick = window.setInterval(() => {
      const times = this.projectsList.querySelectorAll<HTMLElement>(".ws-board-time[data-since]");
      if (!times.length) {
        window.clearInterval(this.boardTick);
        this.boardTick = 0;
        return;
      }
      for (const time of times) time.textContent = elapsedLabel(Date.now() - Number(time.dataset["since"]));
    }, 1000);
  }

  /** One board row: the chat's name, where it is, and a tag saying its state. */
  private boardRow(item: BoardItem, fresh: boolean): HTMLElement {
    // Bridge chats share one list: no workspace to name or switch to.
    const key = this.side === "bridge" ? this.currentKey() : item.scope ?? NO_PROJECT;
    const elsewhere = key !== this.currentKey() ? this.workspaceName(key) : "";
    const why = {
      answer: "Waiting for your answer",
      approve: "Waiting for your OK",
      working: "Working",
      done: "Finished"
    }[item.state];
    const note = [why, elsewhere].filter(Boolean).join(" · ");

    const row = document.createElement("div");
    row.className = `thread-row ws-board-row state-${item.state}${item.id === this.activeId ? " active" : ""}${
      fresh ? " fresh" : ""
    }`;
    row.dataset["id"] = item.id;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thread-btn ws-board-btn";
    const title = Object.assign(document.createElement("span"), { className: "thread-title", textContent: item.title });
    if (elsewhere) title.appendChild(Object.assign(document.createElement("span"), { className: "ws-board-where", textContent: ` · ${elsewhere}` }));
    const tag = document.createElement("span");
    tag.className = `ws-board-tag tag-${item.state}`;
    if (item.state === "working") {
      tag.appendChild(Object.assign(document.createElement("span"), { className: "ws-board-ring" }));
      const time = Object.assign(document.createElement("span"), { className: "ws-board-time" });
      if (item.since) {
        time.dataset["since"] = String(item.since);
        time.textContent = elapsedLabel(Date.now() - item.since);
      } else time.textContent = "Working";
      tag.appendChild(time);
    } else {
      tag.textContent = item.state === "done" ? "Done" : item.state === "approve" ? "Approve" : "Needs you";
    }
    button.append(title, tag);
    button.title = `${item.title}\n${note}`;
    button.addEventListener("click", () => {
      if (key === this.currentKey()) this.callbacks.onSelectThread(item.id);
      else this.callbacks.onOpenProjectThread(this.pathOf(key), item.id);
    });
    row.appendChild(button);
    // A chat on the board is a session like any other: drag it onto the chat to
    // split it, or open it beside the chat from its tool or its menu.
    const path = this.pathOf(key);
    button.draggable = true;
    button.addEventListener("dragstart", (event) => this.startSessionDrag(event, item.id, path));
    const onScreen = item.id === this.activeId && key === this.currentKey();
    const split = () => this.callbacks.onThreadAction(path, item.id, "split");
    if (!onScreen) {
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        showRichMenu(event.clientX, event.clientY, [{ label: "Open in split view", icon: "panel", run: split }], "Session");
      });
    }
    const actions = document.createElement("div");
    actions.className = "ws-row-actions";
    if (!onScreen) actions.appendChild(this.rowTool("Open in split view", "panel", split));
    if (item.state === "done") {
      actions.appendChild(this.rowTool("Clear", "x", () => this.callbacks.onBoardDismiss?.(item.id)));
    }
    if (actions.childElementCount > 0) {
      row.classList.add("has-actions");
      row.appendChild(actions);
    }
    return row;
  }

  /** "In one list": every chat from every workspace, newest first. */
  private renderOneList() {
    const all: Array<{ key: string; chat: ThreadMeta }> = [];
    const keys = [...this.workspaces().map((project) => project.path), NO_PROJECT];
    for (const key of keys) for (const chat of this.chatsFor(key) ?? []) all.push({ key, chat });
    const shaped = this.shape(all.map((entry) => entry.chat), false, this.view.order === "updated");
    const keyOf = new Map(all.map((entry) => [entry.chat.id, entry.key]));
    const listKey = "__list__";
    const limit = this.query || this.showAll.has(listKey) ? shaped.length : LIST_SHOWN;
    const body = document.createElement("div");
    body.className = "project-chats ws-one-list";
    for (const chat of shaped.slice(0, limit)) {
      const key = keyOf.get(chat.id) ?? NO_PROJECT;
      body.appendChild(this.threadRow(chat, key, this.workspaceName(key)));
    }
    const more = this.moreRow(listKey, shaped.length - Math.min(limit, shaped.length));
    if (more) body.appendChild(more);
    if (!shaped.length) body.appendChild(this.emptyNote(this.emptyText()));
    this.projectsList.appendChild(body);
  }

  /**
   * The Chat side's list: its chats, pinned first then newest, under the same
   * Today / Yesterday labels and on the same rows as a workspace's, with no
   * archive (no Options to show it again) and no split.
   */
  private renderChatList() {
    const key = this.currentKey();
    // A search finds archived chats too: an old answer is what it is for.
    const shaped = this.threads
      .filter((chat) =>
        this.query ? this.matches(chat) || this.textHits.has(chat.id) : !chat.archived || chat.id === this.activeId
      )
      .map((chat, index) => ({ chat, index }))
      .sort((a, b) => Number(!!b.chat.pinned) - Number(!!a.chat.pinned) || a.index - b.index)
      .map((entry) => entry.chat);
    // Bridge leads with the same status board as Code, outside a search.
    const board = this.side === "bridge" && !this.query ? this.boardNode() : null;
    if (board) this.projectsList.appendChild(board);
    const body = document.createElement("div");
    body.className = "project-chats ws-one-list";
    // A chat dropped on the list outside every folder leaves its group.
    if (this.side === "chat") this.chatDropZone(body, null);
    // Groups lead as folders (the Chat side's only); a search looks through every chat as one list.
    const sorted = this.query ? { groups: [], loose: shaped } : byGroup(shaped, this.side === "chat" ? this.chatGroups : []);
    for (const group of sorted.groups) body.appendChild(this.chatFolder(group, key));
    // Bridge chats file themselves under the project folder they work in.
    const projects = this.side === "bridge" && !this.query ? byFolder(sorted.loose) : { folders: [], loose: sorted.loose };
    // The folders sit under a "Projects" heading whose "+" starts a chat in a new folder.
    if (this.side === "bridge" && !this.query) {
      const head = document.createElement("div");
      head.className = "ws-section ws-section-head";
      head.append(Object.assign(document.createElement("span"), { textContent: "Projects" }));
      const add = this.rowTool("New chat in a folder...", "folderPlus", () => {
        this.closeSearch();
        this.callbacks.onNewBridgeChatIn(null);
      });
      add.classList.add("ws-section-add");
      head.appendChild(add);
      body.appendChild(head);
    }
    for (const folder of projects.folders) body.appendChild(this.bridgeFolder(folder.path, folder.chats, key));
    const loose = projects.loose;
    const foldKey = "__chat__";
    const limit = this.query || this.showAll.has(foldKey) ? loose.length : LIST_SHOWN;
    const rows = loose.slice(0, limit);
    const labels = this.query ? rows.map(() => null) : sectionLabels(rows, Date.now());
    rows.forEach((chat, index) => {
      const label = labels[index];
      if (label) body.appendChild(Object.assign(document.createElement("div"), { className: "ws-section", textContent: label }));
      body.appendChild(this.threadRow(chat, key));
    });
    const more = this.moreRow(foldKey, loose.length - rows.length);
    if (more) body.appendChild(more);
    // Archived chats wait in a folder at the bottom, closed until opened.
    const archived = this.query ? [] : this.threads.filter((chat) => chat.archived && chat.id !== this.activeId);
    if (archived.length) {
      const archive = this.chatFolder({ id: "__archived__", name: "Archived", chats: archived }, key, true);
      // On Bridge the archive stands apart from the project folders.
      if (this.side === "bridge") archive.classList.add("ws-archive-apart");
      body.appendChild(archive);
    }
    if (!shaped.length && !sorted.groups.length && !projects.folders.length && !archived.length) {
      body.appendChild(this.emptyNote(this.query ? (this.searching ? "Searching..." : "No chats match") : "No chats yet"));
    }
    this.projectsList.appendChild(body);
  }

  /** One Bridge project folder: its name, the chats working in it, and "+" for a new one there. Open until closed. */
  private bridgeFolder(path: string, chats: ThreadMeta[], key: string): HTMLElement {
    const foldKey = `bridge:${folderKey(path)}`;
    const name = this.callbacks.folderLabel?.(path) ?? folderName(path);
    // Open until the user folds it; a fold is always obeyed, even over the open chat.
    const open = this.expanded.get(foldKey) ?? true;
    const wrap = document.createElement("div");
    wrap.className = "project-group chat-folder bridge-folder";
    const row = document.createElement("div");
    row.className = `thread-row project-row project-head chat-folder-head${open ? " expanded" : ""}`;
    const button = document.createElement("button");
    button.className = "recent-btn project-toggle";
    button.title = path;
    button.setAttribute("aria-expanded", String(open));
    button.appendChild(icon(open ? "folderOpen" : "folder", 15));
    const label = document.createElement("span");
    label.className = "recent-label";
    label.textContent = name;
    const count = document.createElement("span");
    count.className = "chat-folder-count";
    count.textContent = String(chats.length);
    button.append(label, count);
    button.addEventListener("click", () => {
      this.expanded.set(foldKey, !open);
      saveBridgeFolds(this.expanded);
      this.render();
    });
    row.appendChild(button);
    if (!open && chats.some((chat) => this.runningIds.has(chat.id))) {
      row.appendChild(this.dot("thread-running", "A chat is still working in here"));
    }
    const actions = document.createElement("div");
    actions.className = "ws-row-actions";
    actions.appendChild(
      this.rowTool(`New chat in ${name}`, "plusCircle", () => {
        this.closeSearch();
        this.expanded.set(foldKey, true);
        saveBridgeFolds(this.expanded);
        this.callbacks.onNewBridgeChatIn(path);
      })
    );
    row.appendChild(actions);
    wrap.appendChild(row);
    if (open) {
      const body = document.createElement("div");
      body.className = "project-chats chat-folder-chats";
      const { rows, hidden } = this.visibleChats(foldKey, chats);
      for (const chat of rows) body.appendChild(this.threadRow(chat, key));
      const more = this.moreRow(foldKey, hidden);
      if (more) body.appendChild(more);
      wrap.appendChild(body);
    }
    return wrap;
  }

  /** One Chat-side group: a folder row that opens in place over its chats. */
  private chatFolder(group: ChatGroup & { chats: ThreadMeta[] }, key: string, archive = false): HTMLElement {
    const foldKey = `group:${group.id}`;
    // A group holding the open chat starts open, so the chat is never hidden.
    const open = this.expanded.get(foldKey) ?? group.chats.some((chat) => chat.id === this.activeId);
    const wrap = document.createElement("div");
    wrap.className = `project-group chat-folder${archive ? " chat-archive" : ""}`;
    const row = document.createElement("div");
    row.className = `thread-row project-row project-head chat-folder-head${open ? " expanded" : ""}`;
    const button = document.createElement("button");
    button.className = "recent-btn project-toggle";
    button.title = group.name;
    button.setAttribute("aria-expanded", String(open));
    button.appendChild(icon(archive ? "archive" : open ? "folderOpen" : "folder", 15));
    const name = document.createElement("span");
    name.className = "recent-label";
    name.textContent = group.name;
    const count = document.createElement("span");
    count.className = "chat-folder-count";
    count.textContent = group.chats.length ? String(group.chats.length) : "";
    button.append(name, count);
    button.addEventListener("click", () => {
      this.expanded.set(foldKey, !open);
      this.render();
    });
    row.appendChild(button);
    if (group.instructions) row.appendChild(this.mark("sliders", "This group has instructions", "chat-folder-mark"));
    if (!open && group.chats.some((chat) => this.runningIds.has(chat.id))) {
      row.appendChild(this.dot("thread-running", "A chat is still working in here"));
    }
    if (archive) {
      const actions = document.createElement("div");
      actions.className = "ws-row-actions";
      const ids = group.chats.map((chat) => chat.id);
      actions.appendChild(this.rowTool("Delete all archived", "trash", () => this.callbacks.onDeleteArchivedChats(ids)));
      row.appendChild(actions);
    } else {
      const actions = document.createElement("div");
      actions.className = "ws-row-actions";
      const more = this.rowTool("More", "more", () => this.chatFolderMenu(group, row, more));
      const add = this.rowTool(`New chat in ${group.name}`, "plusCircle", () => {
        this.closeSearch();
        this.callbacks.onChatGroup({ kind: "newChat", group: group.id });
      });
      actions.append(more, add);
      row.appendChild(actions);
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.chatFolderMenu(group, row, more, event.clientX, event.clientY);
      });
    }
    wrap.appendChild(row);
    if (open) {
      const body = document.createElement("div");
      body.className = "project-chats chat-folder-chats";
      for (const chat of group.chats) body.appendChild(this.threadRow(chat, key));
      if (!group.chats.length) body.appendChild(this.emptyNote("Drag a chat here, or use its menu"));
      wrap.appendChild(body);
    }
    if (!archive) this.chatDropZone(wrap, group.id);
    return wrap;
  }

  private chatFolderMenu(group: ChatGroup, row: HTMLElement, anchor: HTMLElement, x?: number, y?: number) {
    const plain = { id: group.id, name: group.name, instructions: group.instructions };
    const entries: RichMenuEntry[] = [
      { label: "New chat in this group", icon: "plus", run: () => this.callbacks.onChatGroup({ kind: "newChat", group: group.id }) },
      {
        label: group.instructions ? "Edit instructions..." : "Add instructions...",
        icon: "sliders",
        run: () => this.callbacks.onChatGroup({ kind: "instructions", group: plain })
      },
      { label: "Files...", icon: "paperclip", run: () => this.callbacks.onChatGroup({ kind: "files", group: plain }) },
      { label: "Rename group", icon: "edit", run: () => this.callbacks.onChatGroup({ kind: "rename", group: plain }) },
      { divider: true },
      { label: "Delete group", icon: "trash", danger: true, run: () => this.callbacks.onChatGroup({ kind: "delete", group: plain }) }
    ];
    row.classList.add("menu-open");
    if (x !== undefined && y !== undefined) showRichMenu(x, y, entries, "Group");
    else showRichMenuAt(anchor, entries, "Group");
    setTimeout(() => document.addEventListener("mousedown", () => row.classList.remove("menu-open"), { once: true, capture: true }));
  }

  /** A Chat-side chat's "Export chat..." submenu: Word, PDF (with images), or Markdown. */
  private exportChatMenu(thread: ThreadMeta, anchor: HTMLElement, x?: number, y?: number) {
    const pick = (action: ThreadAction) => () => this.callbacks.onThreadAction(null, thread.id, action);
    const entries: RichMenuEntry[] = [
      { label: "Word document (.docx)", icon: "file", run: pick("export-word") },
      { label: "PDF / Print (with images)", icon: "printer", run: pick("export-pdf") },
      { label: "Markdown (.md)", icon: "edit", run: pick("export") }
    ];
    if (x !== undefined && y !== undefined) showRichMenu(x, y, entries, "Export chat");
    else showRichMenuAt(anchor, entries, "Export chat");
  }

  /** A chat's "Move to group" menu: each group, a new one, or out of its group. */
  private moveToGroupMenu(thread: ThreadMeta, anchor: HTMLElement, x?: number, y?: number) {
    const move = (group: string | null) => () => this.callbacks.onChatGroup({ kind: "move", id: thread.id, group });
    const inGroup = this.chatGroups.some((group) => group.id === thread.group);
    const entries: RichMenuEntry[] = [
      ...this.chatGroups.map((group) => ({
        label: group.name,
        icon: "folder",
        checked: group.id === thread.group,
        run: group.id === thread.group ? () => {} : move(group.id)
      })),
      ...(this.chatGroups.length ? [{ divider: true as const }] : []),
      { label: "New group...", icon: "folderPlus", run: () => this.callbacks.onChatGroup({ kind: "new", moveId: thread.id }) },
      ...(inGroup ? [{ label: "Remove from group", icon: "x", run: move(null) }] : [])
    ];
    if (x !== undefined && y !== undefined) showRichMenu(x, y, entries, "Move to group");
    else showRichMenuAt(anchor, entries, "Move to group");
  }

  private workspaceName(key: string): string {
    if (key === NO_PROJECT) return "Ungrouped";
    return this.projects.find((project) => project.path === key)?.name ?? key.split(/[\\/]/).pop() ?? key;
  }

  private emptyText(): string {
    if (this.query) return "No chats match";
    if (this.view.filter === "archived") return "No archived chats";
    return "No chats yet";
  }

  private isExpanded(key: string): boolean {
    if (this.query) return true;
    return this.expanded.get(key) ?? key === this.currentKey();
  }

  /** While searching: whether a group stays in the list. */
  private groupMatches(key: string, name: string): boolean {
    if (!this.query) return true;
    if (key === this.currentKey()) return true;
    if (name.toLowerCase().includes(this.query)) return true;
    return (this.chatsFor(key) ?? []).some((chat) => this.matches(chat));
  }

  private toggle(key: string) {
    const next = !this.isExpanded(key);
    this.expanded.set(key, next);
    if (next && key !== this.currentKey()) void this.loadChats(key);
    this.render();
  }

  /** The head row of a workspace: folder, name, marks, then ⋯ and ⊕ on hover. */
  private groupHead(
    key: string,
    label: string,
    options: { title: string; missing?: boolean; pinned?: boolean; canAdd: boolean; safety?: string }
  ): { row: HTMLElement; nameEl: HTMLElement; actions: HTMLElement } {
    const expanded = this.isExpanded(key);
    const isCurrent = key === this.currentKey();
    const row = document.createElement("div");
    row.className = `thread-row project-row project-head${isCurrent ? " current" : ""}${options.missing ? " missing" : ""}${
      expanded ? " expanded" : ""
    }`;
    const button = document.createElement("button");
    button.className = "recent-btn project-toggle";
    button.title = options.title;
    button.setAttribute("aria-expanded", String(expanded));
    button.appendChild(icon(expanded ? "folderOpen" : "folder", 15));
    const nameEl = document.createElement("span");
    nameEl.className = "recent-label";
    nameEl.textContent = label;
    button.appendChild(nameEl);
    if (options.missing) {
      const tag = document.createElement("span");
      tag.className = "project-missing-tag";
      tag.textContent = "Missing";
      button.appendChild(tag);
    }
    row.appendChild(button);
    if (!expanded && this.runningScopes.has(key)) row.appendChild(this.dot("thread-running", "A chat is still working in here"));
    if (options.pinned) row.appendChild(this.mark("pin", "Pinned", "project-pin"));
    if (options.safety) row.appendChild(this.mark("shield", options.safety, "project-safety"));
    const actions = document.createElement("div");
    actions.className = "ws-row-actions";
    if (options.canAdd) {
      const add = this.rowTool(key === NO_PROJECT ? "New chat" : `New chat in ${label}`, "plusCircle", () => {
        this.closeSearch();
        this.callbacks.onNewChatIn(this.pathOf(key));
      });
      add.classList.add("project-add");
      actions.appendChild(add);
    }
    row.appendChild(actions);
    return { row, nameEl, actions };
  }

  private group(project: ProjectInfo): HTMLElement {
    const key = project.path;
    const wrap = document.createElement("div");
    wrap.className = "project-group";
    const { row, nameEl, actions } = this.groupHead(key, project.name, {
      title: project.exists
        ? project.path
        : `${project.path}\nThis folder was moved or deleted. Click to find it or take it off the list.`,
      missing: !project.exists,
      pinned: project.pinned,
      canAdd: project.exists,
      safety: this.safetyText(project)
    });
    const more = this.rowTool("More", "more", () => this.projectMenu(project, row, nameEl, more));
    actions.prepend(more);
    row.querySelector(".project-toggle")!.addEventListener("click", () => {
      if (!project.exists) this.projectMenu(project, row, nameEl, more);
      else this.toggle(key);
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.projectMenu(project, row, nameEl, more, event.clientX, event.clientY);
    });
    row.addEventListener("dblclick", () => this.beginProjectRename(row, project, nameEl));
    wrap.appendChild(row);
    if (project.exists && this.isExpanded(key)) wrap.appendChild(this.groupBody(key, project.name));
    return wrap;
  }

  /** Chats that belong to no workspace: always the last group. */
  private ungroupedGroup(): HTMLElement {
    const key = NO_PROJECT;
    const wrap = document.createElement("div");
    wrap.className = "project-group no-project";
    const { row } = this.groupHead(key, "Ungrouped", {
      title: "Chats that do not belong to any workspace",
      canAdd: true
    });
    row.querySelector(".project-toggle")!.addEventListener("click", () => this.toggle(key));
    wrap.appendChild(row);
    if (this.isExpanded(key)) wrap.appendChild(this.groupBody(key, "ungrouped"));
    return wrap;
  }

  private groupBody(key: string, name: string): HTMLElement {
    const body = document.createElement("div");
    body.className = "project-chats";
    const chats = this.chatsFor(key);
    if (!chats) {
      if (!this.otherChats.has(key)) void this.loadChats(key);
      body.appendChild(this.emptyNote("Loading..."));
      return body;
    }
    const nameMatched = !!this.query && name.toLowerCase().includes(this.query);
    const shaped = this.shape(chats, nameMatched);
    if (!shaped.length) {
      body.appendChild(this.emptyNote(this.emptyText()));
      return body;
    }
    const { rows, hidden } = this.visibleChats(key, shaped);
    // Light Pinned / Today / Yesterday / This week / Older labels; none while
    // searching, where the order is by match rather than by time.
    const labels = this.query ? rows.map(() => null) : sectionLabels(rows, Date.now());
    rows.forEach((chat, index) => {
      const label = labels[index];
      if (label) {
        const head = document.createElement("div");
        head.className = "ws-section";
        head.textContent = label;
        body.appendChild(head);
      }
      body.appendChild(this.threadRow(chat, key));
    });
    const more = this.moreRow(key, hidden);
    if (more) body.appendChild(more);
    return body;
  }

  /** The newest few chats, plus the open one if it is older; the rest fold. */
  private visibleChats(key: string, chats: ThreadMeta[]): { rows: ThreadMeta[]; hidden: number } {
    if (this.query || this.showAll.has(key) || chats.length <= CHATS_SHOWN) return { rows: chats, hidden: 0 };
    const rows = chats.slice(0, CHATS_SHOWN);
    const active = chats.find((chat) => chat.id === this.activeId);
    if (active && !rows.includes(active)) rows.push(active);
    return { rows, hidden: chats.length - rows.length };
  }

  private moreRow(key: string, hidden: number): HTMLElement | null {
    const unfolded = this.showAll.has(key);
    if (this.query || (!hidden && !unfolded)) return null;
    const button = document.createElement("button");
    button.className = "threads-more";
    button.textContent = unfolded ? "Show less" : `Show ${hidden} more`;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (unfolded) this.showAll.delete(key);
      else this.showAll.add(key);
      this.render();
    });
    return button;
  }

  /** A session row picked up to drop on the chat: it says which session, and from which workspace. */
  private startSessionDrag(event: DragEvent, id: string, path: string | null) {
    event.dataTransfer?.setData(SESSION_DRAG, JSON.stringify({ id, path }));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
    this.holdRedrawsWhileDragging();
  }

  /** A Chat-side chat picked up to drop on a group's folder, or on the list to leave its group. */
  private startChatDrag(event: DragEvent, thread: ThreadMeta) {
    const chat = { id: thread.id, group: thread.group ?? null };
    event.dataTransfer?.setData(CHAT_DRAG, JSON.stringify(chat));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    this.draggedChat = chat;
    this.holdRedrawsWhileDragging();
  }

  /**
   * Where a dragged chat may land: a group's folder, or the whole list for
   * "out of its group" (`group` null). A zone takes the drag from any zone it
   * sits in, and refuses a chat already in its group.
   */
  private chatDropZone(zone: HTMLElement, group: string | null) {
    zone.addEventListener("dragover", (event) => {
      const chat = this.draggedChat;
      if (!chat) return;
      event.stopPropagation();
      if (chat.group === group) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      zone.classList.add("drop-target");
    });
    zone.addEventListener("dragleave", (event) => {
      if (!zone.contains(event.relatedTarget as Node | null)) zone.classList.remove("drop-target");
    });
    zone.addEventListener("drop", (event) => {
      zone.classList.remove("drop-target");
      let chat: { id: string; group: string | null } | null = null;
      try {
        chat = JSON.parse(event.dataTransfer?.getData(CHAT_DRAG) ?? "");
      } catch {
        return;
      }
      if (!chat || chat.group === group) return;
      event.preventDefault();
      event.stopPropagation();
      this.callbacks.onChatGroup({ kind: "move", id: chat.id, group });
    });
  }

  /** The list is not redrawn under a drag: that would drop the row being dragged. */
  private holdRedrawsWhileDragging() {
    this.dragging = true;
    const finish = () => {
      document.removeEventListener("dragend", finish);
      document.removeEventListener("drop", finish, true);
      this.dragging = false;
      this.draggedChat = null;
      for (const zone of this.projectsList.querySelectorAll(".drop-target")) zone.classList.remove("drop-target");
      if (!this.redrawAfterDrag) return;
      this.redrawAfterDrag = false;
      this.render();
    };
    document.addEventListener("dragend", finish);
    document.addEventListener("drop", finish, true);
  }

  /** One chat: its title and time, then ⋯, Archive and Pin on hover. */
  private threadRow(thread: ThreadMeta, key: string, workspace?: string): HTMLElement {
    const running = this.runningIds.has(thread.id);
    const asking = this.askingIds.has(thread.id);
    const row = document.createElement("div");
    row.className = `thread-row ws-session${thread.id === this.activeId ? " active" : ""}${running ? " running" : ""}${
      asking ? " asking" : ""
    }${thread.pinned ? " pinned" : ""}${thread.archived ? " archived" : ""}`;
    row.dataset["id"] = thread.id;
    row.dataset["updated"] = String(thread.updatedMs);

    // A row: the chat's line sticker (the tool-call set), its title, and when
    // it was last used and what it is doing ("2:45 PM · working").
    const button = document.createElement("button");
    button.className = "thread-btn";
    button.title = workspace ? `${thread.title}\n${workspace}` : thread.title;
    const words = document.createElement("span");
    words.className = "ws-chat-words";
    const title = document.createElement("span");
    title.className = "thread-title";
    title.textContent = thread.title;
    const meta = document.createElement("span");
    meta.className = "ws-chat-meta";
    const status = asking ? "needs you" : running ? "working" : "";
    meta.textContent = [stampLabel(thread.updatedMs), status].filter(Boolean).join(" · ");
    if (status) meta.dataset["status"] = asking ? "asking" : "running";
    words.append(title);
    // Found inside its messages, not by its name: show the words around the match.
    const snippet = this.query && !this.matches(thread) ? this.textHits.get(thread.id) : undefined;
    if (snippet) words.appendChild(snippetLine(snippet, this.query));
    words.appendChild(meta);
    if (workspace) {
      const where = document.createElement("span");
      where.className = "ws-session-where";
      where.textContent = workspace;
      words.appendChild(where);
    }
    const mark = sticker(chatSticker(thread.title));
    mark.classList.add("ws-chat-sticker");
    button.append(mark, words);
    button.addEventListener("click", () => {
      if (key === this.currentKey()) this.callbacks.onSelectThread(thread.id);
      else this.callbacks.onOpenProjectThread(this.pathOf(key), thread.id);
    });
    // Any workspace's session can be dragged onto the chat to split it; it
    // keeps working in its own project there. Bridge chats split with each other.
    const chatSide = this.side === "chat";
    if (this.side === "code" || this.side === "bridge") {
      button.draggable = true;
      button.addEventListener("dragstart", (event) => this.startSessionDrag(event, thread.id, this.pathOf(key)));
    } else if (chatSide && !thread.archived) {
      // On the Chat side a chat is dragged onto a group's folder instead.
      button.draggable = true;
      button.addEventListener("dragstart", (event) => this.startChatDrag(event, thread));
    }
    row.appendChild(button);

    if (asking) row.appendChild(this.dot("thread-asking", "This chat is waiting for you"));
    else if (running) row.appendChild(this.dot("thread-running", "A run is in progress in this chat"));

    const path = this.pathOf(key);
    const actions = document.createElement("div");
    actions.className = "ws-row-actions";
    const more = this.rowTool("More", "more", () => this.sessionMenu(thread, key, row, button, more));
    const archive = this.rowTool(thread.archived ? "Unarchive" : "Archive", "archive", () =>
      this.callbacks.onThreadAction(path, thread.id, thread.archived ? "unarchive" : "archive")
    );
    const pin = this.rowTool(thread.pinned ? "Unpin" : "Pin", "pin", () =>
      this.callbacks.onThreadAction(path, thread.id, thread.pinned ? "unpin" : "pin")
    );
    pin.classList.add("ws-pin");
    if (thread.pinned) pin.classList.add("on");
    actions.append(more, archive, pin);
    row.appendChild(actions);
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.sessionMenu(thread, key, row, button, more, event.clientX, event.clientY);
    });
    return row;
  }

  private sessionMenu(
    thread: ThreadMeta,
    key: string,
    row: HTMLElement,
    button: HTMLButtonElement,
    anchor: HTMLElement,
    x?: number,
    y?: number
  ) {
    const path = this.pathOf(key);
    const act = (action: ThreadAction) => () => this.callbacks.onThreadAction(path, thread.id, action);
    // The Chat side has no split view.
    const code = this.side === "code";
    // A Bridge chat is the agent's own session: no fork, groups or move to Code.
    const chatSide = this.side === "chat";
    const bridge = this.side === "bridge";
    const entries: RichMenuEntry[] = [
      { label: thread.pinned ? "Unpin session" : "Pin session", icon: "pin", run: act(thread.pinned ? "unpin" : "pin") },
      { label: "Rename", icon: "edit", kbd: "Ctrl + Alt + G", run: () => this.beginRename(row, thread, button, key) },
      ...(bridge ? [] : [{ label: "Fork session", icon: "fork", kbd: "Ctrl + Alt + F", run: act("fork") }]),
      ...(chatSide ? [{ label: "Move to group", icon: "folder", run: () => this.moveToGroupMenu(thread, anchor, x, y) }] : []),
      ...(chatSide ? [{ label: "Move to Code", icon: "code", run: act("to-code") }] : []),
      ...((code || bridge) && (key !== this.currentKey() || thread.id !== this.activeId)
        ? [{ label: "Open in split view", icon: "panel", run: act("split") }]
        : []),
      {
        label: thread.archived ? "Unarchive session" : "Archive session",
        icon: "archive",
        kbd: "Ctrl + Shift + A",
        run: act(thread.archived ? "unarchive" : "archive")
      },
      code || bridge
        ? { label: "Export chat...", icon: "file", run: act("export") }
        : { label: "Export chat...", icon: "file", run: () => this.exportChatMenu(thread, anchor, x, y) },
      { divider: true },
      {
        label: "Delete session",
        icon: "trash",
        danger: true,
        run: () => {
          // Remembered so the card can crumple once the chat is really gone (render).
          this.pendingDelete = { id: thread.id, at: Date.now() };
          act("delete")();
        }
      }
    ];
    row.classList.add("menu-open");
    const done = () => row.classList.remove("menu-open");
    if (x !== undefined && y !== undefined) showRichMenu(x, y, entries, "Session");
    else showRichMenuAt(anchor, entries, "Session");
    // The row keeps its hover tools while its menu is open.
    setTimeout(() => document.addEventListener("mousedown", done, { once: true, capture: true }));
  }

  private beginRename(row: HTMLElement, thread: ThreadMeta, button: HTMLButtonElement, key: string) {
    if (row.querySelector(".thread-rename")) return;
    const hidden = Array.from(row.children).filter((child) => child !== button) as HTMLElement[];
    const input = document.createElement("input");
    input.className = "thread-rename text-input";
    input.value = thread.title;
    // The editor must not live inside the row button: Space would activate it.
    button.replaceWith(input);
    for (const child of hidden) child.style.display = "none";
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      if (input.isConnected) input.replaceWith(button);
      for (const child of hidden) child.style.display = "";
      if (save && next && next !== thread.title) {
        this.callbacks.onRenameThreadIn(this.pathOf(key), thread.id, next);
      }
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        commit(false);
      }
    });
    input.addEventListener("blur", () => commit(true));
  }

  /** Close every group but the open workspace's. */
  private collapseOthers() {
    for (const project of this.projects) {
      if (project.path !== this.currentProject) this.expanded.set(project.path, false);
    }
    if (this.currentProject) this.expanded.set(NO_PROJECT, false);
    this.showAll.clear();
    this.render();
  }

  // ── small parts ───────────────────────────────────────────────────────────

  /** A row's hover button (⋯, ⊕, archive, pin) with a styled tooltip. */
  private rowTool(label: string, iconName: string, handler: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thread-icon-btn ws-row-tool";
    button.setAttribute("aria-label", label);
    button.dataset["tip"] = label;
    button.appendChild(icon(iconName, 15));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      handler();
    });
    return button;
  }

  private dot(className: string, title: string): HTMLElement {
    const dot = document.createElement("span");
    dot.className = className;
    dot.title = title;
    return dot;
  }

  private mark(iconName: string, title: string, className: string): HTMLElement {
    const mark = document.createElement("span");
    mark.className = className;
    mark.title = title;
    mark.appendChild(icon(iconName, 12));
    return mark;
  }

  private emptyNote(text: string): HTMLElement {
    const note = document.createElement("div");
    note.className = "threads-empty";
    note.textContent = text;
    return note;
  }

  /** The shield's tooltip, or undefined when neither safety setting is on. */
  private safetyText(project: ProjectInfo): string | undefined {
    const prefs = project.prefs;
    if (!prefs) return undefined;
    const parts: string[] = [];
    if (prefs.verify) parts.push(`Verify before done: on${prefs.testCommand ? ` (${prefs.testCommand})` : ""}`);
    if (prefs.protected.length > 0) {
      const count = prefs.protected.length;
      parts.push(`${count} protected folder${count === 1 ? "" : "s"}`);
    }
    return parts.length > 0 ? parts.join("\n") : undefined;
  }

  private projectMenu(
    project: ProjectInfo,
    row: HTMLElement,
    nameEl: HTMLElement,
    anchor: HTMLElement,
    x?: number,
    y?: number
  ) {
    const isOpen = project.path === this.currentProject;
    const act = (action: ProjectAction) => () => this.callbacks.onProjectAction(action, project);
    let entries: RichMenuEntry[];
    if (!project.exists) {
      entries = [
        { label: "Locate folder...", icon: "search", run: act("locate") },
        { divider: true },
        { label: "Delete workspace", icon: "trash", danger: true, run: act("delete") }
      ];
    } else {
      entries = [
        { label: "Rename", icon: "edit", run: () => this.beginProjectRename(row, project, nameEl) },
        ...(isOpen ? [] : [{ label: "Open", icon: "folder", run: act("open") }]),
        { label: "New chat here", icon: "plusCircle", run: () => this.callbacks.onNewChatIn(project.path) },
        project.pinned
          ? { label: "Unpin", icon: "pin", run: act("unpin") }
          : { label: "Pin to top", icon: "pin", run: act("pin") },
        { divider: true },
        { label: "Verify before done", icon: "check", checked: !!project.prefs?.verify, run: act("verify") },
        { label: "Test command...", icon: "terminal", run: act("test-command") },
        {
          label: project.prefs?.protected.length ? `Protected folders (${project.prefs.protected.length})...` : "Protected folders...",
          icon: "shield",
          run: act("protect")
        },
        { label: "Workspace memory...", icon: "edit", run: act("project-memory") },
        { divider: true },
        { label: "Show in File Explorer", icon: "eye", run: act("reveal") },
        { label: "Copy path", icon: "copy", run: act("copy") },
        { label: "Rename folder on disk...", icon: "file", run: act("rename-folder") },
        ...(isOpen ? [{ label: "Close workspace", icon: "x", run: act("close") }] : []),
        { divider: true },
        { label: "Delete workspace", icon: "trash", danger: true, run: act("delete") }
      ];
    }
    if (x !== undefined && y !== undefined) showRichMenu(x, y, entries, "Workspace");
    else showRichMenuAt(anchor, entries, "Workspace");
  }

  /** Edit a workspace's shown name in place. The folder on disk keeps its name. */
  private beginProjectRename(row: HTMLElement, project: ProjectInfo, nameEl: HTMLElement) {
    if (row.querySelector(".project-rename")) return;
    const input = document.createElement("input");
    input.className = "project-rename thread-rename text-input";
    input.value = project.name;
    input.placeholder = project.folder;
    input.maxLength = 80;
    input.title = `The folder stays "${project.folder}" - this only changes the name shown here. Leave it empty to use the folder's name.`;
    const hidden = Array.from(row.children).filter((child) => child !== input) as (HTMLElement | SVGElement)[];
    for (const child of hidden) child.style.display = "none";
    row.appendChild(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      input.remove();
      for (const child of hidden) child.style.display = "";
      if (save && next !== project.name) {
        nameEl.textContent = next || project.folder;
        this.callbacks.onRenameProject(project.path, next);
      }
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        commit(false);
      }
    });
    input.addEventListener("blur", () => commit(true));
    input.addEventListener("click", (event) => event.stopPropagation());
  }

  toggleCollapsed(): boolean {
    return this.node.classList.toggle("collapsed");
  }
}
