// "See your PC": streams a screen or a window to the paired phone.
//
// Frames are captured in Rust (Windows Graphics Capture), downscaled and
// JPEG-encoded there, then broadcast in pieces over a realtime channel named
// for this machine. Nothing is stored: the phone paints the newest frame and
// the older one is already gone. The stream is phone-driven - a `screen`
// command starts and stops it - and it also stops on its own when the viewer
// stops saying hello, so a closed phone tab can never leave it running.
//
// What travels on the channel (remote-screen-<desktopId>), desk to phone:
//   "frame"  { seq, part, of, width, height, pointer?, data }
//            One whole JPEG: `data` pieces joined in part order make a
//            data:image/jpeg URL. A frame that matches the last one sent is
//            skipped, with one kept every 10 s.
//   "tiles"  { seq, part, of, width, height, full, pointer?, data }
//            Only what changed, for a phone that asked (below). `seq` counts
//            tile updates alone, +1 each, so a phone sees a lost one. `data`
//            pieces joined in part order make entries "x,y,w,h,<base64 JPEG>"
//            separated by ";" (picture pixels; base64 has neither "," nor
//            ";"). `full` = one entry covering the whole picture, which the
//            phone starts over from. No entries = only the pointer moved.
//   pointer  { fx, fy }: the system pointer as fractions of the picture
//            (left/top = 0), present while it is over the source.
//   sealed   While a phone is in control (phone-control.ts), every "frame"
//            and "tiles" message also carries { sid, iv }: its `data` is the
//            base64 AES-GCM ciphertext (session key, fresh 12-byte iv per
//            part) of the JSON string that part would have carried, so only
//            the phone in control sees the screen it steers. Parts open one
//            by one, then join as above. Control starting or ending sends a
//            whole picture next; with no session, pictures are plain.
// Phone to desk:
//   "viewer" { at, tiles?: true, full?: true }  the hello, every few seconds.
//            tiles: true (sent only when the catalog lists "screen-tiles")
//            asks for "tiles" instead of "frame"; any hello without it from
//            the last 25 s means a phone that paints only frames is
//            watching, and everyone gets frames. full: true asks for the
//            whole picture next (a phone that lost a piece).
//   "bye"    {}  the view closed.
//
// Glances, for the phone's Computers page (a `screen` command, action "peek"):
//   "peek"   { seq, part, of, width, height, data }  desk to phone: the main
//            screen, small, every 2 s while a phone keeps asking; pieces
//            join as for "frame". { busy: "control" } instead while a phone
//            is in control: no picture leaves while someone steers.
//   "peek-viewer" { at }  phone to desk, every few seconds; silence for 12 s
//            or a "peek-bye" {} ends the glances. The pill says so meanwhile.
//
// Pace: a base rate as the phone asked; up to 5 pictures a second for 3 s
// after each "hm-screen-boost" (a phone tap or key), small and quick while
// they keep coming, then one sharp picture once they settle.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { cloud } from "./cloud";
import { api, type ScreenFrame, type ScreenSource, type ScreenTiles } from "./ipc";
import type { PhonePanelView } from "./components/preview-panel";
import { remoteDesktopId } from "./remote";
import { sealEvent } from "./phone-control-rules";

export type ScreenShareResult = { ok: true } | { ok: false; error: string };

/** The app's own preview window, listed above the screens and windows. */
const PANE_SOURCE: ScreenSource = {
  id: "app:preview",
  label: "Preview window",
  kind: "app",
  width: 0,
  height: 0
};

/** What the screen share needs from the preview window to show it. */
export interface PhonePanelSource {
  /** Where the window is right now, or null while it is closed. */
  view(): PhonePanelView | null;
  /** Bring one of its tabs forward; false once that tab is gone. */
  focus(id: string): boolean;
}

/** Characters of base64 per broadcast; small enough for any transport. */
const CHUNK = 48_000;
/** Plain characters per sealed part: base64 of the ciphertext grows by 4/3, back to about CHUNK. */
const SEALED_CHUNK = 36_000;
/** A stream survives this long without a hello from the phone. */
const VIEWER_TIMEOUT_MS = 25_000;
/** How often the watchdog looks at that clock. */
const WATCHDOG_MS = 6_000;
/** The quick pace after a phone tap or key: 5 pictures a second ... */
const BOOST_TICK_MS = 200;
/** ... for this long after the last one ... */
const BOOST_MS = 3_000;
/** ... small and blurry until they stop for this long, then sharp. */
const SETTLE_MS = 600;
/** A picture identical to the last still goes this often, so a phone knows the line is up. */
const KEEPALIVE_MS = 10_000;
/** Glances: one small picture of the main screen this often, at this size. */
const PEEK_MS = 2_000;
const PEEK_WIDTH = 480;
const PEEK_QUALITY = 40;
/** Glances stop this long after the last phone hello. */
const PEEK_TIMEOUT_MS = 12_000;
const GLANCE_PILL = "Your phone is glancing at this screen";

