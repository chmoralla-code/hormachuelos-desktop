// The phone's live preview. When the AI uses the preview window (or the window
// opens during a chat's run), the paired phone hears which chat it is, what the
// AI is doing and where it clicked, and can watch the window in a picture of
// its own: a small one in the chat, a sharp one full screen. The phone can also
// play back the last two minutes, pause the AI, act on the page itself, show
// the page at its own screen size, and open it for real over the same Wi-Fi.
//
// Two private lines, both under the remote-ask-<desk>- names the database
// already keeps to this account (supabase/migrations/20261028120000_remote_hardening.sql):
//   remote-ask-<desk>-live    "preview", "step", "pointer", "lan" notes;
//   remote-ask-<desk>-frames  pictures and replays, only while a phone watches.
// Pictures go out only when they changed, plus one every 10 s for a phone that
// just joined. The replay lives in this app's memory and nowhere else.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { cloud } from "./cloud";
import { api, type ScreenFrame } from "./ipc";
import type { PhonePanelView, PhoneSignal } from "./components/preview-panel";
import { remoteDesktopId, remoteRunning, type RemoteCommandResult } from "./remote";

/** What this module needs from the preview window. */
export interface PhonePreviewPanel {
  phoneView(): PhonePanelView | null;
  phoneStatus(): { open: boolean; paused: boolean; url: string; title: string };
  pagePointAt(fx: number, fy: number): { x: number; y: number } | null;
  /** Whether a desk dialog or menu sits over the window right now. */
  phoneCovered(): boolean;
  pauseFromPhone(): void;
  resumeControl(): void;
  phoneDevice(size: { width: number; height: number } | null): Promise<boolean>;
  /** The chat whose tabs the window shows now. */
  viewedChat(): string | null;
}

/** The feature names the desk announces in its catalog. */
const FEATURES = ["preview-live", "preview-replay", "preview-wheel", "preview-device", "preview-lan"];
const SETTING_KEY = "hm.phonePreviewAuto";
/** Characters of base64 per broadcast; the screen share's own size. */
const CHUNK = 48_000;
/** A watching phone that goes quiet this long is gone. */
const VIEWER_TIMEOUT_MS = 25_000;
/** Even an unchanged picture is sent again this often, for a phone that just joined. */
const RESEND_MS = 10_000;
/** How often the window is captured while a phone watches. */
const TICK_MS = 700;
/** How often a replay picture is kept while the AI works and nobody watches. */
const RECORD_MS = 1_500;
/** The AI counts as working this long after its last step. */
const DRIVING_MS = 2_500;
/** Pictures one replay keeps: about two minutes. */
const REPLAY_MAX = 80;
/** Replays kept, newest chats first. */
const REPLAYS_KEPT = 3;
/** The window's own small picture, and the full-screen one. */
const MINI_WIDTH = 480;
const FULL_WIDTH = 1280;
/** A live note for the same chat is repeated at most this often, unless it changed. */
const LIVE_REPEAT_MS = 4_000;
/** The phone's window closes this long after the chat's answer ends. */
const END_GRACE_MS = 4_000;
/** A desk touched this recently is in use: a watching phone does not switch its chat. */
const DESK_BUSY_MS = 30_000;
/** A phone the desk does not know is asked to send its watch again at most this often. */
const REWATCH_MS = 10_000;

let panel: PhonePreviewPanel | null = null;
let liveChannel: RealtimeChannel | null = null;
let liveReady: Promise<RealtimeChannel | null> | null = null;
let framesChannel: RealtimeChannel | null = null;
let framesReady: Promise<RealtimeChannel | null> | null = null;
let channelsDesk = "";

/** The chat whose work the window shows now, as far as the desk can tell. */
let liveSession = "";
let lastLiveNote = "";
let lastLiveAt = 0;
let lastStepAt = 0;
let lastDriveAt = 0;
const endTimers = new Map<string, number>();
/** Chats whose answer is under way and has used the window. */
const running = new Set<string>();
/** The chat the desk last switched to for a watching phone: once per answer or watch. */
let shownFor = "";
/** The owner's last touch on the desk itself. */
let deskInputAt = 0;
/** When each unknown phone was last asked to send its watch again. */
const rewatchAskedAt = new Map<string, number>();

/** Phones watching the pictures: their size and their last hello. */
const viewers = new Map<string, { size: "mini" | "full"; at: number }>();
let loop: number | undefined;
let capturing = false;
let lastSent = "";
let lastSentAt = 0;
let seq = 0;
let lastRecordAt = 0;
let note = "";
let pill: HTMLElement | null = null;

