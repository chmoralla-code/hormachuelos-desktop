// Phone control, the parts with no screen: which source a session steers,
// touch points to fractions of the picture, what a finger meant (tap, double
// tap, long press, hold-drag, two-finger scroll or pinch), key chords and the
// session's lock key. Kept apart from the view so `node control-core.check.mjs`
// can check it.

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

// ── which source ──────────────────────────────────────────────────────────

/**
 * The source id a control session names. "Main screen" ("") is the main
 * monitor the computer lists ("Screen 1 (main)"); an app picture (the
 * preview window) has its own Take the wheel and gets none.
 */
export function controlSourceFor(
  choice: string,
  sources: { id: string; label: string; kind: string }[]
): string | null {
  if (choice.startsWith("monitor:") || choice.startsWith("window:")) return choice;
  if (choice !== "") return null;
  const monitors = sources.filter((source) => source.id.startsWith("monitor:"));
  const main = monitors.find((source) => /\(main\b/i.test(source.label)) ?? monitors[0];
  return main?.id ?? null;
}

// ── where a finger is ─────────────────────────────────────────────────────

/**
 * The picture inside an element's box. An <img> sized by max-width keeps its
 * own shape, so this is the box itself; a canvas or a letterboxed picture
 * is fitted inside it. The box comes from getBoundingClientRect, which
 * already carries the zoom and pan transform.
 */
export function pictureBox(box: Box, frameWidth: number, frameHeight: number): Box {
  if (!(frameWidth > 0 && frameHeight > 0 && box.width > 0 && box.height > 0)) return box;
  const scale = Math.min(box.width / frameWidth, box.height / frameHeight);
  const width = frameWidth * scale;
  const height = frameHeight * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height
  };
}

/** A screen point as fractions across the frame; `inside` is false off the picture. */
export function toFraction(
  point: Pt,
  box: Box,
  frameWidth: number,
  frameHeight: number
): { fx: number; fy: number; inside: boolean } {
  const pic = pictureBox(box, frameWidth, frameHeight);
  if (!(pic.width > 0 && pic.height > 0)) return { fx: 0, fy: 0, inside: false };
  const fx = (point.x - pic.left) / pic.width;
  const fy = (point.y - pic.top) / pic.height;
  return {
    fx: clamp01(fx),
    fy: clamp01(fy),
    inside: fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1
  };
}

/** Where fractions of the frame sit on screen, to draw the pointer dot and click ring. */
export function fromFraction(fx: number, fy: number, box: Box, frameWidth: number, frameHeight: number): Pt {
  const pic = pictureBox(box, frameWidth, frameHeight);
  return { x: pic.left + clamp01(fx) * pic.width, y: pic.top + clamp01(fy) * pic.height };
}

export function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

// ── what a finger meant ───────────────────────────────────────────────────

/** Held this long without moving: a right click on release, a drag if it moves. */
export const HOLD_MS = 500;
/** A second tap this soon after the first makes a double click. */
export const DOUBLE_MS = 280;
/** Finger travel that still counts as standing still (screen pixels). */
export const SLOP = 10;
/** How far apart two taps of a double tap may land. */
export const DOUBLE_SLOP = 40;
/** At most 20 drag moves a second. */
export const MOVE_MS = 50;
/** Two fingers travelling this far is one wheel notch. */
export const NOTCH_PX = 40;
/** Two fingers spreading or closing this much is a pinch, not a scroll. */
export const PINCH_PX = 24;
/** Two fingers moving together this far is a scroll. */
export const SCROLL_PX = 14;

export type Gesture =
  | { type: "click"; at: Pt; count: 1 | 2 }
  | { type: "right"; at: Pt }
  | { type: "held"; at: Pt }
  | { type: "down"; at: Pt }
  | { type: "move"; at: Pt }
  | { type: "up"; at: Pt }
  | { type: "scroll"; at: Pt; dx: number; dy: number };

