// Phone access → "Let my phone control this computer": the desk's half of a
// phone steering the whole computer. Off until the person turns it on here,
// at the computer, and only with Computer use full potential on.
//
// A session starts through the trusted command path (the server and
// acceptCommand both check the phone), which carries the phone's half of a
// fresh key exchange. After that, input rides the eye view's private channel
// sealed with the session key: the channel is shared by the whole account, so
// the key is what ties each tap to the approved phone. The rules that decide
// (what counts, when it ends, whether that locks) live in phone-control-rules.ts.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { listen } from "@tauri-apps/api/event";
import { cloud } from "./cloud";
import { api } from "./ipc";
import { IS_LINUX, IS_MAC } from "./platform";
import {
  approvedIds,
  remoteDesktopId,
  remoteDevices,
  remoteEnabled,
  type RemoteCommandResult
} from "./remote";
import { screenShareAction } from "./screen-share";
import {
  PAUSE_MS,
  RECHECK_MS,
  appendLog,
  locksOnEnd,
  makePair,
  openEvent,
  parseEvent,
  parseStart,
  seqAccepted,
  sessionKey,
  startRefusal,
  timedEnd,
  type EndReason,
  type LogEntry
} from "./phone-control-rules";
import { sealEvent, type ControlExtra } from "./phone-control-rules";
import { handleExtra } from "./phone-control-extras";

export type { EndReason, LogEntry };

const SETTING_KEY = "hm.phoneControl";
const LOG_KEY = "hm.phoneControlLog";
/** How often a live session looks at its clocks and its channel. */
const TICK_MS = 500;

interface Session {
  sid: string;
  device: string;
  source: string;
  desk: string;
  key: CryptoKey;
  startedAt: number;
  lastEventAt: number;
  lastInputAt: number;
  /** The phone has sent at least one event this session. */
  heard: boolean;
  lastSeq: number;
  /** The real mouse moved: input is ignored until this time. */
  pausedUntil: number;
  paused: boolean;
  checkedAt: number;
}

let listener: (() => void) | null = null;
let handsReady = false;
let session: Session | null = null;
let ticker: number | undefined;
/** Every incoming event in arrival order, one at a time, so input never runs out of order. */
let inbox: Promise<void> = Promise.resolve();
/** The input the hands are doing now; an end waits for it, so a press never lands after the release. */
let inFlight: Promise<unknown> = Promise.resolve();
/** Starts one at a time, so two phones can never both pass the "another phone" check. */
let starting: Promise<unknown> = Promise.resolve();
/** Channel objects already listening for `control-in`. */
const bound = new WeakSet<RealtimeChannel>();

// ── the switch ─────────────────────────────────────────────────────────────

export function phoneControlAllowed(): boolean {
  try {
    return localStorage.getItem(SETTING_KEY) === "1";
  } catch {
    return false;
  }
}

export function setPhoneControlAllowed(on: boolean): void {
  try {
    localStorage.setItem(SETTING_KEY, on ? "1" : "0");
  } catch {
    /* private mode: the switch lasts for this window */
  }
  if (!on) void endSession("switched-off");
  else void refreshPhoneControlHands();
  listener?.();
}

/** Whether full potential was on at the last look (the catalog reads this synchronously). */
export function phoneControlHandsReady(): boolean {
  return handsReady;
}

/** Switch on and hands ready: what the phone's Control button needs. */
export function phoneControlReady(): boolean {
  return phoneControlAllowed() && handsReady;
}

/** The phone in control right now, or null. */
export function phoneControlDevice(): string | null {
  return session?.device ?? null;
}

/** Read full potential again; tells the listener when it changed. */
export async function refreshPhoneControlHands(): Promise<boolean> {
  const was = handsReady;
  try {
    const state = await api.fullControlStatus();
    handsReady = state.enabled && state.ready;
  } catch {
    handsReady = false;
  }
  if (was !== handsReady) listener?.();
  return handsReady;
}

/** Sessions so far, oldest first, at most 20. */
export function phoneControlLog(): LogEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Start watching: `next` runs whenever the switch or the hands change, so the
 * phone hears about it at once. Call once at startup.
 */
export function watchPhoneControl(next: () => void): void {
  listener = next;
  void refreshPhoneControlHands();
  // Full potential can be turned off in Settings with no session live.
  window.setInterval(() => {
    if (phoneControlAllowed()) void refreshPhoneControlHands();
  }, 30_000);
  // A session cannot outlive the window that ran it: one left over from a
  // reload (banner up, the AI held out, the mouse watched) is let go now.
  void api.phoneControlEnd().catch(() => undefined);
  void listen("phone-control-escape", () => void endSession("escape"));
  void listen("phone-control-mouse", () => {
    const live = session;
    if (!live) return;
    // A person at the desk always wins: each real move holds the phone off a while longer.
    live.pausedUntil = Date.now() + PAUSE_MS;
    if (!live.paused) {
      live.paused = true;
      void say({ type: "paused", sid: live.sid });
    }
  });
}

