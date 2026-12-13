// The live preview on the phone. When the AI uses the computer's preview
// window, the chat open here shows it by itself in a small window: what the
// AI is doing, where it clicked, and the picture. A tap opens it full screen,
// with Pause AI, the replay of the last two minutes, the owner's own hands on
// the page ("Take the wheel"), the page at this phone's screen size, and a
// Wi-Fi link that opens the page on the phone for real.
//
// Two private lines from the computer, both named under the remote-ask-<pc>-
// names the database keeps to this account: "live" carries the notes and is
// always on while paired; "frames" carries pictures and is joined only while
// something here shows them. Every action goes back as a `screen` command
// with a `preview-*` action, so it runs only for an approved phone.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { cloud, sendCommand, type DesktopRow, type Pairing } from "./cloud";

/** What the live preview needs from the rest of the app. */
export interface LiveHost {
  pairing(): Pairing | null;
  desk(): DesktopRow | null;
  /** The chat open on screen, if any. */
  openChat(): { id: string; title: string } | null;
  /** The title a chat has in the list, for a notification. */
  chatTitle(id: string): string;
  /** The chat list should repaint its Live dots. */
  repaintChats(): void;
  /** Keeps a channel alive with the app's own resubscribe. */
  watch(channel: RealtimeChannel): RealtimeChannel;
  el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K];
  icon(name: string, size?: number): SVGSVGElement;
  shell: LiveShell | null;
}

/** What the Android app's shell adds; every part is missing on older shells. */
export interface LiveShell {
  previewLive?(on: boolean): void;
  keepAwake?(on: boolean): void;
  notice?(title: string, body: string): boolean;
  askNotify?(): boolean;
}

interface LiveState {
  on: boolean;
  paused: boolean;
  title: string;
  url: string;
  at: number;
  ended: boolean;
  replay: boolean;
}

interface Assembly {
  seq: number;
  parts: string[];
  got: number;
  seen: Set<number>;
}

const SETTINGS_KEY = "hormachuelos-live-settings";
const CORNER_KEY = "hormachuelos-live-corner";
const HELLO_MS = 6_000;
/** The desk's ask to send the watch again is answered at most this often. */
const REWATCH_MS = 10_000;
/** A chat's window stays this long without news before it is taken as over. */
const STALE_MS = 90_000;
/** A finished chat's replay card stays this long. */
const REPLAY_CARD_MS = 120_000;

type Corner = "tr" | "tl" | "br" | "bl";

export interface LiveSettings {
  /** Show the window by itself while the AI works. */
  auto: boolean;
  /** Smaller pictures on mobile data. */
  saver: boolean;
  /** A short buzz when the AI clicks. */
  buzz: boolean;
  /** A notification when an answer is done or the AI asks, while the app is away. */
  tell: boolean;
}

let host: LiveHost | null = null;
let deskId = "";
const states = new Map<string, LiveState>();
let dismissed = new Set<string>();

let framesChannel: RealtimeChannel | null = null;
let helloTimer: number | undefined;
let watchSentAt = 0;
/** A pictures channel on its way out, kept a moment so the goodbye gets sent. */
let leaving: { channel: RealtimeChannel; timer: number } | null = null;
let watchingSize: "mini" | "full" | null = null;
let frame: Assembly | null = null;
let replayParts = new Map<number, Assembly>();
let replayFrames: Array<{ data: string; ms: number }> = [];
let replayCount = 0;
/** One replay plays at a time; a newer start ends the older loop. */
let replayRun = 0;
/** When the last replay picture came in: a missing one does not stall the loop. */
let replayLastAt = 0;

let mini: HTMLElement | null = null;
let full: HTMLElement | null = null;
let replayCardTimer: number | undefined;
let caption = "";
let note = "";
let lastPicture = "";
let lanLink: { url: string; expiresAt: number } | null = null;
let wheel = false;
let pip = false;
let wakeLock: { release(): Promise<void> } | null = null;

// ── settings ──────────────────────────────────────────────────────────────

export function liveSettings(): LiveSettings {
  const fallback: LiveSettings = { auto: true, saver: true, buzz: false, tell: false };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
  } catch {
    return fallback;
  }
}

