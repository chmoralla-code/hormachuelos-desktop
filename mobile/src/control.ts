// Phone control: the eye view's own hands on the whole computer. A Control
// button (only for a computer that allows it, on a screen or window
// picture) starts a session: this phone makes a fresh key pair, asks the
// computer through the trusted command line (`control-start`), and once the
// computer answers "ready" on the screen channel both hold one AES-GCM key.
// From then on every tap, drag, scroll and key travels sealed on that
// channel ("control-in"), numbered from 1 so nothing replays. A ping every
// 3 s keeps it alive; Stop, closing the view or leaving the page ends it.
//
// Gestures, mapping and keys live in control-core.ts, where they are checked.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { commandState, sendCommand, type Pairing } from "./cloud";
import {
  GestureReader,
  MODIFIERS,
  TouchpadReader,
  chordFor,
  controlSourceFor,
  fromFraction,
  keyNameForBrowserKey,
  keyNameForChar,
  makeKeys,
  newSid,
  pictureBox,
  sealEvent,
  sessionKey,
  shortcutChord,
  textPieces,
  toFraction,
  type Modifier,
  type Pt,
  type ShortcutName
} from "./control-core";
import { openEvent } from "./control-core";
import { clipboardIcon, closeExtras, extrasMessage, openExtras } from "./control-extras";
import { openEvent as openSealed } from "./control-core"; // round 2: sealed pictures

/** What the control layer needs from the eye view. */
export interface ControlHost {
  pairing(): Pairing | null;
  /** The eye view's screen channel, once joined. */
  channel(): RealtimeChannel | null;
  /** The source picked in the eye view ("" = main screen). */
  choice(): string;
  sources(): { id: string; label: string; kind: string }[];
  /** The paired computer's catalog features. */
  features(): string[];
  el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K];
  icon(name: string, size?: number): SVGSVGElement;
}

interface Session {
  sid: string;
  source: string;
  pair: CryptoKeyPair;
  key: CryptoKey | null;
  state: "starting" | "live" | "paused";
  seq: number;
  os: string;
  commandId: string;
  /** The computer's half of the key, from the first "ready": a second, different one is an impostor. */
  readyPub?: string;
  /** When the session went live; typed text waits a moment after it (below). */
  liveAt?: number;
}

const START_TIMEOUT_MS = 10_000;
/**
 * The account's broadcast line is open to every device signed in to it, so a
 * rogue one could answer "ready" before the computer does. The computer's own
 * answer always follows within a second or two and gives it away; typed text
 * and pastes wait this long after going live, so they never reach an impostor.
 */
const PRIVATE_GRACE_MS = 2_500;
const PING_MS = 3_000;
const TEXT_BATCH_MS = 140;

const ENDED: Record<string, string> = {
  stopped: "",
  lost: "Control ended: the connection to your computer dropped.",
  idle: "Control ended after 10 minutes without a tap or key.",
  escape: "Someone pressed Esc at the computer, so control ended.",
  removed: "Control ended: this phone was removed from the computer.",
  "switched-off": "Control ended: phone control was turned off at the computer.",
  hands: "Control ended: computer use full potential was turned off at the computer."
};

let host: ControlHost | null = null;
let view: HTMLElement | null = null;
let holder: HTMLElement | null = null;
let image: HTMLImageElement | null = null;
let button: HTMLButtonElement | null = null;
let bar: HTMLElement | null = null;
let keys: HTMLElement | null = null;
let typer: HTMLInputElement | null = null;
let dot: HTMLElement | null = null;
let ring: HTMLElement | null = null;
let note: HTMLElement | null = null;

let session: Session | null = null;
/** A start given up on: if its "ready" still comes, it gets a stop at once. */
let abandoned: { sid: string; pair: CryptoKeyPair } | null = null;
let reader = new GestureReader();
let frame = { width: 0, height: 0 };
let pointer: { fx: number; fy: number } | null = null;
let ringAt: { fx: number; fy: number; until: number } | null = null;
let placeUntil = 0;
let placing = 0;
let dragOff = false;
let held = new Set<Modifier>();
let fnRow = false;
let textBuffer = "";
let composing = false;
let sendChain: Promise<void> = Promise.resolve();

let tickTimer: number | undefined;
let pingTimer: number | undefined;
let startTimer: number | undefined;
let textTimer: number | undefined;
let noteTimer: number | undefined;

const live = (): boolean => session?.state === "live" || session?.state === "paused";
const mac = (): boolean => session?.os === "mac";

// ── wiring (called from the eye view) ─────────────────────────────────────