type Mode = "idle" | "one" | "pan" | "held" | "drag" | "two" | "scroll" | "pinch" | "done";

const gap = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (points: Pt[]): Pt => ({ x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 });

/**
 * Reads fingers on the picture. Each call gets every touch still down after
 * the event and the time, and says whether the event should also reach the
 * picture's own pinch zoom and pan: a start always does (zoom keeps its
 * anchors), a pan of one finger that moved at once and a pinch do, and the
 * rest (taps, holds, drags, scrolls) are the computer's. `tick` runs often
 * while touches or a lone tap are waiting; `take` hands over what was read.
 */
export class GestureReader {
  private mode: Mode = "idle";
  private start: Pt = { x: 0, y: 0 };
  private startAt = 0;
  private last: Pt = { x: 0, y: 0 };
  /** A tap waiting to see whether a second one makes it a double click. */
  private tap: { at: Pt; t: number } | null = null;
  private moveAt = 0;
  private moveDirty = false;
  private mid0: Pt = { x: 0, y: 0 };
  private dist0 = 0;
  private axis: "x" | "y" = "y";
  private notches = 0;
  private out: Gesture[] = [];

  take(): Gesture[] {
    const out = this.out;
    this.out = [];
    return out;
  }

  /** Nothing waiting: no finger down and no lone tap. */
  idle(): boolean {
    return this.mode === "idle" && !this.tap;
  }

  begin(points: Pt[], t: number): boolean {
    if (points.length === 1 && this.mode === "idle") {
      this.mode = "one";
      this.start = points[0];
      this.last = points[0];
      this.startAt = t;
      return true;
    }
    // Both fingers can land in one touch event, straight from idle.
    if (points.length === 2 && (this.mode === "idle" || this.mode === "one" || this.mode === "pan")) {
      this.flushTap();
      this.mode = "two";
      this.mid0 = mid(points);
      this.dist0 = gap(points[0], points[1]);
      this.notches = 0;
      return true;
    }
    // A second finger on a hold or drag, or a third finger: that gesture ends.
    if (this.mode === "drag") this.out.push({ type: "up", at: this.last });
    if (this.mode !== "pinch") this.mode = "done";
    return true;
  }

  move(points: Pt[], t: number): boolean {
    const p = points[0];
    if (!p) return false;
    switch (this.mode) {
      case "one":
        if (gap(p, this.start) <= SLOP) return false;
        if (t - this.startAt < HOLD_MS) {
          this.flushTap();
          this.mode = "pan";
          return true;
        }
        this.mode = "held";
        return this.move(points, t);
      case "pan":
      case "pinch":
        return true;
      case "held":
        if (gap(p, this.start) <= SLOP) return false;
        this.mode = "drag";
        this.out.push({ type: "down", at: this.start });
        this.moveAt = 0;
        return this.move(points, t);
      case "drag":
        this.last = p;
        this.moveDirty = true;
        if (t - this.moveAt >= MOVE_MS) this.sendMove(t);
        return false;
      case "two":
      case "scroll": {
        if (points.length < 2) return false;
        const m = mid(points);
        const dx = m.x - this.mid0.x;
        const dy = m.y - this.mid0.y;
        if (this.mode === "two") {
          if (Math.abs(gap(points[0], points[1]) - this.dist0) > PINCH_PX) {
            this.mode = "pinch";
            return true;
          }
          if (Math.hypot(dx, dy) <= SCROLL_PX) return false;
          this.mode = "scroll";
          this.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        }
        // Fingers going up read further down, as on the phone itself.
        const total = Math.trunc(-(this.axis === "x" ? dx : dy) / NOTCH_PX);
        const step = clampNotch(total - this.notches);
        if (step !== 0) {
          this.notches += step;
          this.out.push({
            type: "scroll",
            at: this.mid0,
            dx: this.axis === "x" ? step : 0,
            dy: this.axis === "y" ? step : 0
          });
        }
        return false;
      }
      default:
        return false;
    }
  }