export function setLiveSetting<K extends keyof LiveSettings>(key: K, value: LiveSettings[K]): void {
  const next = { ...liveSettings(), [key]: value };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* private mode: the choice lasts for this visit */
  }
  if (key === "auto" && !value) hideMini();
  if (key === "tell" && value) askNotifyPermission();
}

/** Ask once for the right to notify, the shell's way or the browser's. */
function askNotifyPermission(): void {
  if (host?.shell?.askNotify) {
    host.shell.askNotify();
    return;
  }
  if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
}

/** Whether this phone's computer can do the live preview at all. */
export function liveSupported(feature = "preview-live"): boolean {
  return !!host?.desk()?.catalog?.features?.includes(feature);
}

/** Whether a chat has the AI in its preview right now (the chat list's dot). */
export function liveNow(id: string): boolean {
  const state = states.get(id);
  return !!state && state.on && Date.now() - state.at < STALE_MS;
}

// ── wiring ────────────────────────────────────────────────────────────────

export function initLive(next: LiveHost): void {
  host = next;
  // Nobody looking, no pictures - unless the Android app floats the window.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && !pip) setWatching(null);
    else if (!document.hidden && (mini || full)) setWatching(full ? "full" : "mini");
  });
  // The Android app calls this when it goes into, or out of, its floating window.
  (window as unknown as { hormaPip?: (on: boolean) => void }).hormaPip = (on) => {
    pip = on;
    document.body.classList.toggle("pip", on);
    if (on) {
      // The floating window shows the picture alone, as big as it gets.
      if (!mini && !full) showMini(true);
      setWatching(full ? "full" : "mini");
    }
  };
}

/** Follow this computer's live notes. Called with each (re)subscription. */
export function liveSubscribe(desktopId: string): void {
  if (!host) return;
  if (desktopId !== deskId) {
    states.clear();
    dismissed = new Set();
    closeFull();
    hideMini();
  }
  deskId = desktopId;
  const channel = cloud.channel(`remote-ask-${desktopId}-live`, { config: { private: true } });
  channel
    .on("broadcast", { event: "preview" }, ({ payload }) => onPreview(payload))
    .on("broadcast", { event: "step" }, ({ payload }) => onStep(payload))
    .on("broadcast", { event: "pointer" }, ({ payload }) => onPointer(payload))
    .on("broadcast", { event: "lan" }, ({ payload }) => onLan(payload))
    .on("broadcast", { event: "done" }, ({ payload }) => onDone(payload))
    .on("broadcast", { event: "ask" }, ({ payload }) => onAskNote(payload));
  host.watch(channel);
}

/** The app went away for good (sign-out, another computer): drop everything. */
export function liveTeardown(): void {
  setWatching(null);
  closeFull();
  hideMini();
}

/** After every repaint: the window belongs on the chat that is live, and only there. */
export function liveSync(): void {
  const chat = host?.openChat();
  if (!chat) {
    if (!pip) hideMini();
    return;
  }
  const state = states.get(chat.id);
  if (state && liveNow(chat.id) && liveSettings().auto && !dismissed.has(chat.id)) showMini();
  else if (state?.ended && state.replay && !dismissed.has(chat.id)) showReplayCard(chat.id);
  else if (!pip) hideMini();
}

// ── notes from the computer ───────────────────────────────────────────────

function onPreview(payload: any): void {
  const session = String(payload?.session ?? "");
  if (!session) return;
  const before = states.get(session);
  const state: LiveState = {
    on: !!payload?.on,
    paused: !!payload?.paused,
    title: String(payload?.title ?? before?.title ?? ""),
    url: String(payload?.url ?? before?.url ?? ""),
    at: Date.now(),
    ended: !!payload?.ended,
    replay: !!payload?.replay
  };
  states.set(session, state);
  // A new run in a chat brings its window back, even after an X.
  if (state.on && before && !before.on) dismissed.delete(session);
  if (!!before?.on !== state.on) host?.repaintChats();
  if (host?.openChat()?.id === session) {
    if (state.on) {
      if (liveSettings().auto && !dismissed.has(session)) showMini();
      paintState();
    } else {
      closeFull();
      if (state.ended && state.replay) showReplayCard(session);
      else if (!pip) hideMini();
    }
  }
}