let channel: RealtimeChannel | null = null;
let channelReady: Promise<RealtimeChannel> | null = null;
let loop: number | undefined;
let watchdog: number | undefined;
let seq = 0;
let capturing = false;
let streaming = false;
let lastViewer = 0;
let source = "";
let fps = 1;
let maxWidth = 1280;
let quality = 60;
let pill: HTMLElement | null = null;
let panel: PhonePanelSource | null = null;
/** The last note sent about a stream that cannot show anything right now. */
let lastNote = "";
/** The tab strip as last broadcast, so a change is sent once, not per frame. */
let lastTabs = "";
/** Consecutive ticks where capture threw; a few in a row end the stream. */
let captureMisses = 0;

/** The last capture error, so a stream that gives up can name its cause. */
let lastMiss = "";
/** The sources as last listed for the phone, for "Follow the AI". */
let listedSources: ScreenSource[] = [];
let listedAt = 0;
/** One re-read of the sources at a time, however many steps ask. */
let relisting: Promise<void> | null = null;
/** Where the last step said the AI works: the one place a "follow" start may go. */
let lastStepSource: string | undefined;
/** Counts steps, so a slow older one never lands after a newer one. */
let stepSeq = 0;
/** When the next tick is due, so a boost only pulls a slow one closer. */
let nextTickAt = 0;
/** The last "hm-screen-boost": a phone tap or key just landed. */
let boostAt = 0;
/** The last hello asking for tiles, and the last one that did not. */
let tilesAskedAt = 0;
let framesAskedAt = 0;
/** A phone lost a piece (or tiles just began): the whole picture goes next. */
let wantFull = false;
/** Whether the last tick sent tiles, so a switch back to tiles starts whole. */
let sentTiles = false;
let tileSeq = 0;
/** The last frame sent, so an unchanged screen costs nothing. */
let lastFrameKey = "";
let lastFrameAt = 0;
/** The pointer as last sent with tiles. */
let lastPointer = "";
/** The phone in control right now ("hm-control-session"): only its stop counts. */
let controlDevice: string | null = null;
/** The live control session's key: pictures are sealed with it while it lasts. */
let sealWith: { sid: string; key: CryptoKey } | null = null;
/** Glances (the phone's Computers page): their timer, last hello, and last picture. */
let peekTimer: number | undefined;
let lastPeeker = 0;
let peekSeq = 0;
let peekBusy = false;
let peekKey = "";
let peekAt = 0;

window.addEventListener("hm-screen-boost", () => {
  boostAt = Date.now();
  if (streaming) schedule(nextTickAt - boostAt > BOOST_TICK_MS ? 0 : nextTickAt - boostAt);
});
window.addEventListener("hm-control-session", (event) => {
  const detail = (event as CustomEvent).detail;
  const device = detail?.device;
  controlDevice = typeof device === "string" && device ? device : null;
  const next =
    controlDevice && typeof detail?.sid === "string" && detail?.key instanceof CryptoKey
      ? { sid: detail.sid as string, key: detail.key as CryptoKey }
      : null;
  if (next?.sid !== sealWith?.sid) {
    // Phones that could not open the last pictures start over from a whole one.
    wantFull = true;
    lastFrameKey = "";
  }
  sealWith = next;
});

/** Point the share at the app's own preview window, or take that source away. */
export function setPhonePanelSource(next: PhonePanelSource | null): void {
  panel = next;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, number));
}

function setPill(active: boolean, text = "Your phone is viewing this screen"): void {
  if (active) {
    if (!pill) {
      pill = document.createElement("div");
      pill.className = "screen-pill";
      document.body.appendChild(pill);
    }
    pill.textContent = text;
    return;
  }
  if (pill) {
    pill.remove();
    pill = null;
  }
}

