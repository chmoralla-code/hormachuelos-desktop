// HORMACHUELOS from a phone: sign in with the same account, enter the code
// the PC shows, and the chats are here. The phone is only a remote control -
// the PC still does the work, so everything on this screen is a copy of what
// the desk just saved, plus the commands that make it act.

import "./styles.css";
import type { RealtimeChannel, Session } from "@supabase/supabase-js";
import type { AskAnswers, AskOption, AskQuestion, AskReply } from "../../src/ipc";
import { isOpenAIModel, priceLabel, priceRows } from "../../src/components/models";
import { providerMark } from "../../src/components/provider-logos";
import {
  claimPairing,
  cloud,
  cancelCommand,
  commandState,
  desktops,
  deviceStatus,
  finishGoogleReturn,
  forgetDevice,
  pairings as storedPairings,
  removePairing,
  savePairing,
  preferPairing,
  sendCommand,
  signInWithGoogle,
  threadList,
  threadRevision,
  threadSnapshot,
  uploadRemoteFile,
  type DesktopRow,
  type Pairing,
  type RemoteCatalog,
  type RemoteModeOption,
  type ThreadRow,
  type UploadedFile
} from "./cloud";
import { renderMessages, tickLabels, type RemoteMessage, type RemoteSegment } from "./render";
import {
  closeUsageScreen,
  loadPlanUsage,
  openUsageScreen,
  planLowPercent,
  repaintUsageScreen,
  type UsageContext
} from "./usage-screen";
import { mountMascot } from "../../src/components/mascot";
import leafWordDark from "./assets/leaf-word-dark.webp";
import leafWordLight from "./assets/leaf-word-light.webp";
import { canScan, openScanner, pairCodeFrom } from "./scan";
import { watchPeeks } from "./peek";
import {
  attachControl,
  controlBuzzOn,
  controlClose,
  controlFrame,
  controlMessage,
  controlRefresh,
  controlTapMode,
  setControlBuzz,
  setControlTapMode
} from "./control";
import { controlOpenPart } from "./control"; // phone control round 2: sealed pictures
import { ScreenCanvas, readPointer, type Pointer } from "./screen-canvas";
import {
  initLive,
  liveNow,
  liveSettings,
  liveSubscribe,
  liveSupported,
  liveSync,
  liveTeardown,
  setLiveSetting,
  type LiveSettings
} from "./live";

const app = document.getElementById("app")!;

type Screen = "welcome" | "auth" | "pair" | "chats" | "chat";
type PhoneSide = "chat" | "code" | "bridge";

const CHAT_REMOTE_SCOPE = "__chat__";
/** Bridge chats arrive as this prefix plus their folder; view-only unless the desk allows phone messages. */
const BRIDGE_REMOTE_PREFIX = "__bridge__:";
const isBridgeScope = (scope: string | undefined): boolean => !!scope?.startsWith(BRIDGE_REMOTE_PREFIX);
const PHONE_SIDE_KEY = "hormachuelos-phone-side";
const CHAT_PHONE_MODELS = [
  { provider: "hormachuelos", model: "hormachuelos-chat", label: "Chat", hint: "Quick, everyday answers" },
  {
    provider: "hormachuelos",
    model: "hormachuelos-chat-uncensored",
    label: "Chat (Uncensored)",
    hint: "Fewer limits on topics"
  }
];

function loadPhoneSide(): PhoneSide | null {
  try {
    const raw = localStorage.getItem(PHONE_SIDE_KEY);
    return raw === "chat" || raw === "code" || raw === "bridge" ? raw : null;
  } catch {
    return null;
  }
}

function savePhoneSide(side: PhoneSide): void {
  try {
    localStorage.setItem(PHONE_SIDE_KEY, side);
  } catch {}
}

let phoneSide: PhoneSide = loadPhoneSide() ?? "code";

// ── the Android app ───────────────────────────────────────────────────────
//
// The APK (android-remote/) is a thin shell that opens this very page, so a
// website deploy reaches it at once. The shell itself updates through the
// feed below: when a newer APK is listed, an Update button installs it.

interface AndroidShell {
  versionCode(): number;
  versionName(): string;
  setBarColor(hex: string): void;
  installUpdate(url: string): boolean;
  /** From app 1.0.2: the floating window, the screen kept on, and notifications. */
  previewLive?(on: boolean): void;
  keepAwake?(on: boolean): void;
  notice?(title: string, body: string): boolean;
  askNotify?(): boolean;
}

interface AndroidFeed {
  versionCode: number;
  versionName: string;
  url: string;
  notes?: string;
}

const androidShell = (window as unknown as { HormaAndroid?: AndroidShell }).HormaAndroid ?? null;
const onAndroid = /Android/i.test(navigator.userAgent);
const ANDROID_FEED = "/downloads/android/latest.json";
/** Always the newest APK, for a first install from the browser. */
const ANDROID_APK = "/downloads/android/HORMACHUELOS-Remote.apk";
let androidFeed: AndroidFeed | null = null;
let androidCheckedAt = 0;
let updateState: { state: string; detail: string } | null = null;

function androidUpdateReady(): boolean {
  return !!androidShell && !!androidFeed && androidFeed.versionCode > androidShell.versionCode();
}

async function checkAndroidUpdate(): Promise<void> {
  if (!onAndroid && !androidShell) return;
  androidCheckedAt = Date.now();
  try {
    const response = await fetch(ANDROID_FEED, { cache: "no-store" });
    if (!response.ok) return;
    const feed = (await response.json()) as AndroidFeed;
    if (typeof feed?.versionCode !== "number" || typeof feed?.url !== "string") return;
    const before = androidUpdateReady();
    androidFeed = feed;
    if (androidUpdateReady() !== before && screen === "chats") render();
  } catch {
    /* offline: the next look asks again */
  }
}

function startAndroidUpdate(): void {
  if (!androidShell || !androidFeed) return;
  const started = androidShell.installUpdate(new URL(androidFeed.url, location.href).href);
  updateState = started
    ? { state: "downloading", detail: "0" }
    : { state: "failed", detail: "The update could not start - try again in a moment." };
  paintUpdate();
}

// The shell reports the download and install here.
(window as unknown as { hormaUpdate: (state: string, detail: string) => void }).hormaUpdate = (state, detail) => {
  updateState = { state, detail };
  paintUpdate();
};

function updateLabel(): string {
  switch (updateState?.state) {
    case "downloading":
      return Number(updateState.detail) >= 0 ? `Downloading ${updateState.detail}%` : "Downloading...";
    case "installing":
      return "Installing...";
    case "failed":
      return "Try the update again";
    default:
      return `Update to ${androidFeed?.versionName ?? "the new version"}`;
  }
}

/** Every Update button and note on screen follows the same state. */
function updateNote(): string {
  if (updateState?.state === "failed") return updateState.detail;
  if (updateState?.state === "installing") {
    return "Confirm on the screen Android shows. The first time, Android asks you to allow updates from this app - allow it, then tap the button again. When the update finishes, open HORMACHUELOS again.";
  }
  return "";
}

function paintUpdate(): void {
  const busy = updateState?.state === "downloading" || updateState?.state === "installing";
  document.querySelectorAll<HTMLElement>("[data-update-label]").forEach((node) => (node.textContent = updateLabel()));
  document.querySelectorAll<HTMLButtonElement>("button[data-update]").forEach((button) => (button.disabled = busy));
  document.querySelectorAll<HTMLElement>("[data-update-note]").forEach((node) => (node.textContent = updateNote()));
}

function updateBanner(): HTMLElement {
  const banner = el("div", "update-banner");
  const top = el("div", "update-top");
  top.appendChild(icon("zap", 18));
  const grow = el("div", "grow");
  grow.appendChild(el("div", "name", "Update available"));
  grow.appendChild(el("div", "meta", androidFeed?.notes || `Version ${androidFeed?.versionName ?? ""}`));
  top.appendChild(grow);
  banner.appendChild(top);
  const button = el("button", "btn primary update-btn");
  button.dataset.update = "1";
  const label = el("span", "", updateLabel());
  label.dataset.updateLabel = "1";
  button.appendChild(label);
  button.disabled = updateState?.state === "downloading" || updateState?.state === "installing";
  button.addEventListener("click", startAndroidUpdate);
  banner.appendChild(button);
  const note = el("div", "update-note", updateNote());
  note.dataset.updateNote = "1";
  banner.appendChild(note);
  return banner;
}

/**
 * Google sign-in started in the app runs in the phone's browser (Google
 * refuses app web views) and lands here, in the browser, with the one-time
 * code. The browser has no verifier for it - the app does - so the code goes
 * back to the app. Returns the address that opens the app, or null.
 */
function androidHandoff(): string | null {
  if (androidShell || !onAndroid) return null;
  const query = new URLSearchParams(location.search);
  if (!query.get("code") && !query.get("error")) return null;
  try {
    // A sign-in this browser started itself left its verifier here.
    if (localStorage.getItem("hormachuelos-phone-code-verifier")) return null;
  } catch {
    return null;
  }
  const back = new URL("hormachuelos-remote://auth");
  for (const key of ["code", "error", "error_description"]) {
    const value = query.get(key);
    if (value) back.searchParams.set(key, value);
  }
  return back.href;
}

function drawHandoff(address: string): void {
  history.replaceState(null, "", location.pathname);
  app.textContent = "";
  const gate = el("div", "gate");
  gate.appendChild(brand("compact"));
  gate.appendChild(el("h1", "", "Signed in with Google"));
  gate.appendChild(el("p", "", "Go back to the HORMACHUELOS app to finish signing in."));
  const open = el("a", "btn primary handoff-btn", "Open the app") as HTMLAnchorElement;
  open.href = address;
  gate.appendChild(open);
  app.appendChild(gate);
  window.location.href = address;
}

/** The look: dark unless this phone picked Light or "follow the system". */
type PhoneTheme = "dark" | "light" | "system";
const PHONE_THEME_KEY = "hormachuelos-phone-theme";
const systemLight = window.matchMedia("(prefers-color-scheme: light)");

function loadTheme(): PhoneTheme {
  try {
    const raw = localStorage.getItem(PHONE_THEME_KEY);
    return raw === "light" || raw === "system" ? raw : "dark";
  } catch {
    return "dark";
  }
}

let phoneTheme: PhoneTheme = loadTheme();

function applyTheme(): void {
  const light = phoneTheme === "light" || (phoneTheme === "system" && systemLight.matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#ffffff" : "#0a0a0a");
  androidShell?.setBarColor(light ? "#ffffff" : "#0a0a0a");
}

function setTheme(next: PhoneTheme): void {
  phoneTheme = next;
  try {
    localStorage.setItem(PHONE_THEME_KEY, next);
  } catch {}
  applyTheme();
}

applyTheme();
systemLight.addEventListener("change", applyTheme);

const SITE_ORIGIN = "https://hormachuelos.com";

// Settings kept on this phone: chat text size, and the screen kept on while watching.
const TEXT_SIZE_KEY = "horma-phone-text";
type TextSize = "small" | "normal" | "large";
function textSize(): TextSize {
  try {
    const stored = localStorage.getItem(TEXT_SIZE_KEY);
    return stored === "small" || stored === "large" ? stored : "normal";
  } catch {
    return "normal";
  }
}
function setTextSize(next: TextSize): void {
  try {
    localStorage.setItem(TEXT_SIZE_KEY, next);
  } catch {}
  document.documentElement.dataset.text = next;
}
document.documentElement.dataset.text = textSize();

const AWAKE_KEY = "horma-screen-awake";
function awakeWhileWatching(): boolean {
  try {
    return localStorage.getItem(AWAKE_KEY) !== "off";
  } catch {
    return true;
  }
}
let screenWake: { release(): Promise<void> } | null = null;
/** Keeps the phone's screen from dimming while the eye view is open (Settings; on by default). */
function holdScreenAwake(on: boolean): void {
  if (on && !awakeWhileWatching()) return;
  if (androidShell?.keepAwake) {
    androidShell.keepAwake(on);
    return;
  }
  const nav = navigator as unknown as { wakeLock?: { request(kind: "screen"): Promise<{ release(): Promise<void> }> } };
  if (on && nav.wakeLock && !screenWake) {
    void nav.wakeLock
      .request("screen")
      .then((lock) => (screenWake = lock))
      .catch(() => {});
  } else if (!on && screenWake) {
    void screenWake.release().catch(() => {});
    screenWake = null;
  }
}

/** One file staged in the composer, from pick until the PC has it. */
interface PendingAttachment {
  id: string;
  file: File;
  /** Object URL for image previews; only while this screen is open. */
  url?: string;
  uploaded?: UploadedFile;
  progress: "uploading" | "ready" | "error";
  error?: string;
}

/**
 * A message typed while a reply was still running. On the desk, sending into a
 * live run queues the message instead of interrupting it; the phone does the
 * same, holding it here until the current reply ends. It joins the transcript
 * only when it actually goes.
 */
interface PendingMessage {
  id: string;
  text: string;
  attachments: PendingAttachment[];
}

/** What a chat runs with: one model from the desk's own menu. */
interface ModelPick {
  provider: string;
  model: string;
}

interface OpenChat {
  id: string;
  title: string;
  scope: string;
  /** A new Bridge chat started here: the agent its first message goes to. */
  bridgeAgent?: string;
  revision: number;
  messages: RemoteMessage[];
  attachments: PendingAttachment[];
  /** Messages waiting their turn, typed while a reply was running. */
  pending: PendingMessage[];
  loading: boolean;
  running: boolean;
  prompted: boolean;
  command: string | null;
  /** The PC has not claimed `command` yet: Stop takes it back instead. */
  undelivered: boolean;
  /** The text of the prompt in flight, put back in the box if it never lands. */
  sentText: string | null;
  error: string | null;
  /** The model the desk last ran this chat with, when it has told us. */
  mirror: ModelPick | null;
  /** Answer buttons the desk offers under its last reply, when it ended on a question. */
  choices: ReplyChoices | null;
  /** A step a Bridge chat waits on, while this phone may answer it. */
  confirm: PhoneConfirm | null;
  /** The start of a reply that arrived already finished while the chat was open. */
  freshReply?: number;
}

interface PhoneConfirm {
  id: string;
  title: string;
  target: string;
  agent: string;
}

interface ReplyChoices {
  question: string;
  options: string[];
  /** The start of the reply they belong to; a newer reply retires them. */
  forMs: number | null;
}

interface AskState {
  id: string;
  questions: AskQuestion[];
  index: number;
  replies: AskReply[];
  selected: string[];
}

let session: Session | null = null;
/** True once a sign-in is lost mid-use, so the sign-in screen can say why. */
let sessionEnded = false;
let pairing: Pairing | null = null;
let desks: DesktopRow[] = [];
let chats: ThreadRow[] = [];
let open: OpenChat | null = null;
let ask: AskState | null = null;
/** The waiting step this phone already answered, until the desk's copy moves on. */
let confirmSent: string | null = null;
/** The waiting step this phone already told about in a notification. */
let confirmNotified: string | null = null;
let screen: Screen = "auth";
let busy = false;
let authError: string | null = null;
let pairCode = "";
let pairNote: string | null = null;
let notice: string | null = null;
let channels: RealtimeChannel[] = [];
let chatsTimer: number | undefined;
/** Repaints the composer's Send/Stop button in place; rebuilt on every draw. */
let repaintAction: (() => void) | null = null;

/** The composer button and the status line follow `open.running` together. */
function paintRunState(): void {
  repaintAction?.();
  paintStatus();
}

/**
 * Messages waiting their turn, kept per chat so leaving the screen and coming
 * back does not drop them - the desk keeps its queue with the chat too.
 */
const pendingByChat = new Map<string, PendingMessage[]>();

// ── small helpers ─────────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const ICONS: Record<string, string> = {
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0",
  send: "m22 2-7 20-4-9-9-4Zm0 0L11 13",
  stop: "M6 6h12v12H6z",
  back: "m15 18-6-6 6-6",
  plus: "M12 5v14M5 12h14",
  eye: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  paperclip:
    "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48",
  x: "M18 6 6 18M6 6l12 12",
  zap: "M13 2 3 14h9l-1 8 10-12h-9l1-8z",
  chevron: "m6 9 6 6 6-6",
  check: "M20 6 9 17l-5-5",
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6",
  phone: "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.9a2 2 0 0 1-.5 2.1L8 10a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.9.7a2 2 0 0 1 1.7 2z",
  sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
  folder: "M3 8V6a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7L11.5 6.3H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  code: "m16 18 6-6-6-6M8 6l-6 6 6 6",
  gauge: "M3 3v18h18M8 17v-5M13 17V8M18 17v-3",
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
  more: "M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  plug: "M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z",
  folderOpen:
    "M4.5 20H18.4a2 2 0 0 0 1.94-1.52l1.4-5.6A1.5 1.5 0 0 0 20.28 11H8.5a2 2 0 0 0-1.9 1.37zm0 0A1.5 1.5 0 0 1 3 18.5V6a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l1.4 1.6H17a2 2 0 0 1 2 2V11",
  arrowRight: "M5 12h14M12 5l7 7-7 7",
  target: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  camera: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  qr: "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14h3v3h-3z",
  smartphone: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01",
  play: "M7 4v16l13-8z",
  pause: "M7 4h3v16H7zM14 4h3v16h-3z",
  history: "M3 12a9 9 0 1 0 2.6-6.4L3 8M3 3v5h5M12 7v5l3 2",
  hand: "M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
  listChecks: "M10 6h11M10 12h11M10 18h11M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17",
  shield:
    "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zM9 12l2 2 4-4"
};

function icon(name: keyof typeof ICONS, size = 20): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.appendChild(path);
  return svg;
}

function when(ms: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function scopeName(scope: string): string {
  if (scope === CHAT_REMOTE_SCOPE) return "Chat";
  if (isBridgeScope(scope)) scope = scope.slice(BRIDGE_REMOTE_PREFIX.length);
  if (!scope || scope === "global") return "No project";
  const given = deskFolderName(scope);
  if (given) return given;
  const parts = scope.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || scope;
}

/** One spelling per folder, so the desk's names find the phone's paths. */
function pathKey(path: string): string {
  return path.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
}

/** The name the desk gave a folder, if it gave one. */
function deskFolderName(path: string): string | null {
  const names = catalogFor()?.folderNames;
  if (!names) return null;
  const key = pathKey(path);
  for (const [known, name] of Object.entries(names)) if (pathKey(known) === key && name) return name;
  return null;
}

/** Whether this desk takes folder and chat names from the phone. */
function canManage(): boolean {
  return !!catalogFor()?.features?.includes("manage-folders");
}

/** Whether the desk takes Bridge messages from this phone (its Phone access switch). */
function canBridgeChat(): boolean {
  return !!catalogFor()?.features?.includes("bridge-chat");
}

/** Whether the desk can take a Bridge folder off the list (archives its chats). */
function canBridgeFolders(): boolean {
  return !!catalogFor()?.features?.includes("bridge-folders");
}

/** How to get typing in Bridge chats: the switch, or an app update on a desk too old to have it. */
function bridgeTypingHint(): string {
  return canBridgeFolders()
    ? "turn on Bridge messages from my phone in Settings > Phone access on your computer."
    : "update HORMACHUELOS on your computer, then turn on Bridge messages from my phone in Settings > Phone access.";
}

function desktopOnline(desk: DesktopRow | undefined): boolean {
  if (!desk?.last_seen_at) return false;
  const at = Date.parse(desk.last_seen_at);
  return Number.isFinite(at) && Date.now() - at < 90_000;
}

/** The app version that first answered the phone's `screen` commands. */
const PHONE_SCREEN_VERSION = "0.1.49";
/** From this app version the screen and question channels are private. */
const PRIVATE_LIVE_VERSION = "0.2.102";

/** This account's finished pairings; another account's, and ones still waiting
 *  for Allow, are left out. */
function pairings(): Pairing[] {
  const uid = session?.user.id;
  return storedPairings().filter((known) => !known.pending && (!known.userId || known.userId === uid));
}

/** Whether the paired PC joins the private live channels (0.2.102 and later). */
function livePrivate(): boolean {
  const desk = desks.find((row) => row.id === pairing?.desktopId);
  return !isOlderVersion(desk?.app_version, PRIVATE_LIVE_VERSION);
}

/** Whether one dotted version is older than another. */
function isOlderVersion(version: string | null | undefined, than: string): boolean {
  if (!version) return false;
  const have = version.split(".").map(Number);
  const want = than.split(".").map(Number);
  for (let part = 0; part < Math.max(have.length, want.length); part += 1) {
    const left = have[part] ?? 0;
    const right = want[part] ?? 0;
    if (left !== right) return left < right;
  }
  return false;
}

/** One line about a computer: how fresh it is, and which app it runs. */
function desktopLine(desk: DesktopRow | undefined): string {
  if (!desk) return "Not seen yet";
  const seen = desk.last_seen_at
    ? `Last seen ${when(Date.parse(desk.last_seen_at))}`
    : "Not seen yet";
  const where = desktopOnline(desk) ? "Online" : seen;
  return desk.app_version ? `${where} - v${desk.app_version}` : where;
}

/** The model this phone last picked per chat; the desk's own run wins later. */
const PICK_KEY = "hormachuelos-phone-picks";
/** The reasoning effort picked per computer. */
const EFFORT_KEY = "hormachuelos-phone-effort";

function readStore<T>(key: string): Record<string, T> {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function writeStore(key: string, value: Record<string, unknown>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Private mode: the pick lasts for this visit. */
  }
}

function pickFor(threadId: string): ModelPick | null {
  const found = readStore<ModelPick>(PICK_KEY)[threadId];
  return found?.provider && found?.model ? found : null;
}

function rememberPick(threadId: string, pick: ModelPick | null): void {
  const all = readStore<ModelPick>(PICK_KEY);
  if (pick) all[threadId] = pick;
  else delete all[threadId];
  // Only recent chats matter; keep the little store little.
  const keys = Object.keys(all);
  for (const stale of keys.slice(0, Math.max(0, keys.length - 40))) delete all[stale];
  writeStore(PICK_KEY, all);
}

/** The level this phone picked for one model on one computer; before per-model picks, one per computer. */
function effortFor(desktopId: string, pick: ModelPick | null): string | null {
  const all = readStore<string>(EFFORT_KEY);
  return (pick ? all[`${desktopId}|${pick.provider}/${pick.model}`] : null) ?? all[desktopId] ?? null;
}

function rememberEffort(desktopId: string, pick: ModelPick | null, level: string): void {
  const all = readStore<string>(EFFORT_KEY);
  all[pick ? `${desktopId}|${pick.provider}/${pick.model}` : desktopId] = level;
  writeStore(EFFORT_KEY, all);
}

/**
 * The effort stops the desk's own picker shows for a model, and the level it
 * keeps for it. A desk before 0.2.127 sends one ladder for every model.
 */
function effortLadder(
  catalog: RemoteCatalog | null,
  pick: ModelPick | null,
  isChat: boolean
): { levels: Array<{ id: string; label: string }>; deskLevel: string | null } {
  const entry = isChat
    ? catalog?.chat?.find((item) => item.model === pick?.model)
    : catalog?.models.find((item) => item.provider === pick?.provider && item.model === pick?.model);
  const own = entry?.ladder !== undefined ? catalog?.ladders?.[entry.ladder] : undefined;
  return { levels: own ?? catalog?.efforts ?? [], deskLevel: entry?.effort ?? null };
}

/** The Chat-side name a message goes to: the Uncensored one when picked, else Chat. */
function chatSidePick(): ModelPick {
  const model = currentPick()?.model === "hormachuelos-chat-uncensored" ? "hormachuelos-chat-uncensored" : "hormachuelos-chat";
  return { provider: "hormachuelos", model };
}

/** The level a message from this phone sends: always one the model's ladder carries. */
function currentEffort(isChat: boolean): string | null {
  if (!pairing) return null;
  const deskId = pairing.desktopId;
  const desk = desks.find((row) => row.id === deskId);
  const pick = isChat ? chatSidePick() : currentPick();
  const { levels, deskLevel } = effortLadder(catalogFor(), pick, isChat);
  const wanted = effortFor(deskId, pick) ?? deskLevel ?? desk?.reasoning_effort ?? null;
  if (levels.length === 0) return wanted;
  if (wanted && levels.some((level) => level.id === wanted)) return wanted;
  if (deskLevel && levels.some((level) => level.id === deskLevel)) return deskLevel;
  return (levels.find((level) => level.id === "high") ?? levels[Math.floor(levels.length / 2)]).id;
}

/** The mode this phone last picked per chat; the desk's own mode fills in. */
const MODE_KEY = "hormachuelos-phone-modes";

function modeFor(threadId: string): string | null {
  return readStore<string>(MODE_KEY)[threadId] ?? null;
}

function rememberMode(threadId: string, mode: string): void {
  const all = readStore<string>(MODE_KEY);
  all[threadId] = mode;
  // Only recent chats matter; keep the little store little.
  const keys = Object.keys(all);
  for (const stale of keys.slice(0, Math.max(0, keys.length - 40))) delete all[stale];
  writeStore(MODE_KEY, all);
}

/** The paired desk's model menu, as this phone last saw it. */
function catalogFor(): RemoteCatalog | null {
  if (!pairing) return null;
  const desk = desks.find((row) => row.id === pairing?.desktopId);
  return desk?.catalog ?? null;
}

/**
 * What this chat would run with: the phone's own pick, the model the desk
 * last ran it with, or the desk's current default - in that order.
 */
function currentPick(): ModelPick | null {
  if (!open) return null;
  const local = pickFor(open.id);
  if (local) return local;
  if (open.mirror?.provider && open.mirror?.model) return open.mirror;
  const current = catalogFor()?.current;
  return current?.provider && current?.model
    ? { provider: current.provider, model: current.model }
    : null;
}

/**
 * Which of the desk's two tool-work skins this transcript wears. The desk
 * decides per reply from the model that answered; the phone knows the chat's
 * model and the desk's effort, so it lands on the same answer: an OpenAI house
 * name reads mint, every other name paper and silver, and Max or Ultra keeps
 * the gold settle mark on top.
 */
function transcriptLook(): { look: "mint" | "paper"; max: boolean } {
  const pick = currentPick();
  const desk = pairing ? desks.find((row) => row.id === pairing?.desktopId) : undefined;
  const effort = (desk ? currentEffort(open?.scope === CHAT_REMOTE_SCOPE) : null) ?? "";
  return {
    look: isOpenAIModel(pick?.model ?? "") ? "mint" : "paper",
    max: /^(max|ultra)$/i.test(effort)
  };
}

function modelLabel(catalog: RemoteCatalog | null, pick: ModelPick | null): string {
  if (!pick?.provider || !pick?.model) return "Choose a model";
  const chatPick = CHAT_PHONE_MODELS.find((item) => item.model === pick.model);
  if (chatPick) return chatPick.label;
  const found = catalog?.models.find(
    (item) => item.provider === pick.provider && item.model === pick.model
  );
  return found?.label ?? pick.model;
}

/**
 * What this chat would run with: the phone's own mode pick, then the mode the
 * desk is on right now. "none" means no mode at all.
 */
function currentMode(): string {
  if (open) {
    const local = modeFor(open.id);
    if (local) return local;
  }
  return catalogFor()?.mode ?? "none";
}

function modeLabelFor(modes: RemoteModeOption[], id: string): string {
  return modes.find((option) => option.id === id)?.label ?? "Auto";
}

function modeHintFor(modes: RemoteModeOption[], id: string): string {
  return modes.find((option) => option.id === id)?.hint ?? "";
}

function platformName(): string {
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/android/i.test(ua)) return "android";
  return "web";
}