/** Small pictures of each chat's recent work, newest last. */
const replays = new Map<string, Array<{ at: number; data: string; width: number; height: number }>>();

/** Whether the phone may see the preview by itself (the desk's own switch). */
export function phonePreviewAuto(): boolean {
  try {
    return localStorage.getItem(SETTING_KEY) !== "off";
  } catch {
    return true;
  }
}

let settingListener: (() => void) | null = null;
let showChat: ((session: string) => void) | null = null;

/** How the desk brings a chat on screen. A chat's browser work only shows in
 *  the window while that chat is the one open, so a watching phone needs it. */
export function onPhonePreviewShowChat(show: (session: string) => void): void {
  showChat = show;
}

/**
 * A phone is watching this chat's answer while it runs: put the chat on the
 * desk's screen, once per answer or watch, and never while someone is using
 * the desk itself.
 */
function showWatched(session: string): void {
  // One answer at a time: two chats at work do not flip the desk between them.
  if (!session || shownFor || !viewers.size || !running.has(session) || !panel) return;
  if (Date.now() - deskInputAt < DESK_BUSY_MS) return;
  shownFor = session;
  if (panel.viewedChat() !== session) showChat?.(session);
}

/** Run after the desk's switch flips (main re-announces the catalog). */
export function onPhonePreviewSetting(listener: () => void): void {
  settingListener = listener;
}

export function setPhonePreviewAuto(on: boolean): void {
  try {
    localStorage.setItem(SETTING_KEY, on ? "on" : "off");
  } catch {
    /* private mode: the switch lasts for this window */
  }
  if (!on) {
    void sendLive("preview", { session: liveSession, on: false });
    stopWatching();
  }
  settingListener?.();
}

/** The catalog's feature list: none while the switch is off. */
export function phonePreviewFeatures(): string[] {
  return phonePreviewAuto() ? FEATURES : [];
}

export function setPhonePreviewPanel(next: PhonePreviewPanel | null): void {
  if (next && !panel) {
    const touched = (event: Event) => {
      if (event.isTrusted) deskInputAt = Date.now();
    };
    for (const kind of ["pointerdown", "keydown", "wheel"]) {
      window.addEventListener(kind, touched, { capture: true, passive: true });
    }
  }
  panel = next;
}

/** Point the notes at the chat on screen when a step does not say whose it is. */
export function phonePreviewViewedSession(session: string | null): void {
  if (session && !liveSession) liveSession = session;
}

function live(): boolean {
  return phonePreviewAuto() && remoteRunning() && !!remoteDesktopId();
}

/** A private channel under this desk's remote-ask names, opened once per desk. */
function openChannel(suffix: string, wire?: (channel: RealtimeChannel) => void): Promise<RealtimeChannel | null> {
  const desk = remoteDesktopId();
  if (!desk) return Promise.resolve(null);
  const channel = cloud.channel(`remote-ask-${desk}-${suffix}`, { config: { private: true } });
  wire?.(channel);
  return new Promise((resolve) => {
    let joined = false;
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        joined = true;
        resolve(channel);
      } else if (!joined && (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED")) {
        // The client hands back a channel of the same name as it is; a failed
        // one has to go, or the next try gets it back and waits forever.
        void cloud.removeChannel(channel);
        resolve(null);
      }
    });
  });
}

/** The account or desk changed: the old lines belong to the old one. */
function resetChannelsIfMoved(): void {
  const desk = remoteDesktopId() ?? "";
  if (desk === channelsDesk) return;
  channelsDesk = desk;
  for (const channel of [liveChannel, framesChannel]) if (channel) void cloud.removeChannel(channel);
  liveChannel = framesChannel = null;
  liveReady = framesReady = null;
  viewers.clear();
}

async function ensureLive(): Promise<RealtimeChannel | null> {
  resetChannelsIfMoved();
  if (!liveReady) {
    liveReady = openChannel("live").then((channel) => {
      liveChannel = channel;
      if (!channel) liveReady = null;
      return channel;
    });
  }
  return liveReady;
}

async function ensureFrames(): Promise<RealtimeChannel | null> {
  resetChannelsIfMoved();
  if (!framesReady) {
    framesReady = openChannel("frames", (channel) => {
      channel.on("broadcast", { event: "viewer" }, ({ payload }) => onHello(payload));
      channel.on("broadcast", { event: "bye" }, ({ payload }) => {
        viewers.delete(String(payload?.device ?? ""));
        if (!viewers.size) stopWatching();
      });
    }).then((channel) => {
      framesChannel = channel;
      if (!channel) framesReady = null;
      return channel;
    });
  }
  return framesReady;
}