/** Adds the Control button, the in-control bar, the key bar and the gesture reader to a fresh eye view. */
export function attachControl(
  next: ControlHost,
  parts: { view: HTMLElement; controls: HTMLElement; holder: HTMLElement; image: HTMLImageElement }
): void {
  host = next;
  view = parts.view;
  holder = parts.holder;
  image = parts.image;
  frame = { width: 0, height: 0 };
  pointer = null;
  ringAt = null;
  const { el } = next;

  button = el("button", "screen-chip control-start hidden") as HTMLButtonElement;
  button.title = "Control your computer from this phone";
  button.addEventListener("click", () => void start());
  parts.controls.appendChild(button);

  bar = el("div", "control-bar hidden");
  const label = el("div", "control-label");
  label.append(el("span", "control-live"), el("span", "control-title", "You're in control"), el("span", "control-sub"));
  const keyboard = el("button", "control-btn control-keyboard");
  keyboard.appendChild(keyboardIcon());
  keyboard.title = "Keyboard";
  keyboard.setAttribute("aria-label", "Keyboard");
  keyboard.addEventListener("click", () => toggleKeyboard());
  const stopButton = el("button", "control-btn control-stop");
  stopButton.append(next.icon("stop", 14), el("span", "", "Stop"));
  stopButton.addEventListener("click", () => stop());
  // Two rows, so a narrow phone fits it all: who is in control and Stop, then the tools.
  const top = el("div", "control-top");
  top.append(label, stopButton, stopMenu(next)); // round 2: Stop and lock the computer
  const tools = el("div", "control-tools");
  tools.append(modeSwitch(), keyboard, extrasButton(next));
  bar.append(top, tools);
  parts.view.querySelector(".screen-bar")?.after(bar);

  dot = el("div", "control-dot hidden");
  ring = el("div", "control-ring hidden");
  note = el("div", "control-note hidden");
  parts.holder.append(dot, ring, note);

  buildKeys();
  watchTouches(parts.holder);
  paint();
}

/** The eye view is closing: a live session is stopped first, while the channel is still there. */
export function controlClose(): void {
  if (session) stop();
  closeExtras();
  abandoned = null;
  window.cancelAnimationFrame(placing);
  placing = 0;
  window.visualViewport?.removeEventListener("resize", placeKeys);
  window.visualViewport?.removeEventListener("scroll", placeKeys);
  keys?.remove();
  host = view = holder = image = button = bar = keys = typer = dot = ring = note = null;
}

/** Each finished frame: its size (for mapping) and the computer's pointer, if it sent one. */
export function controlFrame(payload: any): void {
  const width = Number(payload?.width);
  const height = Number(payload?.height);
  if (width > 0 && height > 0) frame = { width, height };
  const fx = Number(payload?.pointer?.fx);
  const fy = Number(payload?.pointer?.fy);
  pointer = Number.isFinite(fx) && Number.isFinite(fy) && fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1 ? { fx, fy } : null;
  if (pointer) pad.follow(pointer.fx, pointer.fy, Date.now());
  schedulePlace();
}

/** Repaints the Control button; a session on a source no longer shown ends. */
export function controlRefresh(): void {
  if (!host) return;
  if (session && controlSourceFor(host.choice(), host.sources()) !== session.source) {
    stop();
    showNote("Control ended: you switched to another screen.");
  }
  paint();
}

/** The computer's word on the screen channel ("control" event). */
export function controlMessage(payload: any): void {
  const type = typeof payload?.type === "string" ? payload.type : "";
  const sid = typeof payload?.sid === "string" ? payload.sid : "";
  if (type === "ready" && abandoned && sid === abandoned.sid) {
    void stopLate(abandoned, payload);
    abandoned = null;
    return;
  }
  // round 2: the "ended" for a session this phone already let go of (Stop and lock waits for the lock).
  if (type === "ended" && sid && sid === lastSid && session?.sid !== sid) {
    endedAfterStop(sid, payload?.locked === true);
    return;
  }
  // Another phone's session on the same computer is none of ours.
  if (!session || sid !== session.sid) return;
  const reason = typeof payload?.reason === "string" ? payload.reason : "";
  if (type === "ready") {
    const pub = typeof payload?.pub === "string" ? payload.pub : "";
    if (session.readyPub && pub !== session.readyPub) {
      endLocal();
      showNote("Something else answered for your computer, so control was stopped to keep it private. Try again.");
      return;
    }
    if (session.state === "starting" && !session.readyPub && pub) {
      session.readyPub = pub;
      void onReady(session, payload);
    }
  }
  else if (type === "sealed") void openSealedMessage(session, payload);
  else if (type === "refused") {
    endLocal();
    showNote(reason || "Your computer said no to phone control.");
  } else if (type === "ended") {
    // "ended" is not sealed, so another device could fake one: tell the
    // computer to stop as well, so a faked end never becomes a lost line
    // that locks the computer.
    send({ kind: "stop" }, true);
    endLocal();
    const said = endedWords(reason, payload?.locked === true);
    if (said) showNote(said);
  } else if (type === "paused" && session.state === "live") {
    session.state = "paused";
    paint();
  } else if (type === "resumed" && session.state === "paused") {
    session.state = "live";
    paint();
  }
}

// ── session ───────────────────────────────────────────────────────────────