  /** `points` are the touches still down; `cancelled` when the system took them. */
  end(points: Pt[], t: number, cancelled = false): boolean {
    if (points.length > 0) {
      // A pinch that leaves one finger keeps panning; a scroll's leftover finger does nothing.
      if (this.mode === "drag" && cancelled) this.out.push({ type: "up", at: this.last });
      if (this.mode !== "pinch" && this.mode !== "pan") this.mode = "done";
      return true;
    }
    const mode = this.mode;
    this.mode = "idle";
    switch (mode) {
      case "one":
        if (cancelled) return false;
        if (t - this.startAt >= HOLD_MS) {
          this.out.push({ type: "right", at: this.start });
          return false;
        }
        if (this.tap && this.startAt - this.tap.t < DOUBLE_MS && gap(this.tap.at, this.start) <= DOUBLE_SLOP) {
          this.out.push({ type: "click", at: this.tap.at, count: 2 });
          this.tap = null;
          return false;
        }
        this.flushTap();
        this.tap = { at: this.start, t };
        return false;
      case "held":
        if (!cancelled) this.out.push({ type: "right", at: this.start });
        return false;
      case "drag":
        if (this.moveDirty) this.sendMove(t);
        this.out.push({ type: "up", at: this.last });
        return false;
      default:
        return true;
    }
  }

  tick(t: number): void {
    if (this.mode === "one" && t - this.startAt >= HOLD_MS) {
      this.flushTap();
      this.mode = "held";
      this.out.push({ type: "held", at: this.start });
    }
    // A finger already down soon after the tap may be the second tap: wait for it.
    const second = this.mode === "one" && this.tap !== null && this.startAt - this.tap.t < DOUBLE_MS;
    if (this.tap && t - this.tap.t >= DOUBLE_MS && !second) this.flushTap();
    if (this.mode === "drag" && this.moveDirty && t - this.moveAt >= MOVE_MS) this.sendMove(t);
  }

  private flushTap(): void {
    if (!this.tap) return;
    this.out.push({ type: "click", at: this.tap.at, count: 1 });
    this.tap = null;
  }

  private sendMove(t: number): void {
    this.out.push({ type: "move", at: this.last });
    this.moveAt = t;
    this.moveDirty = false;
  }
}

export function clampNotch(value: number): number {
  return Math.max(-15, Math.min(15, Math.trunc(value) || 0));
}

// ── touchpad mode ─────────────────────────────────────────────────────────

/** At slow speed a finger crossing the whole picture moves the pointer 60% of the way. */
export const PAD_GAIN = 0.6;
/** Finger speeds (screen px per ms) where speeding up starts, and where it tops out at PAD_MAX. */
export const PAD_SLOW = 0.3;
export const PAD_FAST = 1.5;
export const PAD_MAX = 3;
/** After a slide the phone's pointer leads this long before the computer's pointer takes over again. */
export const PAD_LEAD_MS = 1000;

/** Gentle speed-up: 1 at slow speed, rising evenly to PAD_MAX for a fast flick. */
export function padAccel(speed: number): number {
  if (!(speed > PAD_SLOW)) return 1;
  return 1 + (PAD_MAX - 1) * Math.min(1, (speed - PAD_SLOW) / (PAD_FAST - PAD_SLOW));
}

/** What a finger meant on the touchpad: always at the pointer, as fractions of the picture. */
export type PadGesture =
  | { type: "click"; fx: number; fy: number; count: 1 | 2 }
  | { type: "right"; fx: number; fy: number }
  | { type: "down"; fx: number; fy: number }
  | { type: "move"; fx: number; fy: number }
  | { type: "up"; fx: number; fy: number }
  | { type: "scroll"; fx: number; fy: number; dx: number; dy: number };

type PadMode = "idle" | "one" | "slide" | "second" | "drag" | "two" | "twoUp" | "scroll" | "pinch" | "done";