function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  if (/ipad/i.test(ua)) return "iPad";
  if (/iphone/i.test(ua)) return "iPhone";
  if (/android/i.test(ua)) return "Android phone";
  return "Phone";
}

function emptyChat(
  id: string,
  title: string,
  scope: string,
  mirror: ModelPick | null = null
): OpenChat {
  return {
    id,
    title,
    scope,
    revision: 0,
    messages: [],
    attachments: [],
    pending: pendingByChat.get(id) ?? [],
    loading: true,
    running: false,
    prompted: false,
    command: null,
    undelivered: false,
    sentText: null,
    error: null,
    mirror,
    choices: null,
    confirm: null
  };
}

// ── realtime plumbing ─────────────────────────────────────────────────────

function teardown(): void {
  if (screenOpen) closeScreen();
  closeUsageScreen();
  liveTeardown();
  for (const channel of channels) void cloud.removeChannel(channel);
  channels = [];
  if (chatsTimer !== undefined) {
    window.clearTimeout(chatsTimer);
    chatsTimer = undefined;
  }
  stopRunWatch();
  repaintAction = null;
}

/** A feed that errors or closes on its own is rebuilt, with everything that
 *  rides on the current pairing and open chat. */
let resubscribeTimer: number | undefined;
function watchChannel(channel: RealtimeChannel): RealtimeChannel {
  channel.subscribe((status) => {
    if (status !== "CHANNEL_ERROR" && status !== "TIMED_OUT" && status !== "CLOSED") return;
    if (!channels.includes(channel) || resubscribeTimer !== undefined) return;
    resubscribeTimer = window.setTimeout(() => {
      resubscribeTimer = undefined;
      resubscribe();
    }, 3_000);
  });
  channels.push(channel);
  return channel;
}

function resubscribe(): void {
  if (!session || !pairing) return;
  const old = channels;
  channels = [];
  for (const channel of old) void cloud.removeChannel(channel);
  subscribeCommands();
  subscribeChatList(pairing.desktopId);
  if (open) subscribeThread(open.id);
  catchUp();
}

function subscribeChatList(desktopId: string): void {
  // The live preview's notes ride along with the chat list.
  liveSubscribe(desktopId);
  const channel = cloud.channel(`phone-threads-${desktopId}`);
  channel
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "remote_threads", filter: `desktop_id=eq.${desktopId}` },
      () => scheduleChatsRefresh()
    );
  watchChannel(channel);
}

function subscribeCommands(): void {
  if (!pairing) return;
  const channel = cloud.channel(`phone-commands-${pairing.deviceId}`);
  channel
    .on(
      "postgres_changes",
      {
        event: "UPDATE",
        schema: "public",
        table: "remote_commands",
        filter: `desktop_id=eq.${pairing.desktopId}`
      },
      (payload) => onCommandRow(payload.new as any)
    );
  watchChannel(channel);
}

function subscribeThread(id: string): void {
  const updates = cloud.channel(`phone-thread-${id}`);
  updates
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "remote_threads", filter: `id=eq.${id}` },
      (payload) => onThreadRow(payload.new as any)
    );
  watchChannel(updates);

  // Question cards: private and named by the PC from 0.2.102, so only this
  // account can read or send them; older PCs still use the open name.
  const live = livePrivate()
    ? cloud.channel(`remote-ask-${pairing?.desktopId}-${id}`, { config: { private: true } })
    : cloud.channel(`remote-thread-${id}`);
  live
    .on("broadcast", { event: "ask" }, (message) => onAsk(message.payload))
    .on("broadcast", { event: "ask-done" }, (message) => onAskDone(message.payload))
    .on("broadcast", { event: "summary" }, (message) => onSummary(message.payload));
  watchChannel(live);
}

function scheduleChatsRefresh(): void {
  if (chatsTimer !== undefined) return;
  chatsTimer = window.setTimeout(() => {
    chatsTimer = undefined;
    void loadChats();
  }, 1_200);
}

async function loadChats(): Promise<void> {
  if (!pairing) return;
  try {
    chats = await threadList(pairing.desktopId);
  } catch {
    /* keep the list we have; the next event tries again */
  }
  if (screen === "chats") render();
}

function onThreadRow(row: any): void {
  if (!open || row?.id !== open.id) return;
  lastThreadSyncAt = Date.now();
  const revision = Number(row.revision ?? 0);
  if (revision <= open.revision) return;
  open.revision = revision;
  open.title = String(row.title ?? open.title);
  open.scope = String(row.scope ?? open.scope);
  const messages = row.snapshot?.messages;
  if (Array.isArray(messages)) {
    noteFreshReply(open, messages);
    open.messages = messages;
    open.choices = row.snapshot?.choices ?? null;
    open.confirm = row.snapshot?.confirm ?? null;
    open.loading = false;
    const title = document.querySelector<HTMLElement>(".chat-title");
    if (title) title.textContent = open.title;
    paintTranscript();
    paintStatus();
  }
}

// ── keeping the open chat honest ──────────────────────────────────────────
//
// The realtime socket is the fast path, but a phone that slept through an
// update - or a tab whose socket was suspended without a word - keeps showing
// the last picture it was given: a thought still open, a tool still running,
// "Thinking" for a run that ended minutes ago. So while a chat is open the
// phone also asks the cloud for the newest revision - often while the
// transcript looks live, rarely when it does not - and pulls the whole
// snapshot the moment it has moved.

const LIVE_POLL_MS = 1_000;
const IDLE_POLL_MS = 6_000;
let lastThreadSyncAt = 0;

function looksLive(segment: RemoteSegment): boolean {
  if (segment.kind === "thinking" && typeof segment.endedMs !== "number") return true;
  return segment.status === "running";
}

/** The newest reply is still being written: it has no end time yet. A plain
 *  Chat or Bridge answer has no running step to say so. */
function lastReplyLive(): boolean {
  const last = open?.messages[open.messages.length - 1];
  if (!(last?.role === "assistant" && typeof last.startedMs === "number" && typeof last.endedMs !== "number")) return false;
  // A computer that is gone is not writing anything.
  return desktopOnline(desks.find((row) => row.id === pairing?.desktopId));
}

function transcriptLooksLive(): boolean {
  if (!open) return false;
  if (open.running || open.loading || lastReplyLive()) return true;
  return open.messages.some((message) => (message.segments ?? []).some(looksLive));
}

/** A reply that came and finished between two snapshots: it still flows in. */
function noteFreshReply(chat: OpenChat, next: RemoteMessage[]): void {
  // A chat getting its history for the first time has nothing fresh in it.
  if (chat.loading || chat.messages.length === 0) return;
  const known = new Set(chat.messages.map((message) => message.startedMs));
  const last = [...next].reverse().find((message) => message.role === "assistant");
  if (last && typeof last.startedMs === "number" && typeof last.endedMs === "number" && !known.has(last.startedMs)) {
    chat.freshReply = last.startedMs;
  }
}

/** Ask for the newest revision, and take the snapshot when it has moved. */
function syncOpenThread(): void {
  if (!open || screen !== "chat" || document.hidden || !pairing) return;
  const due = transcriptLooksLive() ? LIVE_POLL_MS : IDLE_POLL_MS;
  if (Date.now() - lastThreadSyncAt < due) return;
  lastThreadSyncAt = Date.now();
  const id = open.id;
  void threadRevision(id)
    .then((revision) => {
      if (revision === null || !open || open.id !== id || revision <= open.revision) return;
      return threadSnapshot(id).then((snap) => {
        if (!snap || !open || open.id !== id || snap.revision <= open.revision) return;
        open.revision = snap.revision;
        const messages = snap.snapshot?.messages;
        if (!Array.isArray(messages)) return;
        noteFreshReply(open, messages);
        open.messages = messages;
        open.choices = snap.snapshot?.choices ?? null;
        open.confirm = snap.snapshot?.confirm ?? null;
        open.loading = false;
        paintTranscript();
        paintStatus();
      });
    })
    .catch(() => {
      /* offline: the next tick asks again */
    });
}

/**
 * Follow a computer that moved to a new machine row. Older versions of the app
 * gave the PC a new row on every sign-in; the PC now carries its approved
 * phones across (remote_adopt_devices), and each phone learns its PC's current
 * row from its own status check. Without this, a phone kept sending to the old
 * row - nothing read it - and showed an empty chat list.
 */
let lastMoveCheckMs = 0;
async function followMoves(): Promise<void> {
  const now = Date.now();
  if (!session || now - lastMoveCheckMs < 60_000) return;
  lastMoveCheckMs = now;
  for (const known of pairings()) {
    const status = await deviceStatus(known.deviceId, known.token).catch(() => null);
    const movedTo = status?.desktopId;
    if (status?.status !== "approved" || !movedTo || movedTo === known.desktopId) continue;
    const moved = { ...known, desktopId: movedTo, desktopName: status.desktopName ?? known.desktopName };
    savePairing(moved);
    // A PC that moved in the background does not take the open one's place.
    if (pairing && pairing.deviceId !== known.deviceId) preferPairing(pairing.deviceId);
    if (pairing?.deviceId === known.deviceId) {
      // The old PC hears this phone leave before the pairing moves on.
      teardown();
      pairing = moved;
      subscribeCommands();
      subscribeChatList(moved.desktopId);
      void refreshDesks();
      if (screen === "chats") void loadChats();
      else render();
    }
  }
}

/** The socket slept or the tab came back: catch up now, without waiting. */
function catchUp(): void {
  void followMoves();
  lastThreadSyncAt = 0;
  syncOpenThread();
  if (open?.running && open.command) checkCommandNow(open.command);
  if (screen === "chats") void loadChats();
}

function onCommandRow(row: any): void {
  if (!pairing || row?.device_id !== pairing.deviceId) return;
  if (!open || row.thread_id !== open.id) return;
  if (open.command && row.id !== open.command) return;
  if (row.status !== "pending" && open.undelivered) {
    open.undelivered = false;
    paintStatus();
  }
  if (row.status === "done") {
    endRun();
  } else if (row.status === "failed") {
    endRun(String(row.error || "Your computer could not run that."));
  }
}

/**
 * A realtime UPDATE can be missed - a phone that slept, a dropped socket, a
 * tab that came back. When it is, the Stop button would sit there forever
 * after the reply finished, so while a run is live the phone also asks the
 * command row directly, every few seconds, and settles itself when it is over.
 */
let runWatchTimer: number | undefined;
let runWatchId: string | null = null;
/** When the command being watched was sent, to judge how long pickup is taking. */
let runSentAt = 0;

/**
 * How long a prompt may sit unclaimed before the phone says so, and before it
 * takes the prompt back. The PC claims a command the instant its live
 * connection hears it, and sweeps for missed ones on every heartbeat (25 s, up
 * to a minute while its window is hidden), so a minute and a half without a
 * claim means the PC is asleep, closed or offline.
 */
const PICKUP_SLOW_MS = 8_000;
const PICKUP_GIVE_UP_MS = 90_000;

function startRunWatch(commandId: string | null): void {
  stopRunWatch();
  if (!commandId) return;
  runWatchId = commandId;
  runSentAt = Date.now();
  runWatchTimer = window.setInterval(() => {
    const id = runWatchId;
    if (id) checkCommandNow(id);
  }, 2_500);
}

/** Ask the command row what became of one run, and settle the phone when it is
 *  over. Used by the watch above and by the catch-up a revived tab runs. */
function checkCommandNow(id: string): void {
  void commandState(id)
    .then((outcome) => {
      if (!outcome || !open || open.command !== id) return;
      if (outcome.status === "pending") {
        const waited = Date.now() - runSentAt;
        if (waited >= PICKUP_GIVE_UP_MS) void takeBack(id, OFFLINE_TAKEN_BACK);
        else if (waited >= PICKUP_SLOW_MS) paintStatus();
        return;
      }
      if (open.undelivered) {
        open.undelivered = false;
        paintStatus();
      }
      if (outcome.status !== "done" && outcome.status !== "failed") return;
      endRun(
        outcome.status === "failed" ? outcome.error || "Your computer could not run that." : null
      );
    })
    .catch(() => {
      /* offline: the next tick, or the realtime row, settles it */
    });
}

function stopRunWatch(): void {
  if (runWatchTimer !== undefined) {
    window.clearInterval(runWatchTimer);
    runWatchTimer = undefined;
  }
  runWatchId = null;
}

const OFFLINE_TAKEN_BACK =
  "Your computer didn't pick this up - it may be asleep, offline, or HORMACHUELOS is closed. " +
  "Your message is back in the box: open the app on your computer, then send it again.";

/**
 * Take back a prompt the PC never claimed, so it cannot start on its own when
 * the PC wakes, and put its words back in the box. If the PC claimed it in the
 * meantime, nothing is taken back and the run simply carries on.
 */
async function takeBack(id: string, reason: string | null): Promise<void> {
  if (!open || !pairing || open.command !== id) return;
  let result: { cancelled: boolean; status: string | null };
  try {
    result = await cancelCommand(pairing, id);
  } catch (error) {
    if (reason === null) {
      // A Stop the server refused: say why rather than pretending it stopped.
      open.error = String(error instanceof Error ? error.message : error);
      paintStatus();
    }
    return;
  }
  if (!open || open.command !== id) return;
  if (!result.cancelled) {
    // The PC got there first: it is running (Stop goes through the ordinary
    // stop command now) or already finished (the watch settles it).
    open.undelivered = false;
    if (reason === null && result.status === "running") await sendStop();
    else paintStatus();
    return;
  }
  // Undo the optimistic copy of the message and hand the words back.
  const text = open.sentText ?? "";
  const last = open.messages[open.messages.length - 1];
  if (last?.role === "user" && last.text === text) open.messages = open.messages.slice(0, -1);
  if (open.prompted && open.messages.length === 0) open.prompted = false;
  const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  if (box && text && !box.value.trim()) box.value = text;
  paintTranscript();
  endRun(reason);
}

// ── the question card ─────────────────────────────────────────────────────

function onAsk(payload: any): void {
  const questions: AskQuestion[] = Array.isArray(payload?.questions) ? payload.questions : [];
  if (questions.length === 0) return;
  ask = { id: String(payload?.id ?? ""), questions, index: 0, replies: [], selected: [] };
  if (screen === "chat") paintAsk();
  void notifyAsk(ask.id, questions[0]?.question ?? "");
}

/**
 * A question arrived while the phone is in a pocket: the app is in the
 * background, so say so with a notification. Nothing is sent from a server -
 * this only works while the app is still open in the background - and only
 * once the user turned notifications on (the button on the chat list).
 */
async function notifyAsk(id: string, question: string): Promise<void> {
  if (!document.hidden || !("Notification" in window) || Notification.permission !== "granted") return;
  const title = open?.title ? `A question in \u201c${open.title}\u201d` : "Your computer has a question";
  const body = question.length > 140 ? `${question.slice(0, 137)}\u2026` : question;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(title, { body, tag: `ask-${id}`, icon: "icon-256.png" });
    } else {
      new Notification(title, { body, tag: `ask-${id}` });
    }
  } catch {
    /* blocked or unsupported: the card is waiting in the chat anyway */
  }
}

/** The chat list's offer to turn question notifications on, until answered. */
function notifyOffer(): HTMLElement | null {
  if (!("Notification" in window) || Notification.permission !== "default") return null;
  const offer = el("button", "row");
  offer.appendChild(icon("bell", 18));
  offer.appendChild(el("span", "", "Notify me when the AI asks a question"));
  offer.addEventListener("click", () => {
    void Notification.requestPermission().then(() => render());
  });
  return offer;
}

function onAskDone(payload: any): void {
  if (!ask) return;
  if (payload?.id && payload.id !== ask.id) return;
  ask = null;
  if (screen === "chat") paintAsk();
}

/**
 * The closing summary of a run, as the desk shows it. The desk renders these
 * words as the reply's final answer and skips them when the reply already ends
 * with them (a `done` call usually paraphrases what it just streamed). The
 * phone applies the same rule, so both screens end the same way - and it lands
 * here the moment the run ends instead of waiting for the next thread snapshot.
 */
function onSummary(payload: any): void {
  if (!open) return;
  const text = String(payload?.text ?? "").trim();
  if (!text) return;
  const message = [...open.messages].reverse().find((item) => item.role === "assistant");
  if (!message) return;
  const flatten = (value: string) => value.trim().replace(/\s+/g, " ");
  const streamed = (message.segments ?? [])
    .filter((segment) => segment.kind === "text")
    .map((segment) => segment.text ?? "")
    .join("\n\n");
  const answer = flatten(streamed || message.text || "");
  const closing = flatten(text);
  if (answer && (answer === closing || answer.endsWith(closing))) return;
  const lastText = [...(message.segments ?? [])]
    .reverse()
    .find((segment) => segment.kind === "text" && (segment.text ?? "").trim().length > 0);
  if (lastText && flatten(lastText.text ?? "").length >= closing.length) return;
  message.segments = [...(message.segments ?? []), { kind: "text", text }];
  message.endedMs = message.endedMs ?? Date.now();
  if (screen === "chat") paintTranscript();
  // Those are the run's last words: take the settled snapshot now rather than
  // waiting out the poll, so the live marks stop with the words.
  lastThreadSyncAt = 0;
}

function answerAsk(answers: AskAnswers): void {
  const askId = ask?.id ?? "";
  ask = null;
  paintAsk();
  if (!pairing || !open) return;
  void sendCommand(pairing, "answer", open.id, { ask_id: askId, answers }).catch((error) => {
    if (open) {
      open.error = String(error instanceof Error ? error.message : error);
      paintStatus();
    }
  });
}

function askChoose(option: AskOption): void {
  if (!ask) return;
  const current = ask.questions[ask.index];
  if (current.multiSelect) {
    const index = ask.selected.indexOf(option.label);
    if (index >= 0) ask.selected.splice(index, 1);
    else ask.selected.push(option.label);
    paintAsk();
    return;
  }
  ask.replies.push({ values: [option.label], skipped: false });
  askAdvance();
}

function askSkip(): void {
  if (!ask) return;
  ask.replies.push({ values: [], skipped: true });
  askAdvance();
}

function askMultiDone(): void {
  if (!ask) return;
  ask.replies.push({ values: [...ask.selected], skipped: ask.selected.length === 0 });
  askAdvance();
}

function askAdvance(): void {
  if (!ask) return;
  if (ask.index + 1 < ask.questions.length) {
    ask.index += 1;
    ask.selected = [];
    paintAsk();
    return;
  }
  answerAsk({ answers: ask.replies, cancelled: false });
}

// ── painting ──────────────────────────────────────────────────────────────

function render(): void {
  app.textContent = "";
  if (!session) {
    if (screen === "welcome") drawWelcome();
    else {
      screen = "auth";
      drawAuth();
    }
    return;
  }
  if (screen === "auth") screen = pairing ? "chats" : "pair";
  if (screen === "pair") drawPair();
  else if (screen === "chat" && open) drawChat();
  else drawChats();
  // Computers and Settings belong to the chat list's bar: they go where it goes.
  if (!app.querySelector(".bottom-nav")) for (const page of Array.from(document.querySelectorAll(".nav-page"))) page.remove();
  liveSync();
}

/** Google's four-colour G, for the sign-in button. */
const GOOGLE_MARK =
  '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65Z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19Z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z"/></svg>';

// ── the brand and the first run ───────────────────────────────────────────

/**
 * The brand as on the desktop's empty chat: the leaf HORMACHUELOS (painted by
 * cover-art.ts and kept as pictures, one per theme) with Chuelo, the 3D mascot,
 * peeking over it. One node for every screen, so a repaint moves the mascot
 * instead of building a new one; mountMascot puts it back after it was dropped.
 */
let brandNode: HTMLElement | null = null;

/** The empty chat's line under the brand, per side, as the desktop words it. */
const EMPTY_LINES = {
  chat: "Ask anything. I can search the web and read files on your computer.",
  code: "Choose a model and start a conversation. How much the AI may do before it asks - Ask first, Approve for me, or Full access - is in the mode menu under the message box.",
  bridge: "Bridge runs the coding agents you already have on your computer, signed in with your own account. Ask away."
} as const;