async function ensureChannel(): Promise<RealtimeChannel> {
  const id = remoteDesktopId();
  if (!id) throw new Error("Log in on this computer first.");
  if (channel && channelReady) return channelReady;
  // Private: only the account that owns this PC may watch or steer it.
  const opened = cloud.channel(`remote-screen-${id}`, { config: { private: true } });
  // The phone's hello keeps the stream alive; silence ends it.
  opened
    .on("broadcast", { event: "viewer" }, (message) => {
      lastViewer = Date.now();
      if (message.payload?.tiles === true) {
        tilesAskedAt = lastViewer;
        if (message.payload?.full === true) wantFull = true;
      } else framesAskedAt = lastViewer;
    })
    .on("broadcast", { event: "bye" }, () => {
      // Another phone closing its view must not cut the controlling one's picture.
      if (!controlDevice) lastViewer = 0;
    })
    .on("broadcast", { event: "peek-viewer" }, () => {
      lastPeeker = Date.now();
    })
    .on("broadcast", { event: "peek-bye" }, () => {
      // Another phone still looking asks again within seconds.
      lastPeeker = 0;
    });
  channel = opened;
  channelReady = new Promise<RealtimeChannel>((resolve, reject) => {
    opened.subscribe((status) => {
      if (status === "SUBSCRIBED") resolve(opened);
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        reject(new Error("The live view could not reach the server."));
      }
    });
  });
  try {
    return await channelReady;
  } catch (error) {
    channel = null;
    channelReady = null;
    throw error;
  }
}

async function broadcast(event: string, payload: unknown): Promise<void> {
  const opened = channel;
  if (!opened) return;
  try {
    await opened.send({ type: "broadcast", event, payload });
  } catch {
    /* a missed note is not a failed stream; the next tick tries again */
  }
}

async function sendFrame(opened: RealtimeChannel, frame: ScreenFrame): Promise<void> {
  const data = frame.data;
  // An unchanged screen costs nothing, but one picture still goes every 10 s.
  // shortcut: a pointer that moved over a still screen waits for the next change or keepalive; tiles carry it alone.
  const key = `${source}|${data}`;
  if (key === lastFrameKey && Date.now() - lastFrameAt < KEEPALIVE_MS) return;
  lastFrameKey = key;
  lastFrameAt = Date.now();
  await sendParts(opened, "frame", ++seq, data, {
    width: frame.width,
    height: frame.height,
    ...(frame.pointer ? { pointer: frame.pointer } : {})
  });
}

/** One message's text in CHUNK-sized parts, each carrying `extra`; sealed while a phone is in control. */
async function sendParts(
  opened: RealtimeChannel,
  event: string,
  id: number,
  data: string,
  extra: Record<string, unknown>
): Promise<void> {
  // Read once: a message never mixes plain and sealed parts.
  const seal = sealWith;
  const size = seal ? SEALED_CHUNK : CHUNK;
  const parts = Math.max(1, Math.ceil(data.length / size));
  for (let part = 0; part < parts; part += 1) {
    const piece = data.slice(part * size, (part + 1) * size);
    const body = seal ? await sealEvent(seal.key, piece).then(({ iv, ct }) => ({ sid: seal.sid, iv, data: ct })) : { data: piece };
    await opened.send({ type: "broadcast", event, payload: { seq: id, part, of: parts, ...extra, ...body } });
  }
}

/** The changed tiles (see the top of this file); nothing at all when nothing changed. */
async function sendTiles(opened: RealtimeChannel, update: ScreenTiles): Promise<void> {
  const pointer = update.pointer ? `${update.pointer.fx},${update.pointer.fy}` : "";
  if (!update.tiles.length && pointer === lastPointer) return;
  lastPointer = pointer;
  const data = update.tiles.map((tile) => `${tile.x},${tile.y},${tile.w},${tile.h},${tile.data}`).join(";");
  await sendParts(opened, "tiles", ++tileSeq, data, {
    width: update.width,
    height: update.height,
    full: update.full,
    ...(update.pointer ? { pointer: update.pointer } : {})
  });
}

/** Tiles go only while every phone watching asked for them; the preview window has none. */
function tilesWanted(): boolean {
  return tilesAskedAt > 0 && !source.startsWith("app:") && Date.now() - framesAskedAt > VIEWER_TIMEOUT_MS;
}

/** Run the next tick after `delay` ms (replacing the one waiting). */
function schedule(delay: number): void {
  if (loop !== undefined) window.clearTimeout(loop);
  nextTickAt = Date.now() + Math.max(0, delay);
  loop = window.setTimeout(() => {
    loop = undefined;
    void tick().finally(() => {
      if (!streaming || loop !== undefined) return;
      // Quick for 3 s after a phone tap or key, then the asked-for pace.
      const boosted = Date.now() - boostAt < BOOST_MS;
      schedule(boosted ? BOOST_TICK_MS : Math.max(BOOST_TICK_MS, Math.round(1000 / fps)));
    });
  }, Math.max(0, delay));
}