// ── the channel ────────────────────────────────────────────────────────────

/**
 * The eye view's channel. screen-share.ts owns it (opens, subscribes, removes);
 * the realtime client hands out one object per name, so a second subscribe
 * here would stall that module. This only adds a listener to whatever object
 * is open now.
 */
function screenChannel(): RealtimeChannel | null {
  const desk = remoteDesktopId();
  if (!desk) return null;
  const topic = `realtime:remote-screen-${desk}`;
  return cloud.getChannels().find((channel) => channel.topic === topic) ?? null;
}

function bindChannel(): RealtimeChannel | null {
  const channel = screenChannel();
  if (channel && !bound.has(channel)) {
    bound.add(channel);
    channel.on("broadcast", { event: "control-in" }, ({ payload }) => receive(payload));
  }
  return channel;
}

/** Have screen-share.ts open the channel when no stream holds it. */
async function openChannel(): Promise<RealtimeChannel | null> {
  if (!screenChannel()) await screenShareAction("sources", null);
  return bindChannel();
}

async function say(payload: Record<string, unknown>): Promise<void> {
  const channel = screenChannel();
  if (!channel) return;
  try {
    await channel.send({ type: "broadcast", event: "control", payload });
  } catch {
    /* the phone's own clocks cover a missed note */
  }
}

// ── a session ──────────────────────────────────────────────────────────────

const fail = (error: unknown) => String(error instanceof Error ? error.message : error);

async function deviceName(id: string): Promise<string> {
  try {
    const row = (await remoteDevices()).find((device) => device.id === id);
    return row?.name?.trim() || "phone";
  } catch {
    return "phone";
  }
}

/** The phone's `screen` command with action "control-start". */
export function handleControlStart(payload: unknown, deviceId: string | null): Promise<RemoteCommandResult> {
  const run = starting.then(() => start(payload, deviceId));
  starting = run.catch(() => undefined);
  return run;
}

async function start(payload: unknown, deviceId: string | null): Promise<RemoteCommandResult> {
  const wanted = parseStart(payload);
  if (!wanted || !deviceId) return { ok: false, error: "That control request was not complete. Try again." };
  const refuse = (reason: string): RemoteCommandResult => {
    void say({ type: "refused", sid: wanted.sid, reason });
    return { ok: false, error: reason };
  };
  const why = startRefusal({
    switchOn: phoneControlAllowed() && remoteEnabled(),
    handsReady: await refreshPhoneControlHands(),
    approved: approvedIds().includes(deviceId),
    liveDevice: session?.device ?? null,
    device: deviceId
  });
  if (why) return refuse(why);
  if (session) await endSession("replaced", false, true);
  const desk = remoteDesktopId();
  if (!desk) return refuse("Log in on this computer first.");

  let key: CryptoKey;
  let pub: string;
  try {
    const own = await makePair();
    key = await sessionKey(own.pair.privateKey, wanted.pub, wanted.sid);
    pub = own.pub;
  } catch {
    return refuse("The phone's lock key could not be read. Try again.");
  }
  try {
    await api.phoneControlBegin(await deviceName(deviceId));
  } catch (error) {
    return refuse(fail(error));
  }
  if (!(await openChannel().catch(() => null))) {
    await api.phoneControlEnd().catch(() => undefined);
    return refuse("The live view could not reach the server.");
  }

  const now = Date.now();
  session = {
    sid: wanted.sid,
    device: deviceId,
    source: wanted.source,
    desk,
    key,
    startedAt: now,
    lastEventAt: 0,
    lastInputAt: 0,
    heard: false,
    lastSeq: 0,
    pausedUntil: 0,
    paused: false,
    checkedAt: now
  };
  if (ticker === undefined) ticker = window.setInterval(tick, TICK_MS);
  announce(session); // round 2: screen-share.ts seals pictures with this key
  await say({ type: "ready", sid: wanted.sid, pub, os: IS_MAC ? "mac" : IS_LINUX ? "linux" : "windows" });
  return { ok: true };
}