/** A chat with no messages yet greets like the desktop's: Chuelo over the leaf word, and one line. */
function paintEmptyWelcome(transcript: HTMLElement): void {
  if (!open || open.messages.length > 0) return;
  const side = isBridgeScope(open.scope) ? "bridge" : open.scope === CHAT_REMOTE_SCOPE ? "chat" : "code";
  const box = el("div", "chat-welcome");
  box.append(brand("hero"), el("p", "chat-welcome-line", EMPTY_LINES[side]));
  transcript.appendChild(box);
}
let brandWord: HTMLElement | null = null;

function brand(size: "hero" | "compact"): HTMLElement {
  if (!brandNode || !brandWord) {
    brandNode = el("div", "brand");
    brandWord = el("div", "brand-word");
    brandWord.setAttribute("role", "img");
    brandWord.setAttribute("aria-label", "HORMACHUELOS");
    for (const [src, theme] of [
      [leafWordDark, "dark"],
      [leafWordLight, "light"]
    ]) {
      const picture = el("img", `leaf-word for-${theme}`);
      picture.src = src;
      picture.alt = "";
      picture.decoding = "async";
      brandWord.appendChild(picture);
    }
    brandNode.appendChild(brandWord);
  }
  brandNode.dataset.size = size;
  mountMascot(brandWord);
  return brandNode;
}

/**
 * A pairing code that came in a QR link (#pair=CODE), kept until this phone is
 * signed in. It lives as long as the code itself (10 minutes), so a Google
 * sign-in in the middle - which leaves the page - does not lose it.
 */
const PAIR_LINK_KEY = "hormachuelos-phone-pair-link";
const PAIR_LINK_MS = 10 * 60_000;

/** Take a pairing code out of the address, so a reload or a shared tab never repeats it. */
function takePairLink(): void {
  if (!location.hash.includes("pair=")) return;
  const code = pairCodeFrom(location.href);
  history.replaceState(history.state, "", location.pathname + location.search);
  if (!code) return;
  try {
    localStorage.setItem(PAIR_LINK_KEY, JSON.stringify({ code, at: Date.now() }));
  } catch {}
}

/** The waiting code from a QR link, once: reading it forgets it. */
function usePairLink(): string | null {
  try {
    const raw = localStorage.getItem(PAIR_LINK_KEY);
    if (!raw) return null;
    localStorage.removeItem(PAIR_LINK_KEY);
    const { code, at } = JSON.parse(raw) as { code?: string; at?: number };
    return code && at && Date.now() - at < PAIR_LINK_MS ? code : null;
  } catch {
    return null;
  }
}

function hasPairLink(): boolean {
  try {
    return localStorage.getItem(PAIR_LINK_KEY) !== null;
  } catch {
    return false;
  }
}

/** Signed in with a code from a QR link waiting: pair with it now. True when it did. */
function pairFromLink(): boolean {
  if (!session) return false;
  const code = usePairLink();
  if (!code) return false;
  pairCode = code;
  notice = null;
  screen = "pair";
  render();
  void doPair(code, defaultDeviceName());
  return true;
}

const ONBOARDED_KEY = "hormachuelos-phone-onboarded";

function onboarded(): boolean {
  try {
    return localStorage.getItem(ONBOARDED_KEY) === "1";
  } catch {
    return true;
  }
}

const WELCOME_STEPS: Array<{ icon: keyof typeof ICONS | null; title: string; body: string }> = [
  {
    icon: null,
    title: "Your computer, in your pocket",
    body: "Send work to HORMACHUELOS on your PC and watch it happen live, from anywhere."
  },
  {
    icon: "smartphone",
    title: "Chat, Code and Bridge",
    body: "Every mode from the desktop, with your folders, models and chats kept in step."
  },
  {
    icon: "listChecks",
    title: "Plans and questions, one tap away",
    body: "Follow each plan as it runs. When your PC asks something, pick an answer - the recommended one is marked."
  },
  {
    icon: "shield",
    title: "Only your computers",
    body: "Your phone pairs once with a code from your PC. Anything that writes or deletes still asks at the desk."
  }
];
let welcomeStep = 0;
/** Which way the last step moved, so the card slides in from that side. */
let welcomeDirection = 0;

function finishWelcome(): void {
  try {
    localStorage.setItem(ONBOARDED_KEY, "1");
  } catch {}
  screen = "auth";
  render();
}

function moveWelcome(by: number): void {
  const next = welcomeStep + by;
  if (next < 0 || by === 0) return;
  if (next >= WELCOME_STEPS.length) {
    finishWelcome();
    return;
  }
  welcomeDirection = by;
  welcomeStep = next;
  render();
}

function drawWelcome(): void {
  const page = el("div", "onboard");
  const top = el("div", "onboard-top");
  if (welcomeStep < WELCOME_STEPS.length - 1) {
    const skip = el("button", "onboard-skip", "Skip");
    skip.addEventListener("click", finishWelcome);
    top.appendChild(skip);
  }
  page.appendChild(top);

  const hero = el("div", "onboard-hero");
  hero.appendChild(brand("hero"));
  page.appendChild(hero);

  const step = WELCOME_STEPS[welcomeStep];
  const card = el("div", "onboard-card");
  if (welcomeDirection) card.dataset.from = welcomeDirection > 0 ? "right" : "left";
  if (step.icon) {
    const tile = el("div", "onboard-icon");
    tile.appendChild(icon(step.icon, 22));
    card.appendChild(tile);
  }
  card.appendChild(el("h2", "", step.title));
  card.appendChild(el("p", "", step.body));
  page.appendChild(card);

  const dots = el("div", "onboard-dots");
  dots.setAttribute("aria-label", `Step ${welcomeStep + 1} of ${WELCOME_STEPS.length}`);
  WELCOME_STEPS.forEach((_, i) => {
    const dot = el("button", `onboard-dot${i === welcomeStep ? " on" : ""}`);
    dot.setAttribute("aria-label", `Step ${i + 1}`);
    dot.addEventListener("click", () => moveWelcome(i - welcomeStep));
    dots.appendChild(dot);
  });
  page.appendChild(dots);

  const actions = el("div", "onboard-actions");
  const last = welcomeStep === WELCOME_STEPS.length - 1;
  const next = el("button", "btn primary", last ? "Get started" : "Continue");
  next.appendChild(icon("arrowRight", 18));
  next.addEventListener("click", () => moveWelcome(1));
  actions.appendChild(next);
  const have = el("button", "btn ghost", "I already have an account");
  have.addEventListener("click", finishWelcome);
  actions.appendChild(have);
  page.appendChild(actions);

  // A sideways swipe moves between the steps.
  let startX = 0;
  let startY = 0;
  page.addEventListener(
    "touchstart",
    (event) => {
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
    },
    { passive: true }
  );
  page.addEventListener("touchend", (event) => {
    const dx = event.changedTouches[0].clientX - startX;
    const dy = event.changedTouches[0].clientY - startY;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) moveWelcome(dx < 0 ? 1 : -1);
  });
  app.appendChild(page);
}

function drawAuth(): void {
  const gate = el("div", "gate");
  gate.appendChild(brand("compact"));
  gate.appendChild(el("h1", "", "Sign in"));
  gate.appendChild(el("p", "", "Use your HORMACHUELOS account - the same one as the desktop app."));
  if (sessionEnded) {
    gate.appendChild(
      el(
        "p",
        "note",
        "Your session ended - sign in again to keep going. Your chats and this phone's pairing are still here."
      )
    );
  }
  if (hasPairLink()) {
    gate.appendChild(el("p", "note pair-waiting", "Sign in with the account your PC uses - this phone pairs right after."));
  }

  const google = el("button", "btn google");
  google.disabled = busy;
  google.innerHTML = GOOGLE_MARK;
  google.appendChild(document.createTextNode(busy ? "Please wait..." : "Continue with Google"));
  google.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    authError = null;
    render();
    const error = await signInWithGoogle();
    // A null error means the browser is already on its way to Google.
    if (!error) return;
    busy = false;
    authError = error.message;
    render();
  });
  gate.appendChild(google);

  gate.appendChild(el("div", "or", "or with email"));

  const email = el("input");
  email.type = "email";
  email.autocomplete = "email";
  email.placeholder = "you@example.com";
  const emailField = el("label", "field");
  emailField.appendChild(el("span", "", "Email"));
  emailField.appendChild(email);
  gate.appendChild(emailField);

  const password = el("input");
  password.type = "password";
  password.autocomplete = "current-password";
  password.placeholder = "Your password";
  const passwordField = el("label", "field");
  passwordField.appendChild(el("span", "", "Password"));
  passwordField.appendChild(password);
  gate.appendChild(passwordField);

  const submit = el("button", "btn primary", busy ? "Signing in..." : "Sign in");
  submit.disabled = busy;
  const signIn = async () => {
    if (busy) return;
    const address = email.value.trim();
    if (!address || !password.value) {
      authError = "Enter your email and password.";
      render();
      return;
    }
    busy = true;
    authError = null;
    render();
    const { error } = await cloud.auth.signInWithPassword({
      email: address,
      password: password.value
    });
    busy = false;
    if (error) {
      authError = error.message.includes("Invalid login")
        ? "Email or password is incorrect."
        : error.message;
      render();
    }
    // Success lands through onAuthStateChange, which renders the next screen.
  };
  submit.addEventListener("click", () => void signIn());
  password.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void signIn();
  });
  gate.appendChild(submit);

  if (authError) gate.appendChild(el("div", "error", authError));

  const footer = el("p", "gate-foot");
  footer.appendChild(document.createTextNode("New to HORMACHUELOS? "));
  const create = el("a", "link", "Create an account");
  create.href = "https://hormachuelos.com/register.html";
  create.target = "_blank";
  create.rel = "noreferrer";
  footer.appendChild(create);
  gate.appendChild(footer);
  app.appendChild(gate);
}

function drawPair(): void {
  const gate = el("div", "gate");
  gate.appendChild(brand("compact"));
  gate.appendChild(el("h1", "", "Connect your computer"));
  gate.appendChild(el("p", "", "Pair this phone once. It stays paired until you remove it on the PC."));
  const scanning = canScan();
  const steps = el("ol", "pair-steps");
  for (const text of [
    "Open HORMACHUELOS on your PC.",
    "Click the phone button in the header and turn on phone access.",
    scanning
      ? "Click Show pairing code, then scan the QR code or type the code below."
      : "Click Show pairing code and type it below."
  ]) {
    steps.appendChild(el("li", "", text));
  }
  gate.appendChild(steps);

  if (scanning) {
    const scan = el("button", "btn primary scan-btn");
    scan.disabled = busy;
    scan.appendChild(icon("qr", 18));
    scan.appendChild(document.createTextNode("Scan QR code"));
    scan.addEventListener("click", () =>
      openScanner((found) => {
        pairCode = found;
        void doPair(found, name.value);
      })
    );
    gate.appendChild(scan);
    gate.appendChild(el("div", "or", "or type the code"));
  }

  const code = el("input");
  code.inputMode = "text";
  code.autocapitalize = "characters";
  code.placeholder = "XXXX-XXXX";
  code.value = pairCode;
  code.style.letterSpacing = "3px";
  code.style.textTransform = "uppercase";
  code.addEventListener("input", () => {
    pairCode = code.value.toUpperCase();
  });
  const codeField = el("label", "field");
  codeField.appendChild(el("span", "", "Pairing code"));
  codeField.appendChild(code);
  gate.appendChild(codeField);

  const name = el("input");
  name.placeholder = defaultDeviceName();
  name.value = pairings().length === 0 ? defaultDeviceName() : "";
  const nameField = el("label", "field");
  nameField.appendChild(el("span", "", "Name for this phone"));
  nameField.appendChild(name);
  gate.appendChild(nameField);

  // With the scanner on top, typing is the second way, so its button steps back.
  const submit = el("button", scanning ? "btn" : "btn primary", busy ? "Pairing..." : "Pair");
  submit.disabled = busy;
  submit.addEventListener("click", () => void doPair(code.value, name.value));
  gate.appendChild(submit);

  if (pairNote) gate.appendChild(el("div", "note", pairNote));
  if (notice) gate.appendChild(el("div", "error", notice));

  if (desks.length > 0) {
    gate.appendChild(el("div", "section-label", "Your computers"));
    for (const desk of desks) {
      const row = el("div", "row");
      const dot = el("span", `dot ${desktopOnline(desk) ? "on" : ""}`);
      row.appendChild(dot);
      const grow = el("div", "grow");
      grow.appendChild(el("div", "name", desk.name || "My PC"));
      grow.appendChild(el("div", "meta", desktopLine(desk)));
      row.appendChild(grow);
      // An app older than the screen view answers those commands with a
      // refusal; better to see that here than to pair with it and wonder.
      const behind = isOlderVersion(desk.app_version, PHONE_SCREEN_VERSION);
      row.appendChild(
        el(
          "span",
          `badge ${behind ? "warn" : desk.remote_enabled ? "on" : ""}`,
          behind ? "Update needed" : desk.remote_enabled ? "Phone access on" : "Phone access off"
        )
      );
      gate.appendChild(row);
    }
  }

  // Pairing only works within one account, so say which one this phone uses.
  if (session?.user.email) gate.appendChild(el("div", "note", `Signed in as ${session.user.email}`));
  // Here to add another computer (a QR link): the paired one is a tap away.
  if (pairing) {
    const back = el("button", "btn small", `Back to ${pairing.desktopName || "your computer"}`);
    back.addEventListener("click", () => {
      notice = null;
      pairNote = null;
      screen = "chats";
      render();
    });
    gate.appendChild(back);
  }
  const out = el("button", "btn small", "Sign out");
  out.addEventListener("click", () => void signOut());
  gate.appendChild(out);
  app.appendChild(gate);
}

function drawChats(): void {
  const wrap = el("div", "screen");
  const bar = el("header", "topbar");
  const current = desks.find((desk) => desk.id === pairing?.desktopId);
  // The computer is the screen's title: a tap opens the computers and account sheet.
  const deskBtn = el("button", "desk-btn");
  deskBtn.appendChild(icon("monitor", 18));
  const grow = el("div", "title");
  grow.textContent = pairing?.desktopName || "Your computer";
  const sub = el("span", "sub");
  sub.appendChild(el("span", `dot ${desktopOnline(current) ? "on" : ""}`));
  sub.appendChild(
    document.createTextNode(
      !current
        ? "Checking..."
        : !current.remote_enabled
          ? "Phone access is off on this computer"
          : desktopOnline(current)
            ? "Online"
            : "Offline - messages wait until it is open"
    )
  );
  grow.appendChild(sub);
  deskBtn.appendChild(grow);
  deskBtn.addEventListener("click", () => sheet("computers"));
  bar.appendChild(deskBtn);
  wrap.appendChild(bar);

  const body = el("div", "screen-body");
  if (androidUpdateReady()) body.appendChild(updateBanner());

  if (phoneSide === "bridge" && canBridgeChat()) {
    const fresh = el("button", "btn new-chat");
    fresh.appendChild(icon("plus", 17));
    fresh.appendChild(el("span", "", "New Bridge chat"));
    fresh.addEventListener("click", () => pickBridgeStart(null));
    body.appendChild(fresh);
  } else if (phoneSide === "bridge") {
    // Bridge runs the person's own agent accounts: the desk decides whether the phone may type.
    body.appendChild(
      el(
        "div",
        "side-hint",
        `Watch your Bridge chats here. To type into them from this phone, ${bridgeTypingHint()}`
      )
    );
  } else {
    const fresh = el("button", "btn new-chat");
    fresh.appendChild(icon("plus", 17));
    fresh.appendChild(el("span", "", phoneSide === "chat" ? "New chat" : "New Code chat"));
    fresh.addEventListener("click", () => void startNewChat());
    body.appendChild(fresh);
  }
  const offer = notifyOffer();
  if (offer) body.appendChild(offer);

  const sideOf = (scope: string): PhoneSide =>
    scope === CHAT_REMOTE_SCOPE ? "chat" : isBridgeScope(scope) ? "bridge" : "code";
  const visibleChats = chats.filter((thread) => sideOf(thread.scope) === phoneSide);
  const { folders, loose } = folderGroups(visibleChats);
  const list = el("div", "chat-list");
  if (visibleChats.length > 5) body.appendChild(chatSearch(list));
  // As on the desk: the chats working right now, then the ones that finished while you were away.
  const online = desktopOnline(current);
  boardSection(list, "Working", visibleChats.filter((thread) => online && chatWorking(thread)), "working");
  boardSection(list, "Done", visibleChats.filter((thread) => !(online && chatWorking(thread)) && chatDone(thread)), "done");
  const addable = phoneSide === "code" && canManage();
  if (folders.length > 0 || addable) {
    const label = el("div", "section-label", phoneSide === "chat" ? "Groups" : "Folders");
    if (addable) {
      label.classList.add("with-action");
      const add = el("button", "section-add");
      add.appendChild(icon("plus", 14));
      add.appendChild(el("span", "", "Add folder"));
      add.addEventListener("click", () => addFolder());
      label.appendChild(add);
    }
    list.appendChild(label);
    if (folders.length > 0) {
      const box = el("div", "folder-list");
      for (const folder of folders) box.appendChild(folderNode(folder));
      list.appendChild(box);
    }
  }
  if (loose.length > 0) {
    list.appendChild(el("div", "section-label", folders.length > 0 ? "Chats" : "Recent"));
    const rows = el("div", "chat-rows");
    for (const thread of loose) rows.appendChild(chatRow(thread));
    list.appendChild(rows);
  }
  if (visibleChats.length === 0 && folders.length === 0) {
    list.appendChild(
      el(
        "div",
        "empty-note",
        phoneSide === "chat"
          ? "No Chat conversations here yet. Start one from this phone, or in Chat Mode on your computer."
          : phoneSide === "bridge"
            ? canBridgeChat()
              ? "No Bridge chats yet. Start one with New Bridge chat."
              : "No Bridge chats yet. Start one in Bridge on your computer and it shows up here."
            : "No Code chats here yet. Start one from this phone, or from the app on your computer."
      )
    );
  }
  body.appendChild(list);
  if (notice) body.appendChild(el("div", "error", notice));
  wrap.appendChild(body);
  wrap.appendChild(bottomNav());
  app.appendChild(wrap);
}

// ── The bottom bar: the side you are on, Usage, Computers, Settings ────────

const SIDES = [
  { id: "chat", label: "Chat", icon: "chat", meta: "Everyday questions and answers" },
  { id: "code", label: "Code", icon: "code", meta: "Work in the folders on your computer" },
  { id: "bridge", label: "Bridge", icon: "plug", meta: "Your own agent apps on the computer" }
] as const;

type NavTab = "side" | "usage" | "computers" | "settings";

/** Which bottom-bar tab is showing: Usage, Computers or Settings when open, else the side. */
function navTab(): NavTab {
  if (document.querySelector(".usage-view")) return "usage";
  const part = document.querySelector<HTMLElement>(".nav-page[data-nav]")?.dataset.nav;
  return part === "computers" || part === "settings" ? part : "side";
}

/** Lights the tab that is showing; the bar stays put under Usage, Computers and Settings. */
function paintNav(): void {
  const tab = navTab();
  for (const button of Array.from(document.querySelectorAll<HTMLElement>(".bottom-nav .nav-item")))
    button.classList.toggle("active", button.dataset.tab === tab);
}
// Sheets open inside #app; Usage, Computers and Settings on the body.
const navWatch = new MutationObserver(paintNav);
navWatch.observe(document.body, { childList: true });
navWatch.observe(app, { childList: true });

function bottomNav(): HTMLElement {
  const nav = el("nav", "bottom-nav");
  const side = SIDES.find((entry) => entry.id === phoneSide) ?? SIDES[1];
  const item = (iconName: keyof typeof ICONS, label: string, tab: NavTab, run: () => void) => {
    const button = el("button", `nav-item ${navTab() === tab ? "active" : ""}`);
    button.dataset.tab = tab;
    const mark = el("span", "nav-icon");
    mark.appendChild(icon(iconName, 20));
    button.appendChild(mark);
    button.appendChild(el("span", "nav-label", label));
    button.addEventListener("click", () => {
      // One page at a time above the bar: the one showing gives way to the tapped one.
      closeUsageScreen();
      for (const open of Array.from(document.querySelectorAll(".sheet-overlay, .nav-page"))) open.remove();
      run();
    });
    nav.appendChild(button);
    return button;
  };
  // Chat, Code and Bridge share one tab named after the side you are on; a tap picks another.
  const sideTab = item(side.icon, side.label, "side", () => openSidePicker());
  sideTab.classList.add("side-tab");
  sideTab.setAttribute("aria-label", `${side.label} - switch between Chat, Code and Bridge`);
  item("gauge", "Usage", "usage", () => openUsage());
  item("monitor", "Computers", "computers", () => sheet("computers"));
  item("sliders", "Settings", "settings", () => sheet("settings"));
  // Pages opened from the bar end above it, so it needs its height known.
  new ResizeObserver(() => {
    if (nav.isConnected) document.documentElement.style.setProperty("--nav-h", `${nav.offsetHeight}px`);
  }).observe(nav);
  return nav;
}

function openSidePicker(): void {
  const overlay = el("div", "sheet-overlay");
  const panel = el("div", "sheet-panel side-sheet");
  panel.appendChild(el("div", "sheet-handle"));
  const head = el("div", "sheet-head");
  head.appendChild(el("div", "sheet-title", "Switch to"));
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.addEventListener("click", () => overlay.remove());
  head.appendChild(close);
  panel.appendChild(head);
  const content = el("div", "sheet-body");
  const group = el("div", "group-list");
  for (const side of SIDES) {
    const row = el("button", `group-row side-row ${phoneSide === side.id ? "active" : ""}`);
    const mark = el("span", "side-mark");
    mark.appendChild(icon(side.icon, 18));
    row.appendChild(mark);
    const text = el("div", "grow");
    text.append(el("div", "name", side.label), el("div", "meta", side.meta));
    row.appendChild(text);
    if (phoneSide === side.id) row.appendChild(icon("check", 16));
    row.addEventListener("click", () => {
      overlay.remove();
      if (phoneSide === side.id) return;
      phoneSide = side.id;
      savePhoneSide(side.id);
      render();
    });
    group.appendChild(row);
  }
  content.appendChild(group);
  panel.appendChild(content);
  overlay.appendChild(panel);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  app.appendChild(overlay);
}

// ── folders in the chat list ──────────────────────────────────────────────
//
// Like the desk's sidebar: Code and Bridge chats sit under their project
// folder, Chat-side chats under the desk's groups. Folders start shut; one
// opened with a tap stays open on this phone.

interface ChatFolder {
  key: string;
  name: string;
  /** The project a Code folder stands for: a new chat from its + lands there. */
  scope: string | null;
  /** The folder on the desk (Code or Bridge), for its menu; null for Chat groups. */
  path: string | null;
  threads: ThreadRow[];
}

const FOLDERS_OPEN_KEY = "hormachuelos-phone-folders-open";