function eligible(): boolean {
  if (!host || typeof crypto === "undefined" || !crypto.subtle) return false;
  return host.features().includes("phone-control") && controlSourceFor(host.choice(), host.sources()) !== null;
}

async function start(): Promise<void> {
  if (!host || session) return;
  const pairing = host.pairing();
  const channel = host.channel();
  const source = controlSourceFor(host.choice(), host.sources());
  if (!pairing || !channel || !source) return;
  const sid = newSid();
  let made: Awaited<ReturnType<typeof makeKeys>>;
  try {
    made = await makeKeys();
  } catch {
    showNote("This phone could not make a private line for control. Try again.");
    return;
  }
  if (!host || session) return;
  session = { sid, source, pair: made.pair, key: null, state: "starting", seq: 0, os: "windows", commandId: "" };
  reader = new GestureReader();
  resetPad();
  paint();
  startTimer = window.setTimeout(() => void startTimedOut(sid), START_TIMEOUT_MS);
  try {
    const id = await sendCommand(pairing, "screen", null, { action: "control-start", sid, pub: made.pub, source });
    if (session?.sid === sid) session.commandId = id;
  } catch (error) {
    if (session?.sid !== sid) return;
    endLocal();
    showNote(String(error instanceof Error ? error.message : error) || "The request did not reach your computer.");
  }
}

async function startTimedOut(sid: string): Promise<void> {
  const waiting = session;
  if (!waiting || waiting.sid !== sid || waiting.state !== "starting") return;
  const outcome = waiting.commandId ? await commandState(waiting.commandId).catch(() => null) : null;
  if (session !== waiting || waiting.state !== "starting") return;
  abandoned = { sid, pair: waiting.pair };
  endLocal();
  showNote(
    outcome?.status === "failed" && outcome.error
      ? outcome.error
      : "Your computer did not answer in time. Check that HORMACHUELOS is open there, then try again."
  );
}

async function onReady(waiting: Session, payload: any): Promise<void> {
  if (typeof payload?.pub !== "string") return;
  try {
    waiting.key = await sessionKey(waiting.pair.privateKey, payload.pub, waiting.sid);
  } catch {
    if (session === waiting) {
      endLocal();
      showNote("The private line to your computer could not be set up. Try again.");
    }
    return;
  }
  if (session !== waiting || waiting.state !== "starting") return;
  window.clearTimeout(startTimer);
  waiting.state = "live";
  waiting.liveAt = Date.now();
  waiting.os = ["windows", "mac", "linux"].includes(payload?.os) ? payload.os : "windows";
  tickTimer = window.setInterval(() => {
    reader.tick(Date.now());
    pad.tick(Date.now());
    drain();
  }, 40);
  pingTimer = window.setInterval(() => send({ kind: "ping" }), PING_MS);
  paint();
  paintKeys();
}

/** A "ready" that came after this phone gave up: end that session right away. */
async function stopLate(late: { sid: string; pair: CryptoKeyPair }, payload: any): Promise<void> {
  const channel = host?.channel();
  if (typeof payload?.pub !== "string" || !channel) return;
  try {
    const key = await sessionKey(late.pair.privateKey, payload.pub, late.sid);
    const sealed = await sealEvent(key, late.sid, { seq: 1, kind: "stop" });
    await channel.send({ type: "broadcast", event: "control-in", payload: sealed });
  } catch {}
}

/** Stop pressed (or the view closing): tell the computer, then let go here. */
function stop(lock = false): void {
  if (!session) return;
  lockAskedSid = lock && session.key ? session.sid : ""; // round 2
  if (session.key) {
    flushText();
    send({ kind: "stop", ...(lock ? { lock: true } : {}) }, true);
  } else abandoned = { sid: session.sid, pair: session.pair };
  endLocal();
}

function endLocal(): void {
  window.clearTimeout(startTimer);
  window.clearInterval(tickTimer);
  window.clearInterval(pingTimer);
  window.clearTimeout(textTimer);
  tickTimer = pingTimer = startTimer = textTimer = undefined;
  // round 2: its late "ended" and sealed pictures are still this phone's own.
  if (session) lastSid = session.sid;
  bar?.querySelector(".control-stop-menu")?.classList.add("hidden");
  session = null;
  reader = new GestureReader();
  resetPad();
  held = new Set();
  textBuffer = "";
  dragOff = false;
  typer?.blur();
  keys?.classList.add("hidden");
  closeExtras();
  paint();
}

/**
 * Seals and sends one event, in order: the chain keeps the numbering and the
 * sending in the order the events happened. A paused session drops input
 * (the person at the computer has it), but pings and the stop still go.
 */