async function tick(): Promise<void> {
  if (!streaming || capturing) return;
  const opened = channel;
  if (!opened) return;
  capturing = true;
  try {
    // While taps keep coming: small, blurry and quick. Once they settle the
    // next picture is sharp again (tiles re-send what went blurry).
    const quick = Date.now() - boostAt < SETTLE_MS;
    const sharpness = quick ? Math.max(30, quality - 20) : quality;
    if (source.startsWith("app:")) {
      sentTiles = false;
      await paneTick(opened, quick ? Math.max(480, Math.round(maxWidth * 0.6)) : maxWidth);
    } else if (tilesWanted()) {
      // Same width either way: a new width is a new tile grid, a whole picture.
      const full = wantFull || !sentTiles;
      const update = await api.screenTiles(source, maxWidth, sharpness, full);
      if (full) wantFull = false;
      sentTiles = true;
      await sendTiles(opened, update);
    } else {
      sentTiles = false;
      const width = quick ? Math.max(480, Math.round(maxWidth * 0.6)) : maxWidth;
      await sendFrame(opened, await api.screenFrame(source, width, sharpness));
    }
    captureMisses = 0;
    lastMiss = "";
  } catch (error) {
    // A window closing under the stream is a gap, not an end. A screen that
    // cannot be captured at all is worth saying out loud, though: silence
    // would look exactly like a phone that shows nothing. The capture's own
    // words ride along, trimmed, so a failure names its cause.
    captureMisses += 1;
    lastMiss = (error instanceof Error ? error.message : String(error))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    if (captureMisses >= 3) {
      stopStream();
      const detail = lastMiss.replace(/[.\s]+$/, "");
      await broadcast("state", {
        streaming: false,
        source,
        reason: detail
          ? `The screen could not be captured on your computer (${detail}). Try again, or pick another source.`
          : "The screen could not be captured on your computer. Try again, or pick another source."
      });
    }
  } finally {
    capturing = false;
  }
}

/** One frame of the app's own preview window, plus its tab strip. */
async function paneTick(opened: RealtimeChannel, width: number): Promise<void> {
  const view = panel?.view() ?? null;
  if (!view) {
    await note(
      "The preview window is closed on your computer. Open it there and this view comes back."
    );
    return;
  }
  await note("");
  const signature = view.tabs
    .map((tab) => `${tab.id}:${tab.active ? "1" : "0"}:${tab.label}`)
    .join("|");
  if (signature !== lastTabs) {
    lastTabs = signature;
    await broadcast("state", { streaming: true, source, tabs: view.tabs });
  }
  const frame = await api.previewShot({
    rect: view.rect,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    stage: view.stage,
    maxWidth: width
  });
  await sendFrame(opened, frame);
}

/**
 * Say once that the window cannot be shown right now, and once when it can
 * again. The phone keeps the viewer open with the note in its status line.
 */
async function note(text: string): Promise<void> {
  if (text === lastNote) return;
  lastNote = text;
  if (!text) {
    // Coming back re-sends the tab strip, which may have changed unseen.
    lastTabs = "";
    await broadcast("state", { streaming: true, source });
    return;
  }
  await broadcast("state", { streaming: false, source, reason: text });
}

function stopLoop(): void {
  if (loop !== undefined) {
    window.clearTimeout(loop);
    loop = undefined;
  }
  if (watchdog !== undefined) {
    window.clearInterval(watchdog);
    watchdog = undefined;
  }
}

/** Stop the stream, glances and all, and take the pill away. Safe to call when nothing runs. */
export function stopScreenShare(): void {
  if (peekTimer !== undefined) window.clearInterval(peekTimer);
  peekTimer = undefined;
  lastPeeker = 0;
  stopStream();
}

/** Stop the stream; glances still running keep the channel and their pill. */
function stopStream(): void {
  const wasStreaming = streaming;
  streaming = false;
  stopLoop();
  // The goodbye is written before the channel goes: broadcast() reads the
  // channel synchronously, so the note still travels.
  const goodbye = wasStreaming ? broadcast("state", { streaming: false }) : Promise.resolve();
  if (peekTimer !== undefined) {
    setPill(true, GLANCE_PILL);
    return;
  }
  setPill(false);
  closeChannel(goodbye);
}