function openFolders(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(FOLDERS_OPEN_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((key) => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

function setFolderOpen(key: string, open: boolean): void {
  const keys = openFolders();
  if (open) keys.add(key);
  else keys.delete(key);
  try {
    localStorage.setItem(FOLDERS_OPEN_KEY, JSON.stringify([...keys].slice(-200)));
  } catch {}
}

function folderGroups(threads: ThreadRow[]): { folders: ChatFolder[]; loose: ThreadRow[] } {
  const newest = (list: ThreadRow[]) => Math.max(0, ...list.map((thread) => Number(thread.updated_ms || 0)));
  if (phoneSide === "chat") {
    // The desk's own groups, in its order; an older desk sends none.
    const groups = (catalogFor() as { chatGroups?: Array<{ name: string; threads: string[] }> } | null)?.chatGroups ?? [];
    const filed = new Set<string>();
    const folders = groups.map((group, index) => {
      const ids = new Set(group.threads);
      const inside = threads.filter((thread) => ids.has(thread.id));
      for (const thread of inside) filed.add(thread.id);
      return { key: `chat:${index}:${group.name}`, name: group.name, scope: null, path: null, threads: inside };
    });
    return { folders, loose: threads.filter((thread) => !filed.has(thread.id)) };
  }
  const byScope = new Map<string, ThreadRow[]>();
  const loose: ThreadRow[] = [];
  for (const thread of threads) {
    const folder = isBridgeScope(thread.scope) ? thread.scope.slice(BRIDGE_REMOTE_PREFIX.length) : thread.scope;
    if (!folder || folder === "global") {
      loose.push(thread);
      continue;
    }
    const list = byScope.get(thread.scope) ?? [];
    list.push(thread);
    byScope.set(thread.scope, list);
  }
  // The desk's Code folders that hold no chat yet still show, so a folder
  // added from here is there to start a chat in.
  if (phoneSide === "code") {
    const seen = new Set([...byScope.keys()].map(pathKey));
    for (const project of catalogFor()?.projects ?? []) {
      if (seen.has(pathKey(project.path))) continue;
      seen.add(pathKey(project.path));
      byScope.set(project.path, []);
    }
  }
  const folders: ChatFolder[] = [...byScope.entries()]
    .map(([scope, list]) => ({
      key: `${phoneSide}:${scope}`,
      name: scopeName(scope),
      scope: phoneSide === "code" ? scope : null,
      path: isBridgeScope(scope) ? scope.slice(BRIDGE_REMOTE_PREFIX.length) : scope,
      threads: list
    }))
    .sort((a, b) => newest(b.threads) - newest(a.threads));
  // As on the desk, Code chats with no folder sit in their own "Ungrouped" folder.
  if (phoneSide === "code") {
    folders.push({ key: "code:ungrouped", name: "Ungrouped", scope: "global", path: null, threads: loose });
    return { folders, loose: [] };
  }
  return { folders, loose };
}

// ── Working and Done, as on the desk's status board ───────────────────────

/** A copy that has not moved this long is a reply the computer closed on, not one being written. */
const WORKING_STALE_MS = 20 * 60_000;

/** A reply is still being written: the newest message has a start and no end, and the copy is fresh. */
function chatWorking(thread: ThreadRow): boolean {
  return (
    thread.last_role === "assistant" &&
    !!thread.last_started &&
    !thread.last_ended &&
    Date.now() - thread.updated_ms < WORKING_STALE_MS
  );
}

/** One record per paired computer, so switching PCs neither floods nor wipes the other's Done. */
function doneSeenKey(): string {
  return `horma-phone-done-seen:${pairing?.desktopId ?? ""}`;
}

/** The end time of each chat's newest reply this phone has looked at (or cleared from Done), by id. */
function doneSeen(): Record<string, number> | null {
  try {
    const raw = localStorage.getItem(doneSeenKey());
    return raw ? (JSON.parse(raw) as Record<string, number>) : null;
  } catch {
    return null;
  }
}

/** Marks chats seen up to their newest reply's end; `ended` is a fresher end time (the open chat's own). */
function markSeen(ids: string[], ended?: number): void {
  const seen = doneSeen() ?? {};
  for (const id of ids) {
    // The computer's clock on both sides of the compare: a phone set wrong cannot hide or pin a row.
    const value = ended ?? Number(chats.find((thread) => thread.id === id)?.last_ended ?? 0);
    seen[id] = Math.max(seen[id] ?? 0, Number.isFinite(value) ? value : 0);
  }
  // Only chats still listed are worth remembering.
  const listed = new Set(chats.map((thread) => thread.id));
  for (const id of Object.keys(seen)) if (!listed.has(id) && !ids.includes(id)) delete seen[id];
  try {
    localStorage.setItem(doneSeenKey(), JSON.stringify(seen));
  } catch {
    /* private mode: Done rows just come back */
  }
}

/** What finished while you watched the open chat is not news on the list (Back, or leaving the app). */
function markOpenSeen(): void {
  if (!open) return;
  const last = open.messages[open.messages.length - 1];
  markSeen([open.id], last?.role === "assistant" && typeof last.endedMs === "number" ? last.endedMs : undefined);
}

/** Its newest reply ended after this phone last looked at it. */
function chatDone(thread: ThreadRow): boolean {
  const ended = Number(thread.last_ended);
  if (thread.last_role !== "assistant" || !Number.isFinite(ended) || ended <= 0) return false;
  const seen = doneSeen();
  // First time here: what already finished is old news, not Done.
  if (!seen) {
    markSeen(chats.map((row) => row.id));
    return false;
  }
  return ended > (seen[thread.id] ?? 0);
}

function boardSection(list: HTMLElement, label: string, threads: ThreadRow[], state: "working" | "done"): void {
  if (threads.length === 0) return;
  const head = el("div", "section-label board-head");
  head.appendChild(el("span", "", label));
  head.appendChild(el("span", "board-count", String(threads.length)));
  list.appendChild(head);
  const rows = el("div", "chat-rows board-rows");
  for (const thread of threads) {
    const row = el("div", `board-row state-${state}`);
    const open = chatRow(thread, state === "done" ? "Finished" : "Working");
    row.appendChild(open);
    if (state === "done") {
      const clear = el("button", "icon-btn board-clear");
      clear.appendChild(icon("x", 16));
      clear.title = "Clear";
      clear.setAttribute("aria-label", `Clear ${thread.title || "New chat"} from Done`);
      clear.addEventListener("click", () => {
        markSeen([thread.id]);
        render();
      });
      row.appendChild(clear);
    }
    rows.appendChild(row);
  }
  list.appendChild(rows);
}

function chatRow(thread: ThreadRow, board?: "Finished" | "Working"): HTMLElement {
  const row = el("button", "chat-row");
  row.dataset.title = (thread.title || "New chat").toLowerCase();
  const grow = el("div", "grow");
  grow.appendChild(el("div", "name", thread.title || "New chat"));
  if (board) {
    // "Finished · my-project": the folder only where chats live in folders.
    const where = phoneSide === "code" ? scopeName(thread.scope) : "";
    const meta = el("div", "meta");
    if (board === "Finished") meta.appendChild(icon("check", 12));
    else meta.appendChild(el("span", "line-sheen", "Working"));
    if (board === "Finished" || where) meta.appendChild(el("span", "", [board === "Finished" ? "Finished" : "", where].filter(Boolean).join(" · ")));
    grow.appendChild(meta);
  }
  row.appendChild(grow);
  if (liveNow(thread.id)) {
    const dot = el("span", "live-dot", "Live");
    dot.title = "The AI is using the preview in this chat";
    row.appendChild(dot);
  }
  row.appendChild(el("span", "time", when(Number(thread.updated_ms || 0))));
  row.addEventListener("click", () =>
    void openThread(
      thread.id,
      thread.title,
      thread.scope,
      thread.provider && thread.model ? { provider: thread.provider, model: thread.model } : null
    )
  );
  // A long press names the chat, as the desk's Rename does.
  row.addEventListener("contextmenu", (event) => {
    if (!canManage()) return;
    event.preventDefault();
    renameChat(thread.id, thread.title || "New chat", thread.scope);
  });
  return row;
}

function folderNode(folder: ChatFolder): HTMLElement {
  const closed = !openFolders().has(folder.key);
  const node = el("div", `folder ${closed ? "closed" : ""}`);
  const head = el("div", "folder-row");
  const toggle = el("button", "folder-toggle");
  toggle.setAttribute("aria-expanded", String(!closed));
  const chevron = el("span", "folder-chevron");
  chevron.appendChild(icon("chevron", 14));
  const mark = el("span", "folder-mark");
  const paintMark = (open: boolean) => {
    mark.textContent = "";
    mark.appendChild(icon(open ? "folderOpen" : "folder", 16));
  };
  paintMark(!closed);
  toggle.append(chevron, mark, el("span", "folder-name", folder.name), el("span", "folder-count", String(folder.threads.length)));
  toggle.addEventListener("click", () => {
    const nowClosed = !node.classList.contains("closed");
    node.classList.toggle("closed", nowClosed);
    toggle.setAttribute("aria-expanded", String(!nowClosed));
    paintMark(!nowClosed);
    setFolderOpen(folder.key, !nowClosed);
  });
  head.appendChild(toggle);
  const bridgeStart = phoneSide === "bridge" && !!folder.path && canBridgeChat();
  if (folder.scope || bridgeStart) {
    const add = el("button", "icon-btn folder-add");
    add.appendChild(icon("plus", 16));
    add.title = `New chat in ${folder.name}`;
    add.setAttribute("aria-label", add.title);
    add.addEventListener("click", () => (folder.scope ? void startNewChat(folder.scope) : pickBridgeStart(folder.path)));
    head.appendChild(add);
  }
  if (folder.path && canManage()) {
    const removable = phoneSide === "code" || (phoneSide === "bridge" && canBridgeFolders());
    const more = el("button", "icon-btn folder-more");
    more.appendChild(icon("more", 16));
    more.title = `${folder.name}: rename${removable ? " or remove" : ""}`;
    more.setAttribute("aria-label", more.title);
    more.addEventListener("click", () => folderMenu(folder));
    head.appendChild(more);
  }
  node.appendChild(head);
  const rows = el("div", "folder-chats chat-rows");
  for (const thread of folder.threads) rows.appendChild(chatRow(thread));
  if (folder.threads.length === 0) rows.appendChild(el("div", "folder-empty", "No chats yet"));
  node.appendChild(rows);
  return node;
}

// ── folder and chat names, sent to the desk ───────────────────────────────

/**
 * Ask the desk to change a folder or a chat name and wait for its answer:
 * null when it is done, else what went wrong in plain words. These ride the
 * fetch command, which every database already takes.
 */
async function manageOnDesk(payload: Record<string, unknown>, threadId: string | null = null): Promise<string | null> {
  if (!pairing) return "Pair a computer first.";
  let id: string;
  try {
    id = await sendCommand(pairing, "fetch", threadId, payload);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  for (const wait of [500, 800, 1200, 1500, 2000, 2500, 3000, 4000]) {
    await new Promise((done) => window.setTimeout(done, wait));
    const outcome = await commandState(id).catch(() => null);
    if (outcome?.status === "failed") return outcome.error || "Your computer could not do that.";
    if (outcome?.status === "done") {
      // The desk's row carries the new folder list a moment after it answers.
      const redraw = () =>
        refreshDesks()
          .then(() => loadChats())
          .then(() => render());
      await redraw();
      window.setTimeout(() => void redraw(), 2500);
      return null;
    }
  }
  return "Your computer has not answered. Is it awake, with HORMACHUELOS open?";
}

/** A small sheet with one text box; `submit` answers an error to keep it open. */
function askText(options: {
  title: string;
  hint?: string;
  value?: string;
  placeholder?: string;
  confirm: string;
  submit: (value: string) => Promise<string | null>;
}): void {
  const overlay = el("div", "sheet-overlay");
  const panel = el("div", "sheet-panel name-sheet");
  panel.appendChild(el("div", "sheet-handle"));
  const head = el("div", "sheet-head");
  head.appendChild(el("div", "sheet-title", options.title));
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.addEventListener("click", () => overlay.remove());
  head.appendChild(close);
  panel.appendChild(head);
  const body = el("form", "sheet-body");
  if (options.hint) body.appendChild(el("p", "sheet-hint", options.hint));
  const field = el("label", "field");
  const input = document.createElement("input");
  input.type = "text";
  input.value = options.value ?? "";
  input.placeholder = options.placeholder ?? "";
  input.autocomplete = "off";
  input.maxLength = 400;
  field.appendChild(input);
  body.appendChild(field);
  const error = el("div", "error");
  error.hidden = true;
  body.appendChild(error);
  const go = el("button", "btn primary", options.confirm);
  go.type = "submit";
  body.appendChild(go);
  body.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value || go.disabled) return;
    go.disabled = true;
    input.disabled = true;
    go.textContent = "Working...";
    error.hidden = true;
    void options.submit(value).then((problem) => {
      if (!problem) {
        overlay.remove();
        return;
      }
      error.textContent = problem;
      error.hidden = false;
      go.disabled = false;
      input.disabled = false;
      go.textContent = options.confirm;
    });
  });
  panel.appendChild(body);
  overlay.appendChild(panel);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
  window.setTimeout(() => {
    input.focus();
    input.select();
  }, 60);
}

function addFolder(): void {
  askText({
    title: "Add a folder",
    hint: "Type a name to make a new folder in Projects on your computer, or paste the full path of a folder that is already there.",
    placeholder: "my-site, or C:\\Users\\you\\Documents\\my-site",
    confirm: "Add folder",
    submit: (folder) => manageOnDesk({ manage: "folder-add", folder })
  });
}

function renameChat(id: string, title: string, scope: string): void {
  askText({
    title: "Rename chat",
    value: title,
    confirm: "Rename",
    submit: async (name) => {
      const problem = await manageOnDesk({ manage: "chat-rename", title: name, scope }, id);
      if (!problem && open?.id === id) {
        open.title = name;
        render();
      }
      return problem;
    }
  });
}

/** A folder's menu: rename it everywhere; a Code folder can also leave the list. */
/**
 * New Bridge chat: pick the folder (unless a folder's + chose it) and the
 * coding agent. Third-party tools are listed but cannot be picked: signed in
 * to a Claude or Google subscription, outside use can get that account banned.
 */
function pickBridgeStart(preset: string | null): void {
  const catalog = catalogFor();
  const agents = catalog?.bridgeAgents ?? [];
  const folders: Array<{ path: string; name: string }> = [];
  const seen = new Set<string>();
  const addFolder = (path: string) => {
    const key = pathKey(path);
    if (!path || seen.has(key)) return;
    seen.add(key);
    folders.push({ path, name: scopeName(path) });
  };
  for (const thread of chats) if (isBridgeScope(thread.scope)) addFolder(thread.scope.slice(BRIDGE_REMOTE_PREFIX.length));
  for (const project of catalog?.projects ?? []) addFolder(project.path);
  let folder = preset ?? folders[0]?.path ?? null;
  let agent = agents.find((item) => item.phone)?.id ?? null;

  const overlay = el("div", "sheet-overlay");
  const panel = el("div", "sheet-panel");
  panel.appendChild(el("div", "sheet-handle"));
  const head = el("div", "sheet-head");
  head.appendChild(el("div", "sheet-title", "New Bridge chat"));
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.addEventListener("click", () => overlay.remove());
  head.appendChild(close);
  panel.appendChild(head);
  const body = el("div", "sheet-body");
  const start = el("button", "btn primary sheet-confirm", "Start chat") as HTMLButtonElement;
  const paintStart = () => {
    start.disabled = !folder || !agent;
  };

  /** A list of choices; the picked one wears a tick. */
  const choices = (
    title: string,
    items: Array<{ id: string; name: string; meta?: string; off?: boolean }>,
    chosen: () => string | null,
    pick: (id: string) => void
  ) => {
    const label = el("div", "section-label");
    label.appendChild(el("span", "", title));
    body.appendChild(label);
    const group = el("div", "group-list");
    const rows: Array<{ row: HTMLButtonElement; id: string }> = [];
    const paint = () => {
      for (const { row, id } of rows) {
        row.classList.toggle("picked", id === chosen());
        const mark = row.querySelector(".pick-mark");
        if (mark) mark.replaceChildren(...(id === chosen() ? [icon("check", 16)] : []));
      }
    };
    for (const item of items) {
      const row = el("button", "group-row action") as HTMLButtonElement;
      const words = el("div", "grow");
      words.appendChild(el("div", "name", item.name));
      if (item.meta) words.appendChild(el("div", "meta", item.meta));
      row.appendChild(words);
      row.appendChild(el("span", "pick-mark"));
      if (item.off) row.disabled = true;
      row.addEventListener("click", () => {
        pick(item.id);
        paint();
        paintStart();
      });
      rows.push({ row, id: item.id });
      group.appendChild(row);
    }
    body.appendChild(group);
    paint();
  };

  if (!preset) {
    if (folders.length === 0) {
      body.appendChild(el("div", "sheet-hint", "No folders yet. Add one in Code first, then start a Bridge chat in it."));
    } else {
      choices("Folder", folders.map((item) => ({ id: item.path, name: item.name, meta: item.path })), () => folder, (id) => (folder = id));
    }
  } else {
    body.appendChild(el("div", "sheet-hint", `In ${scopeName(preset)}`));
  }
  if (agents.length === 0) {
    body.appendChild(el("div", "sheet-hint", "No coding agents found on your computer. Add one in Bridge there."));
  } else {
    choices(
      "Coding agent",
      agents.map((item) => ({
        id: item.id,
        name: item.name,
        meta: item.phone ? undefined : "Computer only: keeps that account safe from a ban",
        off: !item.phone
      })),
      () => agent,
      (id) => (agent = id)
    );
  }
  body.appendChild(
    el("div", "sheet-hint", "Each message goes when you tap Send - nothing is sent by itself. Sign-in stays on your computer.")
  );
  start.addEventListener("click", () => {
    if (!folder || !agent) return;
    overlay.remove();
    void startBridgeChat(folder, agent);
  });
  paintStart();
  body.appendChild(start);
  panel.appendChild(body);
  overlay.appendChild(panel);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
}

async function startBridgeChat(folder: string, agent: string): Promise<void> {
  if (!pairing) return;
  teardown();
  subscribeChatList(pairing.desktopId);
  subscribeCommands();
  const id = crypto.randomUUID();
  open = emptyChat(id, "New chat", `${BRIDGE_REMOTE_PREFIX}${folder}`, null);
  open.bridgeAgent = agent;
  open.loading = false;
  screen = "chat";
  render();
  subscribeThread(id);
  document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
}

function folderMenu(folder: ChatFolder): void {
  const path = folder.path;
  if (!path) return;
  const overlay = el("div", "sheet-overlay");
  const panel = el("div", "sheet-panel");
  panel.appendChild(el("div", "sheet-handle"));
  const head = el("div", "sheet-head");
  head.appendChild(el("div", "sheet-title", folder.name));
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.addEventListener("click", () => overlay.remove());
  head.appendChild(close);
  panel.appendChild(head);
  const body = el("div", "sheet-body");
  const group = el("div", "group-list");
  body.appendChild(group);
  const rename = el("button", "group-row action");
  rename.appendChild(icon("folder", 18));
  const renameText = el("div", "grow");
  renameText.appendChild(el("div", "name", "Rename folder"));
  renameText.appendChild(el("div", "meta", "The name the app shows. The folder on your computer keeps its own."));
  rename.appendChild(renameText);
  rename.addEventListener("click", () => {
    overlay.remove();
    askText({
      title: "Rename folder",
      value: folder.name,
      confirm: "Rename",
      submit: (name) => manageOnDesk({ manage: "folder-rename", path, name })
    });
  });
  group.appendChild(rename);
  const bridgeSide = phoneSide === "bridge";
  if (phoneSide === "code" || (bridgeSide && canBridgeFolders())) {
    const remove = el("button", "group-row danger");
    remove.appendChild(icon("x", 18));
    const removeText = el("div", "grow");
    const removeName = el("div", "name", "Remove from list");
    removeText.appendChild(removeName);
    removeText.appendChild(
      el(
        "div",
        "meta",
        bridgeSide
          ? "Archives its Bridge chats. Nothing is deleted: Archived in Bridge on your computer brings them back."
          : "Takes it off the list in HORMACHUELOS. The folder, its files and its chats stay on your computer."
      )
    );
    remove.appendChild(removeText);
    const error = el("div", "error");
    error.hidden = true;
    let armed = false;
    remove.addEventListener("click", () => {
      // The first tap asks; the second removes.
      if (!armed) {
        armed = true;
        removeName.textContent = "Tap again to remove";
        return;
      }
      remove.disabled = true;
      removeName.textContent = "Removing...";
      void manageOnDesk({ manage: "folder-remove", path, ...(bridgeSide ? { side: "bridge" } : {}) }).then((problem) => {
        if (!problem) {
          overlay.remove();
          return;
        }
        error.textContent = problem;
        error.hidden = false;
        remove.disabled = false;
        armed = false;
        removeName.textContent = "Remove from list";
      });
    });
    group.appendChild(remove);
    body.appendChild(error);
  }
  panel.appendChild(body);
  overlay.appendChild(panel);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
}

/** Filters the list in place, so typing never rebuilds it under the thumb. */
function chatSearch(list: HTMLElement): HTMLElement {
  const field = el("label", "search-field chat-search");
  field.appendChild(icon("search", 15));
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "Search chats";
  input.addEventListener("input", () => {
    const query = input.value.trim().toLowerCase();
    list.classList.toggle("searching", query.length > 0);
    list.querySelectorAll<HTMLElement>(".chat-row").forEach((row) => {
      row.hidden = query.length > 0 && !(row.dataset.title ?? "").includes(query);
    });
    list.querySelectorAll<HTMLElement>(".folder").forEach((folder) => {
      folder.hidden = query.length > 0 && !folder.querySelector(".chat-row:not([hidden])");
    });
    // Working and Done: a row goes with its chat, a heading with its last row.
    list.querySelectorAll<HTMLElement>(".board-row").forEach((row) => {
      row.hidden = !!row.querySelector(".chat-row[hidden]");
    });
    list.querySelectorAll<HTMLElement>(".board-rows").forEach((rows) => {
      const shown = !!rows.querySelector(".board-row:not([hidden])");
      rows.hidden = !shown;
      if (rows.previousElementSibling instanceof HTMLElement) rows.previousElementSibling.hidden = !shown;
    });
  });
  field.appendChild(input);
  return field;
}

/** The small account sheet behind the phone button. */
/** A picture older than this is no longer called live. */
const PEEK_STALE_MS = 15_000;

/**
 * The Computers page: one card per paired PC with its main screen live while
 * the page is open (PCs that list "screen-peek"), its name and state, and a
 * tap into its full screen view or its chats.
 */
function computerCards(content: HTMLElement, overlay: HTMLElement, fresh = false): void {
  // One card per PC: an old pairing to the same PC (re-paired) steps aside for
  // the one in use, else the newest.
  const all = pairings();
  const known = all.filter((entry) => {
    const same = all.filter((other) => other.desktopId === entry.desktopId);
    const keep =
      same.find((other) => other.deviceId === pairing?.deviceId) ??
      same.reduce((best, other) => (other.pairedAt > best.pairedAt ? other : best));
    return keep === entry;
  });
  content.appendChild(el("div", "section-label", known.length > 1 ? `Your computers - ${known.length}` : "Your computer"));
  const cards = el("div", "pc-cards");
  content.appendChild(cards);

  // Set below once the glances start; resolves when their channels are gone.
  let stopGlances: () => Promise<void> = () => Promise.resolve();
  const choose = (choice: Pairing, then: "screen" | "chats"): void => {
    const glancesGone = stopGlances();
    overlay.remove();
    if (choice.deviceId !== pairing?.deviceId) {
      // The PC left behind hears this phone stop watching, not the new one.
      teardown();
      pairing = choice;
      preferPairing(choice.deviceId);
      subscribeCommands();
      subscribeChatList(choice.desktopId);
      screen = "chats";
      void refreshDesks();
      void loadChats();
    } else if (then === "chats") screen = "chats";
    render();
    // After the glances' channels are gone: the full view opens its own, of the same name.
    if (then === "screen") void glancesGone.then(() => openScreen());
  };

  type Spot = { card: HTMLElement; image: HTMLImageElement; badge: HTMLElement; at: number };
  const spots = new Map<string, Spot>();
  const glances: { pairing: Pairing; isPrivate: boolean }[] = [];
  for (const choice of known) {
    const desk = desks.find((row) => row.id === choice.desktopId);
    const online = desktopOnline(desk);
    const current = choice.deviceId === pairing?.deviceId;
    // The full view of this PC is already open (floating): it shares the
    // glance's channel, so the glance stays out of its way.
    const watching = online && current && screenOpen;
    const glance = online && !watching && !!desk?.catalog?.features?.includes("screen-peek");
    const name = choice.desktopName || "My PC";
    const card = el("div", `pc-card${current ? " current" : ""}${online ? "" : " offline"}`);

    const shot = el("button", "pc-shot");
    shot.setAttribute("aria-label", `See the screen of ${name}`);
    shot.disabled = !online;
    const image = el("img", "pc-img");
    image.alt = "";
    const empty = el("div", "pc-empty");
    empty.appendChild(icon("monitor", 28));
    empty.appendChild(
      el(
        "div",
        "",
        !online
          ? desk?.last_seen_at
            ? `Offline - last seen ${when(Date.parse(desk.last_seen_at))}`
            : "Not seen yet"
          : watching
            ? "You are watching this screen"
            : glance
              ? "Connecting..."
              : "Update HORMACHUELOS on this PC to see its screen here"
      )
    );
    const badge = el(
      "div",
      `pc-badge${online ? (watching ? " live" : "") : " off"}`,
      online ? (watching ? "Watching now" : glance ? "Connecting" : "Online") : "Offline"
    );
    shot.append(image, empty, badge);
    shot.addEventListener("click", () => choose(choice, "screen"));

    const foot = el("div", "pc-foot");
    const words = el("div", "grow");
    words.appendChild(el("div", "name", name));
    words.appendChild(el("div", "meta", `${desk ? desktopLine(desk) : "Not seen yet"} - as ${choice.deviceName}`));
    foot.appendChild(words);
    if (current) foot.appendChild(el("span", "pc-tag", "Open now"));

    const actions = el("div", "pc-actions");
    const view = el("button", "pc-btn primary");
    view.append(icon("eye", 16), el("span", "", "View screen"));
    view.disabled = !online;
    view.addEventListener("click", () => choose(choice, "screen"));
    const chats = el("button", "pc-btn");
    chats.append(icon("chat", 16), el("span", "", "Chats"));
    chats.addEventListener("click", () => choose(choice, "chats"));
    actions.append(view, chats);

    card.append(shot, foot, actions);
    cards.appendChild(card);
    if (glance) {
      spots.set(choice.desktopId, { card, image, badge, at: 0 });
      glances.push({ pairing: choice, isPrivate: !isOlderVersion(desk?.app_version, PRIVATE_LIVE_VERSION) });
    }
  }

  const more = el("div", "group-list pc-more");
  const pairAnother = el("button", "group-row action");
  pairAnother.appendChild(icon("plus", 18));
  pairAnother.appendChild(el("span", "grow name", "Pair another computer"));
  pairAnother.addEventListener("click", () => {
    overlay.remove();
    pairing = null;
    screen = "pair";
    void refreshDesks();
    render();
  });
  more.appendChild(pairAnother);
  content.appendChild(more);

  if (glances.length)
    stopGlances = watchPeeks(glances, (desktopId, peek) => {
      const spot = spots.get(desktopId);
      if (!spot) return;
      spot.at = Date.now();
      if ("busy" in peek) {
        spot.card.classList.remove("has-picture");
        spot.badge.className = "pc-badge busy";
        spot.badge.textContent = "A phone is in control";
        return;
      }
      spot.image.src = peek.url;
      spot.card.classList.add("has-picture");
      spot.badge.className = "pc-badge live";
      spot.badge.textContent = "Live";
    });
  // The glances last as long as the page: however it closes, they stop.
  const watch = window.setInterval(() => {
    if (!overlay.isConnected) {
      window.clearInterval(watch);
      void stopGlances();
      return;
    }
    for (const spot of spots.values()) {
      if (spot.at && Date.now() - spot.at > PEEK_STALE_MS && spot.badge.classList.contains("live")) {
        spot.badge.className = "pc-badge";
        spot.badge.textContent = "Waiting";
      }
    }
  }, 1000);

  // The list of PCs may be minutes old: read it again, and redraw if a PC came
  // online, went away or was updated meanwhile.
  if (!fresh) {
    const state = (): string =>
      known
        .map((entry) => {
          const desk = desks.find((row) => row.id === entry.desktopId);
          return `${entry.desktopId}:${desktopOnline(desk)}:${desk?.catalog?.features?.includes("screen-peek")}`;
        })
        .join("|");
    const before = state();
    void refreshDesks().then(async () => {
      if (!overlay.isConnected || state() === before) return;
      window.clearInterval(watch);
      await stopGlances();
      if (!overlay.isConnected) return;
      content.replaceChildren();
      computerCards(content, overlay, true);
    });
  }
}

/** A Settings row that turns something on and off. */
function switchRow(name: string, meta: string, get: () => boolean, set: (on: boolean) => void): HTMLElement {
  const row = el("button", "group-row");
  const grow = el("div", "grow");
  grow.appendChild(el("div", "name", name));
  grow.appendChild(el("div", "meta", meta));
  row.appendChild(grow);
  const state = el("span", "live-switch");
  const paint = () => {
    const on = get();
    state.textContent = on ? "On" : "Off";
    state.classList.toggle("on", on);
    row.setAttribute("aria-pressed", String(on));
  };
  paint();
  row.appendChild(state);
  row.addEventListener("click", () => {
    set(!get());
    paint();
  });
  return row;
}

/** A Settings row that opens a page of the site. */
function linkRow(iconName: keyof typeof ICONS, name: string, href: string): HTMLElement {
  const link = el("a", "group-row") as HTMLAnchorElement;
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener";
  link.appendChild(icon(iconName, 18));
  link.appendChild(el("span", "grow name", name));
  return link;
}

/** A row of choices, one lit. */
function segmented<T extends string>(
  choices: ReadonlyArray<readonly [T, string]>,
  current: T,
  pick: (id: T) => void
): HTMLElement {
  const box = el("div", "segmented");
  for (const [id, label] of choices) {
    const button = el("button", `seg-btn ${current === id ? "active" : ""}`, label);
    button.addEventListener("click", () => {
      pick(id);
      for (const other of Array.from(box.children)) other.classList.toggle("active", other === button);
    });
    box.appendChild(button);
  }
  return box;
}

/** The bottom bar's Computers and Settings pages. */
function sheet(part: "computers" | "settings" = "settings"): void {
  // A whole page above the bottom bar, laid out like Usage (not a sheet that slides up).
  const overlay = el("div", "nav-page");
  overlay.dataset.nav = part;
  const head = el("div", "usage-bar");
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => overlay.remove());
  const heading = el("div", "usage-heading");
  heading.append(
    el("div", "usage-title", part === "computers" ? "Computers" : "Settings"),
    el("div", "usage-sub", part === "computers" ? "Your paired computers, live" : "Look, notifications and your account")
  );
  head.append(close, heading);
  overlay.appendChild(head);
  const scroll = el("div", "usage-scroll");
  const content = el("div", "nav-page-body");
  scroll.appendChild(content);
  overlay.appendChild(scroll);

  if (part === "settings") {
    content.appendChild(el("div", "section-label", "Appearance"));
    const themes = el("div", "segmented");
    for (const [id, label] of [["dark", "Dark"], ["light", "Light"], ["system", "System"]] as const) {
      const button = el("button", `seg-btn ${phoneTheme === id ? "active" : ""}`, label);
      button.addEventListener("click", () => {
        setTheme(id);
        for (const other of Array.from(themes.children)) other.classList.toggle("active", other === button);
      });
      themes.appendChild(button);
    }
    content.appendChild(themes);

    content.appendChild(el("div", "section-label", "Text size in chats"));
    content.appendChild(
      segmented(
        [
          ["small", "Small"],
          ["normal", "Normal"],
          ["large", "Large"]
        ] as const,
        textSize(),
        setTextSize
      )
    );

    content.appendChild(el("div", "section-label", "Screen view"));
    const screenGroup = el("div", "group-list");
    screenGroup.appendChild(
      switchRow(
        "Keep the screen on while watching",
        "Your phone does not dim while it shows the computer",
        awakeWhileWatching,
        (on) => {
          try {
            localStorage.setItem(AWAKE_KEY, on ? "on" : "off");
          } catch {}
          if (screenOpen) holdScreenAwake(on);
        }
      )
    );
    screenGroup.appendChild(
      switchRow("Buzz on taps", "A short buzz when you hold or drag in control", controlBuzzOn, setControlBuzz)
    );
    content.appendChild(screenGroup);
    content.appendChild(el("div", "section-label", "Phone control starts in"));
    content.appendChild(
      segmented(
        [
          ["touch", "Touch"],
          ["touchpad", "Touchpad"]
        ] as const,
        controlTapMode(),
        setControlTapMode
      )
    );
  }

  if (part === "computers") computerCards(content, overlay);

  if (part === "settings" && androidShell) {
    content.appendChild(el("div", "section-label", "App"));
    const appGroup = el("div", "group-list");
    const version = el("div", "group-row static");
    version.appendChild(el("span", "grow name", "Version"));
    version.appendChild(el("span", "meta", androidShell.versionName()));
    appGroup.appendChild(version);
    if (androidUpdateReady()) {
      const update = el("button", "group-row action");
      update.dataset.update = "1";
      update.appendChild(icon("zap", 18));
      const label = el("span", "grow name");
      label.dataset.updateLabel = "1";
      update.appendChild(label);
      update.addEventListener("click", startAndroidUpdate);
      appGroup.appendChild(update);
    } else {
      const check = el("button", "group-row");
      check.appendChild(el("span", "grow name", "Check for updates"));
      const result = el("span", "meta");
      check.appendChild(result);
      check.addEventListener("click", async () => {
        result.textContent = "Checking...";
        await checkAndroidUpdate();
        if (androidUpdateReady()) {
          overlay.remove();
          sheet("settings");
        } else result.textContent = androidFeed ? "Up to date" : "Could not check";
      });
      appGroup.appendChild(check);
    }
    content.appendChild(appGroup);
    const note = el("div", "update-note");
    note.dataset.updateNote = "1";
    content.appendChild(note);
  } else if (part === "settings" && onAndroid && androidFeed) {
    content.appendChild(el("div", "section-label", "App"));
    const appGroup = el("div", "group-list");
    const get = el("a", "group-row action") as HTMLAnchorElement;
    get.href = ANDROID_APK;
    get.appendChild(icon("phone", 18));
    get.appendChild(el("span", "grow name", "Get the Android app"));
    get.appendChild(el("span", "meta", androidFeed.versionName));
    appGroup.appendChild(get);
    content.appendChild(appGroup);
  }

  if (part === "settings" && liveSupported()) {
    content.appendChild(el("div", "section-label", "Live preview"));
    const liveGroup = el("div", "group-list");
    const choices: Array<[keyof LiveSettings, string, string]> = [
      ["auto", "Show the preview while the AI works", "A small window in the chat, by itself"],
      ["saver", "Smaller pictures on mobile data", "Saves data away from Wi-Fi"],
      ["buzz", "Buzz when the AI clicks", "A short tap you can feel"],
      ["tell", "Tell me when an answer is done", "Also when the AI asks, while the app is away"]
    ];
    for (const [key, name, meta] of choices) {
      const row = el("button", "group-row");
      const grow = el("div", "grow");
      grow.appendChild(el("div", "name", name));
      grow.appendChild(el("div", "meta", meta));
      row.appendChild(grow);
      const state = el("span", "live-switch");
      const paint = () => {
        const on = liveSettings()[key];
        state.textContent = on ? "On" : "Off";
        state.classList.toggle("on", on);
        row.setAttribute("aria-pressed", String(on));
      };
      paint();
      row.appendChild(state);
      row.addEventListener("click", () => {
        setLiveSetting(key, !liveSettings()[key]);
        paint();
      });
      liveGroup.appendChild(row);
    }
    content.appendChild(liveGroup);
  }

  if (part === "settings") {
    content.appendChild(el("div", "section-label", "Account"));
    const account = el("div", "group-list");
    content.appendChild(account);
    if (session?.user.email) {
      const who = el("div", "group-row static");
      who.appendChild(el("span", "grow meta", session.user.email));
      account.appendChild(who);
    }
    const plan = el("button", "group-row");
    plan.appendChild(icon("gauge", 18));
    plan.appendChild(el("span", "grow name", "Plan and usage"));
    const planName = el("span", "meta");
    plan.appendChild(planName);
    plan.addEventListener("click", () => {
      overlay.remove();
      openUsage();
    });
    account.appendChild(plan);
    void loadPlanUsage().then((state) => {
      if (state?.planLabel) planName.textContent = state.planLabel;
    });
    account.appendChild(linkRow("zap", "Manage plan and billing", `${SITE_ORIGIN}/account`));
    const forget = el("button", "group-row danger", "Forget this phone on the computer");
    forget.disabled = !pairing;
    forget.addEventListener("click", () => {
      if (!pairing) return;
      // Revoke it in the cloud too, so the PC stops listing it as allowed.
      void forgetDevice(pairing).catch(() => {});
      removePairing(pairing.deviceId);
      overlay.remove();
      pairing = pairings()[0] ?? null;
      if (!pairing) {
        screen = "pair";
        render();
        return;
      }
      teardown();
      subscribeCommands();
      subscribeChatList(pairing.desktopId);
      screen = "chats";
      void loadChats();
      render();
    });
    account.appendChild(forget);

    const out = el("button", "group-row", "Sign out");
    out.addEventListener("click", () => {
      overlay.remove();
      void signOut();
    });
    account.appendChild(out);

    content.appendChild(el("div", "section-label", "Help"));
    const help = el("div", "group-list");
    help.appendChild(linkRow("history", "What's new", `${SITE_ORIGIN}/changelog`));
    help.appendChild(linkRow("chat", "Get help on Discord", "https://discord.gg/zM2YhnqbMq"));
    help.appendChild(linkRow("shield", "Privacy", `${SITE_ORIGIN}/privacy`));
    help.appendChild(linkRow("file", "Terms", `${SITE_ORIGIN}/terms`));
    content.appendChild(help);
  }

  // On the body like Usage, so a redraw of the chat list leaves the page open.
  document.body.appendChild(overlay);
  paintUpdate();
}