function onStep(payload: any): void {
  const session = String(payload?.session ?? "");
  if (host?.openChat()?.id !== session) return;
  const action = String(payload?.action ?? "");
  const label = typeof payload?.label === "string" ? payload.label : "";
  caption = stepWords(action, label);
  paintCaption();
  if (action === "click" && liveSettings().buzz && "vibrate" in navigator) navigator.vibrate(12);
}

/** The words for one AI step. Typed text never reaches the phone at all. */
function stepWords(action: string, label: string): string {
  const quoted = label ? ` “${label}”` : "";
  switch (action) {
    case "open":
      return "Opening a page";
    case "click":
      return `Clicking${quoted}`;
    case "type":
      return "Typing…";
    case "press":
      return label ? `Pressing ${label}` : "Pressing a key";
    case "scroll":
      return "Scrolling";
    case "hover":
      return `Pointing at${quoted || " the page"}`;
    case "drag":
      return "Dragging";
    case "upload":
      return "Attaching a file";
    case "sequence":
      return "Working through a few steps";
    default:
      return "Using the preview";
  }
}

function onPointer(payload: any): void {
  const fx = Number(payload?.fx);
  const fy = Number(payload?.fy);
  if (!Number.isFinite(fx) || !Number.isFinite(fy)) return;
  for (const holder of [mini, full]) {
    const stage = holder?.querySelector<HTMLElement>(".live-stage");
    if (!stage) continue;
    const image = stage.querySelector<HTMLImageElement>(".live-img");
    if (!image) continue;
    const ring = document.createElement("span");
    ring.className = `live-ring${payload?.click ? " click" : ""}`;
    // On the picture itself, which may sit inside a wider or taller stage.
    ring.style.left = `${image.offsetLeft + fx * image.offsetWidth}px`;
    ring.style.top = `${image.offsetTop + fy * image.offsetHeight}px`;
    stage.appendChild(ring);
    window.setTimeout(() => ring.remove(), 900);
  }
}

/** Only the desk's own kind of Wi-Fi link: plain http to a home-network address, at its door. */
function lanUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const home =
      /^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname) &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(url.hostname);
    return url.protocol === "http:" && home && url.pathname === "/__hm_lan" ? url.href : null;
  } catch {
    return null;
  }
}

function onLan(payload: any): void {
  const url = lanUrl(payload?.url);
  lanLink = url ? { url, expiresAt: Number(payload?.expiresAt ?? 0) } : null;
  paintLan();
}

function onDone(payload: any): void {
  const session = String(payload?.session ?? "");
  if (!session || !liveSettings().tell || !(document.hidden || pip)) return;
  const title = host?.chatTitle(session) || "your chat";
  notify(`Done: ${title}`, payload?.failed ? "The answer stopped with a problem." : "The answer is ready on your computer.", `done-${session}`);
}

function onAskNote(payload: any): void {
  const session = String(payload?.session ?? "");
  // The open chat has its own question card and notification.
  if (!session || host?.openChat()?.id === session) return;
  if (!liveSettings().tell || !(document.hidden || pip)) return;
  notify(`A question in “${host?.chatTitle(session) || "a chat"}”`, "Your computer is waiting for your answer.", `ask-${session}`);
}

/** A notification while the app is away: the shell's own, or the browser's. */
export async function notify(title: string, body: string, tag: string): Promise<void> {
  if (host?.shell?.notice) {
    host.shell.notice(title, body);
    return;
  }
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) await registration.showNotification(title, { body, tag, icon: "icon-256.png" });
    else new Notification(title, { body, tag });
  } catch {
    /* blocked: the chat shows it anyway */
  }
}

// ── pictures ──────────────────────────────────────────────────────────────

/** Mobile data asks for small pictures, if the owner wants that. */
function onSaver(): boolean {
  const connection = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string; type?: string } })
    .connection;
  if (!liveSettings().saver || !connection) return false;
  return !!connection.saveData || connection.type === "cellular" || /(^|-)2g|3g/.test(connection.effectiveType ?? "");
}