/**
 * The picture as a laptop touchpad with its own pointer. One finger sliding
 * moves the pointer (relative, sped up when fast); a tap clicks where it is,
 * a double tap double-clicks, a double tap then slide drags; two fingers tap
 * for a right click or slide to scroll. Same calls as GestureReader; only
 * pinches (and a pinch's leftover finger) reach the picture's zoom.
 */
export class TouchpadReader {
  /** The pointer, as fractions of the picture. */
  fx = 0.5;
  fy = 0.5;
  private width = 0;
  private height = 0;
  private mode: PadMode = "idle";
  private start: Pt = { x: 0, y: 0 };
  private startAt = 0;
  private last: Pt = { x: 0, y: 0 };
  private lastAt = 0;
  /** When a lone tap ended, waiting to see whether a second makes it a double. */
  private tap: number | null = null;
  private movedAt = -Infinity;
  private moveAt = 0;
  private moveDirty = false;
  private twoAt = 0;
  private mid0: Pt = { x: 0, y: 0 };
  private dist0 = 0;
  private axis: "x" | "y" = "y";
  private notches = 0;
  private out: PadGesture[] = [];

  take(): PadGesture[] {
    const out = this.out;
    this.out = [];
    return out;
  }

  idle(): boolean {
    return this.mode === "idle" && this.tap === null;
  }