function send(event: Record<string, unknown>, always = false): void {
  const current = session;
  const channel = host?.channel();
  if (!current?.key || !channel) return;
  // A finger lifting still goes, or a drag begun before the pause would leave the button held down.
  if (current.state === "paused" && !always && event.kind !== "ping" && event.kind !== "up") return;
  const key = current.key;
  const privateKind = event.kind === "text" || event.kind === "clip-set";
  sendChain = sendChain
    .then(async () => {
      const wait = privateKind ? (current.liveAt ?? 0) + PRIVATE_GRACE_MS - Date.now() : 0;
      if (wait > 0) await new Promise((done) => window.setTimeout(done, wait));
      // An impostor found meanwhile ended the session: nothing more goes out.
      if (privateKind && session !== current) return;
      current.seq += 1;
      const sealed = await sealEvent(key, current.sid, { seq: current.seq, ...event });
      await channel.send({ type: "broadcast", event: "control-in", payload: sealed });
    })
    .catch(() => {});
}

// ── view ──────────────────────────────────────────────────────────────────

function paint(): void {
  if (!host || !button || !bar || !view) return;
  const starting = session?.state === "starting";
  button.classList.toggle("hidden", !session && !eligible());
  button.disabled = starting;
  const label = starting ? "Connecting..." : "Control";
  // Painted on every frame: only rebuilt when the words change.
  if (button.dataset.label !== label) {
    button.dataset.label = label;
    button.textContent = "";
    button.append(host.icon("hand", 15), host.el("span", "", label));
  }
  view.classList.toggle("controlling", live());
  bar.classList.toggle("hidden", !live());
  bar.classList.toggle("paused", session?.state === "paused");
  const sub = bar.querySelector<HTMLElement>(".control-sub");
  if (sub) {
    sub.textContent =
      session?.state === "paused" ? "Paused: someone is using the mouse at the computer" : "AI paused";
  }
}

function showNote(text: string): void {
  if (!note) return;
  note.textContent = text;
  note.classList.remove("hidden");
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => note?.classList.add("hidden"), 5_000);
}

