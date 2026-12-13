/**
 * Freeze and lag reports.
 *
 * Long chats freeze or lag on some clients' PCs and not on others, so the
 * cause has to be read off the PCs it happens on. Three things are reported
 * to the server (report_perf), numbers only - never chat text, titles, paths
 * or ids:
 *
 *   freeze     the window watchdog reloaded a stuck window (sent by the fresh
 *              page, with the watchdog's own record of the page before it)
 *   stall      the page saw itself blocked for STALL_MS or more. Stalls are
 *              bundled: at most one report every REPORT_EVERY_MS, carrying
 *              how many there were, the worst, and the page at the worst one
 *   slow_stop  Stop took more than SLOW_STOP_MS to settle
 *   report_failed  a usage report could not reach the account (bundled
 *              like stalls, with the last error's words): a PC whose reports
 *              keep failing is refused by the gateway once enough goes
 *              unreported, and that refusal is what clients saw as "busy"
 *   host_stall the window's own thread (the one that takes every click and
 *              scroll) answered late: no page-side measure can see that one,
 *              so the app measures it itself (watchdog.rs) and the page
 *              passes it on, bundled like stalls
 *
 * Each report says what the page looked like - elements, memory, messages and
 * diagrams on screen, the model, the effects setting, the screen - and which
 * graphics adapter the page draws with, since a page drawn without the
 * graphics card is a prime suspect for lag that only some PCs have.
 */

import { getVersion } from "@tauri-apps/api/app";
import { cloud, currentSession, onUsageReportFailed } from "./cloud";
import { api } from "./ipc";

/** A block of the page at least this long counts as a stall. */
const STALL_MS = 1_500;
/** Longer than this between two ticks is a sleeping PC, not a stall. */
const SLEEP_MS = 60_000;
/** Stalls are bundled into one report per this long, at most. */
const REPORT_EVERY_MS = 10 * 60_000;
/** Stop taking longer than this to settle is reported. */
export const SLOW_STOP_MS = 5_000;
/** The page's clock: how often it ticks. */
const TICK_MS = 250;

type Kind = "freeze" | "stall" | "slow_stop" | "host_stall" | "report_failed";

/** What the app knows that the page does not: the model on screen. */
let modelOnScreen: () => string | null = () => null;

let version = "";
void getVersion()
  .then((value) => (version = value))
  .catch(() => {});

let adapter: string | null | undefined;

/**
 * The graphics adapter the page draws with, as WebGL names it. "SwiftShader",
 * "Basic Render Driver" or a missing answer mean drawing without the card.
 */
function graphicsAdapter(): string | null {
  if (adapter !== undefined) return adapter;
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (!gl) return (adapter = "no webgl");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    adapter = String(name ?? "").slice(0, 160) || null;
  } catch {
    adapter = null;
  }
  return adapter;
}

