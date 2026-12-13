// Phone control: the rules that decide, kept apart from the app so they can
// be checked on their own (node --test src/phone-control.test.mjs).
//
// What may start a session, which input counts, when a session ends by
// itself and whether that end locks the computer. Also the session lock key:
// both ends make a fresh P-256 pair and derive one AES-GCM key from it, so
// what the phone types cannot be read on the account's shared channel.

/** The phone pings every 3 s; this much silence means it is gone. */
export const LOST_MS = 10_000;
/** This long with no tap or key ends the session. */
export const IDLE_MS = 10 * 60_000;
/** How often the phone's approval (and the hands) are read again. */
export const RECHECK_MS = 5_000;
/** The real mouse at the computer holds the phone off this long. */
export const PAUSE_MS = 3_000;
/** History kept in the Phone access card. */
export const LOG_LIMIT = 20;

export type EndReason =
  | "stopped"
  | "lost"
  | "idle"
  | "escape"
  | "removed"
  | "switched-off"
  | "hands"
  // Desk-only: the same phone started again, so its old session gives way.
  | "replaced";

export type Button = "left" | "right" | "middle";

/** One input as the desk's hands take it: the phone's event without `seq`. */
export type ControlInput =
  | { kind: "click"; fx: number; fy: number; button: Button; count: 1 | 2 }
  | { kind: "down" | "up"; fx: number; fy: number; button: Button }
  | { kind: "move"; fx: number; fy: number }
  | { kind: "scroll"; fx: number; fy: number; dy: number; dx: number }
  | { kind: "text"; text: string }
  | { kind: "key"; keys: string[] };

/** Clipboard and file requests: not hands, so the hands' pause leaves them be. */
export type ControlExtra =
  | { kind: "clip-set"; text: string }
  | { kind: "clip-get" }
  | { kind: "file"; path: string; name: string; size: number };

export type ControlEvent =
  | { seq: number; kind: "input"; input: ControlInput }
  | { seq: number; kind: "extra"; extra: ControlExtra }
  | { seq: number; kind: "ping" }
  | { seq: number; kind: "stop"; lock: boolean };

/** The most clipboard text that travels either way. */
export const CLIP_LIMIT = 20_000;
/** The most a sent file may weigh: the phone's own attachment limit. */
export const FILE_LIMIT = 20 * 1024 * 1024;

/** What the desk says back about clipboards and files, sealed. */
export type ControlReply =
  | { kind: "clip"; text: string; cut?: boolean }
  | { kind: "file-saved"; name: string; ok: boolean; error?: string };

const cutChars = (text: string, limit: number): string => Array.from(text).slice(0, limit).join("");

/** The computer's clipboard as the phone gets it: at most CLIP_LIMIT characters. */
export function clipReply(text: string): ControlReply {
  const chars = Array.from(text);
  return chars.length > CLIP_LIMIT
    ? { kind: "clip", text: chars.slice(0, CLIP_LIMIT).join(""), cut: true }
    : { kind: "clip", text };
}

/**
 * A phone upload path as uploadRemoteFile makes it ({user}/{desktop}/{uuid}-{name}),
 * and only one meant for this desktop.
 */
export function filePathFor(path: string, desk: string): boolean {
  const parts = path.split("/");
  return parts.length === 3 && parts[1] === desk && parts.every((part) => part && part !== "." && part !== "..");
}

function parseExtra(event: Record<string, unknown>): ControlExtra | null {
  switch (event.kind) {
    case "clip-set":
      if (typeof event.text !== "string" || !event.text) return null;
      return { kind: "clip-set", text: cutChars(event.text, CLIP_LIMIT) };
    case "clip-get":
      return { kind: "clip-get" };
    case "file": {
      const { path, name, size } = event;
      if (typeof path !== "string" || !path || path.length > 400) return null;
      if (typeof name !== "string" || !name.trim()) return null;
      if (typeof size !== "number" || !Number.isInteger(size) || size < 0 || size > FILE_LIMIT) return null;
      return { kind: "file", path, name: cutChars(name.trim(), 120), size };
    }
    default:
      return null;
  }
}

const KEY_NAMES = new Set([
  "ctrl", "alt", "shift", "win", "enter", "tab", "esc", "backspace", "delete",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "space",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
  ..."abcdefghijklmnopqrstuvwxyz0123456789".split("")
]);

const unit = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;

const notches = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(-15, Math.min(15, Math.trunc(value))) : 0;

const button = (value: unknown): Button =>
  value === "right" || value === "middle" ? value : "left";

/**
 * One decrypted event, checked and clamped, or null when it is not one the
 * contract knows. Coordinates are clamped to the picture; text is cut at 500
 * characters; a chord with an unknown key name is dropped whole, so a typo
 * never presses half a shortcut.
 */