function pictureRect(): DOMRect | null {
  if (!image || image.hidden) return null;
  const rect = image.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

function frameSize(): { width: number; height: number } {
  if (frame.width > 0) return frame;
  return { width: image?.naturalWidth ?? 0, height: image?.naturalHeight ?? 0 };
}

/** The dot and ring follow the picture while it zooms, pans or animates back. */
function schedulePlace(): void {
  placeUntil = Math.max(placeUntil, Date.now() + 350);
  if (!placing) placing = window.requestAnimationFrame(place);
}

function place(): void {
  placing = 0;
  if (!holder || !dot || !ring) return;
  const rect = pictureRect();
  const size = frameSize();
  const box = holder.getBoundingClientRect();
  const put = (node: HTMLElement, at: { fx: number; fy: number } | null): void => {
    node.classList.toggle("hidden", !at || !rect);
    if (!at || !rect) return;
    const spot = fromFraction(at.fx, at.fy, rect, size.width, size.height);
    node.style.transform = `translate(${spot.x - box.left}px, ${spot.y - box.top}px)`;
  };
  put(dot, padOn() && live() ? { fx: pad.fx, fy: pad.fy } : pointer);
  const ringLive = !!ringAt && Date.now() < ringAt.until;
  put(ring, ringLive ? ringAt : null);
  if (!ringLive) ringAt = null;
  if (Date.now() < placeUntil || ringLive) placing = window.requestAnimationFrame(place);
}

function flashRing(fx: number, fy: number, small = false): void {
  ringAt = { fx, fy, until: Date.now() + 550 };
  if (ring) {
    ring.classList.toggle("small", small);
    // Restart the ring's animation for a click on the same spot.
    ring.classList.remove("go");
    void ring.offsetWidth;
    ring.classList.add("go");
  }
  schedulePlace();
}

// ── gestures ──────────────────────────────────────────────────────────────

/**
 * Runs before the picture's own zoom and pan (capture phase on the stage):
 * while in control, what the reader keeps (taps, holds, drags, scrolls) never
 * reaches the zoom, so a double tap clicks instead of zooming; pinches and
 * quick one-finger pans of a zoomed picture still go through.
 */
function watchTouches(stage: HTMLElement): void {
  const points = (list: TouchList): Pt[] => Array.from(list, (touch) => ({ x: touch.clientX, y: touch.clientY }));
  const handle = (event: TouchEvent, pass: boolean): void => {
    drain();
    if (pass) return;
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  };
  stage.addEventListener(
    "touchstart",
    (event) => {
      schedulePlace();
      if (!live()) return;
      handle(event, activeReader().begin(points(event.touches), Date.now()));
    },
    { capture: true, passive: false }
  );
  stage.addEventListener(
    "touchmove",
    (event) => {
      schedulePlace();
      if (!live()) return;
      handle(event, activeReader().move(points(event.touches), Date.now()));
    },
    { capture: true, passive: false }
  );
  for (const name of ["touchend", "touchcancel"] as const) {
    stage.addEventListener(
      name,
      (event) => {
        schedulePlace();
        if (!live()) return;
        handle(event, activeReader().end(points(event.touches), Date.now(), name === "touchcancel"));
      },
      { capture: true, passive: false }
    );
  }
}

/** What the reader saw, as events for the computer. */
function drain(): void {
  drainPad();
  const rect = pictureRect();
  const size = frameSize();
  for (const gesture of reader.take()) {
    if (!rect) continue;
    const spot = toFraction(gesture.at, rect, size.width, size.height);
    const at = { fx: round(spot.fx), fy: round(spot.fy) };
    switch (gesture.type) {
      case "click":
        if (!spot.inside) break;
        send({ kind: "click", ...at, button: "left", count: gesture.count });
        flashRing(at.fx, at.fy);
        break;
      case "right":
        if (!spot.inside) break;
        send({ kind: "click", ...at, button: "right", count: 1 });
        flashRing(at.fx, at.fy);
        break;
      case "held":
        if (!spot.inside) break;
        buzz();
        flashRing(at.fx, at.fy, true);
        break;
      case "down":
        // A drag that starts off the picture is no drag at all.
        dragOff = !spot.inside;
        if (!dragOff) send({ kind: "down", ...at, button: "left" });
        break;
      case "move":
        if (!dragOff) send({ kind: "move", ...at });
        break;
      case "up":
        if (!dragOff) send({ kind: "up", ...at, button: "left" });
        dragOff = false;
        break;
      case "scroll":
        if (spot.inside) send({ kind: "scroll", ...at, dy: gesture.dy, dx: gesture.dx });
        break;
    }
  }
}

const round = (value: number): number => Math.round(value * 100_000) / 100_000;

// ── touchpad mode ─────────────────────────────────────────────────────────
// A Touch / Touchpad switch in the in-control bar, remembered on the phone.
// Touchpad mode sends what TouchpadReader reads (control-core.ts) instead of
// what GestureReader reads; Touch mode is untouched.

const MODE_KEY = "horma-control-mode";
const BUZZ_KEY = "horma-control-buzz";

/** Whether a held tap or a drag gives a short buzz (Settings; on unless turned off). */
export function controlBuzzOn(): boolean {
  try {
    return localStorage.getItem(BUZZ_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setControlBuzz(on: boolean): void {
  try {
    localStorage.setItem(BUZZ_KEY, on ? "on" : "off");
  } catch {}
}

function buzz(): void {
  if (controlBuzzOn()) navigator.vibrate?.(12);
}
type TapMode = "touch" | "touchpad";

let tapMode: TapMode = savedMode();
let pad = new TouchpadReader();
let modeBox: HTMLElement | null = null;

function savedMode(): TapMode {
  try {
    return localStorage.getItem(MODE_KEY) === "touchpad" ? "touchpad" : "touch";
  } catch {
    return "touch";
  }
}

const padOn = (): boolean => tapMode === "touchpad";

/** The reader the fingers go to; the touchpad learns the picture's size on screen each time (zoom changes it). */
function activeReader(): GestureReader | TouchpadReader {
  if (!padOn()) return reader;
  const rect = pictureRect();
  if (rect) {
    const size = frameSize();
    const pic = pictureBox(rect, size.width, size.height);
    pad.area(pic.width, pic.height);
  }
  return pad;
}

/** A fresh touchpad, its pointer starting on the computer's pointer (or the picture's center). */
function resetPad(): void {
  pad = new TouchpadReader();
  if (pointer) pad.follow(pointer.fx, pointer.fy, Date.now());
}

function setMode(next: TapMode): void {
  if (next === tapMode) return;
  // Whatever the old mode was in the middle of finishes first: a waiting tap clicks, a drag lets go.
  const old = activeReader();
  old.end([], Date.now(), true);
  old.tick(Number.POSITIVE_INFINITY);
  drain();
  tapMode = next;
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch {}
  reader = new GestureReader();
  resetPad();
  paintMode();
  schedulePlace();
}

/** How taps work, as Settings shows it. */
export function controlTapMode(): TapMode {
  return tapMode;
}

/** Settings picks how taps work; in the middle of control it switches at once, like the bar's own switch. */
export function setControlTapMode(next: TapMode): void {
  if (modeBox?.isConnected) {
    setMode(next);
    return;
  }
  tapMode = next;
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch {}
  reader = new GestureReader();
  resetPad();
}

function modeSwitch(): HTMLElement {
  const box = host!.el("div", "control-mode");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "How taps work");
  const modes: [TapMode, string, string][] = [
    ["touch", "Touch", "Tap where you want to click"],
    ["touchpad", "Touchpad", "Slide to move the pointer, tap to click"]
  ];
  for (const [name, label, title] of modes) {
    const node = host!.el("button", "control-mode-btn", label) as HTMLButtonElement;
    node.type = "button";
    node.title = title;
    node.dataset.mode = name;
    node.addEventListener("click", () => setMode(name));
    box.appendChild(node);
  }
  modeBox = box;
  paintMode();
  return box;
}

function paintMode(): void {
  for (const node of modeBox?.querySelectorAll<HTMLElement>(".control-mode-btn") ?? []) {
    const on = node.dataset.mode === tapMode;
    node.classList.toggle("on", on);
    node.setAttribute("aria-pressed", String(on));
  }
}

/** What the touchpad read, as events for the computer: always at its own pointer. */
function drainPad(): void {
  for (const gesture of pad.take()) {
    const at = { fx: round(gesture.fx), fy: round(gesture.fy) };
    switch (gesture.type) {
      case "click":
        send({ kind: "click", ...at, button: "left", count: gesture.count });
        flashRing(at.fx, at.fy);
        break;
      case "right":
        send({ kind: "click", ...at, button: "right", count: 1 });
        flashRing(at.fx, at.fy);
        break;
      case "down":
        buzz();
        send({ kind: "down", ...at, button: "left" });
        flashRing(at.fx, at.fy, true);
        break;
      case "move":
        send({ kind: "move", ...at });
        break;
      case "up":
        send({ kind: "up", ...at, button: "left" });
        break;
      case "scroll":
        send({ kind: "scroll", ...at, dy: gesture.dy, dx: gesture.dx });
        break;
    }
  }
}

// ── end touchpad mode ─────────────────────────────────────────────────────

// ── keyboard ──────────────────────────────────────────────────────────────

const KEY_ROW: [string, string][] = [
  ["esc", "Esc"],
  ["tab", "Tab"],
  ["ctrl", "Ctrl"],
  ["alt", "Alt"],
  ["shift", "Shift"],
  ["win", "Win"],
  ["left", "←"],
  ["up", "↑"],
  ["down", "↓"],
  ["right", "→"],
  ["enter", "Enter"],
  ["backspace", "⌫"],
  ["delete", "Del"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PgUp"],
  ["pagedown", "PgDn"]
];

const SHORTCUTS: [ShortcutName, string][] = [
  ["copy", "Copy"],
  ["paste", "Paste"],
  ["undo", "Undo"],
  ["selectAll", "Select all"],
  ["save", "Save"],
  ["switchApp", "Switch app"],
  ["showDesktop", "Show desktop"],
  ["taskManager", "Task Manager"]
];

function modLabel(name: Modifier): string {
  if (name === "win") return mac() ? "Cmd" : "Win";
  if (name === "alt") return mac() ? "Option" : "Alt";
  return name === "ctrl" ? "Ctrl" : "Shift";
}

/** A key-bar button that never takes the focus, so the phone keyboard stays open. */
function keyButton(className: string, text: string, onTap: () => void): HTMLButtonElement {
  const node = host!.el("button", className, text) as HTMLButtonElement;
  node.type = "button";
  node.addEventListener("pointerdown", (event) => event.preventDefault());
  node.addEventListener("mousedown", (event) => event.preventDefault());
  node.addEventListener("click", onTap);
  return node;
}

function buildKeys(): void {
  if (!host || !view) return;
  const { el } = host;
  keys = el("div", "control-keys hidden");

  typer = document.createElement("input");
  typer.className = "control-typer";
  typer.type = "text";
  typer.autocomplete = "off";
  typer.spellcheck = false;
  typer.setAttribute("autocapitalize", "off");
  typer.setAttribute("autocorrect", "off");
  typer.setAttribute("enterkeyhint", "enter");
  typer.setAttribute("aria-label", "Type on your computer");
  watchTyping(typer);

  const row = el("div", "control-key-row");
  for (const [name, label] of KEY_ROW) {
    const mod = (MODIFIERS as string[]).includes(name) ? (name as Modifier) : null;
    const node = keyButton(`control-key${mod ? " mod" : ""}`, label, () => {
      if (mod) {
        if (held.has(mod)) held.delete(mod);
        else held.add(mod);
        paintKeys();
      } else pressKey(name);
    });
    node.dataset.key = name;
    row.appendChild(node);
  }
  row.appendChild(
    keyButton("control-key more", "F1-F12", () => {
      fnRow = !fnRow;
      paintKeys();
    })
  );
  row.appendChild(
    keyButton("control-key more control-shortcut-toggle", "Shortcuts", () => {
      keys?.querySelector(".control-shortcuts")?.classList.toggle("hidden");
    })
  );

  const fn = el("div", "control-key-row control-fn hidden");
  for (let index = 1; index <= 12; index += 1) fn.appendChild(keyButton("control-key", `F${index}`, () => pressKey(`f${index}`)));

  const menu = el("div", "control-shortcuts hidden");
  for (const [name, label] of SHORTCUTS) {
    const node = keyButton("control-shortcut", label, () => {
      menu.classList.add("hidden");
      flushText();
      held = new Set();
      paintKeys();
      send({ kind: "key", keys: shortcutChord(name, session?.os ?? "windows") });
    });
    node.dataset.shortcut = name;
    menu.appendChild(node);
  }

  keys.append(menu, fn, row, typer);
  view.appendChild(keys);
  window.visualViewport?.addEventListener("resize", placeKeys);
  window.visualViewport?.addEventListener("scroll", placeKeys);
  paintKeys();
}

function paintKeys(): void {
  if (!keys) return;
  for (const node of keys.querySelectorAll<HTMLElement>(".control-key.mod")) {
    const name = node.dataset.key as Modifier;
    node.textContent = modLabel(name);
    node.classList.toggle("on", held.has(name));
    node.setAttribute("aria-pressed", String(held.has(name)));
  }
  keys.querySelector(".control-fn")?.classList.toggle("hidden", !fnRow);
  const menu = keys.querySelectorAll<HTMLElement>(".control-shortcut");
  for (const node of menu) {
    const chord = shortcutChord(node.dataset.shortcut as ShortcutName, session?.os ?? "windows");
    // A Mac has no Task Manager; the same button opens Force Quit there.
    if (node.dataset.shortcut === "taskManager") node.textContent = mac() ? "Force Quit" : "Task Manager";
    node.title = chord.map((name) => ((MODIFIERS as string[]).includes(name) ? modLabel(name as Modifier) : name.toUpperCase())).join("+");
  }
}

/** The key bar sits right above the phone keyboard (or at the bottom when it is closed). */
function placeKeys(): void {
  if (!keys) return;
  const viewport = window.visualViewport;
  // Anchored by its bottom, so opening the F-keys or shortcuts grows it upwards.
  const covered = viewport ? document.documentElement.clientHeight - (viewport.offsetTop + viewport.height) : 0;
  keys.style.bottom = `${Math.max(0, Math.round(covered))}px`;
}

function toggleKeyboard(): void {
  if (!keys || !typer || !live()) return;
  const shown = !keys.classList.contains("hidden");
  if (shown && document.activeElement === typer) {
    typer.blur();
    keys.classList.add("hidden");
    return;
  }
  keys.classList.remove("hidden");
  // Focus inside the tap itself, or the phone will not raise its keyboard.
  typer.focus();
  placeKeys();
  window.setTimeout(placeKeys, 350);
}

/**
 * The hidden input stays empty: each insert is read from beforeinput and
 * cancelled. Android keyboards compose whole words, which cannot be
 * cancelled, so a word goes when its composition ends and the field is
 * emptied after it.
 */
function watchTyping(input: HTMLInputElement): void {
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", (event) => {
    composing = false;
    typed(event.data ?? "");
    input.value = "";
  });
  input.addEventListener("beforeinput", (event) => {
    if (composing || event.isComposing || event.inputType.startsWith("insertComposition")) return;
    if (event.cancelable) event.preventDefault();
    switch (event.inputType) {
      case "insertText":
        typed(event.data ?? "");
        break;
      case "insertLineBreak":
      case "insertParagraph":
        pressKey("enter");
        break;
      case "deleteContentBackward":
        pressKey("backspace");
        break;
      case "deleteContentForward":
        pressKey("delete");
        break;
    }
  });
  // A keyboard that slipped text past beforeinput: send it and empty the field.
  input.addEventListener("input", () => {
    if (composing || !input.value) return;
    typed(input.value);
    input.value = "";
  });
  // Hardware keys, and the Backspace/Enter an empty field gets from some keyboards.
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const name = keyNameForBrowserKey(event.key);
    const extra: Modifier[] = [];
    if (event.ctrlKey) extra.push("ctrl");
    if (event.altKey) extra.push("alt");
    if (event.metaKey) extra.push("win");
    if (name) {
      event.preventDefault();
      if (event.shiftKey) extra.push("shift");
      pressKey(name, extra);
      return;
    }
    const char = event.key.length === 1 ? keyNameForChar(event.key) : null;
    if (char && extra.length > 0) {
      event.preventDefault();
      if (event.shiftKey) extra.push("shift");
      pressKey(char, extra);
    }
  });
  input.addEventListener("blur", () => {
    composing = false;
    input.value = "";
    flushText();
  });
}