  /** The picture's size on screen; zooming in makes the pointer finer. */
  area(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  /**
   * The computer's pointer from a frame. Taken only when nothing here is
   * moving it: frames come late, and would pull a fresh slide backwards.
   */
  follow(fx: number, fy: number, t: number): boolean {
    if (this.mode !== "idle" || this.tap !== null || t - this.movedAt < PAD_LEAD_MS) return false;
    this.fx = clamp01(fx);
    this.fy = clamp01(fy);
    return true;
  }

  begin(points: Pt[], t: number): boolean {
    if (points.length === 1 && this.mode === "idle") {
      // A finger soon after a tap may be a double tap, or the start of a drag.
      if (this.tap !== null && t - this.tap < DOUBLE_MS) this.mode = "second";
      else {
        this.flushTap();
        this.mode = "one";
      }
      this.start = this.last = points[0];
      this.startAt = this.lastAt = t;
      return true;
    }
    // Both fingers can land in one touch event, straight from idle.
    if (points.length === 2 && (this.mode === "idle" || this.mode === "one" || this.mode === "slide" || this.mode === "second")) {
      this.flushTap();
      if (this.moveDirty) this.sendMove(t);
      this.mode = "two";
      this.twoAt = t;
      this.mid0 = mid(points);
      this.dist0 = gap(points[0], points[1]);
      this.notches = 0;
      return true;
    }
    // A second finger on a drag, or a third finger: that gesture ends.
    if (this.mode === "drag") this.out.push({ type: "up", fx: this.fx, fy: this.fy });
    if (this.mode !== "pinch") this.mode = "done";
    return true;
  }

  move(points: Pt[], t: number): boolean {
    const p = points[0];
    if (!p) return false;
    switch (this.mode) {
      case "one":
      case "second":
        if (gap(p, this.start) <= SLOP) return false;
        if (this.mode === "second") {
          this.tap = null;
          this.out.push({ type: "down", fx: this.fx, fy: this.fy });
          this.mode = "drag";
        } else this.mode = "slide";
        this.moveAt = 0;
        return this.move(points, t);
      case "slide":
      case "drag": {
        const dx = p.x - this.last.x;
        const dy = p.y - this.last.y;
        const k = PAD_GAIN * padAccel(Math.hypot(dx, dy) / Math.max(1, t - this.lastAt));
        if (this.width > 0 && this.height > 0) {
          this.fx = clamp01(this.fx + (dx * k) / this.width);
          this.fy = clamp01(this.fy + (dy * k) / this.height);
        }
        this.last = p;
        this.lastAt = this.movedAt = t;
        this.moveDirty = true;
        if (t - this.moveAt >= MOVE_MS) this.sendMove(t);
        return false;
      }
      case "pinch":
        return true;
      case "two":
      case "scroll": {
        if (points.length < 2) return false;
        const m = mid(points);
        const dx = m.x - this.mid0.x;
        const dy = m.y - this.mid0.y;
        if (this.mode === "two") {
          if (Math.abs(gap(points[0], points[1]) - this.dist0) > PINCH_PX) {
            this.mode = "pinch";
            return true;
          }
          if (Math.hypot(dx, dy) <= SCROLL_PX) return false;
          this.mode = "scroll";
          this.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        }
        // The same notches as tap-where-you-touch mode.
        const total = Math.trunc(-(this.axis === "x" ? dx : dy) / NOTCH_PX);
        const step = clampNotch(total - this.notches);
        if (step !== 0) {
          this.notches += step;
          this.out.push({
            type: "scroll",
            fx: this.fx,
            fy: this.fy,
            dx: this.axis === "x" ? step : 0,
            dy: this.axis === "y" ? step : 0
          });
        }
        return false;
      }
      default:
        return false;
    }
  }

  end(points: Pt[], t: number, cancelled = false): boolean {
    if (points.length > 0) {
      // One finger of a two-finger tap lifted: the tap is read when the other does.
      if (this.mode === "two" && !cancelled) this.mode = "twoUp";
      else if (this.mode !== "pinch" && this.mode !== "twoUp") {
        if (this.mode === "drag") this.out.push({ type: "up", fx: this.fx, fy: this.fy });
        this.mode = "done";
      }
      return true;
    }
    const mode = this.mode;
    this.mode = "idle";
    switch (mode) {
      case "one":
        // A finger held still and let go is nothing, as on a laptop.
        if (!cancelled && t - this.startAt < HOLD_MS) this.tap = t;
        return false;
      case "second":
        if (cancelled) return false;
        this.tap = null;
        this.out.push({ type: "click", fx: this.fx, fy: this.fy, count: 2 });
        return false;
      case "slide":
        if (this.moveDirty) this.sendMove(t);
        return false;
      case "drag":
        if (this.moveDirty) this.sendMove(t);
        this.out.push({ type: "up", fx: this.fx, fy: this.fy });
        return false;
      case "two":
      case "twoUp":
        if (!cancelled && t - this.twoAt < HOLD_MS) this.out.push({ type: "right", fx: this.fx, fy: this.fy });
        return true;
      default:
        return true;
    }
  }

  tick(t: number): void {
    if (this.tap !== null && this.mode !== "second" && t - this.tap >= DOUBLE_MS) this.flushTap();
    if ((this.mode === "slide" || this.mode === "drag") && this.moveDirty && t - this.moveAt >= MOVE_MS) this.sendMove(t);
  }

  private flushTap(): void {
    if (this.tap === null) return;
    this.out.push({ type: "click", fx: this.fx, fy: this.fy, count: 1 });
    this.tap = null;
  }

  private sendMove(t: number): void {
    this.out.push({ type: "move", fx: this.fx, fy: this.fy });
    this.moveAt = t;
    this.moveDirty = false;
  }
}

// ── keys ──────────────────────────────────────────────────────────────────

export type Modifier = "ctrl" | "alt" | "shift" | "win";
export const MODIFIERS: Modifier[] = ["ctrl", "alt", "shift", "win"];

/** Key names the computer takes, besides the modifiers. */
const KEY_NAMES = new Set([
  "enter", "tab", "esc", "backspace", "delete", "up", "down", "left", "right",
  "home", "end", "pageup", "pagedown", "space",
  ..."abcdefghijklmnopqrstuvwxyz0123456789".split(""),
  ...Array.from({ length: 12 }, (_, index) => `f${index + 1}`)
]);

export function isKeyName(name: string): boolean {
  return KEY_NAMES.has(name) || (MODIFIERS as string[]).includes(name);
}

/** One chord: the held modifiers in a fixed order, then the key. */
export function chordFor(key: string, held: Iterable<Modifier>): string[] {
  const set = new Set(held);
  return [...MODIFIERS.filter((name) => set.has(name)), key];
}

/** A typed character as a key name, for a chord with a held modifier; null if it has none. */
export function keyNameForChar(char: string): string | null {
  if (char === " ") return "space";
  const lower = char.toLowerCase();
  return /^[a-z0-9]$/.test(lower) ? lower : null;
}

/** A browser key (hardware keyboard) as a key name, or null when it is text. */
export function keyNameForBrowserKey(key: string): string | null {
  const map: Record<string, string> = {
    Enter: "enter", Tab: "tab", Escape: "esc", Backspace: "backspace", Delete: "delete",
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown"
  };
  if (map[key]) return map[key];
  return /^F([1-9]|1[0-2])$/.test(key) ? key.toLowerCase() : null;
}

export type ShortcutName = "copy" | "paste" | "undo" | "selectAll" | "save" | "switchApp" | "showDesktop" | "taskManager";

/** The menu's shortcuts, for the computer's own system: Cmd on a Mac ("win" there). */
export function shortcutChord(name: ShortcutName, os: string): string[] {
  const mac = os === "mac";
  const cmd = mac ? "win" : "ctrl";
  switch (name) {
    case "copy":
      return [cmd, "c"];
    case "paste":
      return [cmd, "v"];
    case "undo":
      return [cmd, "z"];
    case "selectAll":
      return [cmd, "a"];
    case "save":
      return [cmd, "s"];
    case "switchApp":
      return mac ? ["win", "tab"] : ["alt", "tab"];
    case "showDesktop":
      return mac ? ["f11"] : ["win", "d"];
    case "taskManager":
      // On a Mac the nearest thing is Force Quit.
      return mac ? ["win", "alt", "esc"] : ["ctrl", "shift", "esc"];
  }
}

/** Long text in pieces the computer takes (500 characters), never splitting a character. */
export function textPieces(text: string, size = 500): string[] {
  const chars = Array.from(text);
  const pieces: string[] = [];
  for (let at = 0; at < chars.length; at += size) pieces.push(chars.slice(at, at + size).join(""));
  return pieces;
}

// ── the session's lock key ────────────────────────────────────────────────

const utf8 = new TextEncoder();

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (let index = 0; index < view.length; index += 1) text += String.fromCharCode(view[index]);
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) out[index] = raw.charCodeAt(index);
  return out;
}

/** 32 random hex characters. */
export function newSid(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A fresh ECDH P-256 pair; `pub` is the raw public key (65 bytes) in base64. */
export async function makeKeys(): Promise<{ pair: CryptoKeyPair; pub: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits"
  ])) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  return { pair, pub: toBase64(raw) };
}

/**
 * The session's AES-GCM key: ECDH with the other side's raw public key, then
 * HKDF-SHA256 with the sid as salt, so each session has its own key.
 */
export async function sessionKey(own: CryptoKey, peerPub: string, sid: string): Promise<CryptoKey> {
  const peer = await crypto.subtle.importKey("raw", fromBase64(peerPub), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, own, 256);
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: utf8.encode(sid), info: utf8.encode("hm-phone-control-v1") },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** One event sealed for the line: a fresh 12-byte iv every time. */
export async function sealEvent(key: CryptoKey, sid: string, event: object): Promise<{ sid: string; iv: string; ct: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, utf8.encode(JSON.stringify(event)));
  return { sid, iv: toBase64(iv), ct: toBase64(ct) };
}

/** The other way, as the computer does it (here for the self-check). */
export async function openEvent(key: CryptoKey, sealed: { iv: string; ct: string }): Promise<unknown> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.iv) }, key, fromBase64(sealed.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}