function closeChannel(goodbye: Promise<unknown>): void {
  // The channel belongs to the account that opened it, so it goes with the
  // stream. Kept, the next sign-in would still be publishing screen frames on
  // the previous account's channel, where anything watching that name -
  // including the wrong account - would receive them.
  const opened = channel;
  channel = null;
  channelReady = null;
  if (opened) {
    void goodbye
      .catch(() => undefined)
      .then(() => void cloud.removeChannel(opened));
  }
}

/** The phone's `screen` command: sources, start, stop, panel tabs. */
export async function screenShareAction(action: string, payload: any): Promise<ScreenShareResult> {
  try {
    if (action === "stop") {
      // While a phone is in control, only that phone may close the picture it steers by.
      if (controlDevice && payload?.device !== controlDevice) return { ok: true };
      stopStream();
      return { ok: true };
    }
    if (action === "peek") return await startPeek();
    if (action === "panel-tab") {
      const id = typeof payload?.tab === "string" ? payload.tab : "";
      const known = id ? panel?.focus(id) ?? false : false;
      return known ? { ok: true } : { ok: false, error: "That tab is not open any more." };
    }
    const sources = await api.screenSources().catch(() => []);
    // The app's own preview window leads the list: it is the one source that
    // always exists, and it is where a project shows itself.
    const listed: ScreenSource[] = panel ? [PANE_SOURCE, ...sources] : sources;
    listedSources = listed;
    listedAt = Date.now();
    await ensureChannel();
    if (action === "sources") {
      await broadcast("sources", { sources: listed });
      return { ok: true };
    }

    const wanted = typeof payload?.source === "string" ? payload.source : "";
    // Only a place this PC lists (or the main screen) ...
    if (wanted && !listed.some((item) => item.id === wanted)) {
      return { ok: false, error: "That screen or window is not open any more." };
    }
    // ... and a move Follow AI made only to where this PC said the AI works:
    // a forged step on the channel must not steer the view to another window.
    if (payload?.follow === true && wanted !== lastStepSource) {
      return { ok: false, error: "The AI is not working there." };
    }
    source = wanted;
    fps = clampNumber(payload?.fps, 1, 0.5, 5);
    maxWidth = Math.round(clampNumber(payload?.maxWidth, 1280, 480, 1920));
    quality = Math.round(clampNumber(payload?.quality, 60, 30, 85));

    stopLoop();
    streaming = true;
    lastNote = "";
    lastTabs = "";
    captureMisses = 0;
    // A new start always opens with a whole picture.
    lastFrameKey = "";
    lastPointer = "";
    wantFull = true;
    if (payload?.tiles === true) tilesAskedAt = Date.now();
    // A generous first hello window: the phone is still setting up its view.
    lastViewer = Date.now();
    setPill(
      true,
      source.startsWith("app:")
        ? "Your phone is viewing the preview window"
        : "Your phone is viewing this screen"
    );
    watchdog = window.setInterval(() => {
      if (!streaming) return;
      if (!remoteDesktopId()) {
        stopStream();
        return;
      }
      if (Date.now() - lastViewer > VIEWER_TIMEOUT_MS) stopStream();
    }, WATCHDOG_MS);
    await broadcast("sources", { sources: listed });
    await broadcast("state", { streaming: true, source, fps, quality });
    schedule(0);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error instanceof Error ? error.message : error) };
  }
}

// ── glances, for the phone's Computers page ────────────────────────────────

async function startPeek(): Promise<ScreenShareResult> {
  await ensureChannel();
  lastPeeker = Date.now();
  if (peekTimer === undefined) {
    peekKey = "";
    peekTimer = window.setInterval(() => void peekTick(), PEEK_MS);
    void peekTick();
  }
  if (!streaming) setPill(true, GLANCE_PILL);
  return { ok: true };
}

function stopPeek(): void {
  if (peekTimer !== undefined) window.clearInterval(peekTimer);
  peekTimer = undefined;
  lastPeeker = 0;
  if (streaming) return;
  setPill(false);
  closeChannel(Promise.resolve());
}