/** The page right now, in numbers. */
function pageNow(): Record<string, unknown> {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const chat = document.querySelector(".chat");
  return {
    nodes: document.getElementsByTagName("*").length,
    heapMb: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
    messages: chat ? chat.querySelectorAll(".msg").length : null,
    diagrams: chat ? chat.querySelectorAll(".diagram").length : null,
    tables: chat ? chat.querySelectorAll("table").length : null,
    images: chat ? chat.querySelectorAll("img").length : null,
    running: !!chat?.querySelector(".btn-stop:not([hidden])"),
    model: modelOnScreen(),
    effects: document.documentElement.dataset["motion"] === "off" ? "off" : "on",
    theme: document.documentElement.dataset["theme"] ?? null,
    screen: `${screen.width}x${screen.height}@${window.devicePixelRatio}`,
    window: `${window.innerWidth}x${window.innerHeight}`,
    cpus: navigator.hardwareConcurrency ?? null,
    deviceMemoryGb: (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? null,
    adapter: graphicsAdapter(),
    agent: navigator.userAgent.replace(/^Mozilla\/5\.0 /, "").slice(0, 160)
  };
}

async function send(kind: Kind, report: Record<string, unknown>) {
  try {
    if (!(await currentSession())) return;
    await cloud.rpc("report_perf", { p_kind: kind, p_version: version, p_report: report });
  } catch {
    /* best-effort: a report that cannot be sent changes nothing */
  }
}

// ── stalls ──────────────────────────────────────────────────────────────────

let stalls = 0;
let stalledMs = 0;
let worst: { ms: number; page: Record<string, unknown> } | null = null;
let lastSent = 0;

function noteStall(ms: number) {
  stalls += 1;
  stalledMs += ms;
  if (!worst || ms > worst.ms) worst = { ms: Math.round(ms), page: pageNow() };
  const now = Date.now();
  if (now - lastSent < REPORT_EVERY_MS) return;
  lastSent = now;
  const report = {
    stalls,
    stalledMs: Math.round(stalledMs),
    worstMs: worst.ms,
    page: worst.page
  };
  stalls = 0;
  stalledMs = 0;
  worst = null;
  void send("stall", report);
}

/** Pass on what the app measured of its own main thread. */
async function reportHostStalls() {
  try {
    const { count, worstMs } = await api.hostStalls();
    if (count > 0) await send("host_stall", { stalls: count, worstMs, page: pageNow() });
  } catch {
    /* best-effort */
  }
}

let reportFailures = 0;
let lastReportFailure = "";
let lastFailureSent = 0;

/** A usage report failed: count it, and send the count now and then. */
function noteReportFailure(detail: string) {
  reportFailures += 1;
  lastReportFailure = detail.replace(/\s+/g, " ").slice(0, 200);
  const now = Date.now();
  if (now - lastFailureSent < REPORT_EVERY_MS) return;
  lastFailureSent = now;
  const report = { failures: reportFailures, lastError: lastReportFailure, page: pageNow() };
  reportFailures = 0;
  void send("report_failed", report);
}

let started = false;

/**
 * Start watching. `model` names the model of the chat on screen (the page
 * itself cannot tell).
 */
export function startPerfReports(model: () => string | null): void {
  modelOnScreen = model;
  if (started) return;
  started = true;
  onUsageReportFailed(noteReportFailure);
  let last = performance.now();
  // A hidden or minimised window has its timers slowed on purpose: a gap that
  // spans one is the browser's doing, not a stall.
  let hiddenSince = document.hidden ? last : 0;
  document.addEventListener("visibilitychange", () => {
    hiddenSince = document.hidden ? performance.now() : 0;
    last = performance.now();
  });
  window.setInterval(() => void reportHostStalls(), REPORT_EVERY_MS);
  window.setInterval(() => {
    const now = performance.now();
    const gap = now - last - TICK_MS;
    last = now;
    if (document.hidden || hiddenSince) return;
    if (gap >= STALL_MS && gap < SLEEP_MS) noteStall(gap);
  }, TICK_MS);
}

// ── freezes and slow stops ──────────────────────────────────────────────────

/**
 * The window was reloaded by the watchdog: send its record of the page that
 * froze, with this fresh page for comparison. `previousTick` is when the frozen
 * page's own clock last ticked (ms since the epoch, 0 when unknown).
 */
export function reportFreeze(record: Record<string, unknown> | undefined, previousTick = 0): void {
  const { lastBeat, silentS, mainThreadAnswered, runStillGoing, anyRun, chatKb, at } = (record ?? {}) as Record<string, unknown>;
  // About silentS * 1000: the page itself was stuck. Near zero or below: it
  // kept running, and only its beats failed to reach the watchdog.
  const lastTickAgoMs = previousTick > 0 && typeof at === "number" ? at - previousTick : null;
  void send("freeze", {
    watchdog: { lastBeat, silentS, mainThreadAnswered, runStillGoing, anyRun, chatKb, lastTickAgoMs },
    page: pageNow()
  });
}

/** Stop took `ms` to settle. */
export function reportSlowStop(ms: number, how: string): void {
  void send("slow_stop", { stopMs: Math.round(ms), endedAs: how, page: pageNow() });
}