/** Join or leave the pictures, at the size the screen shows them. */
function setWatching(size: "mini" | "full" | null): void {
  const pairing = host?.pairing();
  const wanted = size === "full" && onSaver() ? "mini" : size;
  if (!pairing || !wanted) {
    if (watchingSize && pairing) {
      void framesChannel?.send({ type: "broadcast", event: "bye", payload: { device: pairing.deviceId } });
      void sendCommand(pairing, "screen", null, { action: "preview-unwatch" }).catch(() => {});
    }
    watchingSize = null;
    window.clearInterval(helloTimer);
    helloTimer = undefined;
    const channel = framesChannel;
    framesChannel = null;
    if (channel) {
      const timer = window.setTimeout(() => {
        leaving = null;
        void cloud.removeChannel(channel);
      }, 300);
      leaving = { channel, timer };
    }
    host?.shell?.previewLive?.(false);
    return;
  }
  host?.shell?.previewLive?.(true);
  if (watchingSize === wanted && framesChannel) return;
  watchingSize = wanted;
  // Back within the moment it was leaving: the same channel is still joined.
  if (!framesChannel && leaving) {
    window.clearTimeout(leaving.timer);
    framesChannel = leaving.channel;
    leaving = null;
  }
  if (!framesChannel) {
    framesChannel = cloud.channel(`remote-ask-${pairing.desktopId}-frames`, { config: { private: true } });
    framesChannel
      .on("broadcast", { event: "frame" }, ({ payload }) => onFrame(payload))
      .on("broadcast", { event: "replay" }, ({ payload }) => onReplayFrame(payload))
      .on("broadcast", { event: "state" }, ({ payload }) => {
        note = String(payload?.note ?? "");
        paintNote();
      })
      .on("broadcast", { event: "rewatch" }, ({ payload }) => {
        // The desk lost this phone (it restarted, say): send the watch again.
        const current = host?.pairing();
        if (!current || !watchingSize || payload?.device !== current.deviceId) return;
        if (Date.now() - watchSentAt < REWATCH_MS) return;
        sendWatch(current, watchingSize);
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") hello(true);
      });
  }
  sendWatch(pairing, wanted);
  window.clearInterval(helloTimer);
  helloTimer = window.setInterval(() => hello(false), HELLO_MS);
  hello(true);
}

/** The watch itself goes as a command: only that carries this phone's key. */
function sendWatch(pairing: Pairing, size: "mini" | "full"): void {
  watchSentAt = Date.now();
  void sendCommand(pairing, "screen", null, { action: "preview-watch", size }).catch((error) => {
    note = String(error instanceof Error ? error.message : error);
    paintNote();
  });
}

function hello(need: boolean): void {
  const pairing = host?.pairing();
  if (!pairing || !watchingSize) return;
  void framesChannel?.send({
    type: "broadcast",
    event: "viewer",
    payload: { device: pairing.deviceId, size: watchingSize, need }
  });
}

/** Put a picture's pieces back together; null until the last one is in. */
function assemble(current: Assembly | null, payload: any): { next: Assembly | null; data: string | null } {
  const seq = Number(payload?.seq ?? 0);
  // A picture is a handful of parts; an absurd count is a broken message.
  const of = Math.min(64, Math.max(1, Math.trunc(Number(payload?.of ?? 1)) || 1));
  const part = Number(payload?.part ?? 0);
  let next = current;
  if (!next || next.seq !== seq) next = { seq, parts: new Array(of).fill(""), got: 0, seen: new Set() };
  if (!Number.isInteger(part) || part < 0 || part >= next.parts.length) return { next, data: null };
  if (!next.seen.has(part)) {
    next.seen.add(part);
    next.parts[part] = typeof payload?.data === "string" ? payload.data : "";
    next.got += 1;
  }
  if (next.got < next.parts.length) return { next, data: null };
  const data = next.parts.join("");
  // Only a picture is ever painted.
  return { next: null, data: data.startsWith("data:image/") ? data : null };
}

function onFrame(payload: any): void {
  const result = assemble(frame, payload);
  frame = result.next;
  if (!result.data) return;
  lastPicture = result.data;
  note = "";
  paintNote();
  for (const holder of [mini, full]) {
    const image = holder?.querySelector<HTMLImageElement>(".live-img");
    if (image && !holder?.classList.contains("replaying")) image.src = result.data;
  }
}

