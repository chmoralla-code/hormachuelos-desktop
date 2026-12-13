import { listen } from "@tauri-apps/api/event";
import "./design-popover.css";
import { api, type AgentEvent, type AttachmentInfo, type DesignSnapshot, type PaneDevice } from "../ipc";
import { Chat, type AnsweredPair, type QueuedMessage } from "./chat";
import { setVoiceOver, VOICE_CHANGE, voiceOverOn } from "./cu-captions";
import { icon } from "./icons";
import { modelLabel } from "./models";
import { showToast } from "./toast";
import { DevicePanel } from "./device-panel";
import { friendlyName, withSources } from "./design-source";
import type { InspectorTab, Workspace } from "./workspace";
import {
  buildSideChatHistory,
  canRunLauncherShortcut,
  defaultPanelVisibility,
  isPreviewPanelAllowedOpen,
  pickProjectPreviewTab,
  reducePanelVisibility,
  type PanelVisibilityState
} from "./workspace-helpers";

/** The kinds of pane the preview window can hold. */
/** A dev server a Bridge chat's agent started, as the launcher lists it. */
export interface LocalServerRow {
  url: string;
  port: number;
  /** The program holding the port ("node.exe"). */
  process: string;
  /** The chat that started it. */
  chat: string;
  /** Started by the chat on screen. */
  mine: boolean;
}

/** The launcher rows the Bridge side keeps (`setBridgeSide`). */
const BRIDGE_TABS = new Set(["Browser", "Preview project", "Files", "Changes", "Device"]);

export type PanelTab = "sidechat" | "browser" | "project" | "device";

const SIDE_WELCOME =
  "A side conversation that shares your project. It runs on the model picked in the composer and does not disturb the main chat.";

/** What the host needs in order to start a run for one side-chat tab. */
export interface SideRunRequest {
  sessionId: string;
  prompt: string;
  history: any[];
  attachments: AttachmentInfo[];
  /** An /ask tab: answer only, read-only, never carry on the main chat's task. */
  askOnly?: boolean;
}

/** A change request written in design mode, ready to go to the chat. */
export interface DesignRequest {
  prompt: string;
  attachments: AttachmentInfo[];
}

/**
 * Whether a page comes from the app's preview server at `origin`: the open
 * project, or a build battle side's copy at `battle-<id>-<side>.localhost`
 * on the same port (fileserver.rs).
 */
function servedHere(url: string, origin: string): boolean {
  if (url.startsWith(origin)) return true;
  try {
    const page = new URL(url);
    return /^battle-b\d+-[ab]\.localhost$/.test(page.hostname) && page.port === new URL(origin).port;
  } catch {
    return false;
  }
}

/** Turn whatever the user typed in the address bar into a real URL. */
function normalizeUrl(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(value)) return `http://${value}`;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(value)) return `http://${value}`;
  // A bare word like "google" is a host name, not a dead end: complete it the
  // way a browser omnibox does, so the pane loads something instead of a blank.
  const host = value.split(/[/?#]/, 1)[0];
  if (/^[a-z0-9-]+$/i.test(host)) return `https://${host}.com${value.slice(host.length)}`;
  return `https://${value}`;
}

/** Drag-resize bounds for the panel, and where the chosen width is remembered. */
const PANEL_MIN_WIDTH = 300;
const PANEL_WIDTH_KEY = "hormachuelos.panel.width";

/** The panel's left-edge grab handle, which the native view leaves uncovered. */
const PANE_GRIP = 8;

/**
 * The device view's own chrome, in pixels: the dark bezel drawn around the
 * page, the caption line under it, and the breathing room the frame keeps from
 * the stage's edges. The bezel is set from here instead of CSS so the frame
 * the user sees and the rectangle the native view is given can never drift.
 */
const DEVICE_BEZEL = 12;
const DEVICE_LABEL_H = 24;
const DEVICE_MARGIN = 12;

/** A size change this hot on the last one's heels is a live drag, not a layout flip. */
const PANE_RESIZE_GAP_MS = 150;
/** Quiet time after the final size change before the pages come back. */
const PANE_RESIZE_SETTLE_MS = 180;

interface TabBase {
  id: string;
  kind: PanelTab;
  el: HTMLElement;
  button: HTMLButtonElement;
  labelEl: HTMLElement;
  /** The chat this tab belongs to: it shows only while that chat is on
   *  screen. Null before any chat is open. */
  owner: string | null;
}

interface SideTab extends TabBase {
  kind: "sidechat";
  sessionId: string;
  chat: Chat;
  running: boolean;
  /** Whether the tab has taken its title from the first message yet. */
  named: boolean;
  /** Messages typed while the tab worked, waiting for their turn to run. */
  queue: QueuedMessage[];
  modelEl: HTMLElement;
  /** The main chat's messages an /ask tab starts from, sent ahead of its own. */
  context?: any[];
}

interface BrowserTab extends TabBase {
  kind: "browser";
  urlInput: HTMLInputElement;
  frame: HTMLIFrameElement;
  hint: HTMLElement;
  hintText: HTMLElement;
  hintOpen: HTMLButtonElement;
  backBtn: HTMLButtonElement;
  forwardBtn: HTMLButtonElement;
  history: string[];
  historyIndex: number;
  /** Project-relative file shown through `srcdoc`, or "" for a real URL. */
  pagePath: string;
  /** The motion-video scene this tab plays live (see `showScene`). */
  scene?: string;
  /** True while the page lives in the pane's native browser view. */
  native: boolean;
  /** The address the native view shows for this tab. */
  nativeUrl: string;
  parkedSrc?: string;
  /** Toolbar status chip, and the Pause/Resume control beside it. */
  status: HTMLElement;
  pauseBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  /** Mutes or unmutes the AI's voice while it drives the page. */
  voiceBtn: HTMLButtonElement;
  /** Device view: the toolbar toggle and the frame drawn around the page. */
  deviceBtn: HTMLButtonElement;
  deviceFrame: HTMLElement;
  deviceShell: HTMLElement;
  deviceScreen: HTMLElement;
  deviceLabel: HTMLElement;
  /** Computer-use decorations that float over the page. */
  stage: HTMLElement;
  glow: HTMLElement;
  cursor: HTMLElement;
  shield: HTMLElement;
  pauseBar: HTMLElement;
  /** Design mode: the toolbar toggle, the page picker and its decorations. */
  resizeObserver?: ResizeObserver;
  designBtn: HTMLButtonElement;
  design: boolean;
  designHover: DesignSnapshot | null;
  designBox: HTMLElement;
  designChip: HTMLElement;
  designTimer: number;
  /** Elements shift-selected into a batch on a project page (frame fallback). */
  designPicks: { el: Element; snap: DesignSnapshot }[];
  /** The extra highlight boxes those picks draw over the stage. */
  designMarks: HTMLElement[];
  /** Frame listeners for a project page, removed when design mode ends. */
  designCleanup: (() => void) | null;
}

/** The project's files, changes and console: the one Workspace view, moved
 *  into whichever Project tab is showing. */
interface ProjectTab extends TabBase {
  kind: "project";
}

/** A phone: an emulator or simulator, live (device-panel.ts). */
interface DeviceTab extends TabBase {
  kind: "device";
  view: DevicePanel;
}

type PanelRecord = SideTab | BrowserTab | ProjectTab | DeviceTab;

/** One way to fill the panel: a launcher row (with its key) and a "+" menu row. */
interface LaunchRow {
  label: string;
  iconName: string;
  key: string;
  tip: string;
  run: () => void;
}

/** One tab as the phone's live view lists it, to switch between them. */
export interface PhonePanelTab {
  id: string;
  kind: PanelTab;
  label: string;
  active: boolean;
}

/** Where the preview window sits, for the phone's live view of it. */
export interface PhonePanelView {
  /** The whole window, in the app's own viewport pixels. */
  rect: { x: number; y: number; width: number; height: number };
  /** The page's own screen, when the pane's browser view is the surface. */
  stage: { x: number; y: number; width: number; height: number } | null;
  tabs: PhonePanelTab[];
}

/**
 * What the phone's live preview hears from the window: one AI step (with the
 * words of what it aims at, never typed text), the spot the AI's pointer went
 * to as a share of the window, or "something about the window changed".
 */
export type PhoneSignal =
  | { type: "step"; session?: string; action: string; label: string | null }
  | { type: "pointer"; fx: number; fy: number; click: boolean }
  | { type: "state" };

/** The words a phone caption may show for one action: what a click or hover
 *  aims at, or the key pressed. Typed text is never one of them. */
function phoneLabel(action: string, args: any): string | null {
  const words = (value: unknown, most: number) =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, most) : null;
  if (action === "click" || action === "hover") return words(args?.name, 40) ?? words(args?.text, 40);
  if (action === "press") return words(args?.key, 20);
  return null;
}

interface BrowserRequest {
  id: string;
  action: string;
  args: any;
  /** The chat asking: it works in its own tab, never in another chat's. */
  session?: string;
}

/** A page's window, which also carries the DOM constructors we build events with. */
type PageWindow = Window & typeof globalThis;

/** How long the pane stays "busy" after the last computer-use action. */
const DRIVE_LINGER_MS = 1_500;

/** Where the request box opens: the pointer, in the app window's pixels. */
interface DesignAnchor {
  x: number;
  y: number;
}

/** How many picked elements get their own screenshot in a design request. */
const DESIGN_SHOT_LIMIT = 6;

/**
 * How long an automatic takeover holds the pane before the AI may act again.
 * Touching the page to look at it is not the same as a decision to stop the
 * run, so the hand-over expires on its own; the toolbar's Pause button is a
 * deliberate stop and stays until Resume.
 */
const PAUSE_HOLD_MS = 8_000;
const BLANK_PAGE = "about:blank";
/** The frame's sandbox for a page with an address of its own. */
const FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads";
/**
 * The sandbox for a page written in through srcdoc. Such a page shares the
 * app's origin, so allow-same-origin would let its scripts reach the app's own
 * IPC; without it the page runs in an origin of nobody's, and the pane can no
 * longer read its document (browser_screenshot still sees it).
 */
const SRCDOC_SANDBOX = "allow-scripts allow-forms allow-popups allow-modals allow-downloads";

/**
 * The right-hand preview window. It behaves like a small tabbed shell: the "+"
 * button in its tab strip adds more Side chat or Browser tabs, each tab keeps
 * its own state, and each one can be closed on its own. With no tab open it
 * shows the launcher ("Open a tab"); its X button closes the panel.
 */
/** The speaker button shows what a press does: mute while it speaks, unmute when muted. */
function paintVoice(button: HTMLButtonElement) {
  const on = voiceOverOn();
  button.title = on ? "Mute the AI's voice" : "Unmute the AI's voice";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", on ? "false" : "true");
  button.classList.toggle("muted", !on);
  button.replaceChildren(icon(on ? "volume" : "volumeOff", 14));
}

type KeyFlags = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
const NO_KEYS: KeyFlags = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
const MODIFIER_FLAGS: Record<string, keyof KeyFlags> = {
  alt: "altKey",
  option: "altKey",
  ctrl: "ctrlKey",
  control: "ctrlKey",
  meta: "metaKey",
  cmd: "metaKey",
  command: "metaKey",
  win: "metaKey",
  windows: "metaKey",
  super: "metaKey",
  shift: "shiftKey"
};

/** "Control+Shift+T" as the modifiers held and the key; a lone or trailing "+" is the plus key. */
function splitShortcut(combo: string): { key: string; held: KeyFlags } {
  const plus = combo.endsWith("++");
  const parts = (plus ? combo.slice(0, -2) : combo).split("+");
  const last = plus ? "+" : (parts.pop() ?? "");
  if (!last || !parts.length) return { key: combo, held: NO_KEYS };
  const held = { ...NO_KEYS };
  for (const part of parts) {
    const flag = MODIFIER_FLAGS[part.trim().toLowerCase()];
    // Not a modifier: the whole thing is one key name.
    if (!flag) return { key: combo, held: NO_KEYS };
    held[flag] = true;
  }
  // Under a modifier a letter's case comes from Shift alone: Control+A is "a".
  const key = /^[a-z]$/i.test(last) ? (held.shiftKey ? last.toUpperCase() : last.toLowerCase()) : last;
  return { key, held };
}

export class PreviewPanel {
  node: HTMLElement;
  onSend: ((request: SideRunRequest) => void) | null = null;
  onStop: ((sessionId: string) => void) | null = null;
  onOpen: (() => void) | null = null;
  onClose: (() => void) | null = null;
  onOpenExternal: ((url: string) => void) | null = null;
  /** A picked element's change request, on its way to the chat. */
  onDesignRequest: ((request: DesignRequest) => boolean | Promise<boolean> | void) | null = null;

  private opened = false;
  private visibility: PanelVisibilityState = defaultPanelVisibility();
  private launcherRowCount = 0;
  private records: PanelRecord[] = [];
  /**
   * Each chat's own browser tab, by session id. Chats that use the browser at
   * the same time work in separate tabs (and take turns at the one real page
   * view - see src-tauri/src/lease.rs), so none of them clicks into another
   * chat's page or into a tab the user opened.
   */
  private sessionTabs = new Map<string, string>();
  /**
   * What each chat had in the panel when the user left it: its showing tab.
   * Every chat keeps its own preview - its own tabs, its own page - and gets
   * them back when it is opened again.
   */
  private sessionViews = new Map<string, { active: string | null }>();
  private activeId: string | null = null;
  private modelLabelText = "";
  /** The selection behind that label, so side chats wear the right sheen. */
  private modelProvider = "";
  private modelId = "";
  /** Pixels chosen by the drag handle; 0 means "use the default width". */
  private width = 0;
  private dragging = false;
  private dragStartX = 0;
  private dragStartWidth = 0;
  private resizeHandle: HTMLElement;
  private tabBar: HTMLElement;
  private tabList: HTMLElement;
  private addWrap: HTMLElement;
  private addBtn: HTMLButtonElement;
  private addMenu: HTMLElement;
  private content: HTMLElement;
  /** "Open a tab": what an open panel with no tab shows, a key on each row. */
  private launcher: HTMLElement;
  /** The project view (files, changes, console) a Project tab shows; set by main. */
  private projectView: Workspace | null = null;
  get project(): Workspace | null {
    return this.projectView;
  }
  set project(workspace: Workspace | null) {
    this.projectView = workspace;
    if (!workspace) return;
    workspace.onTabChange = (pane) => this.syncProjectTabLabel(pane);
    workspace.onPreviewFile = (path) => void this.previewProjectFile(path);
  }
  /** Rows that open a part of the app living outside the panel; set by main. */
  onOpenTerminal?: () => void;
  onOpenPhone?: () => void;
  /** The phone's live preview listens here: steps, pointer spots, open/close/pause; set by main. */
  onPhoneSignal?: (signal: PhoneSignal) => void;
  /** True while the AI is driving the visible pane. */
  private driving = false;
  private driveTimer = 0;
  /** True once the user takes over, until they press Resume. */
  private paused = false;
  /** Releases an automatic takeover when it expires; 0 when none is pending. */
  private pauseTimer = 0;
  /** True while the pane has told the native view to show. */
  private nativeShown = false;
  private device: PaneDevice | null = null;
  /** What the view is emulating now, so the protocol is only told about changes. */
  private deviceApplied: { id: string; width: number; height: number } | null = null;
  private deviceList: PaneDevice[] | null = null;
  /** The open device menu, with its own outside-click and Escape handlers. */
  private deviceMenu: HTMLElement | null = null;
  /** The address the shared native view is showing, whichever tab owns it. */
  private nativeUrl: string | null = null;
  private paneOwnerTab: string | null = null;
  /**
   * The chat on screen now. Only its browser work may open the pane or bring
   * a tab to the front; another session's run works its own tab off-screen.
   */
  private viewedSession: string | null = null;
  private previewBaseUrl = "";
  /** True while one of the app's own overlays covers the pane. */
  private nativeObscured = false;
  private boundsFrame = 0;
  /** True while a live drag keeps the pane's pages hidden on purpose. */
  private paneHeld = false;
  /** Brings them back once the size stops changing; 0 when none is pending. */
  private paneSettleTimer = 0;
  /** When the stage last changed size, for telling a drag from one-off changes. */
  private paneSizedMs = 0;
  /** The one design-request form, built on first use and reused. */
  private designModal: HTMLElement | null = null;
  private designModalTab: BrowserTab | null = null;
  private designModalPicks: DesignSnapshot[] = [];
  private designModalImages: string[] = [];
  private designModalTitle: HTMLElement | null = null;
  private designModalList: HTMLElement | null = null;
  private designModalWhere: HTMLElement | null = null;
  /** "Changing “Order now” button" and the 📍 source line of the request card. */
  private designModalHead: HTMLElement | null = null;
  private designModalSource: HTMLElement | null = null;
  private designModalInput: HTMLTextAreaElement | null = null;
  private designModalSend: HTMLButtonElement | null = null;
  /** The card inside the request box, placed next to the pointer. */
  private designModalCard: HTMLElement | null = null;
  /** A still of the live page, shown while the box covers the native view. */
  private designModalFreeze: HTMLImageElement | null = null;
  /** The pointer the open request box is placed against, and the observer that
   *  places it again whenever the box changes size (its pictures load late). */
  private designAnchor: DesignAnchor | undefined;
  private designResize: ResizeObserver | null = null;
  /** Where the native view's screen sits in the window, from the last layout. */
  private paneScreen: { left: number; top: number; width: number; height: number } | null = null;
  /** True while the picked element's own screenshot is being taken. */
  private designBusy = false;
  /** Sign-in and trial state, mirrored onto every side chat's composer. */
  private authGate = false;
  private trialGate = false;
  private trialFreeHaiku = false;
  /** Ultra mode's friendlier transcript, mirrored onto every side chat. */
  private ultra = false;
  /** Fast mode's stay-then-fold transcript, mirrored onto every side chat. */
  private fast = false;
  /** Agentic mode's stay-then-fold transcript, mirrored onto every side chat. */
  private agentic = false;