function drawChat(): void {
  if (!open) return;
  const wrap = el("div", "chat");
  const bar = el("div", "topbar");
  const back = el("button", "icon-btn");
  back.appendChild(icon("back", 22));
  back.addEventListener("click", () => {
    markOpenSeen();
    teardown();
    open = null;
    ask = null;
    screen = "chats";
    void loadChats();
    render();
  });
  bar.appendChild(back);
  const grow = el("div", "title chat-title");
  grow.textContent = open.title;
  const sub = el("span", "sub");
  const bridgeChat = isBridgeScope(open.scope);
  const viewOnly = bridgeChat && !canBridgeChat();
  sub.textContent = bridgeChat ? `Bridge · ${scopeName(open.scope)}` : scopeName(open.scope);
  grow.appendChild(sub);
  bar.appendChild(grow);
  if (canManage()) {
    const name = el("button", "icon-btn");
    name.appendChild(icon("more", 20));
    name.title = "Rename this chat";
    name.setAttribute("aria-label", name.title);
    const chat = open;
    name.addEventListener("click", () => renameChat(chat.id, chat.title, chat.scope));
    bar.appendChild(name);
  }
  const peek = el("button", "icon-btn");
  peek.appendChild(icon("eye", 20));
  peek.title = "See this computer's screen";
  peek.addEventListener("click", () => openScreen());
  bar.appendChild(peek);
  wrap.appendChild(bar);

  const transcript = el("div", "transcript");
  renderMessages(transcript, open.messages, transcriptLook(), open.freshReply);
  // "Thinking" sits right under the last message, as on the desk.
  const status = el("div", "hint-line");
  transcript.appendChild(status);
  paintEmptyWelcome(transcript);
  paintChoices(transcript);
  paintConfirm(transcript);
  wrap.appendChild(transcript);

  const askSlot = el("div", "ask-slot");
  wrap.appendChild(askSlot);

  const staging = el("div", "staging hidden");
  wrap.appendChild(staging);

  const pending = el("div", "pending hidden");
  wrap.appendChild(pending);

  if (viewOnly) {
    // No composer: Bridge prompts are typed at the desk, never sent unattended.
    const dock = el("div", "composer-dock");
    const note = el("div", "view-only");
    note.appendChild(icon("eye", 16));
    note.appendChild(
      el("span", "", `View only. To type here, ${bridgeTypingHint()}`)
    );
    dock.appendChild(note);
    wrap.appendChild(dock);
    app.appendChild(wrap);
    repaintAction = null;
    repaintModelPill = null;
    transcript.scrollTop = transcript.scrollHeight;
    paintStatus(status);
    return;
  }

  // One rounded box, as on the desk: the message on top, then attach, model,
  // mode and Send along its bottom edge.
  const dock = el("div", "composer-dock");
  const composer = el("div", "composer");
  const tools = el("div", "composer-row");
  const attach = el("button", "icon-btn attach");
  attach.appendChild(icon("paperclip", 18));
  attach.title = "Attach files";
  const picker = document.createElement("input");
  picker.type = "file";
  picker.multiple = true;
  picker.className = "file-input";
  picker.addEventListener("change", () => {
    void stageFiles(picker.files);
    picker.value = "";
  });
  attach.addEventListener("click", () => picker.click());
  if (bridgeChat) {
    // A Bridge chat runs the agent picked for it on the computer: no files, model or mode from here.
    const name = catalogFor()?.bridgeAgents?.find((item) => item.id === open?.bridgeAgent)?.name;
    if (name) {
      const chip = el("span", "model-pill agent-chip");
      chip.appendChild(icon("plug", 13));
      chip.appendChild(el("span", "model-pill-name", name));
      tools.appendChild(chip);
    }
    repaintModelPill = null;
  } else {
    tools.appendChild(attach);
    tools.appendChild(picker);
    const modelBar = paintModelBar();
    if (modelBar) tools.appendChild(modelBar);
    // "12% left" shows only when the plan runs low; it opens the Usage screen.
    tools.appendChild(el("span", "usage-chip-slot"));
  }
  tools.appendChild(el("span", "spacer"));
  const box = el("textarea");
  box.rows = 1;
  box.placeholder = bridgeChat ? "Message your coding agent..." : "Message your computer...";
  const autoGrow = () => {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, Math.round(window.innerHeight * 0.34))}px`;
  };
  box.addEventListener("input", autoGrow);
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendPrompt();
    }
  });
  composer.appendChild(box);

  const action = el("button", "round-btn");
  // Built here once, but the label lives on `open.running`, which changes
  // while the screen is up. Keep a handle so a realtime settle can swap
  // Stop back to Send without rebuilding the whole chat.
  const paintAction = () => {
    action.textContent = "";
    action.classList.toggle("stop", open?.running === true);
    if (open?.running) {
      action.appendChild(icon("stop", 18));
      action.title = "Stop";
    } else {
      action.appendChild(icon("send", 18));
      action.title = "Send";
    }
  };
  action.addEventListener("click", () => {
    if (open?.running) void stopRun();
    else void sendPrompt();
  });
  repaintAction = paintAction;
  paintAction();
  tools.appendChild(action);
  composer.appendChild(tools);
  dock.appendChild(composer);
  wrap.appendChild(dock);
  app.appendChild(wrap);
  transcript.scrollTop = transcript.scrollHeight;

  paintStatus(status);
  paintAskLocal(askSlot);
  paintStaging();
  paintPending();
  paintPlanChip();
  refreshPlanSoon();
  window.setTimeout(() => box.focus(), 50);
  // The desk's menu may have moved since this phone last looked.
  refreshDesksSoon();
}

/** Repaints the model pill after a fresh pull; rebuilt on every draw. */
let repaintModelPill: (() => void) | null = null;

/**
 * The pill above the composer: the model this chat would run with. It only
 * exists when the desk has published its menu - an older app on the PC has
 * nothing to show, and no picker appears rather than one that does nothing.
 */
function paintModelBar(): HTMLElement | null {
  const isChat = open?.scope === CHAT_REMOTE_SCOPE;
  const catalog = catalogFor();
  if (!isChat && (!catalog || catalog.models.length === 0)) {
    repaintModelPill = null;
    return null;
  }
  const activePick = () =>
    currentPick() ?? (isChat ? { provider: "hormachuelos", model: "hormachuelos-chat" } : null);
  const bar = el("div", "model-bar");
  const pill = el("button", "model-pill");
  const mark = el("span", "maker-mark");
  const paintMark = (fresh: RemoteCatalog | null) => {
    const pick = activePick();
    const company = fresh?.models.find((m) => m.provider === pick?.provider && m.model === pick?.model)?.company;
    mark.innerHTML = providerMark(company);
    if (!mark.innerHTML) mark.appendChild(icon("zap", 13));
  };
  paintMark(catalog);
  pill.appendChild(mark);
  const name = el("span", "model-pill-name", modelLabel(catalog, activePick()));
  pill.appendChild(name);
  pill.appendChild(icon("chevron", 12));
  pill.title = isChat ? "Chat model and effort" : "Model, mode and reasoning effort";
  pill.addEventListener("click", () => openModelSheet());
  bar.appendChild(pill);

  // Chat Mode has no agent modes (Ask/Plan/Build/Ultra); Code Mode shows them beside the model.
  const modes = isChat ? [] : (catalog?.modes ?? []);
  const modePill = modes.length > 0 ? el("button", "model-pill mode-chip") : null;
  const modeName = modePill
    ? el("span", "model-pill-name", modeLabelFor(modes, currentMode()))
    : null;
  if (modePill && modeName) {
    modePill.appendChild(icon("sliders", 13));
    modePill.appendChild(modeName);
    modePill.appendChild(icon("chevron", 12));
    modePill.title = "How the agent should work";
    modePill.addEventListener("click", () => openModelSheet());
    bar.appendChild(modePill);
  }

  repaintModelPill = () => {
    const fresh = catalogFor() ?? catalog;
    name.textContent = modelLabel(fresh, activePick());
    paintMark(fresh);
    if (modeName && fresh) modeName.textContent = modeLabelFor(fresh.modes ?? modes, currentMode());
  };
  return bar;
}

/** The model sheet: mode and effort as segmented controls, then the desk's menu grouped by maker. */
function openModelSheet(): void {
  const isChat = open?.scope === CHAT_REMOTE_SCOPE;
  const catalog = catalogFor();
  if (!isChat && !catalog) return;
  const deskId = pairing?.desktopId ?? "";
  const effortPick = isChat ? chatSidePick() : currentPick();
  let effort = currentEffort(isChat) ?? "high";

  const overlay = el("div", "sheet-overlay");
  const panel = el("div", "sheet-panel model-sheet");
  panel.appendChild(el("div", "sheet-handle"));

  const head = el("div", "sheet-head");
  head.appendChild(el("div", "sheet-title", isChat ? "Chat model" : "Model"));
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.addEventListener("click", () => overlay.remove());
  head.appendChild(close);
  panel.appendChild(head);
  const content = el("div", "sheet-body");
  panel.appendChild(content);

  // How it works (mode and effort) sits in one card above the list of names.
  const settings = el("div", "picker-card");
  /** One titled set of choices; `pick` runs with the chosen id. A long set scrolls sideways as pills. */
  const choiceRow = (
    title: string,
    options: Array<{ id: string; label: string }>,
    chosen: string,
    pick: (id: string) => void,
    hintFor?: (id: string) => string
  ) => {
    const row = el("div", "picker-setting");
    row.appendChild(el("div", "picker-setting-title", title));
    const many = options.length > 4;
    const seg = el("div", many ? "pill-row" : "segmented");
    const hint = hintFor ? el("div", "picker-setting-hint", hintFor(chosen)) : null;
    for (const option of options) {
      const button = el("button", `${many ? "pill" : "seg-btn"} ${option.id === chosen ? "active" : ""}`, option.label);
      button.addEventListener("click", () => {
        for (const other of Array.from(seg.children)) other.classList.toggle("active", other === button);
        if (hint && hintFor) hint.textContent = hintFor(option.id);
        pick(option.id);
      });
      seg.appendChild(button);
    }
    row.appendChild(seg);
    if (hint) row.appendChild(hint);
    settings.appendChild(row);
  };

  const modes = isChat ? [] : (catalog?.modes ?? []);
  if (modes.length > 0) {
    choiceRow("Mode", modes, currentMode(), (id) => {
      if (open) rememberMode(open.id, id);
      repaintModelPill?.();
    }, (id) => modeHintFor(modes, id));
  }

  // The stops of the model this chat is on, as the desk's picker shows them for it.
  const efforts = effortLadder(catalog, effortPick, isChat).levels;
  if (efforts.length > 0) {
    choiceRow(isChat ? "Effort" : "Reasoning effort", efforts, effort, (id) => {
      effort = id;
      rememberEffort(deskId, effortPick, id);
    });
  }
  if (settings.childElementCount > 0) content.appendChild(settings);

  const pick = currentPick() ?? (isChat ? { provider: "hormachuelos", model: "hormachuelos-chat" } : null);
  const options: Array<{ provider: string; model: string; label: string; context: string; hint?: string; price?: number[]; free?: boolean; company?: string }> = isChat
    ? CHAT_PHONE_MODELS.map((m) => ({ provider: m.provider, model: m.model, label: m.label, context: "", hint: m.hint }))
    : (catalog?.models ?? []);
  // What each name costs, as the desk's menu states it: input, output and cached, USD per 1M.
  const priceOf = (option: (typeof options)[number]): number[] => {
    const price = option.price ?? priceRows(option.model, Date.now(), option.provider).map((row) => row.after);
    return price.length === 3 ? price : [];
  };

  const modelHead = el("div", "section-label");
  modelHead.appendChild(el("span", "", "Models"));
  if (options.some((option) => priceOf(option).length === 3)) modelHead.appendChild(el("span", "picker-unit", "Price per 1M tokens"));
  content.appendChild(modelHead);

  // Search and the maker filter stay at the top while the list scrolls.
  const tools = el("div", "picker-tools");
  // The search box opens from the magnifier by the close button (always open on a long menu).
  const search = el("input", "sheet-search");
  search.type = "search";
  search.placeholder = "Search models";
  const wrapSearch = el("label", "search-field");
  wrapSearch.appendChild(icon("search", 15));
  wrapSearch.appendChild(search);
  wrapSearch.hidden = options.length <= 8;
  tools.appendChild(wrapSearch);
  const searchButton = el("button", "icon-btn sheet-head-search");
  searchButton.appendChild(icon("search", 19));
  searchButton.title = "Search models";
  searchButton.setAttribute("aria-label", "Search models");
  searchButton.addEventListener("click", () => {
    if (wrapSearch.hidden) {
      wrapSearch.hidden = false;
      tools.hidden = false;
      content.scrollTop = Math.min(content.scrollTop, tools.offsetTop);
      search.focus();
    } else {
      search.value = "";
      wrapSearch.hidden = options.length <= 8;
      tools.hidden = tools.querySelector(":scope > :not([hidden])") === null;
      drawList();
    }
  });
  head.insertBefore(searchButton, close);
  const allMakers: string[] = [];
  for (const option of options) if (!allMakers.includes(option.company ?? "")) allMakers.push(option.company ?? "");
  let makerFilter = "";
  if (allMakers.filter(Boolean).length > 2) {
    const chips = el("div", "pill-row maker-filter");
    const chip = (maker: string, label: string) => {
      const button = el("button", `pill ${maker === makerFilter ? "active" : ""}`);
      if (maker) {
        const mark = el("span", "maker-mark");
        mark.innerHTML = providerMark(maker);
        button.appendChild(mark);
      }
      button.appendChild(el("span", "", label));
      button.addEventListener("click", () => {
        makerFilter = maker;
        for (const other of Array.from(chips.children)) other.classList.toggle("active", other === button);
        drawList();
      });
      chips.appendChild(button);
    };
    chip("", "All");
    for (const maker of allMakers) if (maker) chip(maker, maker);
    tools.appendChild(chips);
  }
  content.appendChild(tools);
  tools.hidden = tools.querySelector(":scope > :not([hidden])") === null;

  const list = el("div", "model-list");
  const drawList = () => {
    list.textContent = "";
    const query = search.value.trim().toLowerCase();
    const shown = options.filter(
      (option) =>
        (!makerFilter || option.company === makerFilter) &&
        (!query || `${option.label} ${option.company ?? ""}`.toLowerCase().includes(query))
    );
    const makers = allMakers.filter((maker) => shown.some((option) => (option.company ?? "") === maker));
    for (const maker of makers) {
      const inGroup = shown.filter((item) => (item.company ?? "") === maker);
      if (allMakers.length > 1) {
        const head = el("div", "maker-head");
        head.appendChild(el("span", "", maker || "Other"));
        if (inGroup.length > 1) head.appendChild(el("span", "maker-count", String(inGroup.length)));
        list.appendChild(head);
      }
      const group = el("div", "group-list");
      for (const option of inGroup) {
        const active = !!pick && pick.provider === option.provider && pick.model === option.model;
        const row = el("button", `model-row ${active ? "active" : ""}`);
        const markNode = el("span", "maker-mark");
        markNode.innerHTML = providerMark(option.company);
        row.appendChild(markNode);
        const text = el("span", "model-row-text");
        const top = el("span", "model-row-top");
        top.appendChild(el("span", "model-row-name", option.label));
        // The dashboard's "Show as Free" tick, in green beside the name as on the desk.
        if (option.free) top.appendChild(el("span", "model-row-free", "Free"));
        if (option.context) top.appendChild(el("span", "model-row-context", option.context));
        text.appendChild(top);
        if (option.hint) text.appendChild(el("span", "model-row-hint", option.hint));
        const price = priceOf(option);
        if (option.free) {
          const line = el("span", "model-row-price");
          line.appendChild(el("b", "", "Free"));
          text.appendChild(line);
        } else if (price.length === 3) {
          const line = el("span", "model-row-price");
          (["in", "out", "cache"] as const).forEach((what, index) => {
            const part = el("span", "price-part");
            part.appendChild(el("b", "", priceLabel(price[index])));
            part.appendChild(document.createTextNode(` ${what}`));
            line.appendChild(part);
          });
          text.appendChild(line);
        }
        row.appendChild(text);
        const tick = el("span", "model-row-tick");
        if (active) tick.appendChild(icon("check", 14));
        row.appendChild(tick);
        row.addEventListener("click", () => {
          if (!open) return;
          rememberPick(open.id, { provider: option.provider, model: option.model });
          repaintModelPill?.();
          overlay.remove();
        });
        group.appendChild(row);
      }
      list.appendChild(group);
    }
    if (shown.length === 0) list.appendChild(el("div", "empty-note", "No model matches"));
  };
  drawList();
  search.addEventListener("input", drawList);
  content.appendChild(list);
  // Open on the chosen name, not the top of a long list.
  requestAnimationFrame(() => list.querySelector(".model-row.active")?.scrollIntoView({ block: "center" }));

  overlay.appendChild(panel);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
}

function paintStatus(target?: HTMLElement): void {
  const status = target ?? document.querySelector<HTMLElement>(".chat .hint-line");
  if (!status || !open) return;
  status.textContent = "";
  if (open.error) {
    status.appendChild(el("span", "error", open.error));
    return;
  }
  if (open.running || lastReplyLive()) {
    const waiting = open.running && open.undelivered && Date.now() - runSentAt >= PICKUP_SLOW_MS;
    if (waiting) {
      status.appendChild(el("span", "spinner"));
      status.appendChild(
        el("span", "", "Waiting for your computer to pick this up... is it awake, with HORMACHUELOS open?")
      );
    } else {
      // The desk's own word for a working run, lit like its working lines.
      status.appendChild(el("span", "line-sheen", "Thinking"));
    }
    // It sits under the last message: keep it in view when the chat is at the bottom.
    const transcript = status.closest<HTMLElement>(".transcript");
    if (transcript && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 160) {
      transcript.scrollTop = transcript.scrollHeight;
    }
    return;
  }
  if (open.loading) {
    status.appendChild(el("span", "spinner"));
    status.appendChild(el("span", "", "Loading from your computer..."));
  }
}

function paintAsk(): void {
  const slot = document.querySelector<HTMLElement>(".ask-slot");
  if (slot) paintAskLocal(slot);
}

function paintAskLocal(slot: HTMLElement): void {
  slot.textContent = "";
  if (!ask) return;
  const current = ask.questions[ask.index];
  if (!current) return;
  const card = el("div", "ask-card");
  if (ask.questions.length > 1) {
    const step = el("div", "note", `Question ${ask.index + 1} of ${ask.questions.length}`);
    card.appendChild(step);
  }
  if (current.header) card.appendChild(el("div", "note", current.header));
  card.appendChild(el("div", "q", current.question));
  if (current.why) card.appendChild(el("div", "why", current.why));

  for (const option of current.options ?? []) {
    const button = el("button", `ask-option ${ask.selected.includes(option.label) ? "selected" : ""}`);
    const label = el("div", "opt-label", option.label);
    if (option.recommended) label.appendChild(el("span", "rec-pill", "Recommended"));
    button.appendChild(label);
    if (option.description) button.appendChild(el("div", "opt-desc", option.description));
    button.addEventListener("click", () => askChoose(option));
    card.appendChild(button);
  }

  const actions = el("div", "ask-actions");
  const skip = el("button", "btn small", "Skip this one");
  skip.addEventListener("click", () => askSkip());
  actions.appendChild(skip);
  if (current.multiSelect) {
    const done = el("button", "btn small primary", "Send choices");
    done.addEventListener("click", () => askMultiDone());
    actions.appendChild(done);
  }
  const dismiss = el("button", "btn small danger", "Let the app decide");
  dismiss.addEventListener("click", () => {
    const replies: AskReply[] = ask ? [...ask.replies] : [];
    while (replies.length < (ask?.questions.length ?? 0)) replies.push({ values: [], skipped: true });
    answerAsk({ answers: replies, cancelled: false });
  });
  actions.appendChild(dismiss);
  card.appendChild(actions);
  slot.appendChild(card);
}

/**
 * The desk's answer buttons under a reply that ended on a question: the first
 * is its pick. Shown only while that reply is still the last word and nothing
 * runs; a tap sends the answer as the next message.
 */
function paintChoices(transcript: HTMLElement): void {
  const choices = open?.choices;
  if (!open || !choices || choices.options.length === 0 || open.running || isBridgeScope(open.scope)) return;
  const last = open.messages[open.messages.length - 1];
  if (last?.role !== "assistant" || typeof last.endedMs !== "number") return;
  if (choices.forMs !== null && last.startedMs !== choices.forMs) return;
  const card = el("div", "choice-card");
  if (choices.question) card.appendChild(el("div", "choice-q", choices.question));
  choices.options.forEach((option, index) => {
    const button = el("button", "choice-option");
    button.appendChild(el("span", "choice-text", option));
    if (index === 0 && choices.options.length > 1) button.appendChild(el("span", "rec-pill", "Recommended"));
    button.appendChild(icon("arrowRight", 15));
    button.addEventListener("click", () => {
      const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
      if (!box || !open) return;
      box.value = option;
      open.choices = null;
      void sendPrompt();
    });
    card.appendChild(button);
  });
  transcript.appendChild(card);
}

/**
 * A step the coding agent waits on in a Bridge chat: Allow or Don't allow,
 * answered here as at the computer (whichever answers first). Each step gets
 * its own answer - never "always allow" from the phone.
 */
function paintConfirm(transcript: HTMLElement): void {
  const confirm = open?.confirm;
  if (!open || !confirm || !isBridgeScope(open.scope) || !canBridgeChat()) return;
  if (confirmNotified !== confirm.id) {
    confirmNotified = confirm.id;
    void notifyAsk(`confirm-${confirm.id}`, `${confirm.agent} wants to: ${confirm.title}`);
  }
  const sent = confirmSent === confirm.id;
  const card = el("div", "ask-card confirm-card");
  card.appendChild(el("div", "note", "Needs your yes"));
  card.appendChild(el("div", "why", `${confirm.agent} wants to do this:`));
  card.appendChild(el("div", "q", confirm.title));
  if (confirm.target) card.appendChild(el("code", "confirm-target", confirm.target));
  const actions = el("div", "ask-actions");
  const deny = el("button", "btn small danger", sent ? "Sent" : "Don't allow") as HTMLButtonElement;
  const allow = el("button", "btn small primary", sent ? "Sent" : "Allow") as HTMLButtonElement;
  deny.disabled = sent;
  allow.disabled = sent;
  deny.addEventListener("click", () => answerConfirm(confirm.id, false));
  allow.addEventListener("click", () => answerConfirm(confirm.id, true));
  actions.append(deny, allow);
  card.appendChild(actions);
  transcript.appendChild(card);
}

function answerConfirm(id: string, allow: boolean): void {
  const pair = pairing;
  const chat = open;
  if (!pair || !chat || confirmSent === id) return;
  confirmSent = id;
  paintTranscript();
  void (async () => {
    let problem: string | null = "Your computer has not answered. Is it awake, with HORMACHUELOS open?";
    let gone = false;
    try {
      const shown = chat.confirm?.id === id ? chat.confirm : null;
      const command = await sendCommand(pair, "answer", chat.id, {
        confirm_id: id,
        allow,
        // The PC checks these against the card it published, word for word.
        title: shown?.title ?? "",
        target: shown?.target ?? ""
      });
      for (const wait of [500, 800, 1200, 1500, 2000, 2500, 3000, 4000]) {
        await new Promise((done) => window.setTimeout(done, wait));
        const outcome = await commandState(command).catch(() => null);
        if (outcome?.status === "done") {
          problem = null;
          break;
        }
        if (outcome?.status === "failed") {
          // Most often the step already ended at the computer: this card is old.
          problem = outcome.error || "Your computer could not do that.";
          gone = true;
          break;
        }
      }
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (!problem) return;
    if (confirmSent === id) confirmSent = null;
    if (gone && chat.confirm?.id === id) chat.confirm = null;
    if (open !== chat) return;
    chat.error = problem;
    paintTranscript();
    paintStatus();
  })();
}

function paintTranscript(): void {
  if (!open) return;
  const transcript = document.querySelector<HTMLElement>(".chat .transcript");
  if (!transcript) return;
  const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 140;
  // A redraw must not slam shut a fold the thumb just opened.
  const unfolded = Array.from(transcript.querySelectorAll<HTMLDetailsElement>("details")).map(
    (node) => node.open
  );
  // The redraw empties the transcript: the status line goes back under the messages.
  const status = transcript.querySelector<HTMLElement>(".hint-line");
  renderMessages(transcript, open.messages, transcriptLook(), open.freshReply);
  if (status) transcript.appendChild(status);
  paintEmptyWelcome(transcript);
  paintChoices(transcript);
  paintConfirm(transcript);
  transcript.querySelectorAll<HTMLDetailsElement>("details").forEach((node, index) => {
    if (unfolded[index]) node.open = true;
  });
  if (nearBottom) transcript.scrollTop = transcript.scrollHeight;
}

// ── actions ───────────────────────────────────────────────────────────────

async function signInCheck(): Promise<void> {
  const { data } = await cloud.auth.getSession();
  session = data.session;
}

async function signOut(): Promise<void> {
  teardown();
  open = null;
  ask = null;
  screen = "auth";
  // This one is deliberate, so the sign-in screen should not say the session
  // ended on its own.
  sessionEnded = false;
  session = null;
  // Local: this phone only. The PC and the website keep their own sessions.
  await cloud.auth.signOut({ scope: "local" }).catch(() => {});
  render();
}

async function refreshDesks(): Promise<void> {
  try {
    desks = await desktops();
  } catch {
    /* the pair screen still works with the code alone */
  }
  // The computer's row carries its agents' limits.
  repaintUsageScreen();
}

// ── Usage ─────────────────────────────────────────────────────────────────

function usageContext(): UsageContext {
  return {
    el,
    icon: (name, size) => icon(name, size),
    catalog: () => catalogFor(),
    deskOnline: () => desktopOnline(desks.find((row) => row.id === pairing?.desktopId)),
    modelLabel: (id) =>
      CHAT_PHONE_MODELS.find((item) => item.model === id)?.label ??
      catalogFor()?.models.find((item) => item.model === id)?.label ??
      id,
    refreshAgents: async () => {
      const problem = await manageOnDesk({ manage: "usage-refresh" });
      repaintUsageScreen();
      return problem;
    }
  };
}

function openUsage(): void {
  openUsageScreen(usageContext());
  void refreshDesks();
}

/** Fills the composer's slot with "N% left" while the plan is at 20% or less. */
function paintPlanChip(): void {
  const slot = document.querySelector<HTMLElement>(".usage-chip-slot");
  if (!slot) return;
  slot.textContent = "";
  const low = planLowPercent();
  if (low === null) return;
  const chip = el("button", "usage-chip", `${low}% left`);
  chip.title = "Your plan is running low: see what's left";
  chip.addEventListener("click", () => openUsage());
  slot.appendChild(chip);
}

/** The composer asks on every draw; once a minute is plenty. */
let lastPlanReadMs = 0;
function refreshPlanSoon(): void {
  if (Date.now() - lastPlanReadMs < 60_000) return;
  lastPlanReadMs = Date.now();
  void loadPlanUsage().then(() => paintPlanChip());
}

/** The chat screen asks on every draw; a short floor keeps that cheap. */
let lastDesksFetchMs = 0;
function refreshDesksSoon(): void {
  const now = Date.now();
  if (now - lastDesksFetchMs < 5_000) return;
  lastDesksFetchMs = now;
  void refreshDesks().then(() => repaintModelPill?.());
}

async function doPair(codeValue: string, nameValue: string): Promise<void> {
  if (busy) return;
  const code = codeValue.trim();
  if (!code) {
    notice = "Enter the code shown on your computer.";
    render();
    return;
  }
  busy = true;
  pairNote = null;
  notice = null;
  render();
  let claimed: Pairing;
  try {
    const claim = await claimPairing(code, nameValue.trim() || defaultDeviceName(), platformName());
    // Kept at once: the code is spent now, so a reload or a slow Allow must not
    // lose the token.
    claimed = {
      desktopId: claim.desktopId,
      deviceId: claim.deviceId,
      token: claim.token,
      desktopName: claim.desktopName,
      deviceName: nameValue.trim() || defaultDeviceName(),
      pairedAt: Date.now(),
      userId: session?.user.id,
      pending: true
    };
    savePairing(claimed);
  } catch (error) {
    notice = String(error instanceof Error ? error.message : error);
    // The PC and the phone are on different logins: say which one this phone
    // uses, since the code itself is fine.
    if (/another account/i.test(notice)) {
      notice += ` This phone is signed in as ${session?.user.email ?? "a different account"}. Sign out here and sign in with the account your PC uses.`;
    }
    // Not busy any more before the repaint, or the buttons stay on "Pairing...".
    busy = false;
    render();
    return;
  } finally {
    busy = false;
  }
  await finishPairing(claimed);
}

/** Pairings this page is already waiting on, so a resume never waits twice. */
const waitingFor = new Set<string>();

/** Wait for Allow on the PC, then connect; a reload resumes from the store. */
async function finishPairing(claimed: Pairing): Promise<void> {
  if (waitingFor.has(claimed.deviceId)) return;
  waitingFor.add(claimed.deviceId);
  pairNote = "Code accepted. Connecting to your computer - if it shows this phone waiting there, click Allow.";
  render();
  try {
    const answer = await waitForApproval(claimed.deviceId, claimed.token);
    if (answer === "revoked") {
      removePairing(claimed.deviceId);
      pairNote = null;
      notice = "Your computer did not allow this phone. Show a new code there to try again.";
      render();
      return;
    }
    if (answer === "waiting") {
      pairNote =
        "Still waiting. Keep the Phone access card open on your computer, or click Allow next to this phone there - this page connects when you open it again.";
      render();
      return;
    }
    const known: Pairing = { ...claimed, pending: false };
    savePairing(known);
    pairing = known;
    pairNote = null;
    await refreshDesks();
    teardown();
    subscribeCommands();
    subscribeChatList(known.desktopId);
    screen = "chats";
    void loadChats();
    render();
  } finally {
    waitingFor.delete(claimed.deviceId);
  }
}

async function waitForApproval(
  deviceId: string,
  token: string
): Promise<"approved" | "revoked" | "waiting"> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (attempt > 0) await new Promise((done) => window.setTimeout(done, 2500));
    try {
      const status = await deviceStatus(deviceId, token);
      if (status.status === "approved") return "approved";
      if (status.status === "revoked" || status.status === "unknown") return "revoked";
    } catch {
      /* offline or flaky: keep waiting */
    }
  }
  return "waiting";
}

async function startNewChat(folder: string | null = null): Promise<void> {
  if (!pairing) return;
  teardown();
  subscribeChatList(pairing.desktopId);
  subscribeCommands();
  const id = crypto.randomUUID();
  const isChat = phoneSide === "chat";
  open = emptyChat(
    id,
    "New chat",
    isChat ? CHAT_REMOTE_SCOPE : folder ?? "global",
    isChat ? { provider: "hormachuelos", model: "hormachuelos-chat" } : null
  );
  open.loading = false;
  screen = "chat";
  render();
  // The chat has no row in the cloud yet; the first prompt creates it, and
  // this subscription is watching for it so the reply streams in.
  subscribeThread(id);
  const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  box?.focus();
}

async function openThread(
  id: string,
  title: string,
  scope: string,
  mirror: ModelPick | null = null
): Promise<void> {
  teardown();
  subscribeChatList(pairing?.desktopId ?? "");
  subscribeCommands();
  markSeen([id]);
  open = emptyChat(id, title, scope, mirror);
  // The chat already exists on the computer: sending into it is never the
  // "first message of a new chat" path, even before the transcript arrives.
  open.prompted = true;
  screen = "chat";
  render();
  const snap = await threadSnapshot(id).catch(() => null);
  if (open && open.id === id) {
    if (snap) {
      open.revision = snap.revision;
      const messages = snap.snapshot?.messages;
      if (Array.isArray(messages)) open.messages = messages;
      open.choices = snap.snapshot?.choices ?? null;
      open.confirm = snap.snapshot?.confirm ?? null;
    }
    open.loading = false;
    paintTranscript();
    paintStatus();
    subscribeThread(id);
    if (open.messages.length === 0) {
      // First look from this phone: ask the PC for the transcript.
      void sendCommand(pairing!, "fetch", id, { scope }).catch(() => {});
    }
  }
}

// ── files attached here ───────────────────────────────────────────────────

/** Mirrors the desktop's split so a file lands in the right bubble slot. */
function attachmentKind(mime: string): string {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

/** Stage picked files: keep the local preview, upload for the PC right away. */
async function stageFiles(list: FileList | File[] | null): Promise<void> {
  if (!open || !list || !pairing) return;
  for (const file of Array.from(list)) {
    if (open.attachments.length >= 5) {
      open.error = "Up to 5 files per message.";
      break;
    }
    if (file.size > 20 * 1024 * 1024) {
      open.error = `${file.name} is bigger than 20 MB.`;
      continue;
    }
    const item: PendingAttachment = {
      id: crypto.randomUUID(),
      file,
      url: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined,
      progress: "uploading"
    };
    open.attachments.push(item);
    paintStaging();
    try {
      item.uploaded = await uploadRemoteFile(pairing.desktopId, file);
      item.progress = "ready";
    } catch (error) {
      item.progress = "error";
      item.error = String(error instanceof Error ? error.message : error);
      // The chip only reddens; the line above the composer says why.
      open.error = `${file.name} could not be attached - ${item.error}`;
    }
    paintStaging();
    paintStatus();
  }
}

function paintStaging(): void {
  const strip = document.querySelector<HTMLElement>(".chat .staging");
  if (!strip) return;
  strip.textContent = "";
  const items = open?.attachments ?? [];
  strip.classList.toggle("hidden", items.length === 0);
  if (!open) return;
  for (const item of items) {
    const card = el("div", `stage ${item.progress}`);
    if (item.url) {
      const image = document.createElement("img");
      image.src = item.url;
      image.alt = item.file.name;
      card.appendChild(image);
    } else {
      card.appendChild(icon("file", 16));
    }
    const name = el("span", "stage-name", item.file.name);
    if (item.progress === "error") name.title = item.error ?? "Upload failed";
    card.appendChild(name);
    if (item.progress === "uploading") card.appendChild(el("span", "spinner tiny"));
    const remove = el("button", "stage-x");
    remove.appendChild(icon("x", 14));
    remove.addEventListener("click", () => {
      if (!open) return;
      open.attachments = open.attachments.filter((known) => known.id !== item.id);
      paintStaging();
    });
    card.appendChild(remove);
    strip.appendChild(card);
  }
}

/**
 * Sending while a reply is still running does not interrupt it - the message
 * waits its turn in the pending list and goes the moment the reply ends, the
 * same way a message typed into the desk's composer while a chat runs does.
 */
/**
 * The pending list above the composer: messages typed while a reply was
 * running. Each can be sent early (it waits for the next step), or dropped.
 * The desk reads the same list for its own queued messages.
 */
function paintPending(): void {
  const strip = document.querySelector<HTMLElement>(".chat .pending");
  if (open) pendingByChat.set(open.id, open.pending);
  if (!strip) return;
  strip.textContent = "";
  const items = open?.pending ?? [];
  strip.classList.toggle("hidden", items.length === 0);
  if (!open) return;
  if (items.length > 0) {
    const head = el("div", "pending-head");
    head.textContent =
      items.length === 1 ? "1 message waiting" : `${items.length} messages waiting`;
    strip.appendChild(head);
  }
  for (const item of items) {
    const row = el("div", "pending-item");
    const label = el("div", "pending-text", item.text || "(attachment)");
    row.appendChild(label);
    if (item.attachments.length > 0) {
      row.appendChild(
        el("div", "pending-files", `${item.attachments.length} file${item.attachments.length === 1 ? "" : "s"}`)
      );
    }
    const send = el("button", "pending-btn send");
    send.appendChild(icon("chevron", 14));
    send.title = "Run next";
    send.addEventListener("click", () => {
      if (!open) return;
      // Move it to the front: it runs as soon as the current reply ends.
      open.pending = [item, ...open.pending.filter((known) => known.id !== item.id)];
      paintPending();
    });
    row.appendChild(send);
    const drop = el("button", "pending-btn");
    drop.appendChild(icon("x", 14));
    drop.title = "Remove";
    drop.addEventListener("click", () => {
      if (!open) return;
      open.pending = open.pending.filter((known) => known.id !== item.id);
      paintPending();
    });
    row.appendChild(drop);
    strip.appendChild(row);
  }
}

async function sendPrompt(): Promise<void> {
  const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  const text = box?.value.trim() ?? "";
  if (!open || !pairing) return;
  if (isBridgeScope(open.scope) && (open.running || lastReplyLive())) {
    // One message per tap: a Bridge chat never holds a message to send by itself later.
    open.error = "Wait for this reply to finish, then send. Bridge sends only what you tap Send on.";
    paintStatus();
    return;
  }
  const files = open.attachments.filter((item) => item.uploaded);
  if (!text && files.length === 0) {
    if (open.attachments.length > 0) {
      open.error = "Still uploading - one moment.";
      paintStatus();
    }
    return;
  }
  if (box) {
    box.value = "";
    box.style.height = "auto";
  }
  const staged = open.attachments;
  open.attachments = [];
  if (open.running) {
    // The reply is still going: hold this one, transcript untouched, until it
    // ends. It is a copy of the draft, so a queue-full screen never blocks a
    // new message.
    open.pending.push({ id: crypto.randomUUID(), text, attachments: staged });
    open.error = null;
    paintStaging();
    paintPending();
    paintStatus();
    return;
  }
  await dispatchPrompt(text, staged);
}

/**
 * The actual send: build the payload, show the message here at once, and hand
 * the command to the PC. Used by the composer and by the pending drain.
 */
async function dispatchPrompt(text: string, staged: PendingAttachment[]): Promise<void> {
  if (!open || !pairing) return;
  // A computer that has not checked in for a while is asleep, closed or
  // offline: say so now and keep the message, rather than showing Stop over a
  // prompt nothing will read. Only a fresh answer decides - a failed lookup
  // (this phone's own signal) never blocks the send.
  const chat = open;
  const fresh = await desktops().catch(() => null);
  if (open !== chat) return;
  if (fresh) {
    desks = fresh;
    const desk = fresh.find((row) => row.id === pairing?.desktopId);
    if (desk && !desktopOnline(desk)) {
      const seen = desk.last_seen_at ? ` (last seen ${when(Date.parse(desk.last_seen_at))})` : "";
      open.error =
        `Your computer looks offline${seen}. Wake it and open HORMACHUELOS, then send again - ` +
        "your message is still in the box.";
      const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
      if (box && text && !box.value.trim()) box.value = text;
      open.attachments = [...staged, ...open.attachments];
      paintStaging();
      paintStatus();
      return;
    }
  }
  const files = staged.filter((item) => item.uploaded);
  const firstMessage = !open.prompted && open.messages.length === 0;
  open.error = null;
  open.running = true;
  open.undelivered = true;
  open.sentText = text;
  if (firstMessage) open.prompted = true;
  const isChat = open.scope === CHAT_REMOTE_SCOPE;
  const isBridge = isBridgeScope(open.scope);
  const payload: any = { text };
  if (isChat) payload.side = "chat";
  if (isBridge && firstMessage && open.bridgeAgent) payload.agent = open.bridgeAgent;
  if (firstMessage) {
    payload.new_thread_id = open.id;
    if (isChat) payload.scope = CHAT_REMOTE_SCOPE;
    // A chat started from a folder's + goes to that project; otherwise the desk's own.
    else if (open.scope && open.scope !== "global") payload.scope = open.scope;
  } else {
    payload.scope = open.scope;
  }
  // What this phone's picker showed rides along with the message: the run
  // uses it, and the desk adopts it exactly as if picked on the PC.
  const catalog = catalogFor();
  const pick = currentPick();
  if (isChat) {
    payload.provider = "hormachuelos";
    payload.model =
      pick?.model === "hormachuelos-chat-uncensored" ? "hormachuelos-chat-uncensored" : "hormachuelos-chat";
    const effort = currentEffort(isChat);
    if (effort) payload.effort = effort;
  } else if (catalog && !isBridge) {
    if (pick) {
      payload.provider = pick.provider;
      payload.model = pick.model;
    }
    const effort = currentEffort(isChat);
    if (effort) payload.effort = effort;
    // The mode rides along too, when the desk knows modes: it moves the desk's
    // picker before this run starts, so Plan and Ask stay read-only.
    if ((catalog.modes ?? []).length > 0) payload.mode = currentMode();
  }
  if (files.length > 0) {
    payload.attachments = files.map((item) => ({
      path: item.uploaded!.path,
      name: item.uploaded!.name,
      mime: item.uploaded!.mime,
      size: item.uploaded!.size
    }));
  }
  // Show it here right away, pictures and all; the PC's own copy replaces
  // this one the moment its mirror arrives.
  open.messages = [
    ...open.messages,
    {
      role: "user",
      text,
      attachments: files.map((item) => ({
        name: item.uploaded!.name,
        kind: attachmentKind(item.uploaded!.mime),
        size: item.uploaded!.size,
        preview: item.url
      }))
    }
  ];
  paintTranscript();
  paintStaging();
  paintPending();
  paintRunState();
  const threadId = firstMessage ? null : open.id;
  try {
    open.command = await sendCommand(pairing, "prompt", threadId, payload);
    // Follow the row: if the realtime settle is missed, this ends it anyway.
    startRunWatch(open.command);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    if (/not paired with that computer/i.test(message)) {
      // The PC moved to a new row: follow it, and the next send goes through.
      lastMoveCheckMs = 0;
      void followMoves();
    }
    endRun(message);
    return;
  }
  paintRunState();
}

/**
 * The run is over, one way or another. The Stop button goes back to Send, and
 * whatever was waiting its turn goes next.
 */
function endRun(error: string | null = null): void {
  if (!open) return;
  // Only a run in flight can end: a duplicate settle row, or one that raced a
  // message just sent, must not switch off the run that is now going.
  if (!open.running) return;
  open.running = false;
  // The reply used some of the plan: read what is left again.
  void loadPlanUsage().then(() => paintPlanChip());
  open.command = null;
  open.undelivered = false;
  if (error && isBridgeScope(open.scope)) {
    // A refused Bridge message comes back to the box, never sent again by itself.
    const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (box && !box.value.trim() && open.sentText) {
      box.value = open.sentText;
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
    // The computer never made this chat: the next send starts it again.
    if (open.revision === 0) {
      open.prompted = false;
      open.messages = [];
      paintTranscript();
    }
  }
  open.sentText = null;
  if (error) open.error = error;
  stopRunWatch();
  paintRunState();
  drainPending();
}

/** Send the next waiting message, oldest first, once nothing is running. */
function drainPending(): void {
  if (!open || open.running || open.pending.length === 0) {
    paintPending();
    return;
  }
  const [next] = open.pending.splice(0, 1);
  paintPending();
  if (next) void dispatchPrompt(next.text, next.attachments);
}

async function stopRun(): Promise<void> {
  if (!open || !pairing) return;
  open.error = null;
  // The PC never picked the prompt up: take it back here, at once. A stop
  // command would only queue behind it for a computer that is not listening.
  if (open.undelivered && open.command) {
    await takeBack(open.command, null);
    return;
  }
  await sendStop();
}

async function sendStop(): Promise<void> {
  if (!open || !pairing) return;
  try {
    await sendCommand(pairing, "stop", open.id, {});
    // The desk stops the run; the row settles as done and endRun drains the
    // waiting messages. A stop that never lands is caught by the run watch.
  } catch (error) {
    endRun(String(error instanceof Error ? error.message : error));
  }
}

// ── the live screen view ──────────────────────────────────────────────────

interface ScreenSourceRow {
  id: string;
  label: string;
  kind: string;
}

const SCREEN_HEARTBEAT_MS = 6_000;

let screenOpen = false;
let screenChannel: RealtimeChannel | null = null;
let screenHeartbeat: number | undefined;
let screenSources: ScreenSourceRow[] = [];
let screenChoice = "";
let screenFps = 1;
let screenStatus: string | null = null;
let screenFrame: {
  seq: number;
  of: number;
  parts: string[];
  got: number;
  seen: Set<number>;
} | null = null;
/** Whether the PC has actually sent something: a state note or a frame. */
let screenLive = false;
/** The last `start` sent; an older one's reply must not overwrite the view. */
let screenStartId = "";
/** The preview window's tabs, when that is what the PC is streaming. */
let screenTabs: { id: string; label: string; active: boolean }[] = [];
/** A tab just tapped, painted as active until the PC confirms. */
let screenTabsPending = "";
/** Puts a zoomed live view back to fit - runs when the source changes. */
let screenZoomReset: (() => void) | null = null;
/** A picture has arrived since the view opened. */
let screenHasFrame = false;
/** When Follow AI last moved the view, so it never flickers between places. */
let screenFollowedAt = 0;
/** A move Follow AI held back (too soon after the last), made when it may. */
let screenFollowTimer: number | undefined;
/** Until when Follow AI leaves alone a place picked by hand. */
let screenPickedUntil = 0;
let screenCaptionTimer: number | undefined;
const SCREEN_FOLLOW_KEY = "hormachuelos-phone-screen-follow";

// ── screen tiles (phase 2): only the parts that changed ──
/** Paints the desk's changed tiles; made on the first tile update. */
let screenTileCanvas: ScreenCanvas | null = null;
/** The desk's pointer over the picture, as fractions (left/top = 0), or null. */
let screenPointer: Pointer | null = null;
/** The latest picture's size in desk pixels, for mapping taps (phone control). */
let screenSize: { width: number; height: number } | null = null;
let screenFullAskedAt = 0;

/** Whether this computer can send only the changed parts of its screen. */
function screenTilesOk(): boolean {
  return !!catalogFor()?.features?.includes("screen-tiles");
}

/** The hello that keeps the stream alive; `full` asks for a whole picture next. */
function sayScreenViewer(full = false): void {
  const tiles = screenTilesOk() ? { tiles: true, ...(full ? { full: true } : {}) } : {};
  void screenChannel?.send({ type: "broadcast", event: "viewer", payload: { at: Date.now(), ...tiles } });
}

function onScreenTiles(payload: any): void {
  const tiles = (screenTileCanvas ??= new ScreenCanvas((url) => showScreenPicture(url)));
  const { update, wantFull } = tiles.stream.take(payload);
  // A lost piece heals with one whole picture; never more than one ask in a row.
  if (wantFull && Date.now() - screenFullAskedAt > 1_500) {
    screenFullAskedAt = Date.now();
    sayScreenViewer(true);
  }
  if (!update) return;
  screenPointer = update.pointer;
  screenSize = { width: update.width, height: update.height };
  if (update.tiles.length) tiles.paint(update);
  else markScreenPointer();
}

/** Where the desk's pointer is ("fx,fy" on the picture), for the pointer dot. */
function markScreenPointer(): void {
  const image = document.querySelector<HTMLImageElement>(".screen-view .screen-img");
  if (!image) return;
  if (screenPointer) image.dataset.pointer = `${screenPointer.fx},${screenPointer.fy}`;
  else delete image.dataset.pointer;
  // phone control: frame size and pointer dot
  controlFrame({ width: screenSize?.width, height: screenSize?.height, pointer: screenPointer });
}
// ── end screen tiles ──

// ── phone control round 2: sealed pictures, landscape, floating window ──
const SCREEN_ELSEWHERE = "This screen is being controlled from another phone.";
/** Picture parts open (or pass) one at a time, so they still join in arrival order. */
let screenOpening: Promise<void> = Promise.resolve();
/** The pictures are sealed for another phone in control: this one shows a note instead. */
let screenElsewhere = false;
/** The eye view is in Android's floating window (the live preview keeps its own). */
let screenPip = false;
/** The live preview's wish for the floating window; the shell has one switch for both. */
let liveFloats = false;

/** A "frame" or "tiles" part off the channel; sealed ones open first (control.ts). */
function onScreenPart(payload: any, take: (payload: any) => void): void {
  screenOpening = screenOpening
    .then(async () => {
      const opened = await controlOpenPart(payload);
      if (!screenOpen || opened === null) return;
      if (opened === "elsewhere") {
        if (screenElsewhere) return;
        // What was painted goes stale from here; plain pictures start over whole.
        screenElsewhere = true;
        screenFrame = null;
        clearScreenFrame();
        setScreenStatus(SCREEN_ELSEWHERE);
        return;
      }
      screenElsewhere = false;
      take(opened);
    })
    .catch(() => {});
}

/**
 * Landscape full screen: the browser's own full screen, turned sideways
 * where the phone allows it. Where it does not (an iPhone, the Android app's
 * window), the pickers still step aside and the phone can be turned by hand.
 */
async function toggleScreenWide(view: HTMLElement): Promise<void> {
  const on = view.classList.toggle("wide");
  screenZoomReset?.();
  if (!on) {
    leaveScreenWide();
    return;
  }
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: "hide" });
    await (window.screen.orientation as unknown as { lock?(to: string): Promise<void> })?.lock?.("landscape");
  } catch {
    /* not allowed here: the fallback above is enough */
  }
}

function leaveScreenWide(): void {
  try {
    window.screen.orientation?.unlock?.();
  } catch {}
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
}

/** The landscape button's own icon: a phone on its side. */
function wideIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24", width: "18", height: "18", fill: "none", stroke: "currentColor",
    "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round"
  })) svg.setAttribute(name, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M3 7h18v10H3zM18 12h.01");
  svg.appendChild(path);
  return svg;
}

// Back or a swipe out of full screen: the view follows.
document.addEventListener("fullscreenchange", () => {
  if (document.fullscreenElement) return;
  const view = document.querySelector(".screen-view.wide");
  if (!view) return;
  view.classList.remove("wide");
  view.querySelector(".screen-wide")?.setAttribute("aria-pressed", "false");
  leaveScreenWide();
  screenZoomReset?.();
});
// A turned phone moves the picture: the pointer dot follows it (taps read the picture's box fresh).
window.addEventListener("resize", () => {
  if (screenOpen) markScreenPointer();
});

/** Tell the Android app whether leaving it should float a window: the live preview's wish or an open eye view. */
function floatScreen(): void {
  androidShell?.previewLive?.(liveFloats || screenOpen);
}

/** The shell as the live preview sees it: its floating-window wish goes through floatScreen. */
const liveShell = androidShell && {
  previewLive: (on: boolean) => {
    liveFloats = on;
    floatScreen();
  },
  keepAwake: androidShell.keepAwake && ((on: boolean) => androidShell.keepAwake?.(on)),
  notice: androidShell.notice && ((title: string, body: string) => androidShell.notice?.(title, body) ?? false),
  askNotify: androidShell.askNotify && (() => androidShell.askNotify?.() ?? false)
};

/**
 * The Android app floats the eye view the way it floats the live preview:
 * it calls window.hormaPip on the way in and out. While the eye view is open
 * the call is the eye view's; otherwise the live preview's, as before.
 */
function watchScreenPip(): void {
  const target = window as unknown as { hormaPip?: (on: boolean) => void };
  const livePip = target.hormaPip;
  target.hormaPip = (on) => {
    if (on && screenOpen) {
      screenPip = true;
      document.body.classList.add("pip");
      return;
    }
    if (!on && screenPip) {
      screenPip = false;
      document.body.classList.remove("pip");
      // The floating window was closed rather than opened back up: nobody is watching.
      if (document.hidden && screenOpen) closeScreen();
      return;
    }
    livePip?.(on);
  };
}
// ── end phone control round 2 ──

/** Follow AI: on unless turned off on this phone. */
function screenFollowOn(): boolean {
  try {
    return localStorage.getItem(SCREEN_FOLLOW_KEY) !== "off";
  } catch {
    return true;
  }
}

function setScreenFollow(on: boolean): void {
  try {
    localStorage.setItem(SCREEN_FOLLOW_KEY, on ? "on" : "off");
  } catch {}
}

function setScreenStatus(text: string | null): void {
  if (screenStatus === text) return;
  screenStatus = text;
  paintScreenNotes();
  // A maximized picture has no status line to read: give the chrome back
  // whenever there is something to say - not for a switch that is only connecting.
  if (text && !/^connecting/i.test(text)) document.querySelector(".screen-view")?.classList.remove("zen");
}

/**
 * Before the first picture the stage itself says what is happening (with a
 * spinner while it connects); after it, a note sits under the picture.
 */
function paintScreenNotes(): void {
  const view = document.querySelector<HTMLElement>(".screen-view");
  if (!view) return;
  const text = screenStatus;
  const status = view.querySelector<HTMLElement>(".screen-status");
  if (status) {
    status.textContent = screenHasFrame ? (text ?? "") : "";
    status.classList.toggle("hidden", !screenHasFrame || !text);
  }
  const empty = view.querySelector<HTMLElement>(".screen-empty");
  if (empty) {
    empty.classList.toggle("hidden", screenHasFrame);
    empty.classList.toggle("busy", !text || /^connecting/i.test(text));
    const line = empty.querySelector<HTMLElement>(".screen-empty-text");
    if (line) line.textContent = text ?? "Waiting for the first picture...";
  }
  const image = view.querySelector<HTMLImageElement>(".screen-img");
  if (image) image.hidden = !screenHasFrame;
  const send = view.querySelector<HTMLButtonElement>(".screen-send");
  if (send) send.disabled = !screenHasFrame;
  paintScreenSub();
}

const SCREEN_JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

/** A new place is on its way: the old picture goes, so it is never sent as this one. */
function clearScreenFrame(): void {
  screenHasFrame = false;
  screenTileCanvas?.reset();
  screenPointer = null;
  screenSize = null;
  const image = document.querySelector<HTMLImageElement>(".screen-view .screen-img");
  if (image) image.removeAttribute("src");
  paintScreenNotes();
}

/** Shows (and asks the computer for) another place. */
function switchScreenSource(target: string, follow = false): void {
  screenChoice = target;
  const select = document.querySelector<HTMLSelectElement>(".screen-view select");
  if (select) select.value = target;
  screenZoomReset?.();
  clearScreenFrame();
  void startScreenCapture(false, follow);
}

/** The line under the title: which source, and whether it is live. */
function paintScreenSub(): void {
  const sub = document.querySelector<HTMLElement>(".screen-view .screen-sub");
  if (!sub) return;
  const select = document.querySelector<HTMLSelectElement>(".screen-view select");
  const label = select?.options[select.selectedIndex]?.textContent || "Main screen";
  const live = screenLive && screenHasFrame && !screenStatus;
  sub.textContent = "";
  sub.appendChild(el("span", `screen-dot${live ? " live" : ""}`));
  sub.appendChild(el("span", "screen-sub-text", live ? `Live · ${label}` : label));
  controlRefresh(); // phone control: the Control button follows the source
}

/**
 * A step the AI just started on the computer: its caption over the picture
 * for a few seconds, and - with Follow AI on - the view moves to where it
 * works, at most once every few seconds.
 */
function onScreenStep(payload: any): void {
  const caption = typeof payload?.caption === "string" ? payload.caption.trim() : "";
  const node = document.querySelector<HTMLElement>(".screen-view .screen-caption");
  if (node && caption) {
    node.textContent = "";
    node.appendChild(el("span", "screen-caption-mark", "AI"));
    node.appendChild(el("span", "screen-caption-text", caption));
    node.classList.remove("hidden");
    window.clearTimeout(screenCaptionTimer);
    screenCaptionTimer = window.setTimeout(() => node.classList.add("hidden"), 5_000);
  }
  if (typeof payload?.source !== "string") return;
  const target = payload.source;
  // Only to a place this phone lists (the computer sends a fresh list first).
  if (target && !screenSources.some((source) => source.id === target)) return;
  window.clearTimeout(screenFollowTimer);
  const move = (): void => {
    if (!screenOpen || !screenFollowOn() || Date.now() < screenPickedUntil || target === screenChoice) return;
    screenFollowedAt = Date.now();
    switchScreenSource(target, true);
  };
  // Never flicker: a move too soon after the last waits, and the newest one wins.
  const wait = screenFollowedAt + 3_000 - Date.now();
  if (wait > 0) screenFollowTimer = window.setTimeout(move, wait);
  else move();
}

/** Bridge chats take words only; every other chat can take a picture. */
function canSendScreen(): boolean {
  return !!open && !isBridgeScope(open.scope);
}

/** The picture on screen now, attached to the open chat's next message. */
async function sendScreenToChat(): Promise<void> {
  const image = document.querySelector<HTMLImageElement>(".screen-view .screen-img");
  const src = image?.getAttribute("src") ?? "";
  if (!open || !screenHasFrame || !SCREEN_JPEG.test(src)) return;
  let blob: Blob | null = null;
  try {
    const bytes = Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (char) => char.charCodeAt(0));
    blob = new Blob([bytes], { type: "image/jpeg" });
  } catch {
    blob = null;
  }
  if (!blob) {
    setScreenStatus("That picture could not be saved. Try again.");
    return;
  }
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
  const file = new File([blob], `screen-${stamp}.jpg`, { type: "image/jpeg" });
  closeScreen();
  await stageFiles([file]);
  document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
}

/** The window's tabs as a row of chips: tap one to bring it forward. */
function paintScreenTabs(): void {
  const row = document.querySelector<HTMLElement>(".screen-view .screen-tabs");
  if (!row) return;
  row.textContent = "";
  row.classList.toggle("hidden", screenTabs.length === 0);
  for (const tab of screenTabs) {
    const chip = el("button", "screen-tab", tab.label);
    chip.classList.toggle("active", tab.active || tab.id === screenTabsPending);
    chip.addEventListener("click", () => {
      if (!pairing) return;
      const tapped = tab.id;
      screenTabsPending = tapped;
      paintScreenTabs();
      void sendCommand(pairing, "screen", null, { action: "panel-tab", tab: tapped }).catch(
        () => {}
      );
      // The PC re-sends the strip once the tab is really forward; a tap that
      // went nowhere must not leave the chip lit for good.
      window.setTimeout(() => {
        if (screenTabsPending !== tapped) return;
        screenTabsPending = "";
        paintScreenTabs();
      }, 4_000);
    });
    row.appendChild(chip);
  }
}

function paintScreenSources(select: HTMLSelectElement): void {
  select.textContent = "";
  const main = document.createElement("option");
  main.value = "";
  main.textContent = "Main screen";
  select.appendChild(main);
  for (const source of screenSources) {
    const option = document.createElement("option");
    option.value = source.id;
    option.textContent =
      source.kind === "window"
        ? `Window: ${source.label}`
        : source.kind === "app"
          ? `Software: ${source.label}`
          : source.label;
    select.appendChild(option);
  }
  select.value = screenSources.some((source) => source.id === screenChoice) ? screenChoice : "";
  screenChoice = select.value;
}

function onScreenSources(payload: any): void {
  const list = Array.isArray(payload?.sources) ? payload.sources : [];
  screenSources = list
    .filter((row: any) => row && typeof row.id === "string")
    .map((row: any) => ({
      id: String(row.id),
      label: String(row.label ?? row.id),
      kind: String(row.kind ?? "monitor")
    }));
  const select = document.querySelector<HTMLSelectElement>(".screen-view select");
  if (select) paintScreenSources(select);
}

function onScreenState(payload: any): void {
  const source = typeof payload?.source === "string" ? payload.source : "";
  const isApp = source.startsWith("app:");
  if (Array.isArray(payload?.tabs)) {
    screenTabs = payload.tabs
      .filter((tab: any) => tab && typeof tab.id === "string")
      .map((tab: any) => ({
        id: String(tab.id),
        label: String(tab.label ?? "Tab"),
        active: !!tab.active
      }));
    if (screenTabs.some((tab) => tab.id === screenTabsPending && tab.active)) {
      screenTabsPending = "";
    }
    paintScreenTabs();
  } else if (!isApp || !payload?.streaming) {
    // Any other source has no tab strip; so does a preview window that just
    // closed. A preview window coming back sends its tabs on the next frame.
    screenTabs = [];
    screenTabsPending = "";
    paintScreenTabs();
  }
  screenLive = !!payload?.streaming;
  paintScreenSub();
  if (payload?.streaming) setScreenStatus(null);
  else {
    setScreenStatus(
      String(payload?.reason || "The stream stopped. Pick a source to start again.")
    );
  }
}

function onScreenFrame(payload: any): void {
  const seq = Number(payload?.seq ?? 0);
  // A frame is a handful of parts; an absurd count is a corrupt or hostile
  // message, and allocating for it would kill the tab.
  const of = Math.min(64, Math.max(1, Math.trunc(Number(payload?.of ?? 1)) || 1));
  const part = Number(payload?.part ?? 0);
  const data = typeof payload?.data === "string" ? payload.data : "";
  if (!screenFrame || screenFrame.seq !== seq) {
    screenFrame = { seq, of, parts: new Array(of).fill(""), got: 0, seen: new Set() };
  }
  if (!Number.isInteger(part) || part < 0 || part >= screenFrame.parts.length) return;
  // Tracked by index, not by truthiness: an empty part is a real part.
  if (!screenFrame.seen.has(part)) {
    screenFrame.seen.add(part);
    screenFrame.parts[part] = data;
    screenFrame.got += 1;
  }
  if (screenFrame.got < screenFrame.of) return;
  const url = screenFrame.parts.join("");
  screenFrame = null;
  screenPointer = readPointer(payload?.pointer);
  const width = Number(payload?.width);
  const height = Number(payload?.height);
  if (width > 0 && height > 0) screenSize = { width, height };
  showScreenPicture(url);
}

/** A whole picture, from a frame or from the tile canvas, into the eye view. */
function showScreenPicture(url: string): void {
  if (!screenOpen) return;
  const image = document.querySelector<HTMLImageElement>(".screen-view .screen-img");
  // Only a picture the PC made: a web address here would be fetched by this phone.
  if (image && SCREEN_JPEG.test(url)) {
    image.src = url;
    markScreenPointer();
    screenLive = true;
    screenHasFrame = true;
    setScreenStatus(null);
    paintScreenNotes();
  }
}

async function startScreenCapture(withSources: boolean, follow = false): Promise<void> {
  if (!pairing) return;
  const desk = desks.find((row) => row.id === pairing?.desktopId);
  if (isOlderVersion(desk?.app_version, PHONE_SCREEN_VERSION)) {
    // That app answers `screen` with a refusal; say it here instead of
    // leaving "Connecting..." up for good.
    setScreenStatus("This computer needs the latest HORMACHUELOS update to share its screen.");
    return;
  }
  screenLive = false;
  try {
    if (withSources) await sendCommand(pairing, "screen", null, { action: "sources" });
    const started = await sendCommand(pairing, "screen", null, {
      action: "start",
      source: screenChoice,
      fps: screenFps,
      quality: screenFps > 1 ? 62 : 55,
      maxWidth: 1280,
      ...(screenTilesOk() ? { tiles: true } : {}),
      ...(follow ? { follow: true } : {})
    });
    screenStartId = started;
    setScreenStatus("Connecting...");
    void watchScreenStart(started);
  } catch (error) {
    setScreenStatus(String(error instanceof Error ? error.message : error));
  }
}

/**
 * The PC's answer to `start` lands only on the command row, so a refusal
 * would leave "Connecting..." up forever. Follow the row while this view is
 * open and say what happened in plain words.
 */
async function watchScreenStart(commandId: string): Promise<void> {
  if (!commandId) return;
  for (const wait of [1200, 2000, 3000, 4000, 5000]) {
    await new Promise((done) => window.setTimeout(done, wait));
    if (!screenOpen || screenStartId !== commandId || screenLive) return;
    const outcome = await commandState(commandId).catch(() => null);
    if (!outcome) continue;
    if (outcome.status === "failed") {
      const said = outcome.error ?? "";
      setScreenStatus(
        /not available from a phone/i.test(said)
          ? "This computer needs the latest HORMACHUELOS update to share its screen."
          : said || "This computer could not start the live view."
      );
      return;
    }
    if (outcome.status === "done") {
      // Accepted; a frame should follow within a tick or two.
      await new Promise((done) => window.setTimeout(done, 3000));
      if (!screenOpen || screenStartId !== commandId || screenLive) return;
      setScreenStatus(
        "The computer accepted the request but no picture has arrived yet - try picking the source again."
      );
      return;
    }
  }
  if (screenOpen && screenStartId === commandId && !screenLive) {
    setScreenStatus(
      "This computer is not answering. Check that HORMACHUELOS is open there, then try again."
    );
  }
}

function subscribeScreen(): void {
  if (!pairing) return;
  const channel = cloud.channel(
    `remote-screen-${pairing.desktopId}`,
    livePrivate() ? { config: { private: true } } : undefined
  );
  channel
    .on("broadcast", { event: "frame" }, (message) => onScreenPart(message.payload, onScreenFrame))
    .on("broadcast", { event: "tiles" }, (message) => onScreenPart(message.payload, onScreenTiles))
    .on("broadcast", { event: "sources" }, (message) => onScreenSources(message.payload))
    .on("broadcast", { event: "state" }, (message) => onScreenState(message.payload))
    .on("broadcast", { event: "step" }, (message) => onScreenStep(message.payload))
    .on("broadcast", { event: "control" }, (message) => controlMessage(message.payload))
    .subscribe();
  screenChannel = channel;
  screenHeartbeat = window.setInterval(() => sayScreenViewer(), SCREEN_HEARTBEAT_MS);
}

function closeScreen(): void {
  if (!screenOpen) return;
  controlClose(); // phone control: its stop goes while the channel is still open
  screenOpen = false;
  holdScreenAwake(false);
  // phone control round 2: full screen, sideways and the floating window go with the view
  if (document.querySelector(".screen-view.wide")) leaveScreenWide();
  if (screenPip) {
    screenPip = false;
    document.body.classList.remove("pip");
  }
  floatScreen();
  if (screenHeartbeat !== undefined) {
    window.clearInterval(screenHeartbeat);
    screenHeartbeat = undefined;
  }
  const channel = screenChannel;
  screenChannel = null;
  if (channel) {
    void channel.send({ type: "broadcast", event: "bye", payload: {} });
    window.setTimeout(() => void cloud.removeChannel(channel), 250);
  }
  document.querySelector(".screen-view")?.remove();
  screenFrame = null;
  screenTileCanvas = null;
  screenPointer = null;
  screenSize = null;
  screenZoomReset = null;
  window.clearTimeout(screenCaptionTimer);
  window.clearTimeout(screenFollowTimer);
  // Named, so a phone in control keeps its picture when another phone closes its view.
  if (pairing) {
    void sendCommand(pairing, "screen", null, { action: "stop", device: pairing.deviceId }).catch(() => {});
  }
}

/** How far the live view can be pinched out and in. */
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 8;
/** Where a double tap lands when the view is not zoomed yet. */
const ZOOM_TAP = 2.5;

/**
 * Live-view zoom: pinch zooms towards the fingers, one finger drags the
 * picture once it is zoomed in, two fingers keep panning while they pinch, and
 * a double tap flips between fit and a close look at the spot that was tapped.
 * The zoom survives the frames that keep arriving; it resets when the source
 * changes or the view closes. A plain tap is handed back for the caller (the
 * maximized view exits on it).
 */
function zoomPan(holder: HTMLElement, image: HTMLImageElement, onTap: () => void): void {
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let pinching = false;
  let pinchDistance = 0;
  let pinchScale = 1;
  let anchor = { x: 0, y: 0 };
  let dragging = false;
  let dragStart = { x: 0, y: 0 };
  let dragFrom = { x: 0, y: 0 };
  let tapAt = { x: 0, y: 0 };
  let moved = false;
  let lastTap = 0;

  const clamp = (value: number, max: number): number => Math.max(-max, Math.min(max, value));

  const centre = (): { x: number; y: number } => {
    const rect = holder.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };

  const apply = (animated: boolean): void => {
    // A picture smaller than the holder stays centred; a zoomed one can be
    // dragged around, but never thrown clear off the stage.
    const maxX = Math.max(0, (image.clientWidth * scale - holder.clientWidth) / 2);
    const maxY = Math.max(0, (image.clientHeight * scale - holder.clientHeight) / 2);
    tx = clamp(tx, maxX);
    ty = clamp(ty, maxY);
    if (animated) {
      image.style.transition = "transform 0.18s ease";
      window.setTimeout(() => {
        image.style.transition = "";
      }, 240);
    }
    image.style.transform =
      scale === 1 && tx === 0 && ty === 0 ? "" : `translate(${tx}px, ${ty}px) scale(${scale})`;
  };

  /** Scale about a client point, so the picture zooms towards where it was touched. */
  const zoomTo = (next: number, at: { x: number; y: number }, animated: boolean): void => {
    const centreAt = centre();
    const vx = (at.x - centreAt.x - tx) / scale;
    const vy = (at.y - centreAt.y - ty) / scale;
    scale = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next));
    tx = at.x - centreAt.x - scale * vx;
    ty = at.y - centreAt.y - scale * vy;
    apply(animated);
  };

  screenZoomReset = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    apply(true);
  };

  const midpoint = (touches: TouchList): { x: number; y: number } => ({
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2
  });

  const distance = (touches: TouchList): number =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

  holder.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length === 2) {
        pinching = true;
        dragging = false;
        moved = true;
        pinchDistance = Math.max(1, distance(event.touches));
        pinchScale = scale;
        const mid = midpoint(event.touches);
        const centreAt = centre();
        anchor = { x: (mid.x - centreAt.x - tx) / scale, y: (mid.y - centreAt.y - ty) / scale };
        return;
      }
      if (event.touches.length === 1) {
        pinching = false;
        dragging = true;
        moved = false;
        const touch = event.touches[0];
        dragStart = { x: touch.clientX, y: touch.clientY };
        dragFrom = { x: tx, y: ty };
        tapAt = { x: touch.clientX, y: touch.clientY };
      }
    },
    { passive: true }
  );

  holder.addEventListener(
    "touchmove",
    (event) => {
      if (pinching && event.touches.length >= 2) {
        event.preventDefault();
        const mid = midpoint(event.touches);
        scale = Math.max(
          ZOOM_MIN,
          Math.min(ZOOM_MAX, (pinchScale * distance(event.touches)) / pinchDistance)
        );
        // The two fingers carry the picture as well as scaling it.
        const centreAt = centre();
        tx = mid.x - centreAt.x - scale * anchor.x;
        ty = mid.y - centreAt.y - scale * anchor.y;
        apply(false);
        return;
      }
      if (!dragging || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - dragStart.x;
      const dy = touch.clientY - dragStart.y;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
      if (scale <= 1) return; // at fit there is nothing to drag: it is centred
      event.preventDefault();
      tx = dragFrom.x + dx;
      ty = dragFrom.y + dy;
      apply(false);
    },
    { passive: false }
  );

  holder.addEventListener("touchend", (event) => {
    if (event.touches.length > 0) {
      // A pinch that leaves one finger down becomes a drag with it.
      if (pinching && event.touches.length === 1) {
        pinching = false;
        dragging = true;
        const touch = event.touches[0];
        dragStart = { x: touch.clientX, y: touch.clientY };
        dragFrom = { x: tx, y: ty };
      }
      return;
    }
    const tap = dragging && !moved && !pinching;
    pinching = false;
    dragging = false;
    if (!tap) return;
    const now = Date.now();
    if (now - lastTap < 320) {
      lastTap = 0;
      if (scale > 1.05) zoomTo(1, tapAt, true);
      else zoomTo(ZOOM_TAP, tapAt, true);
      return;
    }
    lastTap = now;
    window.setTimeout(() => {
      if (lastTap === now) lastTap = 0;
    }, 340);
    onTap();
  });
}

function openScreen(): void {
  if (!pairing || screenOpen) return;
  screenOpen = true;
  holdScreenAwake(true);
  screenFrame = null;
  screenLive = false;
  screenStartId = "";
  screenChoice = "";
  screenSources = [];
  screenTabs = [];
  screenTabsPending = "";
  screenHasFrame = false;
  screenPickedUntil = 0;

  const view = el("div", "screen-view");
  const bar = el("div", "screen-bar");
  const close = el("button", "icon-btn screen-icon");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => closeScreen());
  bar.appendChild(close);
  const heading = el("div", "screen-heading");
  heading.append(el("div", "screen-title", pairing?.desktopName || "Your computer"), el("div", "screen-sub"));
  bar.appendChild(heading);
  const zen = el("button", "icon-btn screen-icon");
  zen.appendChild(icon("expand", 18));
  zen.title = "Fill the screen";
  zen.setAttribute("aria-label", "Fill the screen");
  zen.addEventListener("click", () => view.classList.toggle("zen"));
  bar.appendChild(zen);
  // ── phone control round 2: landscape full screen, floating window ──
  const wide = el("button", "icon-btn screen-icon screen-wide");
  wide.appendChild(wideIcon());
  wide.title = "Landscape full screen";
  wide.setAttribute("aria-label", "Landscape full screen");
  wide.addEventListener("click", () => {
    void toggleScreenWide(view);
    wide.setAttribute("aria-pressed", String(view.classList.contains("wide")));
  });
  bar.insertBefore(wide, zen);
  screenElsewhere = false;
  screenOpening = Promise.resolve();
  floatScreen();
  // ── end phone control round 2 ──
  view.appendChild(bar);

  const controls = el("div", "screen-controls");
  const pick = el("label", "screen-pick");
  pick.appendChild(icon("monitor", 15));
  const select = document.createElement("select");
  select.className = "screen-source";
  select.setAttribute("aria-label", "What to show");
  paintScreenSources(select);
  select.addEventListener("change", () => {
    // A place picked by hand holds for a while, Follow AI or not.
    screenPickedUntil = Date.now() + 30_000;
    switchScreenSource(select.value);
  });
  pick.appendChild(select);
  controls.appendChild(pick);

  const speed = el("div", "screen-seg");
  speed.setAttribute("role", "group");
  speed.setAttribute("aria-label", "Stream quality");
  const paintSpeed = (): void => {
    speed.textContent = "";
    for (const [fps, label] of [
      [1, "Saver"],
      [2, "Smooth"]
    ] as const) {
      const option = el("button", fps === (screenFps > 1 ? 2 : 1) ? "on" : "", label);
      option.setAttribute("aria-pressed", String(option.classList.contains("on")));
      option.addEventListener("click", () => {
        if ((screenFps > 1 ? 2 : 1) === fps) return;
        screenFps = fps;
        paintSpeed();
        void startScreenCapture(false);
      });
      speed.appendChild(option);
    }
  };
  paintSpeed();
  controls.appendChild(speed);

  const follow = el("button", "screen-chip");
  follow.title = "Follow AI: move to where the AI works";
  const paintFollow = (): void => {
    const on = screenFollowOn();
    follow.textContent = "";
    follow.appendChild(icon("target", 15));
    follow.appendChild(el("span", "", "Follow AI"));
    follow.classList.toggle("on", on);
    follow.setAttribute("aria-pressed", String(on));
  };
  follow.addEventListener("click", () => {
    setScreenFollow(!screenFollowOn());
    paintFollow();
  });
  paintFollow();
  controls.appendChild(follow);

  if (canSendScreen()) {
    const send = el("button", "screen-chip primary screen-send") as HTMLButtonElement;
    send.appendChild(icon("camera", 15));
    send.appendChild(el("span", "", "Send to chat"));
    send.title = "Attach this picture to your next message";
    send.disabled = true;
    send.addEventListener("click", () => void sendScreenToChat());
    controls.appendChild(send);
  }
  view.appendChild(controls);

  const tabs = el("div", "screen-tabs hidden");
  view.appendChild(tabs);

  const holder = el("div", "screen-stage");
  const image = document.createElement("img");
  image.className = "screen-img";
  image.alt = "Your computer's screen";
  image.hidden = true;
  holder.appendChild(image);
  const empty = el("div", "screen-empty busy");
  const badge = el("div", "screen-empty-badge");
  badge.appendChild(icon("monitor", 26));
  empty.append(badge, el("div", "screen-empty-text", "Connecting..."), el("span", "spinner"));
  holder.appendChild(empty);
  holder.appendChild(el("div", "screen-caption hidden"));
  view.appendChild(holder);

  const status = el("div", "screen-status");
  view.appendChild(status);
  document.body.appendChild(view);
  setScreenStatus("Connecting...");
  paintScreenNotes();

  zoomPan(holder, image, () => view.classList.remove("zen"));
  // ── phone control (mobile/src/control.ts) ──
  attachControl(
    {
      pairing: () => pairing,
      channel: () => screenChannel,
      choice: () => screenChoice,
      sources: () => screenSources,
      features: () => catalogFor()?.features ?? [],
      el,
      icon: (name, size) => icon(name as keyof typeof ICONS, size)
    },
    { view, controls, holder, image }
  );
  // ── end phone control ──
  subscribeScreen();
  void startScreenCapture(true);
}

// ── boot ──────────────────────────────────────────────────────────────────

cloud.auth.onAuthStateChange((_event, next) => {
  // The session died under us - say so on the sign-in screen instead of
  // dropping the user there with no explanation, and let go of anything
  // that was riding on the old session.
  if (session && !next) {
    sessionEnded = true;
    teardown();
    open = null;
    ask = null;
  }
  if (next) sessionEnded = false;
  const switched = (session?.user.id ?? null) !== (next?.user.id ?? null);
  session = next;
  // A new sign-in (or another account) starts over with this account's own
  // pairings and feeds; a token refresh is the same account and changes nothing.
  if (switched && next && booted) {
    void startSignedIn();
    return;
  }
  render();
});

/** Set once boot has run, so sign-ins after it reconnect the phone. */
let booted = false;

/** Pick this account's pairing and follow its PC; resume a pairing that was
 *  still waiting for Allow when the page closed. */
async function startSignedIn(): Promise<void> {
  teardown();
  open = null;
  ask = null;
  chats = [];
  desks = [];
  pairing = pairings()[0] ?? null;
  screen = pairing ? "chats" : "pair";
  render();
  if (pairing) {
    subscribeCommands();
    subscribeChatList(pairing.desktopId);
    await refreshDesks();
    await loadChats();
    // A PC that moved rows since the last visit is followed now; this
    // resubscribes and reloads the list itself when it did.
    void followMoves();
  } else {
    await refreshDesks();
    render();
  }
  // Opened from the PC's QR code: pair with that code now.
  if (pairFromLink()) return;
  const uid = session?.user.id;
  const waiting = storedPairings().find((known) => known.pending && known.userId === uid);
  if (waiting && !pairing) void finishPairing(waiting);
}

async function boot(): Promise<void> {
  initLive({
    pairing: () => pairing,
    desk: () => desks.find((row) => row.id === pairing?.desktopId) ?? null,
    openChat: () => (screen === "chat" && open ? { id: open.id, title: open.title } : null),
    chatTitle: (id) => chats.find((row) => row.id === id)?.title ?? (open?.id === id ? open.title : ""),
    repaintChats: () => {
      if (screen === "chats") render();
    },
    watch: (channel) => watchChannel(channel),
    el,
    icon: (name, size) => icon(name as keyof typeof ICONS, size),
    shell: liveShell // phone control round 2: shares the floating window with the eye view
  });
  watchScreenPip(); // phone control round 2
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", () => {
      void navigator.serviceWorker.register("sw.js").catch(() => {});
    });
  }
  takePairLink();
  const handoff = androidHandoff();
  if (handoff) {
    drawHandoff(handoff);
    return;
  }
  void checkAndroidUpdate();
  authError = await finishGoogleReturn();
  await signInCheck();
  booted = true;
  if (session) await startSignedIn();
  else {
    // First run: a short welcome before the sign-in.
    screen = onboarded() || hasPairLink() ? "auth" : "welcome";
    render();
  }
  // The PC's QR code opened while this page was already up (the Android app
  // hands its link over here): take the code, and pair if signed in.
  window.addEventListener("hashchange", () => {
    takePairLink();
    if (session) pairFromLink();
    else render();
  });
  window.setInterval(() => {
    if (screen !== "chat") return;
    tickLabels(document);
    syncOpenThread();
  }, 1000);
  // A backgrounded tab has nobody watching: stop the stream, forget nothing.
  document.addEventListener("visibilitychange", () => {
    // ...unless it floats in Android's own window (phone control round 2).
    if (document.hidden && screenOpen && !screenPip) closeScreen();
    // Android's Back leaves the app from an open chat, so going away counts as looking.
    if (document.hidden) markOpenSeen();
    if (!document.hidden) catchUp();
    // An app left open for days still hears about a new version.
    if (!document.hidden && Date.now() - androidCheckedAt > 30 * 60_000) void checkAndroidUpdate();
  });
  // A socket can be suspended without the page ever being told: coming back to
  // the tab, waking the phone, or regaining the network all ask for the news.
  window.addEventListener("online", catchUp);
  window.addEventListener("pageshow", catchUp);
  window.addEventListener("focus", catchUp);
}

void boot();