// ── the small window ──────────────────────────────────────────────────────

function corner(): Corner {
  const saved = localStorage.getItem(CORNER_KEY);
  return saved === "tl" || saved === "br" || saved === "bl" ? saved : "tr";
}

function showMini(force = false): void {
  if (!host || (!force && !liveSettings().auto)) return;
  if (mini && !mini.classList.contains("replay-card")) {
    if (!mini.isConnected) document.body.appendChild(mini);
    return;
  }
  hideMini();
  const { el, icon } = host;
  const node = el("div", `live-mini corner-${corner()}`);
  const stage = el("div", "live-stage");
  const image = el("img", "live-img");
  image.alt = "The preview on your computer";
  if (lastPicture) image.src = lastPicture;
  stage.appendChild(image);
  node.appendChild(stage);
  const badge = el("span", "live-badge", "AI");
  node.appendChild(badge);
  const close = el("button", "live-x");
  close.setAttribute("aria-label", "Hide the preview");
  close.appendChild(icon("x", 14));
  close.addEventListener("click", (event) => {
    event.stopPropagation();
    const chat = host?.openChat();
    if (chat) dismissed.add(chat.id);
    hideMini();
  });
  node.appendChild(close);
  node.appendChild(el("div", "live-caption"));
  node.appendChild(el("div", "live-note"));
  dragToCorner(node, () => openFull());
  document.body.appendChild(node);
  mini = node;
  paintState();
  paintCaption();
  paintNote();
  if (!full) setWatching("mini");
}

function hideMini(): void {
  window.clearTimeout(replayCardTimer);
  mini?.remove();
  mini = null;
  if (!full) setWatching(null);
}

/** A finished chat's window turns into a card that plays its replay. */
function showReplayCard(session: string): void {
  if (!host || !liveSupported("preview-replay")) {
    hideMini();
    return;
  }
  if (mini?.classList.contains("replay-card")) return;
  hideMini();
  const { el, icon } = host;
  const node = el("div", `live-mini replay-card corner-${corner()}`);
  const stage = el("div", "live-stage");
  const image = el("img", "live-img");
  image.alt = "";
  if (lastPicture) image.src = lastPicture;
  stage.appendChild(image);
  const play = el("span", "live-play");
  play.appendChild(icon("play", 22));
  stage.appendChild(play);
  node.appendChild(stage);
  node.appendChild(el("div", "live-caption", "Watch the replay"));
  const close = el("button", "live-x");
  close.setAttribute("aria-label", "Hide the replay");
  close.appendChild(icon("x", 14));
  close.addEventListener("click", (event) => {
    event.stopPropagation();
    dismissed.add(session);
    hideMini();
  });
  node.appendChild(close);
  dragToCorner(node, () => openFull(session));
  document.body.appendChild(node);
  mini = node;
  replayCardTimer = window.setTimeout(() => {
    if (mini === node) hideMini();
  }, REPLAY_CARD_MS);
}

/** Drag the window anywhere; it settles in the nearest corner. A plain tap opens it. */
function dragToCorner(node: HTMLElement, onTap: () => void): void {
  let start: { x: number; y: number; left: number; top: number } | null = null;
  let moved = false;
  node.addEventListener("pointerdown", (event) => {
    if ((event.target as HTMLElement).closest(".live-x")) return;
    const box = node.getBoundingClientRect();
    start = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
    moved = false;
    node.setPointerCapture(event.pointerId);
  });
  node.addEventListener("pointermove", (event) => {
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!moved && Math.hypot(dx, dy) < 8) return;
    moved = true;
    node.classList.add("dragging");
    node.style.left = `${start.left + dx}px`;
    node.style.top = `${start.top + dy}px`;
    node.style.right = node.style.bottom = "auto";
  });
  const finish = (event: PointerEvent) => {
    if (!start) return;
    start = null;
    node.classList.remove("dragging");
    if (!moved) {
      onTap();
      return;
    }
    const box = node.getBoundingClientRect();
    const next: Corner = `${box.top + box.height / 2 < innerHeight / 2 ? "t" : "b"}${
      box.left + box.width / 2 < innerWidth / 2 ? "l" : "r"
    }` as Corner;
    localStorage.setItem(CORNER_KEY, next);
    node.style.left = node.style.top = node.style.right = node.style.bottom = "";
    node.className = node.className.replace(/corner-\w+/, `corner-${next}`);
    event.preventDefault();
  };
  node.addEventListener("pointerup", finish);
  node.addEventListener("pointercancel", finish);
}