/** Typed text: batched into "text" events, except a character under a held modifier, which is a chord. */
function typed(text: string): void {
  if (!text || !live()) return;
  for (const char of Array.from(text)) {
    const name = held.size > 0 ? keyNameForChar(char) : null;
    if (name) {
      pressKey(name);
      continue;
    }
    if (held.size > 0) {
      held = new Set();
      paintKeys();
    }
    textBuffer += char;
  }
  window.clearTimeout(textTimer);
  if (Array.from(textBuffer).length >= 500) flushText();
  else if (textBuffer) textTimer = window.setTimeout(flushText, TEXT_BATCH_MS);
}

function flushText(): void {
  window.clearTimeout(textTimer);
  textTimer = undefined;
  const text = textBuffer;
  textBuffer = "";
  for (const piece of textPieces(text)) send({ kind: "text", text: piece });
}

/** One key with the held modifiers (and any from a hardware keyboard); the held ones let go after it. */
function pressKey(name: string, extra: Modifier[] = []): void {
  if (!live()) return;
  flushText();
  send({ kind: "key", keys: chordFor(name, [...held, ...extra]) });
  if (held.size > 0) {
    held = new Set();
    paintKeys();
  }
}

// ── extras: clipboard and files (control-extras.ts) ───────────────────────

function extrasButton(next: ControlHost): HTMLButtonElement {
  const node = next.el("button", "control-btn control-extras-open") as HTMLButtonElement;
  node.appendChild(clipboardIcon());
  node.title = "Clipboard and files";
  node.setAttribute("aria-label", "Clipboard and files");
  node.addEventListener("click", () => openExtras(next));
  return node;
}