async function peekTick(): Promise<void> {
  if (Date.now() - lastPeeker > PEEK_TIMEOUT_MS || !remoteDesktopId()) {
    stopPeek();
    return;
  }
  const opened = channel;
  if (!opened || peekBusy) return;
  if (controlDevice) {
    await broadcast("peek", { busy: "control" });
    return;
  }
  peekBusy = true;
  try {
    const frame = await api.screenFrame("", PEEK_WIDTH, PEEK_QUALITY);
    // An unchanged screen costs nothing, but one picture still goes every 10 s.
    if (frame.data === peekKey && Date.now() - peekAt < KEEPALIVE_MS) return;
    peekKey = frame.data;
    peekAt = Date.now();
    // Control may have begun during the capture: then this picture stays here.
    if (controlDevice) return;
    const id = ++peekSeq;
    const parts = Math.max(1, Math.ceil(frame.data.length / CHUNK));
    for (let part = 0; part < parts; part += 1) {
      const data = frame.data.slice(part * CHUNK, (part + 1) * CHUNK);
      const payload = { seq: id, part, of: parts, width: frame.width, height: frame.height, data };
      await opened.send({ type: "broadcast", event: "peek", payload });
    }
  } catch {
    /* a missed glance; the next tick tries again */
  } finally {
    peekBusy = false;
  }
}

// ── following the AI ───────────────────────────────────────────────────────

/** Desktop steps that act on (or look at) the real screen. */
function onTheScreen(name: string, args: any): boolean {
  return name.startsWith("desktop_") || (name === "take_screenshot" && args?.target === "screen");
}

/** The source showing where a step works: a window it names, a screen it
 *  names, the main screen, or the app's own preview window. */
async function sourceForStep(name: string, args: any): Promise<string | undefined> {
  if (name.startsWith("browser_") || name.startsWith("preview_")) {
    // A browser step aimed at the user's own Chrome works there, not in the preview window.
    if (args?.target === "chrome") return undefined;
    return panel ? PANE_SOURCE.id : undefined;
  }
  if (!onTheScreen(name, args)) return undefined;
  const steps: any[] = Array.isArray(args?.steps) ? args.steps : [];
  // A window it names; a program it launches or focuses names one too. A
  // click's own target is a button, never a window.
  const opens = (action: unknown) => action === "launch" || action === "focus";
  const named = [
    args?.window,
    opens(name.slice("desktop_".length)) ? args?.target : undefined,
    ...steps.map((step) => step?.window ?? (opens(step?.action) ? step?.target : undefined))
  ].find(
    (value) => typeof value === "string" && value.trim().length > 1
  ) as string | undefined;
  if (named) {
    const wanted = named.trim().toLowerCase();
    // The best match wins: the whole title, then its start, then any part.
    const find = () => {
      const windows = listedSources.filter((item) => item.kind === "window");
      const label = (item: ScreenSource) => item.label.replace(/^window:\s*/i, "").toLowerCase();
      return (
        windows.find((item) => label(item) === wanted) ??
        windows.find((item) => label(item).startsWith(wanted)) ??
        windows.find((item) => label(item).includes(wanted))
      );
    };
    let hit = find();
    // A window the AI just opened is not in the list yet: read it again, now and then.
    if (!hit && Date.now() - listedAt > 5_000) {
      relisting ??= api
        .screenSources()
        .then(async (fresh) => {
          listedSources = panel ? [PANE_SOURCE, ...fresh] : fresh;
          listedAt = Date.now();
          await broadcast("sources", { sources: listedSources });
        })
        .catch(() => {})
        .finally(() => {
          relisting = null;
        });
      await relisting;
      hit = find();
    }
    if (hit) return hit.id;
  }
  const screen = typeof args?.screen === "string" ? args.screen.trim() : "";
  const monitors = listedSources.filter((item) => item.kind === "monitor");
  const index = /^\d+$/.test(screen) ? Number(screen) - 1 : -1;
  // "" is the main screen, the phone's own first choice.
  if (index === 0) return "";
  if (index > 0 && monitors[index]) return monitors[index].id;
  // A step that names no place (a click, a key) stays where the view is.
  return undefined;
}

/**
 * A step the AI just started, told to a phone that is watching: a caption of
 * what it does, and where it does it, so the phone can follow it there (the
 * phone decides; "Follow AI" is its own switch). Nothing goes out while no
 * phone watches.
 */
export function screenShareNoteStep(name: string, args: any, caption: string): void {
  if (!streaming || !channel) return;
  const seq = ++stepSeq;
  void sourceForStep(name, args)
    .catch(() => undefined)
    .then((where) => {
      if (!streaming || seq !== stepSeq) return;
      if (where !== undefined) lastStepSource = where;
      void broadcast("step", {
        caption: caption.replace(/\s+/g, " ").trim().slice(0, 140),
        ...(where === undefined ? {} : { source: where })
      });
    });
}