function paintCaption(): void {
  for (const holder of [mini, full]) {
    if (!holder || holder.classList.contains("replay-card")) continue;
    const line = holder.querySelector<HTMLElement>(".live-caption");
    if (line) line.textContent = caption;
  }
}

function paintNote(): void {
  for (const holder of [mini, full]) {
    const line = holder?.querySelector<HTMLElement>(".live-note");
    if (line) {
      line.textContent = note;
      line.hidden = !note;
    }
  }
}

function currentState(): LiveState | null {
  const chat = host?.openChat();
  return chat ? states.get(chat.id) ?? null : null;
}

function paintState(): void {
  const state = currentState();
  const paused = !!state?.paused;
  for (const holder of [mini, full]) {
    const badge = holder?.querySelector<HTMLElement>(".live-badge");
    if (badge) {
      badge.textContent = paused ? "You" : "AI";
      badge.classList.toggle("you", paused);
    }
  }
  const pause = full?.querySelector<HTMLButtonElement>("[data-live=pause]");
  if (pause && host) {
    pause.textContent = "";
    pause.appendChild(host.icon(paused ? "play" : "pause", 16));
    pause.appendChild(document.createTextNode(paused ? " Resume AI" : " Pause AI"));
  }
  const title = full?.querySelector<HTMLElement>(".live-title");
  if (title) title.textContent = state?.title || "Preview window";
}

// ── full screen ───────────────────────────────────────────────────────────

async function command(action: string, payload: Record<string, unknown> = {}): Promise<boolean> {
  const pairing = host?.pairing();
  if (!pairing) return false;
  try {
    await sendCommand(pairing, "screen", null, { action, ...payload });
    return true;
  } catch (error) {
    note = String(error instanceof Error ? error.message : error);
    paintNote();
    return false;
  }
}

function openFull(replaySession?: string): void {
  if (!host || full) return;
  const { el, icon } = host;
  const view = el("div", "live-full");
  const bar = el("div", "live-bar");
  bar.appendChild(el("div", "live-title", "Preview window"));
  bar.appendChild(el("span", "live-badge", "AI"));
  const close = el("button", "icon-btn");
  close.setAttribute("aria-label", "Close");
  close.appendChild(icon("x", 20));
  close.addEventListener("click", () => closeFull());
  bar.appendChild(close);
  view.appendChild(bar);

  const stage = el("div", "live-stage");
  const image = el("img", "live-img");
  image.alt = "The preview on your computer";
  if (lastPicture) image.src = lastPicture;
  stage.appendChild(image);
  view.appendChild(stage);
  wheelGestures(stage, image);

  view.appendChild(el("div", "live-caption", caption));
  const status = el("div", "live-note");
  view.appendChild(status);

  const replayBar = el("div", "live-replay-bar");
  replayBar.hidden = true;
  view.appendChild(replayBar);

  const typing = el("div", "live-typing");
  typing.hidden = true;
  const field = el("input", "live-field");
  field.placeholder = "Type into the page";
  field.enterKeyHint = "send";
  const sendText = () => {
    const text = field.value;
    if (!text) return;
    field.value = "";
    void command("preview-input", { kind: "type", text });
  };
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (field.value) sendText();
      else void command("preview-input", { kind: "key", text: "Enter" });
    }
  });
  const typeBtn = el("button", "btn small", "Type");
  typeBtn.addEventListener("click", sendText);
  const enter = el("button", "btn small", "Enter");
  enter.addEventListener("click", () => void command("preview-input", { kind: "key", text: "Enter" }));
  const back = el("button", "btn small", "⌫");
  back.setAttribute("aria-label", "Backspace");
  back.addEventListener("click", () => void command("preview-input", { kind: "key", text: "Backspace" }));
  typing.append(field, typeBtn, enter, back);
  view.appendChild(typing);

  const actions = el("div", "live-actions");
  const action = (key: string, iconName: string, label: string, run: () => void, feature: string) => {
    if (!liveSupported(feature)) return null;
    const button = el("button", "btn small live-action");
    button.dataset.live = key;
    button.appendChild(icon(iconName, 16));
    button.appendChild(document.createTextNode(` ${label}`));
    button.addEventListener("click", run);
    actions.appendChild(button);
    return button;
  };
  action(
    "pause",
    "pause",
    "Pause AI",
    () => void command(currentState()?.paused ? "preview-resume" : "preview-pause"),
    "preview-live"
  );
  action("replay", "history", "Replay", () => void startReplay(), "preview-replay");
  action(
    "wheel",
    "hand",
    "Take the wheel",
    () => {
      wheel = !wheel;
      view.classList.toggle("wheel", wheel);
      typing.hidden = !wheel;
      const button = view.querySelector<HTMLElement>("[data-live=wheel]");
      button?.classList.toggle("on", wheel);
      if (wheel) {
        note = "Tap the picture to click, swipe up or down to scroll. The AI waits while you drive.";
        paintNote();
        if (!currentState()?.paused) void command("preview-pause");
      }
    },
    "preview-wheel"
  );
  let asPhone = false;
  action(
    "device",
    "smartphone",
    "Phone view",
    () => {
      asPhone = !asPhone;
      view.querySelector<HTMLElement>("[data-live=device]")?.classList.toggle("on", asPhone);
      void command(
        "preview-device",
        asPhone ? { width: Math.round(innerWidth), height: Math.round(innerHeight) } : { desktop: true }
      );
    },
    "preview-device"
  );
  action("lan", "link", "Open on this phone", () => void command("preview-lan"), "preview-lan");
  view.appendChild(actions);
  view.appendChild(el("div", "live-lan"));

  document.body.appendChild(view);
  full = view;
  history.pushState({ live: true }, "");
  window.addEventListener("popstate", closeOnBack);
  keepAwake(true);
  paintState();
  paintNote();
  paintLan();
  setWatching("full");
  if (replaySession) void startReplay(replaySession);
}