/** A session is live (paused counts). */
export function controlLive(): boolean {
  return live();
}

/** The computer's system, for shortcut chords. */
export function controlOs(): string {
  return session?.os ?? "windows";
}

/**
 * Seals and sends one event for the extras sheet; false when it was not sent.
 * `always` lets clipboard and file requests through a pause: they are not hands.
 */
export function controlSend(event: Record<string, unknown>, always = false): boolean {
  if (!live() || (session?.state === "paused" && !always)) return false;
  send(event, always);
  return true;
}

/** A sealed message from the computer ("clip", "file-saved"), opened with the session key. */
async function openSealedMessage(current: Session, payload: any): Promise<void> {
  if (!current.key) return;
  let message: unknown;
  try {
    message = await openEvent(current.key, payload);
  } catch {
    return;
  }
  if (session === current) extrasMessage(message);
}

// ── end of extras ─────────────────────────────────────────────────────────

function keyboardIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10");
  svg.appendChild(path);
  return svg;
}

// ── round 2: stop and lock, sealed pictures ───────────────────────────────

/** The last session this phone let go of: its late "ended" and pictures are still ours. */
let lastSid = "";
/** The session this phone stopped with "Stop and lock", until the computer says how that went. */
let lockAskedSid = "";

/** The caret beside Stop: a one-item menu that also locks the computer. */
function stopMenu(next: ControlHost): HTMLElement {
  const wrap = next.el("div", "control-stop-wrap");
  const more = next.el("button", "control-btn control-stop control-stop-more") as HTMLButtonElement;
  more.appendChild(next.icon("chevron", 14));
  more.title = "More ways to stop";
  more.setAttribute("aria-label", "More ways to stop");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  const menu = next.el("div", "control-stop-menu hidden");
  menu.setAttribute("role", "menu");
  const lock = next.el("button", "control-stop-lock", "Stop and lock the computer") as HTMLButtonElement;
  lock.setAttribute("role", "menuitem");
  more.addEventListener("click", () => {
    const shown = !menu.classList.toggle("hidden");
    more.setAttribute("aria-expanded", String(shown));
  });
  lock.addEventListener("click", () => {
    menu.classList.add("hidden");
    more.setAttribute("aria-expanded", "false");
    if (!session?.key) return;
    stop(true);
    showNote("Stopping and locking the computer...");
  });
  menu.appendChild(lock);
  wrap.append(more, menu);
  return wrap;
}