export function parseEvent(raw: unknown): ControlEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const event = raw as Record<string, unknown>;
  const seq = event.seq;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) return null;
  const kind = event.kind;
  if (kind === "ping") return { seq, kind: "ping" };
  if (kind === "stop") return { seq, kind: "stop", lock: event.lock === true };
  if (kind === "clip-set" || kind === "clip-get" || kind === "file") {
    const extra = parseExtra(event);
    return extra ? { seq, kind: "extra", extra } : null;
  }
  if (kind === "text") {
    if (typeof event.text !== "string" || !event.text) return null;
    return { seq, kind: "input", input: { kind: "text", text: Array.from(event.text).slice(0, 500).join("") } };
  }
  if (kind === "key") {
    const keys = Array.isArray(event.keys) ? event.keys : [];
    if (keys.length === 0 || keys.length > 5) return null;
    if (!keys.every((key) => typeof key === "string" && KEY_NAMES.has(key))) return null;
    return { seq, kind: "input", input: { kind: "key", keys: keys as string[] } };
  }
  const fx = unit(event.fx);
  const fy = unit(event.fy);
  if (fx === null || fy === null) return null;
  switch (kind) {
    case "click":
      return { seq, kind: "input", input: { kind, fx, fy, button: button(event.button), count: event.count === 2 ? 2 : 1 } };
    case "down":
    case "up":
      return { seq, kind: "input", input: { kind, fx, fy, button: button(event.button) } };
    case "move":
      return { seq, kind: "input", input: { kind, fx, fy } };
    case "scroll": {
      const dy = notches(event.dy);
      const dx = notches(event.dx);
      if (dy === 0 && dx === 0) return null;
      return { seq, kind: "input", input: { kind, fx, fy, dy, dx } };
    }
    default:
      return null;
  }
}

/** Only a newer event counts: a replayed or late one is dropped. */
export function seqAccepted(last: number, seq: number): boolean {
  return Number.isInteger(seq) && seq > last;
}

/** The plain-words reason a start is refused, or null when it may go ahead. */
export function startRefusal(state: {
  switchOn: boolean;
  handsReady: boolean;
  approved: boolean;
  /** The phone holding the live session, if any. */
  liveDevice: string | null;
  device: string;
}): string | null {
  if (!state.approved) return "This phone is not approved on this computer. Pair it again.";
  if (!state.switchOn) {
    return "Phone control is off on this computer. Turn on \"Let my phone control this computer\" in Phone access there.";
  }
  if (!state.handsReady) return "Turn on Computer use full potential in Settings on this computer first.";
  if (state.liveDevice && state.liveDevice !== state.device) return "Another phone is in control.";
  return null;
}

/** The start's own fields, checked; null when any is malformed. */
export function parseStart(payload: unknown): { sid: string; pub: Uint8Array; source: string } | null {
  const start = (payload ?? {}) as Record<string, unknown>;
  const sid = typeof start.sid === "string" ? start.sid : "";
  const source = typeof start.source === "string" ? start.source : "";
  if (!/^[0-9a-f]{32}$/i.test(sid)) return null;
  if (!/^(monitor|window):.+/.test(source)) return null;
  let pub: Uint8Array;
  try {
    pub = fromBase64(typeof start.pub === "string" ? start.pub : "");
  } catch {
    return null;
  }
  // A raw uncompressed P-256 point: 0x04, then x and y.
  if (pub.length !== 65 || pub[0] !== 4) return null;
  return { sid, pub, source };
}

/** What a session's clocks say at `now`: the end it has reached, or null. */
export function timedEnd(
  now: number,
  clocks: { startedAt: number; lastEventAt: number; lastInputAt: number }
): EndReason | null {
  if (now - Math.max(clocks.startedAt, clocks.lastEventAt) >= LOST_MS) return "lost";
  if (now - Math.max(clocks.startedAt, clocks.lastInputAt) >= IDLE_MS) return "idle";
  return null;
}

/**
 * Whether an end locks the computer. A phone that never spoke is not "lost":
 * a start nobody followed up (a late command after the computer woke) must
 * not lock a computer someone may be sitting at.
 */
export function locksOnEnd(reason: EndReason, stopLock: boolean, heard: boolean): boolean {
  switch (reason) {
    case "stopped":
      return stopLock;
    case "lost":
      return heard;
    case "idle":
    case "removed":
      return true;
    default:
      return false;
  }
}

export interface LogEntry {
  device: string;
  startedAt: number;
  endedAt: number;
  reason: EndReason;
}

/** The history with one more entry, newest last, at most LOG_LIMIT long. */
export function appendLog(log: unknown, entry: LogEntry): LogEntry[] {
  const kept = Array.isArray(log) ? (log as LogEntry[]).filter((item) => item && typeof item.startedAt === "number") : [];
  return [...kept, entry].slice(-LOG_LIMIT);
}

// ── the session lock key ───────────────────────────────────────────────────

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (const byte of view) text += String.fromCharCode(byte);
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/** A fresh P-256 pair and its public half as the phone reads it (raw, base64). */
export async function makePair(): Promise<{ pair: CryptoKeyPair; pub: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits"
  ])) as CryptoKeyPair;
  const pub = toBase64(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, pub };
}

/** ECDH, then HKDF-SHA256 (salt = sid, info = "hm-phone-control-v1"), to AES-GCM 256. */
export async function sessionKey(own: CryptoKey, theirPub: Uint8Array, sid: string): Promise<CryptoKey> {
  const theirs = await crypto.subtle.importKey(
    "raw",
    theirPub as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, own, 256);
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: utf8(sid), info: utf8("hm-phone-control-v1") },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** One `control-in` payload opened, or null when it is not ours or was altered. */
export async function openEvent(key: CryptoKey, iv: unknown, ct: unknown): Promise<unknown> {
  if (typeof iv !== "string" || typeof ct !== "string") return null;
  try {
    const ivBytes = fromBase64(iv);
    if (ivBytes.length !== 12) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivBytes as BufferSource },
      key,
      fromBase64(ct) as BufferSource
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
}

/** Seals one message: the desk's sealed replies, and the phone's side in the self-check. */
export async function sealEvent(key: CryptoKey, event: unknown): Promise<{ iv: string; ct: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, utf8(JSON.stringify(event)));
  return { iv: toBase64(iv), ct: toBase64(ct) };
}