function tick(): void {
  const live = session;
  if (!live) return;
  const now = Date.now();
  if (!phoneControlAllowed() || !remoteEnabled() || remoteDesktopId() !== live.desk) {
    void endSession("switched-off");
    return;
  }
  // approvedIds() is a local read, so a Remove here ends it within one tick.
  if (!approvedIds().includes(live.device)) {
    void endSession("removed");
    return;
  }
  const timed = timedEnd(now, live);
  if (timed) {
    void endSession(timed);
    return;
  }
  if (live.paused && now >= live.pausedUntil) {
    live.paused = false;
    void say({ type: "resumed", sid: live.sid });
  }
  // A stopped stream takes its channel object along; listen on the new one.
  bindChannel();
  if (now - live.checkedAt >= RECHECK_MS) {
    live.checkedAt = now;
    if (!screenChannel()) void openChannel().catch(() => null);
    void refreshPhoneControlHands().then((ready) => {
      if (!ready && session === live) void endSession("hands");
    });
  }
}

function receive(payload: any): void {
  const live = session;
  if (!live || payload?.sid !== live.sid) return;
  inbox = inbox.then(() => handle(live, payload)).catch(() => undefined);
}

async function handle(live: Session, payload: any): Promise<void> {
  const event = parseEvent(await openEvent(live.key, payload?.iv, payload?.ct));
  if (session !== live || !event || !seqAccepted(live.lastSeq, event.seq)) return;
  const now = Date.now();
  live.lastSeq = event.seq;
  live.lastEventAt = now;
  live.heard = true;
  if (event.kind === "ping") return;
  if (event.kind === "stop") {
    await endSession("stopped", event.lock);
    return;
  }
  live.lastInputAt = now;
  if (event.kind === "extra") return extra(live, event.extra);
  // A release still goes through while paused, or a drag begun before the
  // person at the desk touched the mouse would leave the button held down.
  if (live.paused && event.input.kind !== "up") return;
  window.dispatchEvent(new CustomEvent("hm-screen-boost"));
  inFlight = api.phoneInput(live.source, event.input);
  try {
    await inFlight;
  } catch {
    /* a window that closed under a tap is a missed tap, not an end */
  }
}

// ── extras: clipboard and files (phone-control-extras.ts) ──────────────────

/** A clipboard or file request; the answer goes back sealed with the session key. */
function extra(live: Session, request: ControlExtra): Promise<void> {
  return handleExtra(request, live.desk, async (message) => {
    const sealed = await sealEvent(live.key, message);
    await say({ type: "sealed", sid: live.sid, ...sealed });
  });
}

// ── end of extras ──────────────────────────────────────────────────────────


// ── round 2: stop and lock, sealed pictures ───────────────────────────────

/**
 * Tell screen-share.ts (by window event, so it needs no import of this file)
 * who is in control and with which key: pictures are sealed with it while a
 * session lasts, so no other phone on the account sees what is being done.
 */
function announce(live: Session | null, source = live?.source ?? ""): void {
  const detail = live ? { device: live.device, source, sid: live.sid, key: live.key } : { device: null, source };
  window.dispatchEvent(new CustomEvent("hm-control-session", { detail }));
}

/**
 * End the live session, if any: let go of everything, tell the phone, keep a
 * line of history. An end that locks says so only once the lock has run, so
 * the phone can say "The computer is locked." truthfully.
 */
async function endSession(reason: EndReason, stopLock = false, inStart = false): Promise<void> {
  const live = session;
  if (!live) return;
  // Input stops at once; the letting go waits its turn behind any start, so an
  // old session's release can never land after (and undo) a new session's begin.
  session = null;
  if (ticker !== undefined) {
    window.clearInterval(ticker);
    ticker = undefined;
  }
  if (inStart) return finishEnd(live, reason, stopLock);
  const run = starting.then(() => finishEnd(live, reason, stopLock));
  starting = run.catch(() => undefined);
  return run;
}

async function finishEnd(live: Session, reason: EndReason, stopLock: boolean): Promise<void> {
  const locks = locksOnEnd(reason, stopLock, live.heard);
  if (!locks) void say({ type: "ended", sid: live.sid, reason, locked: false });
  try {
    const log = appendLog(phoneControlLog(), {
      device: live.device,
      startedAt: live.startedAt,
      endedAt: Date.now(),
      reason
    });
    localStorage.setItem(LOG_KEY, JSON.stringify(log));
  } catch {
    /* history is a courtesy */
  }
  announce(null, live.source);
  await inFlight.catch(() => undefined);
  await api.phoneControlEnd().catch(() => undefined);
  if (!locks) return;
  const locked = await api.phoneLockComputer().then(
    () => true,
    () => false
  );
  void say({ type: "ended", sid: live.sid, reason, locked });
}
// ── end round 2 ─────────────────────────────────────────────────────────────