/** The note for an end, with the lock said only when the computer confirmed it. */
function endedWords(reason: string, locked: boolean): string {
  const said = ENDED[reason] ?? (reason ? `Control ended: ${reason}` : "Control ended.");
  return locked ? `${said || "Control ended."} The computer is locked.` : said;
}

/** The computer's "ended" after this phone pressed Stop: only Stop and lock has anything to say. */
function endedAfterStop(sid: string, locked: boolean): void {
  const asked = lockAskedSid === sid;
  lockAskedSid = "";
  if (locked) showNote(endedWords("stopped", true));
  else if (asked) showNote("Control ended, but the computer could not be locked. Lock it at the computer.");
}

/**
 * One "frame" or "tiles" part as it came: plain ones pass, sealed ones open
 * with this phone's session key (see the desk's src/screen-share.ts). Null
 * means drop it quietly (still connecting, a session just ended, altered);
 * "elsewhere" means another phone is in control and this one cannot see.
 */
export async function controlOpenPart(payload: any): Promise<any | null | "elsewhere"> {
  if (typeof payload?.iv !== "string") return payload;
  const sid = typeof payload?.sid === "string" ? payload.sid : "";
  const mine = session?.sid === sid ? session : null;
  if (!mine) return sid && (sid === lastSid || sid === abandoned?.sid) ? null : "elsewhere";
  // Still connecting: the desk sends a whole picture again when asked.
  if (!mine.key || typeof payload?.data !== "string") return null;
  try {
    const data = await openSealed(mine.key, { iv: payload.iv, ct: payload.data });
    return typeof data === "string" ? { ...payload, data } : null;
  } catch {
    return null;
  }
}
// ── end round 2 ─────────────────────────────────────────────────────────────