async function sendLive(event: string, payload: Record<string, unknown>): Promise<void> {
  if (!remoteRunning()) return;
  try {
    const channel = await ensureLive();
    await channel?.send({ type: "broadcast", event, payload: { ...payload, at: Date.now() } });
  } catch {
    /* a missed note is a late caption on the phone, not a broken run */
  }
}

/** Tell the phone the window is (still) working for this chat. */
function noteLive(session: string, force = false): void {
  const status = panel?.phoneStatus();
  const payload = {
    session,
    on: true,
    open: status?.open ?? false,
    paused: status?.paused ?? false,
    title: (status?.title ?? "").slice(0, 80),
    url: (status?.url ?? "").slice(0, 300)
  };
  const signature = JSON.stringify(payload);
  if (!force && signature === lastLiveNote && Date.now() - lastLiveAt < LIVE_REPEAT_MS) return;
  lastLiveNote = signature;
  lastLiveAt = Date.now();
  void sendLive("preview", payload);
  // A phone still watching from before (the desk restarted, say) says hello on
  // the pictures channel; listening there lets the desk ask it to watch again.
  void ensureFrames();
}

/** The preview window's own news, from the panel. */
export function phonePreviewSignal(signal: PhoneSignal): void {
  if (!live()) return;
  if (signal.type === "step") {
    const session = signal.session || liveSession;
    if (!session) return;
    if (session !== liveSession) lastLiveNote = "";
    liveSession = session;
    lastDriveAt = Date.now();
    window.clearTimeout(endTimers.get(session));
    endTimers.delete(session);
    running.add(session);
    noteLive(session);
    showWatched(session);
    // Reading the page changes nothing worth a caption.
    if (signal.action === "read" || signal.action === "current" || signal.action === "claim") return;
    // A burst of steps is a blur on the phone; four a second is plenty.
    if (Date.now() - lastStepAt < 250) return;
    lastStepAt = Date.now();
    void sendLive("step", { session, action: signal.action, label: signal.label });
    ensureRecording();
    return;
  }
  if (signal.type === "pointer") {
    if (!liveSession) return;
    void sendLive("pointer", {
      session: liveSession,
      fx: Math.round(signal.fx * 1000) / 1000,
      fy: Math.round(signal.fy * 1000) / 1000,
      click: signal.click
    });
    return;
  }
  if (liveSession) noteLive(liveSession, true);
}

/** A chat's question card went up: a phone away from that chat can say so. */
export function phonePreviewNoteAsk(session: string): void {
  if (session && phonePreviewAuto()) void sendLive("ask", { session });
}

/**
 * A chat's answer ended. Every phone hears it (its "Tell me when done"), and
 * the phone's preview window for that chat closes a moment later.
 */
export function phonePreviewRunEnded(session: string, kind?: string): void {
  if (!session) return;
  running.delete(session);
  if (shownFor === session) shownFor = "";
  if (!phonePreviewAuto()) return;
  void sendLive("done", { session, failed: kind === "error" });
  if (!live() || session !== liveSession) return;
  window.clearTimeout(endTimers.get(session));
  endTimers.set(
    session,
    window.setTimeout(() => {
      endTimers.delete(session);
      void sendLive("preview", { session, on: false, ended: true, replay: (replays.get(session)?.length ?? 0) > 1 });
    }, END_GRACE_MS)
  );
}

// ── pictures ──────────────────────────────────────────────────────────────

/**
 * Let a phone watch. Only its watch command does this: that command carries
 * the phone's own device key, which the pictures channel's hellos do not.
 */
function addViewer(device: string, size: "mini" | "full"): void {
  if (!device) return;
  viewers.set(device, { size, at: Date.now() });
  rewatchAskedAt.delete(device);
  // A phone that just joined gets the picture now, not at the next change.
  lastSent = "";
  startLoop();
}

/**
 * A watching phone's hello keeps a phone the desk let in. One the desk does
 * not know (the desk restarted, say) is asked to send its watch command again.
 */
function onHello(payload: any): void {
  const device = String(payload?.device ?? "");
  if (!device) return;
  const viewer = viewers.get(device);
  if (!viewer) {
    if (!live() || Date.now() - (rewatchAskedAt.get(device) ?? 0) < REWATCH_MS) return;
    // Made-up device names must not grow this without end.
    if (rewatchAskedAt.size > 50) rewatchAskedAt.clear();
    rewatchAskedAt.set(device, Date.now());
    void framesChannel?.send({ type: "broadcast", event: "rewatch", payload: { device } }).catch(() => {});
    return;
  }
  viewer.at = Date.now();
  if (payload?.need) lastSent = "";
  startLoop();
}