  constructor() {
    this.node = document.createElement("aside");
    this.node.className = "preview-window";

    this.tabBar = document.createElement("div");
    this.tabBar.className = "pw-tabs";
    this.tabList = document.createElement("div");
    this.tabList.className = "pw-tablist";

    this.addWrap = document.createElement("div");
    this.addWrap.className = "pw-add-wrap";
    const addBtn = document.createElement("button");
    this.addBtn = addBtn;
    addBtn.className = "pw-add";
    addBtn.title = "Add a tab";
    addBtn.setAttribute("aria-haspopup", "menu");
    addBtn.setAttribute("aria-expanded", "false");
    addBtn.appendChild(icon("plus", 15));
    this.addMenu = document.createElement("div");
    this.addMenu.className = "pw-add-menu hidden";
    addBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setAddMenuOpen(this.addMenu.classList.contains("hidden"));
    });
    this.addWrap.appendChild(addBtn);
    this.addWrap.appendChild(this.addMenu);

    const closeBtn = document.createElement("button");
    closeBtn.className = "pw-close";
    closeBtn.title = "Close panel";
    closeBtn.appendChild(icon("x", 14));
    closeBtn.addEventListener("click", () => {
      this.close();
      this.onClose?.();
    });

    this.tabBar.appendChild(this.tabList);
    this.tabBar.appendChild(this.addWrap);
    this.tabBar.appendChild(closeBtn);

    this.content = document.createElement("div");
    this.content.className = "pw-content";
    this.launcher = this.buildLauncher();
    this.content.appendChild(this.launcher);

    this.node.appendChild(this.tabBar);
    this.node.appendChild(this.content);

    // Grab handle for resizing, plus the width chosen last time.
    this.resizeHandle = document.createElement("div");
    this.resizeHandle.className = "pw-resize";
    this.resizeHandle.title = "Drag to resize";
    this.node.appendChild(this.resizeHandle);
    this.installResize();
    const stored = this.loadStoredWidth();
    if (stored > 0) this.width = this.clampWidth(stored);
    this.applyWidth();

    // Any click outside the little add menu, or Escape, dismisses it.
    document.addEventListener("click", (event) => {
      if (!this.addMenu.classList.contains("hidden") && !this.addWrap.contains(event.target as Node)) {
        this.setAddMenuOpen(false);
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.addMenu.classList.contains("hidden")) {
        event.preventDefault();
        this.setAddMenuOpen(false);
      }
    });

    // The native browser view floats over the app's own web content, so it has
    // to be measured when the window moves and yield to overlays that would
    // otherwise sit underneath it (the Settings modal, the image lightbox).
    window.addEventListener("resize", () => this.queuePaneBounds());
    // Muted or unmuted anywhere (this toolbar, Settings): every tab's speaker
    // button shows the new state.
    window.addEventListener(VOICE_CHANGE, () => {
      for (const tab of this.browserTabs()) paintVoice(tab.voiceBtn);
    });
    const overlayWatch = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target as Element;
        if (target === document.body || target.parentElement === document.body) {
          this.syncPaneObscured();
          return;
        }
      }
    });
    overlayWatch.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      // `hidden` too: the brain view opens and closes by toggling it.
      attributeFilter: ["class", "hidden"]
    });

    // Stay unrendered until main.ts wires launcher hooks and applies the active side via setSideHidden().
    this.closeSurface();
    void this.installBrowserBridge();
  }

  /** The empty panel's list: each row opens that tab; its letter key does too. */
  private buildLauncher(): HTMLElement {
    const launcher = document.createElement("div");
    launcher.className = "pw-launcher";
    launcher.hidden = true;
    const title = document.createElement("div");
    title.className = "pw-launcher-title";
    title.textContent = "Open a tab";
    const list = document.createElement("div");
    list.className = "pw-launcher-list";
    // Filled each time it shows: the Terminal and Phone rows depend on main's hooks.
    let keys = new Map<string, () => void>();
    this.fillLauncher = () => {
      keys = new Map();
      list.replaceChildren();
      const rows = this.launchRows();
      this.launcherRowCount = rows.length;
      for (const { label, iconName, key, tip, run } of rows) {
        keys.set(key.toLowerCase(), run);
        const row = document.createElement("button");
        row.type = "button";
        row.className = "pw-launcher-row";
        row.title = tip;
        row.setAttribute("aria-keyshortcuts", key);
        const name = document.createElement("span");
        name.className = "pw-launcher-name";
        name.textContent = label;
        const kbd = document.createElement("kbd");
        kbd.className = "pw-launcher-key";
        kbd.textContent = key;
        row.append(icon(iconName, 16), name, kbd);
        row.addEventListener("click", () => {
          this.setAddMenuOpen(false);
          run();
        });
        list.appendChild(row);
      }
    };
    launcher.addEventListener("keydown", (event) => {
      if (launcher.hidden) return;
      const rows = Array.from(list.querySelectorAll<HTMLButtonElement>(".pw-launcher-row"));
      if (event.key === "Escape") {
        if (!this.addMenu.classList.contains("hidden") || this.hasObscuringUi()) return;
        event.preventDefault();
        this.close();
        this.onClose?.();
        return;
      }
      if (rows.length === 0) return;
      const index = rows.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        rows[(index + 1 + rows.length) % rows.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        rows[(index <= 0 ? rows.length : index) - 1]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        rows[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        rows[rows.length - 1]?.focus();
      }
    });
    // A row's key works while the launcher is open and unobstructed, and no
    // text box, terminal, menu, or modal holds focus.
    document.addEventListener("keydown", (event) => {
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(
        target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")
      );
      const inTerminal = Boolean(target?.closest(".term-panel"));
      if (
        !canRunLauncherShortcut({
          opened: this.opened,
          launcherHidden: launcher.hidden,
          addMenuOpen: !this.addMenu.classList.contains("hidden"),
          obscured: this.hasObscuringUi(),
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          repeat: event.repeat,
          isComposing: event.isComposing,
          inEditable,
          inTerminal
        })
      ) {
        return;
      }
      const run = keys.get(event.key.toLowerCase());
      if (!run) return;
      event.preventDefault();
      run();
    });
    // Bridge: the dev servers its agents started, live, one click to open.
    const servers = document.createElement("div");
    servers.className = "pw-launcher-servers";
    this.fillServers = () => {
      servers.hidden = !this.bridgeSide;
      if (!this.bridgeSide) return;
      const head = document.createElement("div");
      head.className = "pw-launcher-servers-head";
      head.append(Object.assign(document.createElement("span"), { textContent: "Local servers" }));
      if (this.localServers.length) {
        head.append(Object.assign(document.createElement("span"), { className: "pw-launcher-live", textContent: "Listening" }));
      }
      servers.replaceChildren(head);
      if (!this.localServers.length) {
        servers.append(
          Object.assign(document.createElement("p"), {
            className: "pw-launcher-servers-empty",
            textContent: "When an agent starts a dev server, it shows up here."
          })
        );
        return;
      }
      for (const server of this.localServers) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "pw-launcher-row pw-launcher-server";
        row.title = `Open ${server.url} in the built-in browser`;
        const name = document.createElement("span");
        name.className = "pw-launcher-name";
        name.textContent = `localhost:${server.port}`;
        const detail = document.createElement("span");
        detail.className = "pw-launcher-detail";
        detail.textContent = [server.process.replace(/\.exe$/i, ""), server.mine ? "this chat" : server.chat]
          .filter(Boolean)
          .join(" · ");
        row.append(icon("globe", 16), name, detail);
        row.addEventListener("click", () => {
          this.setAddMenuOpen(false);
          void this.openUrl(server.url);
        });
        servers.appendChild(row);
      }
    };
    this.fillServers();
    launcher.append(title, list, servers);
    return launcher;
  }

  /** Rebuilds the launcher's "Local servers" (set in buildLauncher). */
  private fillServers: () => void = () => {};
  private localServers: LocalServerRow[] = [];

  /** The Bridge chats' live dev servers; the launcher's list follows. */
  setLocalServers(servers: LocalServerRow[]) {
    if (JSON.stringify(servers) === JSON.stringify(this.localServers)) return;
    this.localServers = servers;
    this.fillServers();
  }

  /** Rebuilds the launcher's rows (set in buildLauncher). */
  private fillLauncher: () => void = () => {};

  /** Open or close the "+" tab menu, keeping the native browser view out of the way. */
  private setAddMenuOpen(open: boolean) {
    if (open) {
      this.addMenu.replaceChildren(...this.launchRows().map((row) => this.buildAddRow(row)));
    }
    this.addMenu.classList.toggle("hidden", !open);
    this.addBtn.setAttribute("aria-expanded", String(open));
    this.syncPaneObscured();
  }

  /** Whether an app-level modal, overlay, or popup menu currently covers the panel. */
  private hasObscuringUi(): boolean {
    return (
      this.nativeObscured ||
      Boolean(
        document.querySelector(
          ".modal-overlay:not(.hidden), .image-lightbox, .device-menu, .update-gate, .brain-view:not([hidden]), .pw-add-menu:not(.hidden), [role='dialog'], [aria-modal='true']"
        )
      )
    );
  }

  /** Every way to fill the panel, in launcher order; rows needing a hook main never set stay out. */
  private launchRows(): LaunchRow[] {
    const rows: Array<LaunchRow | null> = [
      {
        label: "Browser",
        iconName: "globe",
        key: "B",
        tip: "Open a new built-in browser tab",
        run: () => this.newTab("browser")
      },
      {
        label: "Preview project",
        iconName: "eye",
        key: "P",
        tip: this.bridgeSide
          ? "Open this chat's dev server, or the project's index.html when none is running"
          : "Preview this project's index.html in the browser",
        run: () => void this.previewProject()
      },
      this.project
        ? {
            label: "Files",
            iconName: "folder",
            key: "F",
            tip: "Browse and inspect project files",
            run: () => this.openProject("files")
          }
        : null,
      this.project
        ? {
            label: "Changes",
            iconName: "git",
            key: "D",
            tip: "Review files changed in this chat with diffs",
            run: () => this.openProject("changes")
          }
        : null,
      this.project
        ? {
            label: "Console",
            iconName: "terminalBox",
            key: "C",
            tip: "View command output and errors",
            run: () => this.openProject("console")
          }
        : null,
      this.onOpenTerminal
        ? {
            label: "Terminal",
            iconName: "terminal",
            key: "T",
            tip: "Open the HORMACHUELOS CLI beside the chat (Split view)",
            run: () => {
              this.onOpenTerminal?.();
              if (this.viewRecords().length === 0) {
                this.close();
                this.onClose?.();
              }
            }
          }
        : null,
      this.onOpenPhone
        ? {
            label: "Phone",
            iconName: "phone",
            key: "M",
            tip: "Open Phone access and pairing controls",
            run: () => this.onOpenPhone?.()
          }
        : null,
      {
        label: "Device",
        iconName: "smartphone",
        key: "V",
        tip: "Run an Android emulator or iOS simulator here, for you and the AI",
        run: () => this.newTab("device")
      },
      {
        label: "Side chat",
        iconName: "chat",
        key: "S",
        tip: "Open a side conversation without disturbing the main chat",
        run: () => this.newTab("sidechat")
      }
    ];
    // The Bridge side runs the user's own agent: the tabs that run the app's
    // own AI (Side chat, Terminal), its Console and Phone pairing are left out.
    return rows.filter((row): row is LaunchRow => row !== null && (!this.bridgeSide || BRIDGE_TABS.has(row.label)));
  }

  /** The Bridge side shows only BRIDGE_TABS in the launcher and the "+" menu. */
  setBridgeSide(on: boolean) {
    if (this.bridgeSide === on) return;
    this.bridgeSide = on;
    this.project?.setBridgeSide(on);
    this.fillLauncher?.();
    this.fillServers();
  }

  /** Keep the Project tab button's label and icon aligned with its active sub-tab. */
  private syncProjectTabLabel(pane?: InspectorTab) {
    const sub = pane ?? this.project?.currentTab ?? "files";
    const meta: Record<InspectorTab, { label: string; iconName: string }> = {
      files: { label: "Files", iconName: "folder" },
      changes: { label: "Changes", iconName: "git" },
      console: { label: "Console", iconName: "terminalBox" },
      preview: { label: "Project", iconName: "eye" },
      pi: { label: "Packages", iconName: "spark" }
    };
    const { label, iconName } = meta[sub] ?? { label: "Project", iconName: "folder" };
    for (const record of this.viewRecords()) {
      if (record.kind !== "project") continue;
      record.labelEl.textContent = label;
      record.button.title = `Project - ${label}`;
      record.button.querySelector("svg")?.replaceWith(icon(iconName, 13));
    }
  }

  /** The Project tab (one per chat), showing one of the project view's panes. */
  openProject(pane: InspectorTab) {
    if (this.project && this.project.currentTab !== pane) {
      // Switch sub-tab before adding `.open` so the default Files tree is not fetched twice.
      this.project.node.classList.remove("open");
      this.project.setTab(pane);
    }
    this.open("project");
    this.syncProjectTabLabel(pane);
  }

  /** The launcher shows while the panel is open and this chat has no tab on show. */
  private syncLauncher(focus = false) {
    const show = this.opened && !this.viewRecords().some((record) => record.id === this.activeId);
    if (show && (this.launcher.hidden || this.launcherRowCount !== this.launchRows().length)) {
      this.fillLauncher();
    }
    this.launcher.hidden = !show;
    if (show && focus) this.launcher.querySelector<HTMLButtonElement>(".pw-launcher-row")?.focus();
  }

  /** One row in the "+" menu. */
  private buildAddRow({ label, iconName, key, tip, run }: LaunchRow): HTMLButtonElement {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "pw-add-row";
    row.title = tip;
    row.appendChild(icon(iconName, 14));
    const span = document.createElement("span");
    span.className = "pw-add-label";
    span.textContent = label;
    const kbd = document.createElement("kbd");
    kbd.className = "pw-add-key";
    kbd.textContent = key;
    row.append(span, kbd);
    row.addEventListener("click", () => {
      this.setAddMenuOpen(false);
      run();
    });
    return row;
  }

  /** Keep "New tab 2" style labels distinct when several tabs share a base. */
  private uniqueLabel(base: string): string {
    const taken = new Set(this.records.map((record) => record.labelEl.textContent ?? ""));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base} ${n}`)) n += 1;
    return `${base} ${n}`;
  }

  /** The clickable tab strip entry, with its own close affordance. */
  private makeTabButton(
    id: string,
    label: string,
    iconName: string
  ): { button: HTMLButtonElement; labelEl: HTMLElement } {
    const button = document.createElement("button");
    button.className = "pw-tab";
    button.title = label;
    button.appendChild(icon(iconName, 13));
    const labelEl = document.createElement("span");
    labelEl.className = "pw-tab-label";
    labelEl.textContent = label;
    button.appendChild(labelEl);
    const closeEl = document.createElement("span");
    closeEl.className = "pw-tab-x";
    closeEl.title = "Close tab";
    closeEl.appendChild(icon("x", 11));
    closeEl.addEventListener("click", (event) => {
      event.stopPropagation();
      this.removeTab(id);
    });
    button.appendChild(closeEl);
    button.addEventListener("click", () => this.activate(id, true));
    return { button, labelEl };
  }

  private createTab(kind: PanelTab, owner: string | null = this.viewedSession): PanelRecord {
    const id = crypto.randomUUID();
    const record =
      kind === "sidechat"
        ? this.buildSideTab(id)
        : kind === "project"
          ? this.buildProjectTab(id)
          : kind === "device"
            ? this.buildDeviceTab(id)
            : this.buildBrowserTab(id);
    record.owner = owner;
    this.records.push(record);
    this.tabList.appendChild(record.button);
    this.content.appendChild(record.el);
    if (this.ownedByView(record)) {
      this.activate(id);
    } else {
      // Another chat's tab, opened by its run off-screen: it waits, hidden,
      // until that chat is on screen.
      record.button.hidden = true;
      record.el.hidden = true;
    }
    return record;
  }

  /** Whether a tab belongs to the chat on screen. */
  private ownedByView(record: PanelRecord): boolean {
    return record.owner === this.viewedSession;
  }

  /** The tabs of the chat on screen, in strip order. */
  private viewRecords(): PanelRecord[] {
    return this.records.filter((record) => this.ownedByView(record));
  }

  private removeTab(id: string) {
    const index = this.records.findIndex((record) => record.id === id);
    if (index < 0) return;
    const [record] = this.records.splice(index, 1);
    if (record.kind === "browser") {
      record.resizeObserver?.disconnect();
      this.stopDesignPoll(record);
      this.detachFrameDesign(record);
      if (this.paneOwnerTab === id) {
        this.paneOwnerTab = null;
        this.unloadNative();
      }
      for (const [session, tabId] of Array.from(this.sessionTabs.entries())) {
        if (tabId === id) this.sessionTabs.delete(session);
      }
    } else if (record.kind === "sidechat" && record.running) {
      // Closing a side tab closes its run too: nothing may keep working where
      // the user can neither see nor stop it.
      this.onStop?.(record.sessionId);
    } else if (record.kind === "project" && this.project) {
      this.project.closeFileViewer();
      this.project.node.classList.remove("open");
    } else if (record.kind === "device") {
      record.view.dispose();
    }
    record.button.remove();
    record.el.remove();
    if (this.activeId !== id) return;
    // The next tab of the same chat; another chat's tabs are not this one's.
    const own = this.viewRecords();
    const next = own.find((item) => this.records.indexOf(item) >= index) ?? own[own.length - 1] ?? null;
    if (next) {
      this.activate(next.id, true);
    } else {
      // The last tab gone: the panel stays open on the launcher; its X closes it.
      this.activeId = null;
      this.syncPaneSurface();
      this.syncLauncher(true);
    }
  }

  private buildProjectTab(id: string): ProjectTab {
    const el = document.createElement("div");
    el.className = "pw-pane pw-project";
    const { button, labelEl } = this.makeTabButton(id, this.uniqueLabel("Project"), "folder");
    return { id, kind: "project", el, button, labelEl, owner: null };
  }

  private buildDeviceTab(id: string): DeviceTab {
    const el = document.createElement("div");
    el.className = "pw-pane pw-device";
    const { button, labelEl } = this.makeTabButton(id, this.uniqueLabel("Device"), "smartphone");
    const view = new DevicePanel({
      onTitle: (title) => {
        labelEl.textContent = title;
        button.title = title;
      },
      onCloseTab: () => this.removeTab(id),
      toast: (text) => showToast(text)
    });
    el.appendChild(view.el);
    return { id, kind: "device", el, button, labelEl, owner: null, view };
  }

  /** A device tab streams only while it is the one on show in an open panel. */
  private syncDeviceTabs() {
    for (const record of this.records) {
      if (record.kind !== "device") continue;
      record.view.setVisible(this.opened && record.id === this.activeId && this.ownedByView(record));
    }
  }

  /**
   * Show a device (the AI's device_open, or a picker click elsewhere): the tab
   * already showing it comes forward, else a new Device tab opens on it.
   */
  async openDevice(hostId: string, deviceId: string) {
    const existing = this.viewRecords().find((record): record is DeviceTab => {
      if (record.kind !== "device") return false;
      const shown = record.view.showing();
      return shown !== null && shown.hostId === hostId && shown.id === deviceId;
    });
    const tab = existing ?? (this.createTab("device") as DeviceTab);
    this.open();
    this.activate(tab.id, false);
    if (!existing) await tab.view.openDevice(hostId, deviceId);
    else tab.view.wake();
  }

  private buildSideTab(id: string): SideTab {
    const sessionId = `side-${crypto.randomUUID()}`;
    const chat = new Chat({
      welcomeTitle: "Side chat",
      welcomeText: SIDE_WELCOME,
      placeholder: "Ask a side question..."
    });
    chat.node.classList.add("chat-side");
    // The main composer's gates apply here too, so the hint says what unlocks
    // the AI instead of the send failing a moment later.
    chat.setAuthGate(this.authGate);
    chat.setTrialGate(this.trialGate, this.trialFreeHaiku);
    chat.setUltra(this.ultra);
    chat.setFast(this.fast);
    chat.setAgentic(this.agentic);
    chat.setProjectFolder(() => this.project?.getProjectPath() ?? null);
    chat.setActiveModel(this.modelProvider, this.modelId);
    if (this.modelId) chat.setContextLimit(this.modelId);

    const el = document.createElement("div");
    el.className = "pw-pane pw-side";
    const head = document.createElement("div");
    head.className = "pw-side-head";
    const modelEl = document.createElement("span");
    modelEl.className = "pw-model";
    modelEl.textContent = this.modelLabelText;
    head.appendChild(modelEl);
    el.appendChild(head);
    el.appendChild(chat.node);

    const { button, labelEl } = this.makeTabButton(id, this.uniqueLabel("Side chat"), "chat");
    const tab: SideTab = {
      id,
      kind: "sidechat",
      owner: this.viewedSession,
      sessionId,
      chat,
      running: false,
      named: false,
      queue: [],
      modelEl,
      el,
      button,
      labelEl
    };
    chat.onSend = (text, attachments) => this.sendFromSideTab(tab, text, attachments);
    chat.onStop = () => this.onStop?.(sessionId);
    // The pending queue behaves as it does in the main chat: a message typed
    // while the tab works waits in the list, and "Send" hands it to the run
    // that is already going.
    chat.onQueueReorder = (ids) => {
      const byId = new Map(tab.queue.map((queued) => [queued.id, queued]));
      tab.queue = ids
        .map((queuedId) => byId.get(queuedId))
        .filter((queued): queued is QueuedMessage => Boolean(queued));
      chat.setQueue(tab.queue);
    };
    chat.onQueueRemove = (queuedId) => {
      tab.queue = tab.queue.filter((queued) => queued.id !== queuedId);
      chat.setQueue(tab.queue);
    };
    chat.onQueuePromote = (queuedId) => {
      const item = tab.queue.find((queued) => queued.id === queuedId);
      if (!item) return;
      tab.queue = [item, ...tab.queue.filter((queued) => queued.id !== queuedId)];
      chat.setQueue(tab.queue);
    };
    chat.onQueueEdit = (queuedId, text) => {
      const item = tab.queue.find((queued) => queued.id === queuedId);
      if (!item) return;
      item.text = text;
      chat.setQueue(tab.queue);
    };
    chat.onQueueSend = (queuedId) => void this.steerSide(tab, queuedId);
    return tab;
  }

  private buildBrowserTab(id: string): BrowserTab {
    const el = document.createElement("div");
    el.className = "pw-pane pw-browser";

    const bar = document.createElement("div");
    bar.className = "browser-bar";
    const backBtn = this.toolbarButton("chevron", "Back", "back");
    backBtn.classList.add("flip-x");
    const forwardBtn = this.toolbarButton("chevron", "Forward", "forward");
    const reloadBtn = this.toolbarButton("refresh", "Reload", "reload");
    const urlInput = document.createElement("input");
    urlInput.className = "browser-url";
    urlInput.placeholder = "Enter a URL, e.g. localhost:5173";
    urlInput.spellcheck = false;
    const goBtn = this.toolbarButton("arrowRight", "Go", "go");
    const externalBtn = this.toolbarButton("external", "Open in your browser", "external");
    const designBtn = this.toolbarButton(
      "edit",
      "Design mode: pick an element to ask AI to change",
      "design"
    );
    const deviceBtn = this.toolbarButton(
      "phone",
      "Device view: show this page as a phone or tablet",
      "device"
    );
    deviceBtn.hidden = true;
    deviceBtn.addEventListener("click", () => void this.toggleDeviceMenu(tab));

    // Computer-use status and controls live in the toolbar, not over the page:
    // a remote page is a native view that the app's own decorations cannot
    // cover, so this is the only chrome the user can always reach.
    const status = document.createElement("span");
    status.className = "browser-status";
    const pauseBtn = document.createElement("button");
    pauseBtn.className = "browser-btn browser-pause";
    pauseBtn.title = "Pause the AI and take the page";
    pauseBtn.appendChild(icon("pause", 13));
    pauseBtn.addEventListener("click", () => {
      if (this.paused) this.resumeControl();
      else this.pauseForUser();
    });
    const stopBtn = document.createElement("button");
    stopBtn.className = "browser-btn browser-stop";
    stopBtn.title = "Stop the AI run";
    stopBtn.appendChild(icon("stop", 12));
    stopBtn.addEventListener("click", () => this.onStop?.(""));
    // The AI reads out what it does while it drives; one press mutes it, for
    // this run and the next, the same switch as Settings > Computer use.
    const voiceBtn = document.createElement("button");
    voiceBtn.className = "browser-btn browser-voice";
    voiceBtn.addEventListener("click", () => setVoiceOver(!voiceOverOn()));
    paintVoice(voiceBtn);
    // Pause/Stop (and the status they sit beside) only appear while there is
    // something to pause or stop, which keeps the toolbar uncluttered.
    pauseBtn.hidden = true;
    stopBtn.hidden = true;
    voiceBtn.hidden = true;

    const frame = document.createElement("iframe");
    frame.className = "browser-frame";
    frame.setAttribute("sandbox", FRAME_SANDBOX);
    frame.setAttribute("referrerpolicy", "no-referrer");

    // The page sits in a stage of its own so the computer-use decorations --
    // the animated cursor, the gradient outline and the takeover shield --
    // float over the page alone and never over the address bar.
    const stage = document.createElement("div");
    stage.className = "browser-stage";
    const glow = document.createElement("div");
    glow.className = "cu-glow";
    const cursor = document.createElement("div");
    cursor.className = "cu-cursor";
    cursor.hidden = true;
    cursor.appendChild(icon("pointer", 18));
    const shield = document.createElement("div");
    shield.className = "cu-shield";
    shield.hidden = true;
    // The shield only exists while the AI is driving. Touching it hands the
    // page back to the user and parks the AI until Resume.
    shield.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.pauseForUser(true);
    });
    const pauseBar = document.createElement("div");
    pauseBar.className = "cu-pause";
    pauseBar.hidden = true;
    const pauseText = document.createElement("span");
    pauseText.textContent = "You have control";
    const resumeBtn = document.createElement("button");
    resumeBtn.className = "cu-resume";
    resumeBtn.title = "Let the AI continue";
    resumeBtn.appendChild(icon("play", 11));
    const resumeLabel = document.createElement("span");
    resumeLabel.textContent = "Resume";
    resumeBtn.appendChild(resumeLabel);
    resumeBtn.addEventListener("click", () => this.resumeControl());
    pauseBar.appendChild(pauseText);
    pauseBar.appendChild(resumeBtn);
    stage.appendChild(frame);
    const deviceFrame = document.createElement("div");
    deviceFrame.className = "device-frame";
    deviceFrame.hidden = true;
    const deviceShell = document.createElement("div");
    deviceShell.className = "device-shell";
    const deviceScreen = document.createElement("div");
    deviceScreen.className = "device-screen";
    deviceShell.appendChild(deviceScreen);
    const deviceLabel = document.createElement("span");
    deviceLabel.className = "device-label";
    deviceFrame.appendChild(deviceShell);
    deviceFrame.appendChild(deviceLabel);
    stage.appendChild(deviceFrame);
    stage.appendChild(glow);
    stage.appendChild(cursor);
    stage.appendChild(shield);
    stage.appendChild(pauseBar);

    // Design mode's own highlight and code chip for project pages. A remote
    // page gets the same picture drawn inside the page, where the app's DOM
    // cannot reach; this pair only ever shows over the same-origin frame.
    const designBox = document.createElement("div");
    designBox.className = "design-box";
    designBox.hidden = true;
    const designChip = document.createElement("div");
    designChip.className = "design-chip";
    designChip.hidden = true;
    stage.appendChild(designBox);
    stage.appendChild(designChip);

    const hint = document.createElement("div");
    hint.className = "browser-hint";
    hint.hidden = true;
    // The notice always carries a real button: "the arrow button" in the
    // toolbar proved too easy to miss when a site refuses to be embedded.
    const hintText = document.createElement("span");
    hintText.className = "browser-hint-text";
    const hintOpen = document.createElement("button");
    hintOpen.className = "browser-hint-open";
    hintOpen.type = "button";
    hintOpen.textContent = "Open in your browser";
    hint.appendChild(hintText);
    hint.appendChild(hintOpen);

    const { button, labelEl } = this.makeTabButton(id, this.uniqueLabel("New tab"), "eye");
    const tab: BrowserTab = {
      id,
      kind: "browser",
      owner: this.viewedSession,
      urlInput,
      frame,
      hint,
      hintText,
      hintOpen,
      backBtn,
      forwardBtn,
      history: [],
      historyIndex: -1,
      pagePath: "",
      native: false,
      nativeUrl: "",
      status,
      pauseBtn,
      stopBtn,
      voiceBtn,
      deviceBtn,
      deviceFrame,
      deviceShell,
      deviceScreen,
      deviceLabel,
      stage,
      glow,
      cursor,
      shield,
      pauseBar,
      designBtn,
      design: false,
      designHover: null,
      designBox,
      designChip,
      designTimer: 0,
      designPicks: [],
      designMarks: [],
      designCleanup: null,
      el,
      button,
      labelEl
    };

    // The native view has to sit exactly on the stage, so follow its size; the
    // panel's own width animation feeds through here too.
    tab.resizeObserver = new ResizeObserver(() => this.queuePaneBounds());
    tab.resizeObserver.observe(stage);

    backBtn.addEventListener("click", () => this.goBack(tab));
    forwardBtn.addEventListener("click", () => this.goForward(tab));
    reloadBtn.addEventListener("click", () => this.reload(tab));
    urlInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.navigate(tab, urlInput.value);
      }
    });
    goBtn.addEventListener("click", () => void this.navigate(tab, urlInput.value));
    externalBtn.addEventListener("click", () => {
      const url = this.currentUrl(tab);
      if (url) this.onOpenExternal?.(url);
    });
    designBtn.addEventListener("click", () => void this.setDesign(tab, !tab.design));
    // A frame reload drops its listeners, so design mode re-arms itself.
    frame.addEventListener("load", () => {
      if (tab.design && !tab.native) this.attachFrameDesign(tab);
    });
    hintOpen.addEventListener("click", () => {
      const url = this.currentUrl(tab);
      if (url) this.onOpenExternal?.(url);
    });

    bar.appendChild(backBtn);
    bar.appendChild(forwardBtn);
    bar.appendChild(reloadBtn);
    bar.appendChild(urlInput);
    bar.appendChild(goBtn);
    bar.appendChild(externalBtn);
    bar.appendChild(designBtn);
    bar.appendChild(deviceBtn);
    // The AI's controls travel as one piece: in a narrow panel they wrap to a
    // row of their own instead of Pause and Stop being pushed off the edge.
    const aiControls = document.createElement("div");
    aiControls.className = "browser-ai";
    aiControls.append(status, voiceBtn, pauseBtn, stopBtn);
    bar.appendChild(aiControls);
    el.appendChild(bar);
    el.appendChild(stage);
    el.appendChild(hint);
    this.syncNav(tab);
    return tab;
  }

  private toolbarButton(iconName: string, title: string, kind: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.className = `browser-btn browser-${kind}`;
    button.title = title;
    button.appendChild(icon(iconName, 14));
    return button;
  }

  /** Show one tab and hide the rest. */
  private activate(id: string, focus = false) {
    const record = this.records.find((item) => item.id === id);
    // Only the chat on screen shows its tabs; another chat's tab never comes
    // forward over it.
    if (!record || !this.ownedByView(record)) return;
    this.activeId = id;
    for (const item of this.records) {
      const active = item.id === id;
      item.el.hidden = !active;
      item.button.classList.toggle("active", active);
    }
    // The one project view moves into the Project tab coming forward; "open"
    // is what lets it load the file tree.
    if (record.kind === "project" && this.project) {
      record.el.appendChild(this.project.node);
      this.project.node.classList.add("open");
      this.syncProjectTabLabel();
      this.project.onShow();
    } else if (this.project) {
      this.project.node.classList.remove("open");
    }
    this.syncLauncher();
    this.syncDeviceTabs();
    // The one native view follows whichever tab is showing. Switching to a
    // native tab that is not the view's owner takes the view back to that
    // tab's own page - but never while the AI is mid-drive, which would yank
    // the page out from under its actions.
    if (
      record.kind === "browser" &&
      record.native &&
      record.id !== this.paneOwnerTab &&
      !this.driving
    ) {
      this.bindPane(record);
    }
    this.syncPaneSurface();
    // So does the one design-mode picker, if the tab that gained focus has it.
    this.syncActiveDesign();
    // A tab that appears while the pane is parked must still carry the way
    // back: the pause began before this tab existed, so nothing has painted
    // its status or its Resume control yet.
    if (record.kind === "browser" && this.paused) {
      record.pauseBar.hidden = false;
      record.shield.hidden = true;
      this.paintPause(record);
      this.setStatus(record, "Paused");
    }
    // With enough tabs the strip scrolls, so bring the chosen one into view.
    record.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!focus) return;
    if (record.kind === "sidechat") record.chat.focusInput();
    else if (record.kind === "browser") record.urlInput.focus();
  }

  private sendFromSideTab(tab: SideTab, text: string, attachments: AttachmentInfo[]) {
    if (tab.running) {
      // Nothing typed is ever dropped: the message waits in the pending list,
      // and "Send" on its row hands it to the run that is already working.
      tab.queue.push({ id: crypto.randomUUID(), text, attachments });
      tab.chat.setQueue(tab.queue);
      return;
    }
    this.runSideTab(tab, text, attachments);
  }

  /** Start one side-chat turn; the caller has already found the tab idle. */
  private runSideTab(tab: SideTab, text: string, attachments: AttachmentInfo[]) {
    // Capture prior turns before appending the new user + assistant bubbles so
    // the newly sent prompt is never duplicated inside `history`.
    const prior = tab.chat.messagesSnapshot().slice();
    tab.chat.addUser(text, attachments);
    tab.running = true;
    tab.chat.setRunning(true);
    this.syncTabBusy(tab);
    tab.chat.addAssistant();
    if (!tab.named) {
      tab.named = true;
      const title = text.trim() || "Side chat";
      tab.labelEl.textContent = title.length > 20 ? `${title.slice(0, 19)}...` : title;
      tab.button.title = title;
    }
    const history = buildSideChatHistory(tab.context, prior);
    this.onSend?.({ sessionId: tab.sessionId, prompt: text, history, attachments, askOnly: tab.context !== undefined });
  }

  /**
   * A side question about the main chat (/ask): a new side-chat tab that starts
   * from the main chat's recent messages, so the main reply works on untouched.
   */
  askSide(text: string, context: any[]) {
    const tab = this.newTab("sidechat") as SideTab;
    tab.context = context;
    this.runSideTab(tab, text, []);
  }

  /** The next waiting side-chat message runs as soon as nothing is going. */
  private drainSideTab(tab: SideTab) {
    if (tab.running || tab.queue.length === 0) return;
    const index = tab.queue.findIndex((item) => !item.sending);
    if (index < 0) return;
    // The row leaves the queue the moment its run starts, so it is never shown
    // in two places at once.
    const [next] = tab.queue.splice(index, 1);
    tab.chat.setQueue(tab.queue);
    if (next) this.runSideTab(tab, next.text, next.attachments);
  }

  /**
   * Hand one waiting side-chat message to the run that is already working.
   * This is steering, not stopping; when nothing runs, it runs now.
   */
  private async steerSide(tab: SideTab, id: string) {
    const item = tab.queue.find((queued) => queued.id === id);
    if (!item || item.sending) return;
    if (!tab.running) {
      tab.queue = tab.queue.filter((queued) => queued.id !== id);
      tab.chat.setQueue(tab.queue);
      this.runSideTab(tab, item.text, item.attachments);
      return;
    }
    item.sending = true;
    tab.chat.setQueue(tab.queue);
    let taken = false;
    try {
      taken = await api.steerAgent({
        sessionId: tab.sessionId,
        id: item.id,
        prompt: item.text,
        attachments: item.attachments
      });
    } catch (error) {
      showToast(`That message could not reach the side chat's run: ${String(error)}`, true);
    }
    if (taken) return;
    // The run could not take it: the row goes back to plain waiting, and the
    // queue's own drain picks it up when the run ends.
    item.sending = false;
    tab.chat.setQueue(tab.queue);
    if (!tab.running) this.drainSideTab(tab);
  }

  /** A working side chat says so on its tab, even when another tab covers it. */
  private syncTabBusy(tab: SideTab) {
    tab.button.classList.toggle("running", tab.running);
  }

  /**
   * Route an agent event to the side-chat tab that owns it. Returns false when
   * no tab claims the session, so the caller can hand it to the main thread.
   */
  handleEvent(sessionId: string, event: AgentEvent): boolean {
    const tab = this.records.find(
      (record): record is SideTab =>
        record.kind === "sidechat" && record.sessionId === sessionId
    );
    if (!tab) return false;
    // A handed-over message reached the model: it leaves the pending list and
    // lands in the transcript, as it does in the main chat.
    if (event.kind === "steered") {
      const item = tab.queue.find((queued) => queued.id === event.id);
      tab.queue = tab.queue.filter((queued) => queued.id !== event.id);
      tab.chat.setQueue(tab.queue);
      tab.chat.finishOpenReply();
      tab.chat.addUser(event.text, item?.attachments ?? []);
      return true;
    }
    // Too late to be read: the row goes back to plain waiting.
    if (event.kind === "steer_returned") {
      const item = tab.queue.find((queued) => queued.id === event.id);
      if (item) item.sending = false;
      tab.chat.setQueue(tab.queue);
      return true;
    }
    if (event.kind === "completed" || event.kind === "cancelled") {
      if (tab.running) {
        tab.running = false;
        tab.chat.setRunning(false);
        this.syncTabBusy(tab);
        tab.chat.handleEvent(event);
        // Whatever was typed while this ran goes next.
        this.drainSideTab(tab);
        return true;
      }
    } else if (event.kind === "error") {
      if (tab.running) {
        tab.running = false;
        tab.chat.setRunning(false);
        this.syncTabBusy(tab);
      }
    }
    tab.chat.handleEvent(event);
    return true;
  }

  /** Surface a failed dispatch (the run never started) in the owning tab. */
  failRun(sessionId: string, message: string) {
    const tab = this.records.find(
      (record): record is SideTab =>
        record.kind === "sidechat" && record.sessionId === sessionId
    );
    if (!tab || !tab.running) return;
    tab.running = false;
    tab.chat.setRunning(false);
    this.syncTabBusy(tab);
    tab.chat.handleEvent({
      kind: "error",
      session_id: sessionId,
      message
    } as AgentEvent);
  }

  /** Add a fresh tab of the given kind and show it. */
  newTab(kind: PanelTab): PanelRecord {
    const tab = this.createTab(kind);
    this.activate(tab.id, true);
    this.open();
    return tab;
  }

  /** Open the window, focusing an existing pane of that kind or creating one. */
  open(kind?: PanelTab, focus = true) {
    if (this.bridgeSide && kind === "sidechat") return;
    this.visibility = reducePanelVisibility(this.visibility, "open");
    if (!isPreviewPanelAllowedOpen(this.visibility)) {
      if (kind) {
        const existing = [...this.viewRecords()].reverse().find((record) => record.kind === kind);
        const target = existing ?? this.createTab(kind);
        this.activate(target.id, false);
      }
      return;
    }
    const wasClosed = !this.opened;
    // A chat with no tab yet gets the launcher (syncLauncher below).
    if (wasClosed) this.silencePages(false);
    this.opened = true;
    // A remembered width is re-fitted here: the panel may be opened on a
    // window that is not the one it was dragged on.
    this.refitWidth();
    this.node.classList.add("open");
    if (kind) {
      const existing = [...this.viewRecords()].reverse().find((record) => record.kind === kind);
      const target = existing ?? this.createTab(kind);
      this.activate(target.id, focus);
    } else if (this.activeId) {
      // Re-opening with no pane named returns to whatever was showing.
      this.activate(this.activeId, focus);
    }
    this.syncLauncher(focus);
    this.syncPaneSurface();
    this.syncActiveDesign();
    if (wasClosed) this.onOpen?.();
    if (wasClosed) this.onPhoneSignal?.({ type: "state" });
  }

  /** Hide the panel while the Chat side is active, restoring it on Code if the user kept it open. */
  setSideHidden(hidden: boolean) {
    this.visibility = reducePanelVisibility(this.visibility, hidden ? "hide_for_side" : "show_for_side");
    if (hidden) {
      if (this.opened) {
        this.closeSurface();
        this.onClose?.();
      }
      return;
    }
    if (isPreviewPanelAllowedOpen(this.visibility) && !this.opened) {
      // Open without stealing focus from the main chat composer.
      this.open(undefined, false);
    }
  }

  close() {
    this.visibility = reducePanelVisibility(this.visibility, "close");
    this.closeSurface();
  }

  /** Hide the panel DOM and mute/park embedded views without altering user preference. */
  private closeSurface() {
    this.opened = false;
    this.setAddMenuOpen(false);
    this.node.classList.remove("open");
    this.project?.node.classList.remove("open");
    this.syncLauncher();
    // Hiding the pane hides the native view, and the AI parks until the user
    // asks for it again, so nothing moves where they cannot watch it.
    if (this.nativeShown || this.driving) this.pauseForUser();
    for (const tab of this.browserTabs()) this.stopDesignPoll(tab);
    this.silencePages(true);
    this.syncDeviceTabs();
    this.syncPaneSurface();
    this.syncActiveDesign();
    this.onPhoneSignal?.({ type: "state" });
  }

  /**
   * A closed panel is silent. Hiding a page leaves it running, so a site's
   * music played on after the panel was closed (Oct 20). The native view is
   * muted whole; a project page's own audio and video are muted in place; a
   * frame whose page cannot be reached is unloaded and comes back on open.
   */
  private silencePages(muted: boolean) {
    void api.paneBrowserMuted(muted).catch(() => {});
    for (const tab of this.browserTabs()) {
      if (!tab.native) this.silenceFrame(tab, muted);
    }
  }

  private silenceFrame(tab: BrowserTab, muted: boolean) {
    const frame = tab.frame;
    if (!muted && tab.parkedSrc) {
      frame.src = tab.parkedSrc;
      tab.parkedSrc = undefined;
      return;
    }
    let page: Document | null = null;
    try {
      page = frame.contentDocument;
    } catch {
      page = null;
    }
    if (page) {
      // Only what this muted is unmuted again: a page's own muted video stays so.
      for (const media of Array.from(page.querySelectorAll<HTMLMediaElement>("audio, video"))) {
        if (muted && !media.muted) {
          media.muted = true;
          media.dataset.panelMuted = "1";
        } else if (!muted && media.dataset.panelMuted) {
          media.muted = false;
          delete media.dataset.panelMuted;
        }
      }
      return;
    }
    if (muted && frame.getAttribute("src") && frame.src !== BLANK_PAGE) {
      tab.parkedSrc = frame.src;
      frame.src = BLANK_PAGE;
    }
  }

  isOpen(): boolean {
    return this.opened;
  }

  /** The side chat holding this element - the cursor, say - if one does. */
  sideChatHolding(element: Element | null): Chat | null {
    if (!element) return null;
    const tab = this.records.find((record): record is SideTab => record.kind === "sidechat" && record.chat.node.contains(element));
    return tab?.chat ?? null;
  }

  /** The side chat showing in the open panel, when the tab on show is one. */
  shownSideChat(): Chat | null {
    if (!this.opened) return null;
    const tab = this.records.find((record): record is SideTab => record.kind === "sidechat" && record.id === this.activeId);
    return tab?.chat ?? null;
  }

  /** Close it if open, otherwise open it back to the tab that was showing. */
  toggle() {
    if (this.opened) this.close();
    else this.open();
  }

  focusSideChat() {
    if (this.bridgeSide) return;
    this.open("sidechat");
  }

  /**
   * The window as the phone's live view wants it: where it sits, the part the
   * page's own browser view covers, and the tab strip so the phone can switch.
   * Null while the window is closed, or too small to be worth streaming.
   */
  phoneView(): PhonePanelView | null {
    if (!this.opened) return null;
    const rect = this.node.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return null;
    const active = this.records.find((record) => record.id === this.activeId) ?? null;
    const tab = active && active.kind === "browser" ? active : null;
    const showing =
      !!tab && tab.native && tab.id === this.paneOwnerTab && !this.nativeObscured && !this.paneHeld;
    let stage: PhonePanelView["stage"] = null;
    if (showing && tab) {
      // The same rectangle the native view is given, so the phone's picture
      // puts the page exactly where the app paints it.
      const screen = this.layoutDevice(tab, tab.stage.getBoundingClientRect());
      stage = { x: screen.left, y: screen.top, width: screen.width, height: screen.height };
    }
    return {
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      stage,
      tabs: this.viewRecords().map((record) => ({
        id: record.id,
        kind: record.kind,
        label:
          record.labelEl.textContent?.trim() ||
          (record.kind === "sidechat" ? "Side chat" : record.kind === "project" ? "Project" : "Browser"),
        active: record.id === this.activeId
      }))
    };
  }

  /** Bring one tab forward for the phone's live view; false once it is gone. */
  focusTab(id: string): boolean {
    if (!this.viewRecords().some((record) => record.id === id)) return false;
    if (!this.opened) this.open();
    this.activate(id);
    return true;
  }

  /** For the phone: whether the window shows, whether the AI is paused, and the page. */
  viewedChat(): string | null {
    return this.viewedSession;
  }

  phoneStatus(): { open: boolean; paused: boolean; url: string; title: string } {
    const active = this.records.find((record) => record.id === this.activeId) ?? null;
    const tab = active && active.kind === "browser" ? active : null;
    return {
      open: this.opened,
      paused: this.paused,
      url: tab ? this.currentUrl(tab) : "",
      title: active?.labelEl.textContent?.trim() ?? ""
    };
  }

  /** The phone's Pause AI: the same deliberate pause as the toolbar's, held until Resume. */
  pauseFromPhone() {
    this.pauseForUser(false);
  }

  /** A page pointer spot as a share of the whole window, as the phone's picture shows it. */
  private phoneSpot(point: { x: number; y: number; width?: number; height?: number } | null) {
    const view = this.phoneView();
    if (!view?.stage || !point) return null;
    const scaleX = point.width ? view.stage.width / point.width : 1;
    const scaleY = point.height ? view.stage.height / point.height : 1;
    const fx = (view.stage.x - view.rect.x + point.x * scaleX) / view.rect.width;
    const fy = (view.stage.y - view.rect.y + point.y * scaleY) / view.rect.height;
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) return null;
    return { fx: Math.min(1, Math.max(0, fx)), fy: Math.min(1, Math.max(0, fy)) };
  }

  /** A spot on the phone's picture (a share of the window) as page pixels; null off the page. */
  /**
   * Whether something of the desk's own (a dialog, its backdrop, a menu) sits
   * over the window: the middle and four inner spots must all be the window's.
   */
  phoneCovered(): boolean {
    const rect = this.node.getBoundingClientRect();
    const spots: Array<[number, number]> = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
    return spots.some(([fx, fy]) => {
      const hit = document.elementFromPoint(rect.left + fx * rect.width, rect.top + fy * rect.height);
      return !!hit && !this.node.contains(hit);
    });
  }

  pagePointAt(fx: number, fy: number): { x: number; y: number } | null {
    const view = this.phoneView();
    if (!view?.stage) return null;
    const x = view.rect.x + fx * view.rect.width - view.stage.x;
    const y = view.rect.y + fy * view.rect.height - view.stage.y;
    // Written so a spot that is not a number is outside too.
    if (!(x >= 0 && y >= 0 && x <= view.stage.width && y <= view.stage.height)) return null;
    return { x, y };
  }

  /** Show pages as the owner's own phone (its screen size), or as a desktop again. */
  async phoneDevice(size: { width: number; height: number } | null): Promise<boolean> {
    if (!size) {
      this.setDevice({ id: "desktop", label: "Desktop", width: 0, height: 0, mobile: false });
      return true;
    }
    const list = await this.loadDeviceList();
    const base =
      list.find((item) => item.mobile && item.platform === "android") ?? list.find((item) => item.mobile);
    if (!base) return false;
    if (!this.opened) this.open(undefined, false);
    this.setDevice({
      ...base,
      label: "Your phone",
      width: Math.round(Math.min(Math.max(size.width, 280), 600)),
      height: Math.round(Math.min(Math.max(size.height, 400), 1100))
    });
    return true;
  }

  /**
   * Show which model the side chats run on. The selection itself comes along,
   * so a side chat on the house model wears its working sheen like the desk
   * chat does; the label is only what the header reads.
   */
  setModel(provider: string, model: string) {
    this.modelProvider = provider;
    this.modelId = model;
    this.modelLabelText = modelLabel(provider, model);
    for (const record of this.records) {
      if (record.kind !== "sidechat") continue;
      record.modelEl.textContent = this.modelLabelText;
      record.modelEl.title = this.modelLabelText;
      record.chat.setActiveModel(provider, model);
      record.chat.setContextLimit(model);
    }
  }

  /** The chat on screen now; another session's run works its tab off-screen. */
  setViewedSession(id: string | null) {
    if (id === this.viewedSession) return;
    const previous = this.viewedSession;
    if (previous) this.sessionViews.set(previous, { active: this.activeId });
    // Tabs opened before any chat was on screen go with the first chat shown.
    if (previous === null && id) {
      for (const record of this.records) if (record.owner === null) record.owner = id;
    }
    this.viewedSession = id;
    for (const record of this.records) {
      const own = this.ownedByView(record);
      record.button.hidden = !own;
      if (!own) {
        record.el.hidden = true;
        record.button.classList.remove("active");
      }
    }
    // This chat's own tab comes back - the one it was showing, else its last.
    const own = this.viewRecords();
    const saved = id ? this.sessionViews.get(id) : undefined;
    const target = own.find((record) => record.id === saved?.active) ?? own[own.length - 1] ?? null;
    if (target) {
      this.activate(target.id);
    } else {
      this.activeId = null;
      this.project?.node.classList.remove("open");
    }
    // Keep the panel open on the Code side unless the user explicitly closed it.
    // Switching chats never pauses another session's background browser work.
    const shouldOpen = isPreviewPanelAllowedOpen(this.visibility);
    this.setOpenQuietly(shouldOpen);
    if (!this.opened) this.project?.node.classList.remove("open");
    this.syncLauncher();
    this.syncPaneSurface();
    this.syncActiveDesign();
    this.onClose?.();
  }

  /** Show or hide the panel for a chat switch, without the hand-closing pause. */
  private setOpenQuietly(open: boolean) {
    if (open === this.opened) return;
    if (open) this.silencePages(false);
    this.opened = open;
    this.node.classList.toggle("open", open);
    if (open) {
      this.refitWidth();
      const active = this.records.find((record) => record.id === this.activeId);
      if (active?.kind === "project" && this.project) {
        this.project.node.classList.add("open");
        this.project.onShow();
      }
    } else {
      this.setAddMenuOpen(false);
      this.project?.node.classList.remove("open");
      for (const tab of this.browserTabs()) this.stopDesignPoll(tab);
    }
  }

  /**
   * Whether a session's browser work may surface: it owns the chat on screen,
   * or its own browser tab is already the one showing (a side chat or a tab
   * the user switched to themselves). Any other session works off-screen.
   */
  private sessionIsViewed(session: string | undefined): boolean {
    if (!session) return true;
    if (session === this.viewedSession) return true;
    return this.sessionTab(session)?.id === this.activeId;
  }

  /** Signing out (or in) locks every side chat's composer too. */
  setAuthGate(locked: boolean) {
    this.authGate = locked;
    for (const record of this.records) {
      if (record.kind === "sidechat") record.chat.setAuthGate(locked);
    }
  }

  /** The free month is over: side chats refuse sends like the main composer. */
  setTrialGate(ended: boolean, freeHaiku = false) {
    this.trialGate = ended;
    this.trialFreeHaiku = freeHaiku;
    for (const record of this.records) {
      if (record.kind === "sidechat") record.chat.setTrialGate(ended, freeHaiku);
    }
  }

  /** A side chat's transcript, for a card main.ts adds under its reply. */
  chatOf(sessionId: string): Chat | null {
    const tab = this.records.find(
      (record): record is SideTab => record.kind === "sidechat" && record.sessionId === sessionId
    );
    return tab?.chat ?? null;
  }

  /** Ultra mode's friendlier transcript, mirrored onto every side chat. */
  setUltra(on: boolean) {
    this.ultra = on;
    for (const record of this.records) {
      if (record.kind === "sidechat") record.chat.setUltra(on);
    }
  }

  /** Fast mode's stay-then-fold transcript, mirrored onto every side chat. */
  setFast(on: boolean) {
    this.fast = on;
    for (const record of this.records) {
      if (record.kind === "sidechat") record.chat.setFast(on);
    }
  }

  /** Agentic mode's stay-then-fold transcript, mirrored onto every side chat. */
  private bridgeSide = false;

  setAgentic(on: boolean) {
    this.agentic = on;
    for (const record of this.records) {
      if (record.kind === "sidechat") record.chat.setAgentic(on);
    }
  }

  /** The quiet record of a question a side-chat run asked, once answered. */
  addAnswered(sessionId: string, answered: AnsweredPair[]) {
    const tab = this.records.find(
      (record): record is SideTab =>
        record.kind === "sidechat" && record.sessionId === sessionId
    );
    if (!tab) return;
    tab.chat.addNotice({ kind: "answered", title: "You answered", lines: [], answered });
  }

  /** The composer a side-chat run's question docks above, when its tab is up. */
  askAnchor(sessionId: string): HTMLElement | null {
    const tab = this.records.find(
      (record): record is SideTab =>
        record.kind === "sidechat" && record.sessionId === sessionId
    );
    return tab?.chat.composerBox ?? null;
  }

  private currentUrl(tab: BrowserTab): string {
    // A remote tab's address of record is the page the native view has been
    // following, link clicks included.
    if (tab.native) return tab.nativeUrl || tab.urlInput.value;
    return tab.history[tab.historyIndex] ?? "";
  }

  private syncNav(tab: BrowserTab) {
    // Every page can be shown as a device: a site in the real browser view is
    // emulated whole (size, touch, and an iOS or Android browser), and a
    // project page is laid out at the device's width inside its frame, which
    // is what its responsive layout answers to.
    tab.deviceBtn.hidden = false;
    tab.deviceBtn.classList.toggle("active", !!this.device);
    this.syncLocalDevice(tab);
    if (tab.native) {
      // The view owns its own stack, so the pane cannot know where its edges
      // are; leave both buttons live and let the view decide.
      tab.backBtn.disabled = false;
      tab.forwardBtn.disabled = false;
      return;
    }
    tab.backBtn.disabled = tab.historyIndex <= 0;
    tab.forwardBtn.disabled = tab.historyIndex >= tab.history.length - 1;
  }

  /** Navigate a browser tab, recording the hop in its own history stack. */
  async navigate(tab: BrowserTab, rawUrl: string) {
    const url = normalizeUrl(rawUrl);
    if (!url) return;
    await this.loadUrl(tab, url);
    tab.history = tab.history.slice(0, tab.historyIndex + 1);
    tab.history.push(url);
    tab.historyIndex = tab.history.length - 1;
    this.syncNav(tab);
  }

  /**
   * Load a remote page or a project file into a tab. A website goes into the
   * pane's real browser view - any address loads and can be driven, which an
   * iframe could never promise; a project file keeps the same-origin frame the
   * pane scripts directly.
   */
  private async loadUrl(tab: BrowserTab, url: string) {
    tab.urlInput.value = url;
    const remote = /^https?:/i.test(url);
    if (!remote) {
      if (this.paneOwnerTab === tab.id) {
        this.paneOwnerTab = null;
        this.hideNative();
      }
      tab.native = false;
      tab.parkedSrc = undefined;
      tab.hint.hidden = true;
      tab.pagePath = "";
      tab.frame.setAttribute("sandbox", FRAME_SANDBOX);
      tab.frame.removeAttribute("srcdoc");
      try {
        tab.frame.src = url;
      } catch {
        /* the frame will surface its own error page */
      }
      this.label(tab, url);
      this.syncPaneSurface();
      this.syncNav(tab);
      return;
    }
    tab.pagePath = "";
    tab.hint.hidden = true;
    tab.hintOpen.hidden = true;
    const rect = tab.stage.getBoundingClientRect();
    const before = this.nativeUrl;
    try {
      await api.paneBrowserOpen(
        url,
        rect.left + PANE_GRIP,
        rect.top,
        Math.max(rect.width - PANE_GRIP, 1),
        Math.max(rect.height, 1)
      );
      tab.native = true;
      // A navigation event may have arrived while the view was opening, with
      // the address the browser settled on (https, redirects, trailing slash);
      // prefer it over the raw text that was typed.
      tab.nativeUrl = this.nativeUrl && this.nativeUrl !== before ? this.nativeUrl : url;
      this.nativeUrl = tab.nativeUrl;
      this.nativeShown = true;
      // The page that just loaded belongs to this tab now.
      this.paneOwnerTab = tab.id;
      // A resize drag can be in progress and the view opens shown; hand it back
      // to the settle pass so it reappears at the right size.
      if (this.paneHeld) this.hideNative();
      this.label(tab, tab.nativeUrl);
      tab.frame.setAttribute("sandbox", FRAME_SANDBOX);
      tab.frame.removeAttribute("srcdoc");
      tab.frame.removeAttribute("src");
    } catch (error) {
      // The runtime refused the child view: fall back to the frame and be
      // honest about what a blank page means, rather than showing nothing.
      void api.debugLog(`native browser view failed: ${String(error)}`);
      tab.native = false;
      tab.hint.hidden = false;
      tab.hintOpen.hidden = false;
      tab.hintText.textContent =
        "If this page stays blank, the site blocks embedding - open it in your browser instead.";
      tab.frame.setAttribute("sandbox", FRAME_SANDBOX);
      tab.frame.removeAttribute("srcdoc");
      try {
        tab.frame.src = url;
      } catch {
        /* the frame will surface its own error page */
      }
      this.label(tab, url);
    }
    this.syncPaneSurface();
    this.syncNav(tab);
  }

  /** The tab label mirrors the host, exactly like a browser tab. */
  private label(tab: BrowserTab, url: string) {
    try {
      const host = new URL(url).host || url;
      tab.labelEl.textContent = host.length > 20 ? `${host.slice(0, 19)}...` : host;
      tab.button.title = url;
    } catch {
      /* keep the previous label when the URL cannot be parsed */
    }
  }

  private goBack(tab: BrowserTab) {
    if (tab.native) {
      void api.paneBrowserHistory("back").catch(() => {});
      return;
    }
    if (tab.historyIndex <= 0) return;
    tab.historyIndex -= 1;
    void this.loadUrl(tab, tab.history[tab.historyIndex]);
  }

  private goForward(tab: BrowserTab) {
    if (tab.native) {
      void api.paneBrowserHistory("forward").catch(() => {});
      return;
    }
    if (tab.historyIndex >= tab.history.length - 1) return;
    tab.historyIndex += 1;
    void this.loadUrl(tab, tab.history[tab.historyIndex]);
  }

  private reload(tab: BrowserTab) {
    if (tab.native) {
      void api.paneBrowserHistory("reload").catch(() => {});
      return;
    }
    const url = this.currentUrl(tab);
    if (url) tab.frame.src = url;
  }

  /** Navigate an existing browser tab, or add one, then load the URL. */
  /**
   * A browser tab that belongs to the user rather than a chat's run - the
   * last user tab if there is one, else the last browser tab at all. Session
   * tabs are only a fallback so a user action never hijacks a page a run is
   * driving.
   */
  private userBrowserTab(): BrowserTab {
    const sessionTabIds = new Set(this.sessionTabs.values());
    const browsers = this.browserTabs().filter((tab) => this.ownedByView(tab));
    return (
      [...browsers].reverse().find((tab) => !sessionTabIds.has(tab.id)) ??
      browsers[browsers.length - 1] ??
      (this.createTab("browser") as BrowserTab)
    );
  }

  /**
   * A dev server the AI started printed its address: show it in the browser,
   * ready for Design mode. A tab already on that server is left alone (a
   * re-read of the same output, or the user already browsing it).
   */
  /** The user closed the panel: opens nobody clicked for leave it closed. */
  get closedByUser(): boolean {
    return !this.visibility.userWantsOpen;
  }

  async openDevServer(url: string, session?: string) {
    // Another chat's server, or a panel the user closed: nothing opens by itself.
    if (!this.sessionIsViewed(session) || this.closedByUser) return;
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    if (!/^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return;
    if (this.browserTabs().some((tab) => this.currentUrl(tab).startsWith(origin))) return;
    await this.openUrl(url);
  }

  async openUrl(url: string) {
    const tab = this.userBrowserTab();
    this.open();
    this.activate(tab.id, true);
    await this.navigate(tab, url);
  }

  /** Open or navigate a Bridge chat's own browser tab without hijacking user tabs (C15). */
  async openBridgeUrl(sessionId: string, url: string, devServer = false) {
    if (devServer) {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return;
      }
      if (!/^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return;
      if (this.browserTabs().some((t) => this.ownedByView(t) && this.currentUrl(t).startsWith(origin))) return;
    }
    const tabId = this.sessionTabs.get(sessionId);
    let tab = tabId ? this.browserTabs().find((t) => t.id === tabId && !t.scene) : undefined;
    if (!tab) {
      tab = this.createTab("browser", sessionId) as BrowserTab;
      this.sessionTabs.set(sessionId, tab.id);
    }
    if (this.ownedByView(tab)) {
      this.open();
      this.activate(tab.id, !devServer);
    }
    await this.navigate(tab, url);
  }

  /**
   * A motion-video scene a run just wrote, live in its chat's pane: the scene
   * player (fileserver.rs) plays it through its own contract with a scrubber,
   * and reloads it whenever the run rewrites the file - so one tab per scene,
   * and a later write leaves that tab alone. Another chat's scene waits in
   * its own tab until that chat is on screen.
   */
  async showScene(session: string, path: string) {
    const origin = await this.previewOrigin();
    const route = (await api.previewRoute(path).catch(() => null))?.replace(/\\/g, "/");
    if (!origin || !route) return;
    if (this.browserTabs().some((tab) => tab.owner === session && tab.scene === route)) return;
    const tab = this.createTab("browser", session) as BrowserTab;
    tab.scene = route;
    // Shown without taking the focus: the user may be typing the next ask.
    // A panel the user closed keeps the tab waiting inside it.
    if (this.ownedByView(tab) && !this.closedByUser) this.open(undefined, false);
    await this.navigate(tab, `${origin}/__scene-player?scene=${encodeURIComponent(route)}`);
    const run = route.split("/").slice(-2, -1)[0] ?? "scene";
    tab.labelEl.textContent = `Scene ${run}`;
    tab.button.title = `${route} - plays live as the run builds it`;
  }

  /**
   * Live preview: the AI just changed files in the open project, so every
   * browser tab showing one of its pages reloads. A dev server reloads itself
   * (hot reload) and a video scene has its own player, so both are left alone.
   */
  async refreshProjectPages() {
    const origin = await this.previewOrigin();
    if (!origin) return;
    for (const tab of this.browserTabs()) {
      if (!tab.scene && servedHere(this.currentUrl(tab), origin)) this.reload(tab);
    }
  }

  /** Pick a dedicated tab for previewing a project file without hijacking external websites. */
  private projectPreviewTab(): BrowserTab {
    const own = this.browserTabs().filter((tab) => this.ownedByView(tab));
    const candidates = own.map((tab) => ({
      id: tab.id,
      scene: tab.scene,
      pagePath: tab.pagePath,
      native: tab.native,
      historyLength: tab.history.length,
      url: this.currentUrl(tab),
      urlInput: tab.urlInput.value
    }));
    const matchId = pickProjectPreviewTab(candidates, this.previewBaseUrl, servedHere);
    const existing = matchId ? own.find((tab) => tab.id === matchId) : undefined;
    return existing ?? (this.createTab("browser") as BrowserTab);
  }

  /** One-click preview of the project's own index.html (or public/index.html), if it has one. */
  async previewProject() {
    // Bridge: the chat's own dev server is the project as it really runs.
    const live = this.bridgeSide ? this.localServers.find((server) => server.mine) : undefined;
    if (live) return this.openUrl(live.url);
    await this.previewProjectFile("index.html", true);
  }

  /** Preview a project HTML file in a dedicated browser tab. */
  async previewProjectFile(path: string, fallbackPublic = false) {
    await this.previewOrigin();
    const tab = this.projectPreviewTab();
    this.open();
    this.activate(tab.id, true);
    try {
      await this.showProjectPage(tab, path);
    } catch (error) {
      if (fallbackPublic && path === "index.html") {
        const message = String(error);
        if (!message.includes("no project open") && /does not exist|no such file/i.test(message)) {
          try {
            await this.showProjectPage(tab, "public/index.html");
            return;
          } catch {
            /* fall through to the helpful message below */
          }
        }
      }
      if (this.paneOwnerTab === tab.id) {
        this.paneOwnerTab = null;
        this.hideNative();
      }
      tab.native = false;
      tab.nativeUrl = "";
      tab.pagePath = "";
      tab.frame.removeAttribute("src");
      tab.frame.removeAttribute("srcdoc");
      const blankLabel = this.uniqueLabel("New tab");
      tab.labelEl.textContent = blankLabel;
      tab.button.title = blankLabel;
      this.syncPaneSurface();
      const noProject = !this.project?.getProjectPath() || String(error).includes("no project open");
      tab.hint.hidden = false;
      tab.hintOpen.hidden = true;
      tab.hintText.textContent = noProject
        ? "Open a project folder to preview its homepage, or enter any URL above."
        : path === "index.html"
          ? "No index.html found in this project. Start a dev server and enter its URL above (e.g. localhost:5173)."
          : `Cannot preview ${path} (${String(error)}).`;
      tab.urlInput.focus();
    }
  }


  private async installBrowserBridge() {
    // The preview origin is known as soon as the app starts, so a project page
    // opened later loads straight from it.
    void this.previewOrigin();
    try {
      await listen<BrowserRequest>("browser-request", (event) => {
        void this.handleBrowserRequest(event.payload);
      });
      // A remote page lives in its own view, which navigates on its own; the
      // address bar and tab label follow it from these events.
      await listen<string>("pane-browser-nav", (event) => this.onPaneNav(String(event.payload)));
      await listen<{ on?: boolean; session?: string; action?: string; label?: string | null }>(
        "pane-browser-driving",
        (event) => {
          const session = event.payload?.session;
          this.onPhoneSignal?.({
            type: "step",
            session,
            action: String(event.payload?.action ?? "use"),
            label: typeof event.payload?.label === "string" ? event.payload.label : null
          });
          this.beginDriving(session ? this.sessionTab(session) : null);
          this.endDrivingSoon();
          if (this.sessionIsViewed(session) && !this.opened && !this.paused) {
            this.open(undefined, false);
          }
        }
      );
      // Where the AI's pointer went, as a share of this window, so the phone
      // can ring the spot on its picture.
      await listen<{ x: number; y: number; click?: boolean; width?: number; height?: number }>(
        "pane-browser-pointer",
        (event) => {
          const spot = this.phoneSpot(event.payload);
          if (spot) this.onPhoneSignal?.({ type: "pointer", ...spot, click: !!event.payload?.click });
        }
      );
      await listen("pane-browser-takeover", () => {
        if (this.paused) return;
        this.pauseForUser(true);
      });
    } catch (error) {
      void api.debugLog(`browser bridge failed: ${String(error)}`);
    }
  }

  /**
   * Point the shared native view at a tab's page. The tab must already have a
   * remote page (tab.native + nativeUrl); a tab with nothing of its own yet
   * never takes the view away from the page a user is looking at. Works for a
   * hidden tab too: the view loads the page off-screen so the chat's actions
   * land on it, and stays invisible until the tab is shown.
   */
  private bindPane(tab: BrowserTab) {
    if (!tab.native || !tab.nativeUrl) return;
    this.paneOwnerTab = tab.id;
    if (tab.nativeUrl !== this.nativeUrl) {
      this.nativeUrl = tab.nativeUrl;
      void api.paneBrowserNavigate(tab.nativeUrl).catch(() => {});
    }
    this.syncPaneSurface();
  }

  /**
   * Match the single native view to the visible tab: show it over that tab's
   * stage, point it at that tab's address, or take it away again. The view
   * floats above the app's web content, so every state change comes through
   * here.
   */
  private syncPaneSurface() {
    const active = this.records.find((record) => record.id === this.activeId);
    const tab = active && active.kind === "browser" ? active : null;
    // A project page follows the device here too: this runs on every resize
    // and tab switch, which is exactly when its frame has to be placed again.
    if (tab && !tab.native) this.syncLocalDevice(tab);
    const show =
      !!tab &&
      tab.native &&
      tab.id === this.paneOwnerTab &&
      this.opened &&
      !this.nativeObscured &&
      !this.paneHeld;
    if (!show || !tab) {
      this.hideNative();
      return;
    }
    if (tab.nativeUrl && tab.nativeUrl !== this.nativeUrl) {
      this.nativeUrl = tab.nativeUrl;
      void api.paneBrowserNavigate(tab.nativeUrl).catch(() => {});
    }
    if (!this.nativeShown) {
      this.nativeShown = true;
      void api.paneBrowserVisible(true).catch(() => {});
    }
    const rect = tab.stage.getBoundingClientRect();
    // Where the page's screen goes: the whole stage, or a device's screen in
    // the middle of it. Drawing the frame and placing the view happen together
    // so what the user sees and the rectangle the view is given never drift.
    const screen = this.layoutDevice(tab, rect);
    this.paneScreen = { left: screen.left, top: screen.top, width: screen.width, height: screen.height };
    void api
      .paneBrowserBounds(screen.left, screen.top, screen.width, screen.height)
      .catch(() => {});
    this.applyDevice(screen.width, screen.height);
  }

  /**
   * Decide where the page's screen goes for the active tab, and draw the device
   * frame around it. The native view is only ever as large as the screen
   * itself, so the bezel and the caption stay visible around the page.
   */
  private layoutDevice(
    tab: BrowserTab,
    rect: DOMRect
  ): { left: number; top: number; width: number; height: number } {
    // Leave the panel's left-edge grip uncovered: the view would sit on top of
    // it, and the panel could never be resized while a site is showing.
    const left = rect.left + PANE_GRIP;
    const fullWidth = Math.max(rect.width - PANE_GRIP, 1);
    if (!this.device) {
      tab.deviceFrame.hidden = true;
      return { left, top: rect.top, width: fullWidth, height: Math.max(rect.height, 1) };
    }
    // The device asks for its own size and the stage gives what it has. A
    // smaller viewport beats a scaled-down page: media queries answer honestly
    // and the page's pixels stay 1:1 with the screen.
    const width = Math.max(
      Math.round(Math.min(this.device.width, fullWidth - DEVICE_MARGIN * 2)),
      1
    );
    const height = Math.max(
      Math.round(Math.min(this.device.height, rect.height - DEVICE_MARGIN * 2 - DEVICE_LABEL_H)),
      1
    );
    const screenLeft = Math.round(left + (fullWidth - width) / 2);
    const screenTop = Math.round(rect.top + Math.max((rect.height - DEVICE_LABEL_H - height) / 2, 0));
    tab.deviceShell.style.padding = `${DEVICE_BEZEL}px`;
    tab.deviceScreen.style.width = `${width}px`;
    tab.deviceScreen.style.height = `${height}px`;
    tab.deviceFrame.style.left = `${screenLeft - rect.left - DEVICE_BEZEL}px`;
    tab.deviceFrame.style.top = `${screenTop - rect.top - DEVICE_BEZEL}px`;
    tab.deviceFrame.hidden = false;
    const fitted = width !== this.device.width || height !== this.device.height;
    const size = `${width} x ${height}`;
    tab.deviceLabel.textContent = fitted
      ? `${this.device.label} - ${size}, fitted to the panel`
      : `${this.device.label} - ${size}`;
    return { left: screenLeft, top: screenTop, width, height };
  }

  /**
   * Tell the native view which device to be. Only real changes reach the
   * protocol: following a resize drag or switching tabs must not restart the
   * emulation, which would reload the page's metrics every frame.
   */
  private applyDevice(width: number, height: number) {
    const wanted = this.device
      ? { id: this.device.id, width: Math.round(width), height: Math.round(height) }
      : { id: "desktop", width: 0, height: 0 };
    const applied = this.deviceApplied;
    if (
      applied &&
      applied.id === wanted.id &&
      applied.width === wanted.width &&
      applied.height === wanted.height
    ) {
      return;
    }
    this.deviceApplied = wanted;
    void api.paneBrowserDevice(wanted.id, wanted.width, wanted.height).catch((error) => {
      void api.debugLog(`device view failed: ${String(error)}`);
    });
  }

  /**
   * Put a project page (the in-app frame, not the real browser view) into the
   * device frame: the page gets the device's width and height, fitted to the
   * panel the same way a site is, so its media queries answer as they would on
   * the phone. With no device the frame goes back to filling the stage.
   */
  private syncLocalDevice(tab: BrowserTab) {
    const frame = tab.frame;
    const reset = () => {
      tab.stage.classList.remove("device-on");
      for (const property of ["position", "left", "top", "width", "height", "z-index", "border-radius", "flex"]) {
        frame.style.removeProperty(property);
      }
    };
    if (tab.native) {
      // The real view draws its own device frame; the in-app frame is idle.
      reset();
      return;
    }
    if (!this.device) {
      tab.deviceFrame.hidden = true;
      reset();
      return;
    }
    const rect = tab.stage.getBoundingClientRect();
    // A tab that is not on screen has no size yet; it is placed when shown.
    if (rect.width < 2 || rect.height < 2) return;
    const screen = this.layoutDevice(tab, rect);
    tab.stage.classList.add("device-on");
    frame.style.position = "absolute";
    frame.style.left = `${screen.left - rect.left}px`;
    frame.style.top = `${screen.top - rect.top}px`;
    frame.style.width = `${screen.width}px`;
    frame.style.height = `${screen.height}px`;
    // Above the frame's bezel, below the takeover vignette and the pointer.
    frame.style.zIndex = "4";
    frame.style.borderRadius = "14px";
    frame.style.flex = "none";
  }

  /** Where a project page's frame sits inside its stage: 0,0 unless a device
   *  view has moved it into a phone's screen. */
  private frameOffset(tab: BrowserTab): { x: number; y: number } {
    if (tab.native) return { x: 0, y: 0 };
    const frame = tab.frame.getBoundingClientRect();
    const stage = tab.stage.getBoundingClientRect();
    return { x: frame.left - stage.left, y: frame.top - stage.top };
  }

  /** Choose the device every page in the pane is shown as from now on. */
  private setDevice(device: PaneDevice) {
    this.device = device.mobile ? device : null;
    // The next sync re-measures the stage and applies the whole thing again.
    this.deviceApplied = null;
    this.paintDevice();
    for (const tab of this.browserTabs()) this.syncLocalDevice(tab);
    this.syncPaneSurface();
  }

  /** Keep every browser tab's toggle in step with the panel's device. */
  private paintDevice() {
    const label = this.device?.label;
    for (const tab of this.browserTabs()) {
      tab.deviceBtn.classList.toggle("active", !!label);
      tab.deviceBtn.title = label
        ? `Device view: ${label}. Click to switch device.`
        : "Device view: show this page as a phone or tablet";
    }
  }

  private async loadDeviceList(): Promise<PaneDevice[]> {
    if (!this.deviceList) {
      try {
        this.deviceList = await api.paneBrowserDevices();
      } catch (error) {
        void api.debugLog(`device list failed: ${String(error)}`);
        this.deviceList = [];
      }
    }
    return this.deviceList;
  }

  /** Open the device menu under its toolbar button, or close it again. */
  private async toggleDeviceMenu(tab: BrowserTab) {
    if (this.deviceMenu) {
      this.closeDeviceMenu();
      return;
    }
    const list = await this.loadDeviceList();
    if (this.deviceMenu || !list.length) return;
    const menu = document.createElement("div");
    menu.className = "device-menu";
    menu.setAttribute("role", "menu");
    const current = this.device?.id ?? "desktop";
    const heading = (text: string) => {
      const label = document.createElement("div");
      label.className = "device-menu-heading";
      label.textContent = text;
      menu.appendChild(label);
    };
    let lastPlatform = "";
    for (const item of list) {
      const platform = item.platform ?? (item.mobile ? "android" : "desktop");
      if (platform !== lastPlatform && platform !== "desktop") {
        heading(platform === "ios" ? "iOS - iPhone and iPad" : "Android");
      }
      lastPlatform = platform;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "device-menu-row";
      row.setAttribute("role", "menuitemradio");
      const active = item.id === current;
      row.classList.toggle("active", active);
      row.setAttribute("aria-checked", String(active));
      row.appendChild(icon(item.mobile ? "phone" : "panel", 14));
      const name = document.createElement("span");
      name.className = "device-menu-name";
      name.textContent = item.label;
      row.appendChild(name);
      const size = document.createElement("span");
      size.className = "device-menu-size";
      size.textContent = item.mobile ? `${item.width} x ${item.height}` : "full width";
      row.appendChild(size);
      row.addEventListener("click", () => {
        this.closeDeviceMenu();
        this.setDevice(item);
      });
      menu.appendChild(row);
    }
    // Appended to the body, where the obscuring watcher sees it and steps the
    // native view aside: the view floats above the app, menu included.
    document.body.appendChild(menu);
    const anchor = tab.deviceBtn.getBoundingClientRect();
    const size = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.right - size.width, window.innerWidth - size.width - 8));
    const below = anchor.bottom + 6;
    const top =
      below + size.height <= window.innerHeight - 8
        ? below
        : Math.max(8, anchor.top - size.height - 6);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    this.deviceMenu = menu;
    document.addEventListener("mousedown", this.onDeviceMenuDown, true);
    document.addEventListener("keydown", this.onDeviceMenuKey, true);
  }

  /** A click anywhere but the menu or its toggle puts the menu away. */
  private onDeviceMenuDown = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target) return;
    if (this.deviceMenu?.contains(target)) return;
    // The toggle's own click handler looks after itself, or the menu would
    // close here and reopen immediately.
    if (target.closest(".browser-device")) return;
    this.closeDeviceMenu();
  };

  private onDeviceMenuKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.closeDeviceMenu();
  };

  private closeDeviceMenu() {
    if (!this.deviceMenu) return;
    this.deviceMenu.remove();
    this.deviceMenu = null;
    document.removeEventListener("mousedown", this.onDeviceMenuDown, true);
    document.removeEventListener("keydown", this.onDeviceMenuKey, true);
  }

  private hideNative() {
    if (!this.nativeShown) return;
    this.nativeShown = false;
    void api.paneBrowserVisible(false).catch(() => {});
  }

  private unloadNative() {
    this.hideNative();
    if (this.browserTabs().some((tab) => tab.native)) {
      this.nativeUrl = BLANK_PAGE;
      void api.paneBrowserNavigate(BLANK_PAGE).catch(() => {});
    } else {
      this.nativeUrl = null;
      void api.paneBrowserClose().catch(() => {});
    }
  }

  /** Coalesce the flood of resize callbacks into one measured sync per frame. */
  private queuePaneBounds() {
    if (this.boundsFrame) return;
    this.boundsFrame = window.requestAnimationFrame(() => {
      this.boundsFrame = 0;
      const now = Date.now();
      const dragging = now - this.paneSizedMs < PANE_RESIZE_GAP_MS;
      this.paneSizedMs = now;
      if (dragging) this.holdPaneForResize();
      else this.syncPaneSurface();
    });
  }

  /**
   * Hide the live page while its room keeps changing and leave it at its old
   * size: resizing it every frame is the work that drops frames. It comes back
   * once, at the size the drag settled on. The stage it leaves behind is the
   * panel's own background, so the pause reads as quiet, not broken.
   */
  private holdPaneForResize() {
    if (!this.paneHeld) {
      this.paneHeld = true;
      this.node.classList.add("pane-resizing");
      this.hideNative();
    }
    if (this.paneSettleTimer) window.clearTimeout(this.paneSettleTimer);
    this.paneSettleTimer = window.setTimeout(() => {
      this.paneSettleTimer = 0;
      this.paneHeld = false;
      this.node.classList.remove("pane-resizing");
      this.syncPaneSurface();
    }, PANE_RESIZE_SETTLE_MS);
  }

  /** A modal, the lightbox, a menu, the update card or the brain floats over the
   *  pane, so the view steps aside (a native view always paints above the page). */
  private syncPaneObscured() {
    const obscured = !!document.querySelector(
      ".modal-overlay:not(.hidden), .image-lightbox, .device-menu, .update-gate, .brain-view:not([hidden]), .pw-add-menu:not(.hidden), .appearance-pop, .uw-backdrop"
    );
    if (obscured === this.nativeObscured) return;
    this.nativeObscured = obscured;
    this.syncPaneSurface();
  }

  /** A navigation inside the native view keeps its tab's address in step. */
  private onPaneNav(raw: string) {
    const url = String(raw ?? "");
    // The empty page a closed tab leaves in the view belongs to no tab.
    if (!url || url === BLANK_PAGE) return;
    this.nativeUrl = url;
    const owner = this.records.find(
      (record): record is BrowserTab =>
        record.kind === "browser" && record.id === this.paneOwnerTab
    );
    const active = this.records.find((record) => record.id === this.activeId);
    const tab =
      owner ??
      (active && active.kind === "browser" && (active.native || !active.pagePath)
        ? active
        : this.browserTabs().find((candidate) => candidate.native));
    if (!tab) return;
    this.paneOwnerTab = tab.id;
    tab.native = true;
    tab.nativeUrl = url;
    tab.urlInput.value = url;
    const projectPath = this.projectPathUnder(url);
    if (projectPath) {
      this.labelProjectPage(tab, projectPath);
    } else {
      tab.pagePath = "";
      this.label(tab, url);
    }
    this.syncNav(tab);
  }

  /** Perform one computer-use action and hand the answer back to the tool. */
  private async handleBrowserRequest(request: BrowserRequest) {
    const action = String(request?.action ?? "").trim().toLowerCase();
    // Looking at the page is quiet and stays allowed even while the user has
    // the pane, so the model can still see where things stand.
    const visible = action !== "read" && action !== "current";
    const mutating =
      action === "open" ||
      action === "click" ||
      action === "type" ||
      action === "press" ||
      action === "scroll" ||
      action === "hover" ||
      action === "drag" ||
      action === "sequence";
    // The turn just passed to this chat: the page view points at its own tab,
    // and the tab comes to the front only when this chat is the one on screen -
    // a background chat keeps working its page where nobody is looking.
    if (action === "claim") {
      try {
        await this.claimSessionTab(request.session, this.sessionIsViewed(request.session));
        await api.browserResult(request.id, true, {});
      } catch (error) {
        await api.browserResult(request.id, false, null, String(error)).catch(() => {});
      }
      return;
    }
    try {
      if (!action) throw new Error("the browser request named no action");
      if (mutating && this.paused) {
        throw new Error(
          "the user is using the browser pane right now, so that action was not sent. Tell them what you were about to do and wait for their go-ahead - they can hand the page back by pressing Resume in the pane or sending you a message; looking at the page still works meanwhile"
        );
      }
      const viewed = this.sessionIsViewed(request.session);
      const tab = this.ensureBrowserTab(request.session, viewed);
      if (visible) {
        this.beginDriving(tab);
        // Another session's work never opens the pane: it keeps running in
        // its own tab, out of the user's way.
        if (viewed) this.open(undefined, false);
        this.onPhoneSignal?.({
          type: "step",
          session: request.session,
          action,
          label: phoneLabel(action, request.args)
        });
      }
      let result: any;
      switch (action) {
        case "open":
          result = await this.actOpen(tab, request.args);
          break;
        case "read":
          result = this.actRead(tab, request.args);
          break;
        case "click":
          result = await this.actClick(tab, request.args);
          break;
        case "type":
          result = await this.actType(tab, request.args);
          break;
        case "press":
          result = await this.actPress(tab, request.args);
          break;
        case "scroll":
          result = await this.actScroll(tab, request.args);
          break;
        case "hover":
          result = await this.actHover(tab, request.args);
          break;
        case "sequence":
          result = await this.actSequence(tab, request.args);
          break;
        case "current":
          result = this.actCurrent(tab);
          break;
        case "screenshot":
          result = await this.actScreenshot(tab, request.args);
          break;
        case "inspect":
          result = await this.actInspect(request.args);
          break;
        default:
          throw new Error(`the browser pane cannot "${action}"`);
      }
      await api.browserResult(request.id, true, result ?? {});
    } catch (error) {
      await api.browserResult(request.id, false, null, String(error)).catch(() => {});
    } finally {
      if (visible) this.endDrivingSoon();
    }
  }

  /** A chat's own browser tab, if it still has one open. */
  private sessionTab(session: string | undefined): BrowserTab | null {
    if (!session) return null;
    const id = this.sessionTabs.get(session);
    return (
      this.records.find(
        (record): record is BrowserTab => record.kind === "browser" && record.id === id
      ) ?? null
    );
  }

  /**
   * The turn passed to a chat: the shared page view re-points at its own tab's
   * page, whether or not that tab is on screen. `show` additionally brings the
   * tab to the front; a background chat's page loads hidden so its actions
   * still land on it.
   */
  private async claimSessionTab(session: string | undefined, show: boolean) {
    const tab = this.sessionTab(session);
    if (!tab) return;
    const switching = tab.native && !!tab.nativeUrl && tab.nativeUrl !== this.nativeUrl;
    this.bindPane(tab);
    if (show && this.activeId !== tab.id) this.activate(tab.id);
    // The one real page view reloads this tab's address when it takes over
    // from another chat's tab; give the page a moment before anything is done.
    if (switching) await new Promise((resolve) => window.setTimeout(resolve, 1200));
  }

  /**
   * The tab a chat works in. A chat gets a tab of its own the first time it
   * uses the browser and keeps it; it never borrows another chat's tab or the
   * tab the user has open. Without a session (an older caller) it falls back
   * to the active browser tab, as before. `show` is false for a chat working
   * off-screen: its tab is claimed and used, but stays in the background.
   */
  private ensureBrowserTab(session: string | undefined, show = true): BrowserTab {
    if (session) {
      const own = this.sessionTab(session);
      if (own) {
        this.bindPane(own);
        if (show && this.activeId !== own.id) this.activate(own.id);
        return own;
      }
      // The tab belongs to the chat whose run opened it.
      const created = this.createTab("browser", session) as BrowserTab;
      created.button.title = "This chat's browser tab";
      this.sessionTabs.set(session, created.id);
      if (show) this.activate(created.id);
      return created;
    }
    return this.activeBrowserTab();
  }

  /** The pane the AI works in: the active tab when it is a browser, else the last. */
  private activeBrowserTab(): BrowserTab {
    const active = this.records.find(
      (record): record is BrowserTab => record.kind === "browser" && record.id === this.activeId
    );
    if (active) return active;
    const existing = [...this.viewRecords()]
      .reverse()
      .find((record): record is BrowserTab => record.kind === "browser");
    if (existing) {
      this.activate(existing.id);
      return existing;
    }
    const created = this.createTab("browser") as BrowserTab;
    this.activate(created.id);
    return created;
  }

  private browserTabs(): BrowserTab[] {
    return this.records.filter((record): record is BrowserTab => record.kind === "browser");
  }

  /** Show the AI is in the pane: the vignette closes in, pointer shield up. */
  private beginDriving(tab?: BrowserTab | null) {
    window.clearTimeout(this.driveTimer);
    this.driving = true;
    // Only the working tab takes the decorations: a chat driving off-screen
    // must not light up the page the user is browsing.
    if (tab) {
      this.setDriving(tab, true);
      return;
    }
    for (const item of this.browserTabs()) this.setDriving(item, true);
  }

  /** Hold the outline briefly after the last action so it does not flicker. */
  private endDrivingSoon() {
    window.clearTimeout(this.driveTimer);
    this.driveTimer = window.setTimeout(() => {
      this.driving = false;
      for (const tab of this.browserTabs()) this.setDriving(tab, false);
      void api.paneBrowserRelease().catch(() => {});
    }, DRIVE_LINGER_MS);
  }

  private setDriving(tab: BrowserTab, on: boolean) {
    tab.glow.classList.toggle("on", on && !this.paused);
    tab.shield.hidden = !on || this.paused;
    tab.cursor.classList.toggle("on", on);
    // For a remote tab the decorations live inside the page itself, so the
    // toolbar chip is the one piece of the picture the user always sees.
    this.setStatus(tab, this.paused ? "Paused" : on ? "Using browser" : "");
  }

  /**
   * The user reached into the pane: hand it over. An automatic takeover is
   * temporary -- it lapses so an incidental click or scroll cannot strand the
   * run -- while the toolbar's Pause is deliberate and waits for Resume.
   */
  private pauseForUser(auto = false) {
    this.paused = true;
    window.clearTimeout(this.pauseTimer);
    this.pauseTimer = auto
      ? window.setTimeout(() => this.resumeControl(), PAUSE_HOLD_MS)
      : 0;
    void api.paneBrowserPaused(true).catch(() => {});
    void api.paneBrowserOverlay(false).catch(() => {});
    for (const tab of this.browserTabs()) {
      tab.shield.hidden = true;
      tab.pauseBar.hidden = false;
      tab.glow.classList.remove("on");
      tab.cursor.classList.remove("on");
      this.paintPause(tab);
      this.setStatus(tab, "Paused");
    }
    this.onPhoneSignal?.({ type: "state" });
  }

  resumeControl() {
    window.clearTimeout(this.pauseTimer);
    this.pauseTimer = 0;
    this.paused = false;
    void api.paneBrowserPaused(false).catch(() => {});
    for (const tab of this.browserTabs()) {
      tab.pauseBar.hidden = true;
      tab.shield.hidden = !this.driving;
      tab.glow.classList.toggle("on", this.driving);
      this.paintPause(tab);
      this.setStatus(tab, this.driving ? "Using browser" : "");
    }
    this.onPhoneSignal?.({ type: "state" });
  }

  /** The toolbar control shows the action a press would perform. */
  private paintPause(tab: BrowserTab) {
    tab.pauseBtn.title = this.paused
      ? "Resume the AI in the pane"
      : "Pause the AI and take the page";
    tab.pauseBtn.replaceChildren(icon(this.paused ? "play" : "pause", 13));
  }

  private setStatus(tab: BrowserTab, text: string) {
    tab.status.textContent = text;
    const active = !!text;
    tab.status.classList.toggle("on", active);
    tab.pauseBtn.hidden = !active;
    tab.stopBtn.hidden = !active;
    tab.voiceBtn.hidden = !active;
  }

  /** The pane's document, or a clear error when the page cannot be scripted. */
  private frameDoc(tab: BrowserTab): Document {
    let doc: Document | null = null;
    try {
      doc = tab.frame.contentDocument ?? null;
    } catch {
      doc = null;
    }
    if (!doc) {
      throw new Error(
        "this page comes from another site, so the app cannot script it. Open a project page with browser_open, or use browser_screenshot for this one"
      );
    }
    return doc;
  }

  private frameTitle(tab: BrowserTab): string {
    try {
      return tab.frame.contentDocument?.title ?? "";
    } catch {
      return "";
    }
  }

  /** Resolve once the frame has loaded, or after a short grace period. */
  private waitForLoad(tab: BrowserTab, timeout = 7_000): Promise<void> {
    const frame = tab.frame;
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        frame.removeEventListener("load", finish);
        resolve();
      };
      const timer = window.setTimeout(finish, timeout);
      frame.addEventListener("load", finish);
    });
  }

  /** Let a freshly loaded page run its first frames before it is inspected. */
  private paintDelay(ms = 110): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  /** Anything that is not a URL is treated as a file inside the project. */
  private projectPagePath(raw: string): string {
    if (/^https?:\/\//i.test(raw)) return "";
    if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(raw)) return "";
    if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(raw)) return "";
    if (/^[a-z]+:\/\//i.test(raw)) return "";
    return raw.replace(/^\.\//, "").replace(/^[\\/]+/, "");
  }

  private async showProjectPage(tab: BrowserTab, path: string) {
    // Reading first also answers "no such file" with a message the pane can
    // show, instead of a blank frame.
    const html = await api.readFilePreview(path);
    const origin = await this.previewOrigin();
    const route = await api.previewRoute(path).catch(() => null);
    if (origin && route) {
      await this.loadServedProjectPage(tab, origin, route);
      return;
    }
    const loaded = this.waitForLoad(tab);
    this.hideNative();
    tab.native = false;
    tab.deviceBtn.hidden = true;
    this.syncPaneSurface();
    // A sandbox change applies from the next load on, so it goes in first.
    tab.frame.setAttribute("sandbox", SRCDOC_SANDBOX);
    tab.frame.removeAttribute("src");
    tab.frame.srcdoc = html;
    tab.urlInput.value = path;
    tab.hint.hidden = true;
    this.labelProjectPage(tab, path);
    await loaded;
    await this.paintDelay();
  }

  private async previewOrigin(): Promise<string> {
    if (this.previewBaseUrl) return this.previewBaseUrl;
    try {
      this.previewBaseUrl = (await api.previewServerUrl()) ?? "";
    } catch {
      this.previewBaseUrl = "";
    }
    return this.previewBaseUrl;
  }

  /** The project-relative path a pane URL points at, when it is one of ours. */
  private projectPathUnder(url: string): string {
    const origin = this.previewBaseUrl;
    if (!origin || !url.startsWith(`${origin}/`)) return "";
    const path = url.slice(origin.length + 1);
    try {
      return decodeURI(path);
    } catch {
      return path;
    }
  }

  private labelProjectPage(tab: BrowserTab, path: string) {
    tab.pagePath = path;
    const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
    tab.labelEl.textContent = name.length > 20 ? `${name.slice(0, 19)}...` : name;
    tab.button.title = path;
  }

  private async loadServedProjectPage(tab: BrowserTab, origin: string, path: string) {
    const route = path
      .split(/[\\/]/)
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/");
    await this.navigate(tab, `${origin}/${route}`);
    if (tab.native) await this.waitForNativeLoad(tab);
    await this.paintDelay();
    this.labelProjectPage(tab, path);
    this.syncNav(tab);
  }

  private async actOpen(tab: BrowserTab, args: any) {
    const raw = String(args?.path ?? args?.url ?? "").trim();
    if (!raw) throw new Error("browser_open needs a url or a project path");
    const attachPage = (out: Record<string, any>) => {
      if (args?.read === false) return out;
      try {
        out.page = this.actRead(tab, { max: 80 });
      } catch {
        /* out-of-origin fallback pages still report open cleanly */
      }
      return out;
    };
    const file = this.projectPagePath(raw);
    if (file) {
      await this.showProjectPage(tab, file);
      const out: Record<string, any> = { path: tab.pagePath, url: "", kind: "project file" };
      return tab.native ? out : attachPage(out);
    }
    // Wait on whichever surface ends up with the page: the same-origin frame
    // if the navigation falls back to it, the native view when it loads there.
    const frameLoad = this.waitForLoad(tab);
    tab.pagePath = "";
    await this.navigate(tab, raw);
    if (tab.native) await this.waitForNativeLoad(tab);
    else await frameLoad;
    await this.paintDelay();
    const out: Record<string, any> = { url: this.currentUrl(tab), path: "", kind: "website" };
    return tab.native ? out : attachPage(out);
  }

  /** Wait for the native view to finish loading, as waitForLoad waits out a frame. */
  private async waitForNativeLoad(tab: BrowserTab, timeout = 10_000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (!tab.native) return;
      try {
        const state = await api.paneBrowserState();
        if (state?.ready) return;
      } catch {
        return;
      }
      await this.paintDelay(60);
    }
  }

  private actRead(tab: BrowserTab, args: any) {
    const doc = this.frameDoc(tab);
    const wanted = Number(args?.max);
    const max = Number.isFinite(wanted) ? Math.min(Math.max(wanted, 10), 400) : 120;
    const body = (doc.body?.innerText ?? "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const text = body.length > 6_000 ? `${body.slice(0, 6_000)}\n...(truncated)` : body;
    return {
      url: this.currentUrl(tab),
      path: tab.pagePath,
      title: doc.title || "",
      text,
      elements: this.interactiveElements(doc, max),
      hint: "Pass an element's selector to browser_click or browser_type; text and x/y also work for clicking. This is a project page, so it cannot be given files; a real page open in the pane can, through browser_upload."
    };
  }

  private elementState(el: Element, doc: Document): {
    label: string;
    theme: string;
    expanded?: boolean;
    pressed?: boolean;
    checked?: boolean;
    open?: boolean;
  } {
    const tag = el.tagName.toLowerCase();
    const label = (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      el.textContent ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    const theme = doc.documentElement?.getAttribute("data-theme") || "";
    const out: {
      label: string;
      theme: string;
      expanded?: boolean;
      pressed?: boolean;
      checked?: boolean;
      open?: boolean;
    } = { label, theme };
    const expanded = el.getAttribute("aria-expanded");
    if (expanded === "true" || expanded === "false") out.expanded = expanded === "true";
    const pressed = el.getAttribute("aria-pressed");
    if (pressed === "true" || pressed === "false") out.pressed = pressed === "true";
    const checked = el.getAttribute("aria-checked");
    if (checked === "true" || checked === "false") {
      out.checked = checked === "true";
    } else if (tag === "input") {
      const type = el.getAttribute("type");
      if (type === "checkbox" || type === "radio") out.checked = Boolean((el as HTMLInputElement).checked);
    }
    if (tag === "summary") {
      const details = el.closest("details") as HTMLDetailsElement | null;
      if (details) out.open = Boolean(details.open);
    }
    return out;
  }

  private interactiveElements(doc: Document, max: number): any[] {
    const selector =
      "a[href], button, input, select, textarea, summary, [role='button'], [role='link'], [role='tab'], [role='switch'], [role='checkbox'], [role='menuitem'], [onclick], [contenteditable='true'], [tabindex]:not([tabindex='-1'])";
    const out: any[] = [];
    for (const node of Array.from(doc.querySelectorAll(selector))) {
      if (out.length >= max) break;
      const el = node as HTMLElement;
      const rect = el.getBoundingClientRect();
      let style: CSSStyleDeclaration | null = null;
      try {
        style = doc.defaultView?.getComputedStyle(el) ?? null;
      } catch {
        style = null;
      }
      const state = this.elementState(el, doc);
      const tag = el.tagName.toLowerCase();
      const entry: any = {
        selector: this.selectorFor(el),
        tag: tag === "input" ? `input[${el.getAttribute("type") || "text"}]` : tag,
        label: state.label,
        visible:
          rect.width > 1 &&
          rect.height > 1 &&
          style?.visibility !== "hidden" &&
          style?.display !== "none",
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2)
      };
      const name = el.getAttribute("name");
      if (name) entry.name = name;
      const value = (el as any).value;
      if (typeof value === "string" && value) entry.value = value.slice(0, 60);
      if ((el as any).disabled) entry.disabled = true;
      if (state.expanded !== undefined) entry.expanded = state.expanded;
      if (state.pressed !== undefined) entry.pressed = state.pressed;
      if (state.checked !== undefined) entry.checked = state.checked;
      if (state.open !== undefined) entry.open = state.open;
      if (tag === "input" && el.getAttribute("type") === "file") {
        // A previewed project page cannot be given files; the note keeps the
        // model from trying to type into this control instead.
        entry.note = "file input - files can only be attached on a real page open in the pane";
      }
      out.push(entry);
    }
    return out;
  }

  /** A short, stable selector the model can hand back to click or type. */
  private selectorFor(el: Element): string {
    const id = el.getAttribute("id");
    if (id && /^[A-Za-z][\w:.-]*$/.test(id)) return `#${id}`;
    const name = el.getAttribute("name");
    if (name) return `${el.tagName.toLowerCase()}[name="${name.replace(/"/g, '\\"')}"]`;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.tagName.toLowerCase() !== "html" && parts.length < 5) {
      const current: Element = node;
      let part = current.tagName.toLowerCase();
      const parent: Element | null = current.parentElement;
      if (parent) {
        const twins = Array.from(parent.children).filter(
          (child) => child.tagName === current.tagName
        );
        if (twins.length > 1) part += `:nth-of-type(${twins.indexOf(current) + 1})`;
      }
      parts.unshift(part);
      const currentId = current.getAttribute("id");
      if (currentId && /^[A-Za-z][\w:.-]*$/.test(currentId)) {
        parts[0] = `#${currentId}`;
        break;
      }
      node = parent;
    }
    return parts.join(" > ");
  }

  /**
   * Resolve a click/type target. `allowText` is off for typing, where `text` is
   * the content to enter rather than a label to search for.
   */
  private findTarget(tab: BrowserTab, args: any, allowText = true): HTMLElement | null {
    const doc = this.frameDoc(tab);
    const selector = typeof args?.selector === "string" ? args.selector.trim() : "";
    if (selector) {
      try {
        const found = doc.querySelector(selector);
        if (found) return found as HTMLElement;
      } catch {
        throw new Error(`"${selector}" is not a valid CSS selector`);
      }
    }
    const name = typeof args?.name === "string" ? args.name.trim() : "";
    if (name) {
      const found =
        doc.querySelector(`[name="${name.replace(/"/g, '\\"')}"]`) ?? doc.getElementById(name);
      if (found) return found as HTMLElement;
    }
    if (allowText) {
      const wanted =
        typeof args?.text === "string" ? args.text.trim().replace(/\s+/g, " ").toLowerCase() : "";
      if (wanted) {
        const found = this.byText(doc, wanted, args?.forScroll === true);
        if (found) return found;
      }
    }
    const x = Number(args?.x);
    const y = Number(args?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return (doc.elementFromPoint(x, y) as HTMLElement | null) ?? null;
    }
    return null;
  }

  /**
   * The most specific element whose own text matches, exact match first. For a
   * scroll, the words in the page itself win over a menu link to them.
   */
  private byText(doc: Document, wanted: string, forScroll = false): HTMLElement | null {
    const unseen = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
    const words = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    // Down from the body, only into children that still hold the words, so a
    // long page stays cheap; where no child holds them, that element does.
    const exact: HTMLElement[] = [];
    const loose: HTMLElement[] = [];
    const stack: Element[] = doc.body ? [doc.body] : [];
    while (stack.length) {
      const el = stack.pop()!;
      let deeper = false;
      for (const child of Array.from(el.children)) {
        if (unseen.has(child.tagName)) continue;
        if (words(child).includes(wanted)) {
          stack.push(child);
          deeper = true;
        }
      }
      if (el === doc.body) continue;
      if (words(el) === wanted) exact.push(el as HTMLElement);
      else if (!deeper) loose.push(el as HTMLElement);
    }
    const shownFirst = (list: HTMLElement[]) => {
      const shown = list.filter((el) => el.getClientRects().length > 0);
      return shown.length ? shown : list;
    };
    // A scroll goes to the words in the page itself - a heading that holds
    // them - before any menu or link that names them.
    const menu = "a, button, nav, header, footer, [role='navigation'], [role='button']";
    const inPage = (list: HTMLElement[]) => list.filter((el) => !el.closest(menu));
    const tiers = forScroll
      ? [inPage(shownFirst(exact)), inPage(shownFirst(loose)), shownFirst(exact), shownFirst(loose)]
      : [shownFirst(exact), shownFirst(loose)];
    const pool = tiers.find((tier) => tier.length);
    if (!pool) return null;
    // For a scroll, a heading first, then the closest wording; then the most
    // specific; between equals, the first on the page.
    const heading = (el: Element) => (el.closest("h1, h2, h3, h4, h5, h6") ? 1 : 0);
    pool.sort(
      (a, b) =>
        (forScroll ? heading(b) - heading(a) || words(a).length - words(b).length : 0) ||
        a.querySelectorAll("*").length - b.querySelectorAll("*").length ||
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    );
    const best = pool[0];
    if (forScroll) return best;
    return (
      (best.closest(
        "button, a, summary, [role='button'], [role='tab'], [role='switch'], [role='checkbox'], [role='menuitem'], input, select, textarea"
      ) as HTMLElement) ?? best
    );
  }

  /** A real click sequence at real coordinates, built in the page's own realm. */
  private dispatchMouse(
    tab: BrowserTab,
    target: HTMLElement,
    x: number,
    y: number,
    doc: Document,
    button = 0,
    clicks = 1
  ) {
    const view = (doc.defaultView ?? window) as PageWindow;
    const base: any = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view,
      clientX: x,
      clientY: y,
      button
    };
    // The `buttons` mask each button holds down: left 1, right 2, middle 4.
    const held = button === 2 ? 2 : button === 1 ? 4 : 1;
    target.dispatchEvent(new view.MouseEvent("mouseover", { ...base, buttons: 0 }));
    target.dispatchEvent(new view.MouseEvent("mouseenter", { ...base, bubbles: false, buttons: 0 }));
    target.dispatchEvent(new view.MouseEvent("mousemove", { ...base, buttons: 1 }));
    let click: MouseEvent | null = null;
    for (let detail = 1; detail <= clicks; detail++) {
      target.dispatchEvent(new view.MouseEvent("mousedown", { ...base, buttons: held, detail }));
      if (detail === 1) {
        try {
          target.focus?.();
        } catch {
          /* some elements refuse focus; that is fine */
        }
      }
      target.dispatchEvent(new view.MouseEvent("mouseup", { ...base, buttons: 0, detail }));
      if (button === 0) {
        click = new view.MouseEvent("click", { ...base, buttons: 0, detail });
        target.dispatchEvent(click);
        if (detail === 2) target.dispatchEvent(new view.MouseEvent("dblclick", { ...base, buttons: 0, detail }));
      } else {
        // Chrome's own order: auxclick, then the context menu's event.
        target.dispatchEvent(new view.MouseEvent("auxclick", { ...base, buttons: 0, detail }));
        if (button === 2) {
          target.dispatchEvent(new view.MouseEvent("contextmenu", { ...base, buttons: 0, detail: 0 }));
        }
      }
    }
    // A synthetic click does not follow links on its own, so do that here.
    const anchor = target.closest?.("a[href]") as HTMLAnchorElement | null;
    if (anchor && click && !click.defaultPrevented) {
      const href = anchor.getAttribute("href") ?? "";
      if (href && !href.startsWith("#") && anchor.href) void this.navigate(tab, anchor.href);
    }
  }

  private async actClick(tab: BrowserTab, args: any, fast = false) {
    const buttonName = String(args?.button ?? "").trim().toLowerCase() || "left";
    const button = ({ left: 0, middle: 1, right: 2 } as Record<string, number>)[buttonName];
    if (button === undefined) {
      throw new Error(`browser_click takes button left, right or middle, not ${args.button}`);
    }
    const clicks = Math.min(3, Math.max(1, Math.round(Number(args?.clicks) || 1)));
    const named = Boolean(
      (typeof args?.selector === "string" && args.selector.trim()) ||
        (typeof args?.name === "string" && args.name.trim()) ||
        (typeof args?.text === "string" && args.text.trim())
    );
    const target = this.findTarget(tab, args);
    if (!target) {
      throw new Error(
        "nothing matched; call browser_read first and click by the selector it lists, or give text or x/y"
      );
    }
    // x/y mean the exact spot, not the middle of whatever sits there: an
    // overlay or caption on top would otherwise drag every click to its own
    // centre and canvas aiming could never work.
    let x: number;
    let y: number;
    let hit = target;
    if (!named && Number.isFinite(Number(args?.x)) && Number.isFinite(Number(args?.y))) {
      x = Number(args.x);
      y = Number(args.y);
      hit = (target.ownerDocument.elementFromPoint(x, y) as HTMLElement | null) ?? target;
    } else {
      const rect = target.getBoundingClientRect();
      x = rect.width > 0 ? rect.left + rect.width / 2 : Number(args?.x) || 0;
      y = rect.height > 0 ? rect.top + rect.height / 2 : Number(args?.y) || 0;
    }
    const doc = hit.ownerDocument;
    const before = this.elementState(hit, doc);
    await this.glideCursor(tab, x, y, fast);
    this.ripple(tab);
    this.dispatchMouse(tab, hit, x, y, doc, button, clicks);
    await this.paintDelay(fast ? 20 : 60);
    const after = this.elementState(hit, doc);
    return {
      clicked: this.describe(hit),
      selector: this.selectorFor(hit),
      at: { x: Math.round(x), y: Math.round(y) },
      ...(button !== 0 && { button: buttonName }),
      ...(clicks > 1 && { clicks }),
      ...(after.label && after.label !== before.label && { labelAfter: after.label }),
      ...(after.expanded !== undefined && { expanded: after.expanded }),
      ...(after.pressed !== undefined && { pressed: after.pressed }),
      ...(after.checked !== undefined && { checked: after.checked }),
      ...(after.open !== undefined && { open: after.open }),
      ...(after.theme && after.theme !== before.theme && { theme: after.theme })
    };
  }

  private describe(el: Element): string {
    const label = (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.textContent ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
    const tag = el.tagName.toLowerCase();
    return label ? `${tag} "${label.slice(0, 60)}"` : tag;
  }

  private async actType(tab: BrowserTab, args: any, fast = false) {
    const text = typeof args?.text === "string" ? args.text : "";
    if (!text) throw new Error("browser_type needs text to type");
    const doc = this.frameDoc(tab);
    let target: HTMLElement | null = null;
    if (args?.selector || args?.name) target = this.findTarget(tab, args, false);
    if (!target) {
      target = (doc.activeElement as HTMLElement | null) ?? doc.body ?? doc.documentElement;
    }
    if (!target) throw new Error("nothing on the page can take the text");
    const tag = target.tagName.toLowerCase();
    if (tag === "input" && (target as HTMLInputElement).type === "file") {
      // A file input takes no text, and a page previewed from the project
      // cannot be given files at all - the real page in the pane can.
      throw new Error(
        "that is a file input, which takes no typing; files can only be attached on a real page open in the browser pane, through browser_upload"
      );
    }
    const editable = tag === "input" || tag === "textarea" || target.isContentEditable;
    try {
      target.focus?.();
    } catch {
      /* keep going; the key events still bubble */
    }
    const rect = target.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      await this.glideCursor(
        tab,
        rect.left + Math.min(rect.width / 2, 48),
        rect.top + rect.height / 2,
        fast
      );
    }
    const view = (doc.defaultView ?? window) as PageWindow;
    for (const ch of text) {
      this.dispatchKey(target, "keydown", ch, view);
      if (editable) {
        if (tag === "input" || tag === "textarea") {
          const field = target as HTMLInputElement | HTMLTextAreaElement;
          field.value = `${field.value}${ch}`;
        } else {
          target.textContent = `${target.textContent ?? ""}${ch}`;
        }
        try {
          target.dispatchEvent(
            new view.InputEvent("input", {
              bubbles: true,
              composed: true,
              data: ch,
              inputType: "insertText"
            })
          );
        } catch {
          target.dispatchEvent(new view.Event("input", { bubbles: true }));
        }
      }
      this.dispatchKey(target, "keyup", ch, view);
      if (!fast) await this.paintDelay(2);
    }
    if (args?.submit) {
      this.dispatchKey(target, "keydown", "Enter", view);
      this.dispatchKey(target, "keyup", "Enter", view);
      const form = ((target as HTMLInputElement).form ??
        target.closest?.("form")) as HTMLFormElement | null;
      if (form && typeof form.requestSubmit === "function") {
        try {
          form.requestSubmit();
        } catch {
          /* the key events already reached the page */
        }
      }
    }
    await this.paintDelay(fast ? 20 : 50);
    return {
      typed: text.length > 60 ? `${text.slice(0, 60)}...` : text,
      into: this.describe(target)
    };
  }

  /** A key event the page's own listeners will recognise, keyCode included. */
  private dispatchKey(
    target: Element,
    type: string,
    key: string,
    view: PageWindow,
    held: KeyFlags = NO_KEYS
  ) {
    const code = this.keyCode(key);
    // A page reads the space bar as " " (its key); "Space" is only its code,
    // so sending the name leaves e.key emptier than any real press.
    const domKey = key === "Space" || key === "Spacebar" ? " " : key;
    const init: any = {
      bubbles: true,
      cancelable: true,
      composed: true,
      key: domKey,
      code: code.name,
      keyCode: code.value,
      which: code.value,
      charCode: type === "keypress" ? code.value : 0,
      ...held
    };
    target.dispatchEvent(new view.KeyboardEvent(type, init as KeyboardEventInit));
    // Under Control, Alt or Meta a key is a command and types nothing.
    const command = held.ctrlKey || held.altKey || held.metaKey;
    if (type === "keydown" && domKey.length === 1 && !command) {
      target.dispatchEvent(new view.KeyboardEvent("keypress", init as KeyboardEventInit));
    }
  }

  private keyCode(key: string): { name: string; value: number } {
    const named: Record<string, { name: string; value: number }> = {
      Enter: { name: "Enter", value: 13 },
      Escape: { name: "Escape", value: 27 },
      Tab: { name: "Tab", value: 9 },
      Space: { name: "Space", value: 32 },
      Backspace: { name: "Backspace", value: 8 },
      Delete: { name: "Delete", value: 46 },
      ArrowUp: { name: "ArrowUp", value: 38 },
      ArrowDown: { name: "ArrowDown", value: 40 },
      ArrowLeft: { name: "ArrowLeft", value: 37 },
      ArrowRight: { name: "ArrowRight", value: 39 }
    };
    if (named[key]) return named[key];
    if (key.length === 1) {
      const upper = key.toUpperCase();
      const letter = /^[A-Za-z]$/.test(key);
      return {
        name: letter ? `Key${upper}` : key === " " ? "Space" : "",
        value: upper.charCodeAt(0)
      };
    }
    return { name: key, value: 0 };
  }

  private async actPress(tab: BrowserTab, args: any, fast = false) {
    const combo = String(args?.key ?? "").trim();
    if (!combo) throw new Error("browser_press needs a key such as Enter or ArrowRight");
    const doc = this.frameDoc(tab);
    const view = (doc.defaultView ?? window) as PageWindow;
    const target = (doc.activeElement as HTMLElement | null) ?? doc.body ?? doc.documentElement;
    // shortcut: a project page's own listeners see the modifiers, but a synthetic
    // Control+A or Control+C does not select or copy; the pane's real pages do.
    const { key, held } = splitShortcut(combo);
    this.dispatchKey(target, "keydown", key, view, held);
    this.dispatchKey(target, "keyup", key, view, held);
    await this.paintDelay(fast ? 15 : 35);
    return { pressed: combo };
  }

  private async actScroll(tab: BrowserTab, args: any, fast = false) {
    const doc = this.frameDoc(tab);
    const view = (doc.defaultView ?? window) as PageWindow;
    const before = Math.round(view.scrollY);
    // Words or a selector: bring that element to the middle of the window in
    // one step, instead of a guessed distance and another look.
    const text = typeof args?.text === "string" ? args.text.trim() : "";
    const selector = typeof args?.selector === "string" ? args.selector.trim() : "";
    if (text || selector) {
      const target = this.findTarget(tab, { text, selector, forScroll: true });
      if (!target) {
        const named = text ? `shows "${text}"` : `matches ${selector}`;
        throw new Error(`nothing on the page ${named}; call browser_read to see what it holds`);
      }
      target.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
      await this.paintDelay(fast ? 25 : 60);
      return {
        scrolledTo: this.describe(target),
        selector: this.selectorFor(target),
        scrolled: Math.round(view.scrollY) - before,
        y: Math.round(view.scrollY)
      };
    }
    const dy = Number.isFinite(Number(args?.dy)) ? Number(args.dy) : 400;
    view.scrollBy({ top: dy, left: 0, behavior: "auto" });
    await this.paintDelay(fast ? 25 : 60);
    return { scrolled: Math.round(view.scrollY) - before, y: Math.round(view.scrollY) };
  }

  private async actHover(tab: BrowserTab, args: any, fast = false) {
    const target = this.findTarget(tab, args);
    if (!target) {
      throw new Error(
        "nothing matched; call browser_read first and hover by the selector it lists, or give text or x/y"
      );
    }
    const rect = target.getBoundingClientRect();
    const x = rect.width > 0 ? rect.left + rect.width / 2 : Number(args?.x) || 0;
    const y = rect.height > 0 ? rect.top + rect.height / 2 : Number(args?.y) || 0;
    const doc = target.ownerDocument;
    const view = (doc.defaultView ?? window) as PageWindow;
    await this.glideCursor(tab, x, y, fast);
    target.dispatchEvent(
      new view.MouseEvent("mouseover", { bubbles: true, cancelable: true, clientX: x, clientY: y, view })
    );
    target.dispatchEvent(
      new view.MouseEvent("mouseenter", { bubbles: false, cancelable: false, clientX: x, clientY: y, view })
    );
    target.dispatchEvent(
      new view.MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: x, clientY: y, view })
    );
    await this.paintDelay(fast ? 15 : 40);
    return {
      hovered: this.describe(target),
      selector: this.selectorFor(target),
      at: { x: Math.round(x), y: Math.round(y) }
    };
  }

  private async actSequence(tab: BrowserTab, args: any) {
    const steps = Array.isArray(args?.steps) ? args.steps : null;
    if (!steps || steps.length === 0) {
      throw new Error("browser_sequence needs a non-empty 'steps' array");
    }
    if (steps.length > 12) {
      throw new Error("browser_sequence supports at most 12 steps per call");
    }
    const completed: any[] = [];
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i] || {};
      const act = String(step.action || "").trim();
      let res: any;
      try {
        switch (act) {
          case "click":
            res = await this.actClick(tab, step, true);
            break;
          case "type":
            res = await this.actType(tab, step, true);
            break;
          case "press":
            res = await this.actPress(tab, step, true);
            break;
          case "scroll":
            res = await this.actScroll(tab, step, true);
            break;
          case "hover":
            res = await this.actHover(tab, step, true);
            break;
          case "wait": {
            const ms = Math.min(5000, Math.max(0, Math.round(Number(step.ms) || 0)));
            if (ms > 0) await this.paintDelay(ms);
            res = { waitedMs: ms };
            break;
          }
          default:
            throw new Error(
              `step ${i + 1} has unknown action '${act}'; use click, type, press, scroll, hover or wait`
            );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `step ${i + 1} (${act || "unknown"}) failed after ${completed.length} completed step(s): ${msg}`
        );
      }
      completed.push({ action: act, result: res });
    }
    await this.paintDelay(30);
    return {
      ok: true,
      did: `ran ${completed.length} step(s)`,
      steps: completed
    };
  }

  private actCurrent(tab: BrowserTab) {
    return { url: this.currentUrl(tab), path: tab.pagePath, title: this.frameTitle(tab) };
  }

  /**
   * Snapshot the pane and crop it out of the app window. The pixels come from
   * the app's own renderer, so the image is the page the user is watching --
   * never the desktop, even when another window is on top.
   */
  private async actScreenshot(tab: BrowserTab, _args: any) {
    // Let the panel settle from opening, and the page stop moving, first.
    await this.paintDelay(120);
    // The vignette and the pointer are ours, not the page's, so keep them out
    // of the picture: the snapshot should show exactly what the page looks
    // like. Visibility rather than display, so the vignette keeps its running
    // animation instead of replaying the close-in after every screenshot.
    const glowVisibility = tab.glow.style.visibility;
    const cursorVisibility = tab.cursor.style.visibility;
    tab.glow.style.visibility = "hidden";
    tab.cursor.style.visibility = "hidden";
    let dataUrl: string;
    try {
      dataUrl = await api.capturePanePng();
    } finally {
      tab.glow.style.visibility = glowVisibility;
      tab.cursor.style.visibility = cursorVisibility;
    }
    const image = await this.loadImage(dataUrl);
    const rect = tab.frame.getBoundingClientRect();
    const ratio = image.naturalWidth > 0 ? image.naturalWidth / Math.max(window.innerWidth, 1) : 1;
    const width = Math.max(1, Math.round(rect.width * ratio));
    const height = Math.max(1, Math.round(rect.height * ratio));
    let left = Math.max(0, Math.round(rect.left * ratio));
    let top = Math.max(0, Math.round(rect.top * ratio));
    if (left >= image.naturalWidth || top >= image.naturalHeight) {
      left = 0;
      top = 0;
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this machine could not prepare the snapshot");
    const sw = Math.max(1, Math.min(width, image.naturalWidth - left));
    const sh = Math.max(1, Math.min(height, image.naturalHeight - top));
    ctx.drawImage(image, left, top, sw, sh, 0, 0, width, height);
    const cropped = canvas.toDataURL("image/jpeg", 0.68);
    const look = await this.analyzeImage(cropped);
    return {
      png: cropped.slice(cropped.indexOf(",") + 1),
      width,
      height,
      url: this.currentUrl(tab) || tab.pagePath,
      uniform: look.uniform,
      colors: look.colors
    };
  }

  /**
   * Judge whether an image is one flat colour, which is what a capture of a page
   * that never painted looks like. A coarse grid is enough for that question and
   * it avoids shipping a full image decoder.
   */
  private async analyzeImage(
    dataUrl: string
  ): Promise<{ uniform: boolean; colors: number; width: number; height: number }> {
    const image = await this.loadImage(dataUrl);
    const width = image.naturalWidth || 1;
    const height = image.naturalHeight || 1;
    const grid = Math.max(1, Math.min(64, width));
    const rows = Math.max(1, Math.min(64, height));
    const canvas = document.createElement("canvas");
    canvas.width = grid;
    canvas.height = rows;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this machine could not read the image");
    ctx.drawImage(image, 0, 0, width, height, 0, 0, grid, rows);
    const pixels = ctx.getImageData(0, 0, grid, rows).data;
    const seen = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) {
      seen.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
      if (seen.size > 8) break;
    }
    return { uniform: seen.size <= 1, colors: seen.size, width, height };
  }

  private async actInspect(args: any) {
    const png = typeof args?.png === "string" ? args.png : "";
    if (!png) throw new Error("no image to inspect");
    return this.analyzeImage(`data:image/png;base64,${png}`);
  }

  private loadImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("the app window could not be read as an image"));
      image.src = dataUrl;
    });
  }

  /** Move the little pointer to a point, snapping instantly in `fast` sequences. */
  private async glideCursor(tab: BrowserTab, x: number, y: number, fast = false) {
    const cursor = tab.cursor;
    const first = !cursor.classList.contains("on");
    cursor.classList.add("on");
    // The point is in the page's own coordinates; the pointer lives in the
    // stage, where a device view has moved the page into a phone's screen.
    const offset = this.frameOffset(tab);
    const place = `translate(${Math.round(x + offset.x)}px, ${Math.round(y + offset.y)}px)`;
    if (first || fast) {
      cursor.style.transition = "none";
      cursor.style.transform = place;
      void cursor.offsetWidth;
      cursor.style.removeProperty("transition");
      if (!fast) await this.paintDelay(40);
      return;
    }
    cursor.style.transform = place;
    await this.paintDelay(120);
  }

  /** A short ripple so a click is visible even on a page that does not react. */
  private ripple(tab: BrowserTab) {
    const spark = document.createElement("span");
    spark.className = "cu-ripple";
    tab.cursor.appendChild(spark);
    window.setTimeout(() => spark.remove(), 560);
  }

  // ----- Design mode --------------------------------------------------------
  //
  // The client picks a feature in the preview and says what they want changed.
  // A project page is scripted directly, since it is same-origin; a remote page
  // gets the same picker injected through the browser view's own protocol. In
  // both cases the picked element is photographed, its markup is quoted, and
  // the two ride into the chat as an ordinary message with an attachment.

  /** Turn design mode on or off for one tab. */
  private async setDesign(tab: BrowserTab, on: boolean) {
    if (on && !tab.native && !this.canScriptFrame(tab)) {
      showToast("This page cannot be inspected. Open a project page, or load the site in the pane.", true);
      return;
    }
    tab.design = on;
    tab.designBtn.classList.toggle("active", on);
    // The stage shows the Design mode bar for a project page (a page in the
    // browser view draws its own, from pane.rs).
    tab.stage.classList.toggle("design-on", on);
    tab.designBtn.title = on
      ? "Design mode is on: click an element, shift+click to select several"
      : "Design mode: pick an element to ask AI to change";
    if (!on) {
      this.detachFrameDesign(tab);
      this.stopDesignPoll(tab);
      this.hideDesignDecor(tab);
      tab.designHover = null;
      void api.paneDesignSet(false).catch(() => {});
      return;
    }
    showToast("Design mode: hover an element and click it, or shift+click to select several.");
    if (!tab.native) {
      this.attachFrameDesign(tab);
      return;
    }
    try {
      await api.paneDesignSet(true);
    } catch (error) {
      showToast(`Design mode could not start: ${String(error)}`, true);
      await this.setDesign(tab, false);
      return;
    }
    this.startDesignPoll(tab);
  }

  /** Can the pane reach into this tab's page (a same-origin project file)? */
  private canScriptFrame(tab: BrowserTab): boolean {
    try {
      return Boolean(tab.frame.contentDocument);
    } catch {
      return false;
    }
  }

  private attachFrameDesign(tab: BrowserTab) {
    this.detachFrameDesign(tab);
    let doc: Document;
    try {
      doc = this.frameDoc(tab);
    } catch {
      return;
    }
    const onMove = (event: MouseEvent) => this.designFrameHover(tab, event);
    const onClick = (event: MouseEvent) => this.designFramePick(tab, event);
    const onScroll = () => this.paintFrameDesign(tab);
    doc.addEventListener("mousemove", onMove, true);
    doc.addEventListener("click", onClick, true);
    // Scroll events do not bubble, but the capture phase still reaches them,
    // so the highlight follows the feature instead of floating where it was.
    doc.addEventListener("scroll", onScroll, true);
    tab.designCleanup = () => {
      doc.removeEventListener("mousemove", onMove, true);
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("scroll", onScroll, true);
    };
  }

  private detachFrameDesign(tab: BrowserTab) {
    tab.designCleanup?.();
    tab.designCleanup = null;
    tab.designPicks = [];
  }

  private designFrameHover(tab: BrowserTab, event: MouseEvent) {
    if (!tab.design) return;
    const target = event.target as Element | null;
    if (!target || typeof target.getBoundingClientRect !== "function") return;
    tab.designHover = this.frameSnapshot(target);
    this.paintFrameDesign(tab);
  }

  private designFramePick(tab: BrowserTab, event: MouseEvent) {
    if (!tab.design) return;
    const target = event.target as Element | null;
    if (!target || typeof target.getBoundingClientRect !== "function") return;
    // Picking is not using the page: the click must not follow a link or fire
    // the feature's own handler while the client is only describing a change.
    event.preventDefault();
    event.stopPropagation();
    const index = tab.designPicks.findIndex((pick) => pick.el === target);
    if (event.shiftKey) {
      if (index >= 0) tab.designPicks.splice(index, 1);
      else tab.designPicks.push({ el: target, snap: this.frameSnapshot(target) });
      tab.designHover = this.frameSnapshot(target);
      this.paintFrameDesign(tab);
      return;
    }
    // A plain click on one of the selected elements describes the whole batch;
    // anywhere else it starts a fresh single selection.
    const batch =
      index >= 0
        ? tab.designPicks.map((pick) => this.frameSnapshot(pick.el))
        : [this.frameSnapshot(target)];
    tab.designHover = this.frameSnapshot(target);
    tab.designPicks = [];
    this.paintFrameDesign(tab);
    // The click is in the frame's own pixels; the frame may be drawn smaller
    // inside a device, so it is scaled to the window's.
    const box = tab.frame.getBoundingClientRect();
    const inner = target.ownerDocument?.defaultView?.innerWidth || box.width || 1;
    const scale = box.width / inner;
    void this.openDesignForm(tab, batch, {
      x: box.left + event.clientX * scale,
      y: box.top + event.clientY * scale
    });
  }

  private frameSnapshot(el: Element): DesignSnapshot {
    const rect = el.getBoundingClientRect();
    const view = el.ownerDocument?.defaultView;
    return {
      selector: this.selectorFor(el),
      tag: (el.tagName || "element").toLowerCase(),
      label: (
        el.getAttribute("aria-label") ||
        el.getAttribute("placeholder") ||
        el.textContent ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80),
      html: this.elementHtml(el),
      name: friendlyName(el),
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      pageX: Math.round(rect.left + (view?.scrollX ?? 0)),
      pageY: Math.round(rect.top + (view?.scrollY ?? 0))
    };
  }

  private elementHtml(el: Element): string {
    const html = (el.outerHTML || "").replace(/\s+/g, " ").trim();
    return html.length > 700 ? `${html.slice(0, 700)}...` : html;
  }

  /** One numbered mark per shift-selected element of a project frame. */
  private paintFrameMarks(tab: BrowserTab) {
    while (tab.designMarks.length < tab.designPicks.length) {
      const mark = document.createElement("div");
      mark.className = "design-box design-mark";
      tab.stage.appendChild(mark);
      tab.designMarks.push(mark);
    }
    const frameRect = tab.frame.getBoundingClientRect();
    const stageRect = tab.stage.getBoundingClientRect();
    tab.designMarks.forEach((mark, index) => {
      const pick = tab.designPicks[index];
      if (!tab.design || !pick) {
        mark.hidden = true;
        return;
      }
      mark.hidden = false;
      mark.dataset.n = String(index + 1);
      mark.style.left = `${frameRect.left - stageRect.left + pick.snap.x}px`;
      mark.style.top = `${frameRect.top - stageRect.top + pick.snap.y}px`;
      mark.style.width = `${pick.snap.width}px`;
      mark.style.height = `${pick.snap.height}px`;
    });
  }

  /** Place the app-side highlight over the hovered project-page element. */
  private paintFrameDesign(tab: BrowserTab) {
    this.paintFrameMarks(tab);
    const snapshot = tab.designHover;
    if (!tab.design || !snapshot || !tab.designBox.isConnected) {
      this.hideDesignDecor(tab);
      return;
    }
    const frameRect = tab.frame.getBoundingClientRect();
    const stageRect = tab.stage.getBoundingClientRect();
    const left = frameRect.left - stageRect.left + snapshot.x;
    const top = frameRect.top - stageRect.top + snapshot.y;
    tab.designBox.hidden = false;
    tab.designBox.style.left = `${left}px`;
    tab.designBox.style.top = `${top}px`;
    tab.designBox.style.width = `${snapshot.width}px`;
    tab.designBox.style.height = `${snapshot.height}px`;
    // A small orange name tag above the element: what it is, in plain words.
    const file = snapshot.source ? `  ·  ${snapshot.source.split("/").pop()}` : "";
    tab.designChip.textContent = `${snapshot.name || snapshot.selector}${file}`;
    tab.designChip.hidden = false;
    const width = Math.min(tab.designChip.offsetWidth || 200, Math.max(120, stageRect.width - 16));
    tab.designChip.style.left = `${Math.min(Math.max(8, left - 2), Math.max(8, stageRect.width - width - 8))}px`;
    tab.designChip.style.bottom = "auto";
    tab.designChip.style.top = `${top > 34 ? top - 28 : Math.min(stageRect.height - 30, top + snapshot.height + 6)}px`;
  }

  private hideDesignDecor(tab: BrowserTab) {
    tab.designBox.hidden = true;
    tab.designChip.hidden = true;
    for (const mark of tab.designMarks) mark.hidden = true;
  }

  /**
   * A remote page draws its own highlight; the pane polls the picker for what
   * was clicked. Re-arming on every poll keeps a page that navigated mid-design
   * in step, and the injection is idempotent so nothing is ever added twice.
   */
  private startDesignPoll(tab: BrowserTab) {
    this.stopDesignPoll(tab);
    const tick = async () => {
      if (!this.designPollWanted(tab)) return;
      try {
        await this.pollNativeDesign(tab);
      } catch (error) {
        // A navigation can tear the page down mid-poll; the next tick re-arms.
        void api.debugLog(`design poll skipped: ${String(error)}`);
      }
      if (!this.designPollWanted(tab) || this.designFormOpen()) return;
      tab.designTimer = window.setTimeout(() => void tick(), 140);
    };
    tab.designTimer = window.setTimeout(() => void tick(), 120);
  }

  private designPollWanted(tab: BrowserTab): boolean {
    return tab.design && tab.native && this.activeId === tab.id && this.opened;
  }

  private stopDesignPoll(tab: BrowserTab) {
    if (tab.designTimer) window.clearTimeout(tab.designTimer);
    tab.designTimer = 0;
  }

  private async pollNativeDesign(tab: BrowserTab) {
    const report = await api.paneDesignPoll();
    if (!tab.design || !report) return;
    if (Array.isArray(report.picked) && report.picked.length > 0) {
      tab.designHover = report.picked[report.picked.length - 1];
      // The page reports the click in its own pixels; the view's screen
      // rectangle turns that into the window's.
      const at = report.at;
      const screen = this.paneScreen;
      const anchor =
        at && screen && at.vw > 0
          ? { x: screen.left + (at.x * screen.width) / at.vw, y: screen.top + (at.y * screen.width) / at.vw }
          : undefined;
      void this.openDesignForm(tab, report.picked, anchor);
    }
  }

  /** The one native picker belongs to the visible tab, so follow activation. */
  private syncActiveDesign() {
    const active = this.records.find(
      (record): record is BrowserTab => record.kind === "browser" && record.id === this.activeId
    );
    for (const tab of this.browserTabs()) {
      if (tab !== active) this.stopDesignPoll(tab);
    }
    const wanted = !!active && active.design && active.native;
    void api.paneDesignSet(wanted).catch(() => {});
    if (wanted && active && this.opened && !this.designFormOpen()) this.startDesignPoll(active);
  }

  /** Photograph each picked element, then open the little request form. */
  private async openDesignForm(tab: BrowserTab, snapshots: DesignSnapshot[], anchor?: DesignAnchor) {
    if (this.designBusy || this.designFormOpen() || snapshots.length === 0) return;
    this.designBusy = true;
    const images: string[] = [];
    let freeze = "";
    try {
      // The box covers part of the native view, which has to step aside for
      // it: a still of the page takes its place, so the page stays in sight
      // around the box instead of turning into an empty panel.
      if (tab.native) freeze = await api.paneBrowserPng().catch(() => "");
      for (const snapshot of snapshots.slice(0, DESIGN_SHOT_LIMIT)) {
        try {
          images.push(await this.captureDesignShot(tab, snapshot));
        } catch (error) {
          images.push("");
          void api.debugLog(`design screenshot failed: ${String(error)}`);
        }
      }
    } finally {
      this.designBusy = false;
    }
    this.showDesignForm(tab, snapshots, images, anchor, freeze);
  }

  /**
   * The picked element's own pixels: through the page's protocol for a remote
   * page, out of the app window for a project frame.
   */
  private async captureDesignShot(tab: BrowserTab, snapshot: DesignSnapshot): Promise<string> {
    if (tab.native) {
      const shot = await api.paneDesignShot(
        snapshot.pageX,
        snapshot.pageY,
        snapshot.width,
        snapshot.height
      );
      return shot.png;
    }
    const frameRect = tab.frame.getBoundingClientRect();
    const boxHidden = tab.designBox.hidden;
    const chipHidden = tab.designChip.hidden;
    const marksHidden = tab.designMarks.map((mark) => mark.hidden);
    // The decorations are the app's own, not the page's; keep them out of the
    // client's picture of the feature.
    tab.designBox.hidden = true;
    tab.designChip.hidden = true;
    for (const mark of tab.designMarks) mark.hidden = true;
    try {
      const dataUrl = await api.capturePanePng();
      return await this.cropWindowRect(
        dataUrl,
        frameRect.left + snapshot.x,
        frameRect.top + snapshot.y,
        snapshot.width,
        snapshot.height
      );
    } finally {
      if (!boxHidden) tab.designBox.hidden = false;
      if (!chipHidden) tab.designChip.hidden = false;
      tab.designMarks.forEach((mark, index) => {
        mark.hidden = marksHidden[index];
      });
    }
  }

  /** Crop a window-space rectangle out of a full-window capture, with a
   *  little breathing room around the feature. */
  private async cropWindowRect(
    dataUrl: string,
    left: number,
    top: number,
    width: number,
    height: number
  ): Promise<string> {
    const image = await this.loadImage(dataUrl);
    const ratio = image.naturalWidth > 0 ? image.naturalWidth / Math.max(window.innerWidth, 1) : 1;
    const pad = 10;
    let x = Math.max(0, Math.round((left - pad) * ratio));
    let y = Math.max(0, Math.round((top - pad) * ratio));
    if (x >= image.naturalWidth || y >= image.naturalHeight) {
      x = 0;
      y = 0;
    }
    const w = Math.max(1, Math.min(Math.round((width + pad * 2) * ratio), image.naturalWidth - x));
    const h = Math.max(1, Math.min(Math.round((height + pad * 2) * ratio), image.naturalHeight - y));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this machine could not prepare the snapshot");
    ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  }

  // ----- The request form ---------------------------------------------------

  private designFormOpen(): boolean {
    return !!this.designModal && !this.designModal.classList.contains("hidden");
  }

  private showDesignForm(
    tab: BrowserTab,
    snapshots: DesignSnapshot[],
    images: string[],
    anchor?: DesignAnchor,
    freeze = ""
  ) {
    const overlay = this.ensureDesignModal();
    this.designModalTab = tab;
    this.designModalPicks = snapshots;
    this.designModalImages = images;
    if (this.designModalTitle) {
      this.designModalTitle.textContent =
        snapshots.length === 1
          ? "Ask AI to change this"
          : `Ask AI to change these ${snapshots.length} elements`;
    }
    if (this.designModalWhere) {
      this.designModalWhere.textContent = tab.pagePath || this.currentUrl(tab) || "the preview pane";
    }
    if (this.designModalHead) {
      const names = snapshots.map((snap) => snap.name || snap.tag || "element");
      const shown = names.length > 3 ? `${names.slice(0, 3).join(" + ")} + ${names.length - 3} more` : names.join(" + ");
      this.designModalHead.replaceChildren("Changing ", Object.assign(document.createElement("b"), { textContent: shown }));
    }
    if (this.designModalSource) {
      const file = [...snapshots].reverse().find((snap) => snap.source)?.source ?? "";
      this.designModalSource.hidden = !file;
      this.designModalSource.replaceChildren("📍 ", Object.assign(document.createElement("code"), { textContent: file }));
    }
    const list = this.designModalList;
    if (list) {
      list.textContent = "";
      images.forEach((image, index) => {
        if (!image) return;
        const row = document.createElement("div");
        row.className = "design-pick";
        const shot = document.createElement("img");
        shot.className = "design-shot";
        shot.alt = `Selected element ${index + 1}`;
        shot.src = image;
        row.appendChild(shot);
        list.appendChild(row);
      });
    }
    if (this.designModalInput) {
      this.designModalInput.value = "";
      this.designModalInput.style.height = "";
      this.designModalInput.setAttribute("aria-label", this.designModalTitle?.textContent ?? "Ask AI to change this");
    }
    if (this.designModalSend) this.designModalSend.disabled = true;
    const still = this.designModalFreeze;
    const screen = this.paneScreen;
    if (still) {
      if (freeze && screen) {
        still.src = freeze;
        still.style.left = `${screen.left}px`;
        still.style.top = `${screen.top}px`;
        still.style.width = `${screen.width}px`;
        still.style.height = `${screen.height}px`;
        still.hidden = false;
      } else {
        still.hidden = true;
        still.removeAttribute("src");
      }
    }
    overlay.classList.toggle("anchored", !!anchor);
    overlay.classList.remove("hidden");
    this.designAnchor = anchor;
    this.placeDesignCard(anchor);
    // The thumbnails finish loading after the box is shown, and a taller box
    // must still fit: it is placed again whenever its size changes.
    if (!this.designResize && typeof ResizeObserver !== "undefined") {
      this.designResize = new ResizeObserver(() => {
        if (this.designFormOpen()) this.placeDesignCard(this.designAnchor);
      });
    }
    if (this.designModalCard) this.designResize?.observe(this.designModalCard);
    this.designModalInput?.focus();
  }

  /**
   * Put the request box next to the pointer: below and to the right of it,
   * flipped above or to the left where the window runs out, and never off
   * screen. Without a pointer position it stays in the middle, as before.
   */
  private placeDesignCard(anchor?: DesignAnchor) {
    const card = this.designModalCard;
    if (!card) return;
    if (!anchor) {
      card.style.left = "";
      card.style.top = "";
      return;
    }
    const margin = 8;
    const gap = 14;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    let left = anchor.x + gap;
    if (left + width > window.innerWidth - margin) left = anchor.x - gap - width;
    let top = anchor.y + gap;
    if (top + height > window.innerHeight - margin) top = anchor.y - gap - height;
    left = Math.min(Math.max(margin, left), Math.max(margin, window.innerWidth - width - margin));
    top = Math.min(Math.max(margin, top), Math.max(margin, window.innerHeight - height - margin));
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  private hideDesignForm() {
    if (!this.designModal) return;
    this.designModal.classList.add("hidden");
    this.designModalTab = null;
    this.designModalPicks = [];
    this.designModalImages = [];
    if (this.designModalList) this.designModalList.textContent = "";
    if (this.designModalFreeze) {
      this.designModalFreeze.hidden = true;
      this.designModalFreeze.removeAttribute("src");
    }
    this.designResize?.disconnect();
    this.designAnchor = undefined;
    // The pane's native view comes back on its own once the modal is gone;
    // design mode stays on so several features can be queued in a row.
    this.syncActiveDesign();
  }

  private submitDesignForm() {
    const tab = this.designModalTab;
    const picks = this.designModalPicks;
    const images = this.designModalImages;
    const text = this.designModalInput?.value.trim() ?? "";
    if (!tab || picks.length === 0 || !text) return;
    this.hideDesignForm();
    void this.deliverDesignRequest(withSources(text, picks), images);
  }

  /** Send the picked elements as their own screenshots; the client's words
   *  are the request, plus one "Where:" line when a dev build told us the
   *  source file. No selectors or markup travel with it. */
  private async deliverDesignRequest(text: string, images: string[]) {
    const attachments: AttachmentInfo[] = [];
    for (const image of images) {
      if (!image || !image.startsWith("data:image/")) continue;
      try {
        attachments.push(
          await api.saveAttachment(
            `design-${attachments.length + 1}.png`,
            image.slice(image.indexOf(",") + 1)
          )
        );
      } catch (error) {
        void api.debugLog(`design attachment failed: ${String(error)}`);
      }
    }
    const accepted = await this.onDesignRequest?.({ prompt: text, attachments });
    if (accepted !== false) {
      showToast("✓ Sent to the chat - the AI is on it");
    }
  }

  private ensureDesignModal(): HTMLElement {
    if (this.designModal) return this.designModal;
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay design-overlay hidden";
    const card = document.createElement("div");
    // A minimal chat box: the picked element's small screenshot, then one line
    // to type in and a send button. Esc or a click outside closes it.
    card.className = "modal design-modal design-mini";

    // Kept for its wording (one element or several); it labels the input
    // rather than taking a row of its own.
    const title = document.createElement("span");
    title.textContent = "Ask AI to change this";

    const where = document.createElement("div");
    where.className = "design-where";

    // The picked elements' little screenshots, and nothing else.
    const list = document.createElement("div");
    list.className = "design-picks";

    const row = document.createElement("div");
    row.className = "design-row";
    const input = document.createElement("textarea");
    input.className = "design-input";
    input.rows = 1;
    input.placeholder = "Ask for a change...";
    const fit = () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
    };
    input.addEventListener("input", () => {
      fit();
      if (this.designModalSend) this.designModalSend.disabled = input.value.trim().length === 0;
    });
    input.addEventListener("keydown", (event) => {
      // Enter sends, as in the chat box; Shift+Enter starts a new line.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.submitDesignForm();
      }
    });
    const send = document.createElement("button");
    send.className = "design-send";
    send.title = "Send to AI (Enter)";
    send.setAttribute("aria-label", "Send to AI");
    send.appendChild(icon("arrowUp", 15));
    send.disabled = true;
    send.addEventListener("click", () => this.submitDesignForm());
    row.appendChild(input);
    row.appendChild(send);

    // "Changing “Order now” button": what was picked, in plain words.
    const head = document.createElement("div");
    head.className = "design-head";
    // One-tap starts for the most common asks; the text stays editable.
    const chips = document.createElement("div");
    chips.className = "design-chips";
    for (const ask of ["Make it bigger", "Change the color", "Round the corners", "Add an animation", "Remove it"]) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "design-quick";
      chip.textContent = ask;
      chip.addEventListener("click", () => {
        input.value = ask;
        fit();
        if (this.designModalSend) this.designModalSend.disabled = false;
        input.focus();
      });
      chips.appendChild(chip);
    }
    // 📍 The file the AI will edit, when a dev build told us (design-source.ts).
    const source = document.createElement("div");
    source.className = "design-source";
    source.hidden = true;

    card.appendChild(head);
    card.appendChild(list);
    card.appendChild(chips);
    card.appendChild(row);
    card.appendChild(source);
    const still = document.createElement("img");
    still.className = "design-freeze";
    still.alt = "";
    still.hidden = true;
    overlay.appendChild(still);
    overlay.appendChild(card);
    // A click anywhere outside the box - the page's still included - closes it.
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay || event.target === still) this.hideDesignForm();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.designFormOpen()) return;
      event.stopPropagation();
      this.hideDesignForm();
    });
    document.body.appendChild(overlay);
    this.designModal = overlay;
    this.designModalCard = card;
    this.designModalFreeze = still;
    this.designModalTitle = title;
    this.designModalList = list;
    this.designModalWhere = where;
    this.designModalHead = head;
    this.designModalSource = source;
    this.designModalInput = input;
    this.designModalSend = send;
    return overlay;
  }

  /**
   * Drag the panel's left edge to resize it. The chosen width is remembered, so
   * the panel reopens at the size the user left it. Double-clicking the handle
   * restores the default width.
   */
  private installResize() {
    const onMove = (event: PointerEvent) => {
      if (!this.dragging) return;
      this.width = this.clampWidth(this.dragStartWidth + (this.dragStartX - event.clientX));
      this.applyWidth();
    };

    // The drag is tracked on the window rather than the handle. Capturing the
    // pointer on the handle looked tidier, but if the button came up anywhere
    // else the capture was never released and swallowed every later click.
    const onUp = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.node.classList.remove("resizing");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      this.storeWidth();
    };

    this.resizeHandle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      this.dragging = true;
      this.dragStartX = event.clientX;
      this.dragStartWidth = this.node.getBoundingClientRect().width;
      this.node.classList.add("resizing");
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
    this.resizeHandle.addEventListener("dblclick", () => {
      this.width = 0;
      this.applyWidth();
      this.storeWidth();
    });
    // Losing focus mid-drag must not leave the panel stuck in resize mode.
    window.addEventListener("blur", onUp);
    // If the window shrinks, keep a remembered width inside the new bounds.
    window.addEventListener("resize", () => this.refitWidth());
  }

  /**
   * Keep the width sane: never narrower than the minimum, never wider than the
   * room this window has for it. The chat column is allowed to give way
   * entirely, so the panel can grow across it instead of stopping at the
   * middle of the app; the sidebar keeps its place.
   */
  private clampWidth(px: number): number {
    const ceiling = Math.max(PANEL_MIN_WIDTH, this.widthCeiling());
    return Math.round(Math.min(Math.max(px, PANEL_MIN_WIDTH), ceiling));
  }

  /** How wide the panel may get before the fixed columns stop fitting. */
  private widthCeiling(): number {
    const area = this.node.parentElement;
    // The constructor measures before the panel is mounted; the window alone
    // is the honest yardstick then.
    if (!area) return Math.round(window.innerWidth);
    let fixed = 0;
    for (const child of Array.from(area.children)) {
      if (child === this.node) continue;
      const el = child as HTMLElement;
      const style = window.getComputedStyle(el);
      if (style.display === "none") continue;
      // Items that shrink with the window hand their room to the panel; the
      // rest (the sidebar) keep their place.
      if (style.flexShrink !== "0") continue;
      fixed += el.getBoundingClientRect().width;
    }
    return Math.max(0, Math.round(area.getBoundingClientRect().width - fixed));
  }

  /** Re-fit a remembered width after the layout around the panel changed. */
  refitWidth() {
    if (this.width <= 0) return;
    const clamped = this.clampWidth(this.width);
    if (clamped === this.width) return;
    this.width = clamped;
    this.applyWidth();
    this.storeWidth();
  }

  private applyWidth() {
    if (this.width > 0) {
      this.node.style.setProperty("--pw-width", `${this.width}px`);
    } else {
      this.node.style.removeProperty("--pw-width");
    }
  }

  private loadStoredWidth(): number {
    try {
      const raw = window.localStorage.getItem(PANEL_WIDTH_KEY);
      const value = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  private storeWidth() {
    try {
      if (this.width > 0) {
        window.localStorage.setItem(PANEL_WIDTH_KEY, String(this.width));
      } else {
        window.localStorage.removeItem(PANEL_WIDTH_KEY);
      }
    } catch {
      /* remembering the size is a nicety; never let it break the panel */
    }
  }
}