function closeOnBack(): void {
  closeFull(true);
}

function closeFull(fromBack = false): void {
  if (!full) return;
  window.removeEventListener("popstate", closeOnBack);
  full.remove();
  full = null;
  wheel = false;
  keepAwake(false);
  if (!fromBack && history.state?.live) history.back();
  setWatching(mini ? "mini" : null);
}

function keepAwake(on: boolean): void {
  if (host?.shell?.keepAwake) {
    host.shell.keepAwake(on);
    return;
  }
  const nav = navigator as unknown as { wakeLock?: { request(kind: "screen"): Promise<{ release(): Promise<void> }> } };
  if (on && nav.wakeLock && !wakeLock) {
    void nav.wakeLock
      .request("screen")
      .then((lock) => (wakeLock = lock))
      .catch(() => {});
  } else if (!on && wakeLock) {
    void wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

/** Take the wheel: a tap clicks there, a swipe scrolls. Only while the wheel is on. */
function wheelGestures(stage: HTMLElement, image: HTMLImageElement): void {
  let start: { x: number; y: number; at: number } | null = null;
  stage.addEventListener("pointerdown", (event) => {
    if (!wheel) return;
    start = { x: event.clientX, y: event.clientY, at: Date.now() };
  });
  stage.addEventListener("pointerup", (event) => {
    if (!wheel || !start) return;
    const box = image.getBoundingClientRect();
    const dy = event.clientY - start.y;
    const spot = {
      fx: (start.x - box.left) / box.width,
      fy: (start.y - box.top) / box.height
    };
    start = null;
    if (spot.fx < 0 || spot.fx > 1 || spot.fy < 0 || spot.fy > 1) return;
    if (Math.abs(dy) > 24) {
      // A swipe up reads further down the page, as on the phone itself.
      const pageDy = Math.round((-dy / box.height) * 1200);
      void command("preview-input", { kind: "scroll", ...spot, dy: pageDy });
      return;
    }
    onPointer({ ...spot, click: true });
    void command("preview-input", { kind: "tap", ...spot });
  });
}

function paintLan(): void {
  const slot = full?.querySelector<HTMLElement>(".live-lan");
  if (!slot || !host) return;
  slot.textContent = "";
  if (!lanLink?.url || (lanLink.expiresAt && Date.now() > lanLink.expiresAt)) return;
  const link = host.el("a", "btn live-open") as HTMLAnchorElement;
  link.href = lanLink.url;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "Open the page on this phone";
  slot.appendChild(link);
  slot.appendChild(
    host.el(
      "div",
      "live-hint",
      "Works on the same Wi-Fi as your computer, for 30 minutes. If Windows asks on the computer, allow private networks."
    )
  );
}

// ── replay ────────────────────────────────────────────────────────────────

async function startReplay(session?: string): Promise<void> {
  const chat = session ?? host?.openChat()?.id;
  if (!chat || !full) return;
  replayFrames = [];
  replayParts = new Map();
  replayCount = 0;
  replayRun += 1;
  replayLastAt = Date.now();
  full.classList.add("replaying");
  const bar = full.querySelector<HTMLElement>(".live-replay-bar");
  if (bar) {
    bar.hidden = false;
    bar.textContent = "Loading the replay…";
  }
  const sent = await command("preview-replay", { session: chat });
  if (!sent) stopReplay();
}

function onReplayFrame(payload: any): void {
  if (!full?.classList.contains("replaying")) return;
  const index = Number(payload?.index ?? -1);
  if (!Number.isInteger(index) || index < 0 || index > 200) return;
  replayCount = Math.min(200, Math.max(replayCount, Number(payload?.count ?? 0)));
  const result = assemble(replayParts.get(index) ?? null, payload);
  if (result.next) replayParts.set(index, result.next);
  else replayParts.delete(index);
  if (!result.data) return;
  replayFrames[index] = { data: result.data, ms: Math.min(1500, Math.max(120, Number(payload?.ms) || 400)) };
  replayLastAt = Date.now();
  const loaded = replayFrames.filter(Boolean).length;
  if (loaded === 1) void playReplay();
  // Its own line: the bar also holds the scrubber once playing starts.
  const load = full.querySelector<HTMLElement>(".live-replay-load");
  if (load) load.textContent = loaded < replayCount ? `Loading ${loaded} of ${replayCount}` : "";
}

async function playReplay(): Promise<void> {
  if (!full || !host) return;
  const image = full.querySelector<HTMLImageElement>(".live-img");
  const bar = full.querySelector<HTMLElement>(".live-replay-bar");
  if (!image || !bar) return;
  bar.textContent = "";
  const run = replayRun;
  const scrub = host.el("input", "live-scrub");
  scrub.type = "range";
  scrub.min = "0";
  scrub.value = "0";
  const done = host.el("button", "btn small", "Back to live");
  done.addEventListener("click", () => stopReplay());
  bar.append(scrub, host.el("span", "live-replay-load"), done);
  let index = 0;
  let held = false;
  scrub.addEventListener("input", () => {
    held = true;
    index = Number(scrub.value);
    const picture = replayFrames[index];
    if (picture) image.src = picture.data;
  });
  scrub.addEventListener("change", () => (held = false));
  // Twice as fast as it happened: the replay is a look back, not a rerun.
  while (full?.classList.contains("replaying") && run === replayRun) {
    scrub.max = String(Math.max(0, Math.max(replayCount, replayFrames.length) - 1));
    const picture = replayFrames[index];
    if (picture && !held) {
      image.src = picture.data;
      scrub.value = String(index);
    }
    await new Promise((resume) => window.setTimeout(resume, (picture?.ms ?? 300) / 2));
    if (held) continue;
    if (index < replayFrames.length - 1 && replayFrames[index + 1]) index += 1;
    else if (
      (replayFrames.filter(Boolean).length >= replayCount && replayCount > 0) ||
      Date.now() - replayLastAt > 3_000
    )
      index = 0;
  }
}

function stopReplay(): void {
  if (!full) return;
  full.classList.remove("replaying");
  const bar = full.querySelector<HTMLElement>(".live-replay-bar");
  if (bar) {
    bar.hidden = true;
    bar.textContent = "";
  }
  const image = full.querySelector<HTMLImageElement>(".live-img");
  if (image && lastPicture) image.src = lastPicture;
}