function wantedWidth(): number {
  for (const viewer of viewers.values()) if (viewer.size === "full") return FULL_WIDTH;
  return MINI_WIDTH;
}

function setPill(on: boolean): void {
  if (!on) {
    pill?.remove();
    pill = null;
    return;
  }
  if (pill) return;
  pill = document.createElement("div");
  pill.className = "screen-pill preview-pill";
  pill.textContent = "Your phone is watching the preview";
  document.body.appendChild(pill);
}

function driving(): boolean {
  return Date.now() - lastDriveAt < DRIVING_MS;
}

/** Capture now and then: for watching phones, and for the replay while the AI works. */
function startLoop(): void {
  if (loop !== undefined) return;
  loop = window.setInterval(() => void tick(), TICK_MS);
  void tick();
}

function ensureRecording(): void {
  if (live()) startLoop();
}

function stopLoop(): void {
  if (loop !== undefined) window.clearInterval(loop);
  loop = undefined;
}

function stopWatching(): void {
  viewers.clear();
  shownFor = "";
  setPill(false);
  if (!driving()) stopLoop();
}

async function capture(width: number): Promise<ScreenFrame | null> {
  const view = panel?.phoneView() ?? null;
  // A desk dialog over the window (the pairing code, say) is the desk's own.
  if (!view || panel?.phoneCovered()) return null;
  return api.previewShot({
    rect: view.rect,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    stage: view.stage,
    maxWidth: width
  });
}

async function sendNote(text: string): Promise<void> {
  if (text === note) return;
  note = text;
  const channel = await ensureFrames();
  await channel?.send({ type: "broadcast", event: "state", payload: { note: text, session: liveSession } }).catch(() => {});
}

async function tick(): Promise<void> {
  if (capturing) return;
  const now = Date.now();
  for (const [device, viewer] of viewers) if (now - viewer.at > VIEWER_TIMEOUT_MS) viewers.delete(device);
  const watching = viewers.size > 0 && live();
  const recording = live() && driving() && !!liveSession;
  setPill(watching);
  if (!watching && !recording) {
    stopLoop();
    return;
  }
  capturing = true;
  try {
    const width = watching ? wantedWidth() : MINI_WIDTH;
    if (!watching && now - lastRecordAt < RECORD_MS) return;
    const frame = await capture(width);
    if (!frame) {
      if (watching) {
        await sendNote(
          panel?.phoneStatus().open
            ? "The preview is busy on your computer. It comes back by itself."
            : "The preview window is closed on your computer. It opens again when the AI uses it."
        );
      }
      return;
    }
    if (watching) await sendNote("");
    if (recording && now - lastRecordAt >= RECORD_MS) {
      lastRecordAt = now;
      // Full-screen pictures are too big to keep; the replay takes small ones.
      const small = width === MINI_WIDTH ? frame : await capture(MINI_WIDTH).catch(() => null);
      // Only while the window shows that chat: another chat's work is not its replay.
      if (small && panel?.viewedChat() === liveSession) keepReplay(liveSession, small);
    }
    if (!watching) return;
    if (frame.data === lastSent && now - lastSentAt < RESEND_MS) return;
    lastSent = frame.data;
    lastSentAt = now;
    const channel = await ensureFrames();
    if (channel) await sendPicture(channel, "frame", frame, { session: liveSession });
  } catch {
    /* one missed picture; the next tick tries again */
  } finally {
    capturing = false;
  }
}

async function sendPicture(
  channel: RealtimeChannel,
  event: string,
  frame: { data: string; width: number; height: number },
  extra: Record<string, unknown>
): Promise<void> {
  const parts = Math.max(1, Math.ceil(frame.data.length / CHUNK));
  const id = ++seq;
  for (let part = 0; part < parts; part += 1) {
    await channel.send({
      type: "broadcast",
      event,
      payload: {
        ...extra,
        seq: id,
        part,
        of: parts,
        width: frame.width,
        height: frame.height,
        data: frame.data.slice(part * CHUNK, (part + 1) * CHUNK)
      }
    });
  }
}

function keepReplay(session: string, frame: ScreenFrame): void {
  let list = replays.get(session);
  if (!list) {
    list = [];
    replays.set(session, list);
    while (replays.size > REPLAYS_KEPT) replays.delete(replays.keys().next().value as string);
  }
  const last = list[list.length - 1];
  // A page that did not move adds nothing to watch.
  if (last && last.data === frame.data) return;
  list.push({ at: Date.now(), data: frame.data, width: frame.width, height: frame.height });
  if (list.length > REPLAY_MAX) list.splice(0, list.length - REPLAY_MAX);
}

async function sendReplay(session: string): Promise<RemoteCommandResult> {
  const list = replays.get(session) ?? [];
  if (list.length < 2) return { ok: false, error: "There is nothing to replay for this chat yet." };
  const channel = await ensureFrames();
  if (!channel) return { ok: false, error: "The replay could not reach the server." };
  const pictures = list.slice();
  for (let index = 0; index < pictures.length; index += 1) {
    const picture = pictures[index];
    await sendPicture(channel, "replay", picture, {
      session,
      index,
      count: pictures.length,
      ms: index ? picture.at - pictures[index - 1].at : 0
    });
    // About ten pictures a second keeps under the server's message pace.
    await new Promise((done) => window.setTimeout(done, 90));
  }
  return { ok: true };
}

// ── the phone's commands ──────────────────────────────────────────────────

/** The phone's `screen` command with a `preview-*` action. */
export async function phonePreviewAction(action: string, payload: any): Promise<RemoteCommandResult> {
  if (!phonePreviewAuto()) {
    return { ok: false, error: "The live preview is switched off on your computer (Phone access)." };
  }
  if (!panel) return { ok: false, error: "The preview window is not ready yet." };
  switch (action) {
    case "preview-watch": {
      const channel = await ensureFrames();
      if (!channel) return { ok: false, error: "The live preview could not reach the server." };
      addViewer(String(payload?.device ?? ""), payload?.size === "full" ? "full" : "mini");
      showWatched(liveSession);
      return { ok: true };
    }
    case "preview-unwatch":
      viewers.delete(String(payload?.device ?? ""));
      if (!viewers.size) stopWatching();
      return { ok: true };
    case "preview-replay":
      return sendReplay(typeof payload?.session === "string" ? payload.session : liveSession);
    case "preview-pause":
      panel.pauseFromPhone();
      return { ok: true };
    case "preview-resume":
      panel.resumeControl();
      return { ok: true };
    case "preview-input":
      return input(payload);
    case "preview-device": {
      const width = Number(payload?.width);
      const height = Number(payload?.height);
      const size = payload?.desktop ? null : Number.isFinite(width) && Number.isFinite(height) ? { width, height } : null;
      if (!payload?.desktop && !size) return { ok: false, error: "The phone did not say its screen size." };
      const done = await panel.phoneDevice(size);
      return done ? { ok: true } : { ok: false, error: "This computer has no phone view to offer." };
    }
    case "preview-lan":
      return lanLink(!!payload?.close);
    default:
      return { ok: false, error: "That action is not available from a phone yet." };
  }
}

/** "Take the wheel": the owner's own tap, typing, key or scroll on the page. */
async function input(payload: any): Promise<RemoteCommandResult> {
  const kind = String(payload?.kind ?? "");
  if (kind !== "tap" && kind !== "type" && kind !== "key" && kind !== "scroll") {
    return { ok: false, error: "The phone sent an input this computer does not know." };
  }
  // The AI stays out of the way while the owner's hands are on the page.
  if (!panel!.phoneStatus().paused) panel!.pauseFromPhone();
  try {
    if (kind === "tap" || kind === "scroll") {
      const spot = panel!.pagePointAt(Number(payload?.fx), Number(payload?.fy));
      if (!spot) return { ok: false, error: "Only a web page in the preview can be tapped from the phone." };
      // A scroll is a flick, not a jump to the end of a long page.
      const dy = Math.max(-5000, Math.min(5000, Number(payload?.dy) || 0));
      await api.paneBrowserRemoteInput(kind, { ...spot, dy: dy || undefined });
    } else {
      const text = String(payload?.text ?? "").slice(0, 2000);
      if (!text) return { ok: false, error: "Nothing to type." };
      await api.paneBrowserRemoteInput(kind, { text });
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error instanceof Error ? error.message : error) };
  }
}

/** "Open on my phone": a 30-minute Wi-Fi link to the page the preview shows. */
async function lanLink(close: boolean): Promise<RemoteCommandResult> {
  if (close) {
    await api.lanLinkClose().catch(() => {});
    void sendLive("lan", { url: null });
    return { ok: true };
  }
  const url = panel!.phoneStatus().url;
  if (!url) return { ok: false, error: "The preview is not showing a page right now." };
  try {
    const link = await api.lanLinkOpen(url);
    await sendLive("lan", { url: link.url, expiresAt: link.expiresAt });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error instanceof Error ? error.message : error) };
  }
}
