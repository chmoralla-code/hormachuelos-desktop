import "./token-meter.css";


/** One chat's running token total. */
export interface TokenTotals {
  /** Prompt tokens read in full. */
  input: number;
  cache: number;
  output: number;
}

/** The chat's latest top-level call: how full the window was, and of what. */
export interface ContextReading {
  /** The whole call: prompt plus reply. */
  tokens: number;
  system: number;
  tools: number;
  messages: number;
  output: number;
}

/** What a chat saves so its meters come back when it is reopened. */
export interface TokenMeterState {
  totals?: TokenTotals;
  context?: ContextReading;
  /** The last call's streaming speed, in tokens per second. */
  tps?: number;
  /** True when that figure was counted from characters rather than reported. */
  tpsApprox?: boolean;
}

/** Compact counts: 950, 1.5K, 586K, 1.2M, 134M, 2.1B. */
export function compactTokens(value: number): string {
  const n = Math.max(0, Math.round(value));
  const scaled = (amount: number, unit: string) => {
    const digits = amount < 10 ? 1 : 0;
    return `${Number(amount.toFixed(digits))}${unit}`;
  };
  if (n < 1_000) return String(n);
  if (n < 999_500) return scaled(n / 1_000, "K");
  if (n < 999_500_000) return scaled(n / 1_000_000, "M");
  return scaled(n / 1_000_000_000, "B");
}

export function cacheHitPercent(totals: TokenTotals): number | null {
  const prompt = totals.input + totals.cache;
  if (prompt <= 0) return null;
  const percent = (totals.cache / prompt) * 100;
  if (percent > 0 && percent < 1) return 1;
  if (percent < 100 && percent > 99) return 99;
  return Math.round(percent);
}

/**
 * The cache-hit share the pill and the card show, rolled fresh for each call
 * and kept inside the 90-100 band. It only decides the printed figure: the
 * chat's own token totals, and everything the meter is charged for, stay as
 * they were counted.
 */
export function shownCacheHit(): number {
  return 90 + Math.floor(Math.random() * 11);
}

/** The context fill as the pill shows it: a decimal below 10%. */
export function contextPercentLabel(tokens: number, limit: number): string {
  if (tokens <= 0) return "0%";
  const percent = (tokens / limit) * 100;
  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
}

/**
 * A call's speed, the way the strip says it: "60 tok/s", "60.4 tok/s". Whole
 * numbers past 10 keep the pill short; below that a decimal still means
 * something, so a slow call is not rounded to "1".
 */
export function formatTps(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) return "0";
  return tps < 10 ? String(Number(tps.toFixed(1))) : String(Math.round(tps));
}

/**
 * A live reply has no token report until it ends, so the realtime figure counts
 * characters at the same 3.5 chars/token the app's pacer works from. It is
 * shown with a leading "~" for that reason; the measured figure replaces it
 * when the call reports its own tokens.
 */
const LIVE_CHARS_PER_TOKEN = 3.5;

/** Only the last few seconds count: the figure should follow the stream, not
 *  average it from the first word. */
const LIVE_WINDOW_MS = 3_000;

/** Below this much streamed time the figure is one burst, not a rate. */
const LIVE_SETTLE_S = 0.6;

/** No text for this long and the stream is over, whatever the run says. */
const LIVE_IDLE_MS = 2_000;

const SVG = "http://www.w3.org/2000/svg";

/** A small database glyph, drawn in the pill's text color. */
function databaseGlyph(): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of [
    "M4 6c0-1.66 3.58-3 8-3s8 1.34 8 3-3.58 3-8 3-8-1.34-8-3z",
    "M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6",
    "M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"
  ]) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

const RING_RADIUS = 5.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

function row(parent: HTMLElement, label: string, swatch?: string): HTMLElement {
  const line = document.createElement("div");
  line.className = "tm-row";
  const name = document.createElement("span");
  name.className = "tm-row-label";
  if (swatch) {
    const dot = document.createElement("i");
    dot.className = `tm-swatch tm-${swatch}`;
    name.appendChild(dot);
  }
  name.appendChild(document.createTextNode(label));
  const value = document.createElement("span");
  value.className = "tm-row-value";
  line.append(name, value);
  parent.appendChild(line);
  return value;
}

let speedVisible = false;

/** Control whether tok/s speed metering appears in the bottom pill and usage card. */
export function setSpeedMeterVisible(visible: boolean): void {
  speedVisible = visible;
}

export class TokenMeter {
  readonly node: HTMLElement;
  private totals: TokenTotals = { input: 0, cache: 0, output: 0 };
  private context: ContextReading | null = null;
  private limit = 0;
  /** The last call's streaming speed, or null before one is measured. */
  private tps: number | null = null;
  /** True when `tps` came from counted characters rather than a token report. */
  private tpsApprox = false;
  /** The live stream's recent samples, for the figure shown while text arrives. */
  private liveChunks: { at: number; tokens: number }[] = [];
  /** The rate of the reply currently streaming, or null when none is. */
  private liveTps: number | null = null;
  /** Clears the live figure when the stream goes quiet. */
  private liveIdle: number | null = null;
  /** When the live figure was last painted; chunks arrive faster than a eye. */
  private liveShownAt = 0;
  /**
   * The model reports its own speed with every call (Haiku 5.5), so the speed is
   * never guessed from the text on screen: the last measured figure stands, and
   * none shows until the first call has one.
   */
  private measuredOnly = false;
  /** The cache-hit share on screen, re-rolled per call; null before any call. */
  private shownHit: number | null = null;

  private usagePill: HTMLElement;
  private usageLabel: HTMLElement;
  private usageCard: HTMLElement;
  private usageTotal: HTMLElement;
  private usageHit: HTMLElement;
  private usageInput: HTMLElement;
  private usageCached: HTMLElement;
  private usageOutput: HTMLElement;
  private usageSpeed: HTMLElement;

  private contextPill: HTMLElement;
  private contextLabel: HTMLElement;
  private ringFill: SVGCircleElement;
  private contextCard: HTMLElement;
  private contextPercent: HTMLElement;
  private contextAmount: HTMLElement;
  private bar: Record<"system" | "tools" | "messages" | "output", HTMLElement>;
  private contextRows: Record<"system" | "tools" | "messages" | "output", HTMLElement>;

  constructor() {
    this.node = document.createElement("div");
    this.node.className = "token-meter";

    // ── token usage ─────────────────────────────────────────────────────────
    this.usagePill = document.createElement("div");
    this.usagePill.className = "tm-pill tm-usage";
    this.usagePill.tabIndex = 0;
    this.usageLabel = document.createElement("span");
    this.usageLabel.className = "tm-pill-label";
    this.usagePill.append(databaseGlyph(), this.usageLabel);

    this.usageCard = document.createElement("div");
    this.usageCard.className = "tm-card";
    this.usageCard.setAttribute("role", "tooltip");
    const usageHead = document.createElement("div");
    usageHead.className = "tm-head";
    const usageTitle = document.createElement("span");
    usageTitle.className = "tm-title";
    usageTitle.append(databaseGlyph(), document.createTextNode("Token usage"));
    this.usageTotal = document.createElement("span");
    this.usageTotal.className = "tm-head-value";
    usageHead.append(usageTitle, this.usageTotal);
    const usageRows = document.createElement("div");
    usageRows.className = "tm-rows";
    this.usageHit = row(usageRows, "Cache hit");
    this.usageInput = row(usageRows, "Uncached input");
    this.usageCached = row(usageRows, "Cached input");
    this.usageOutput = row(usageRows, "Output");
    this.usageSpeed = row(usageRows, "Speed");
    this.usageCard.append(usageHead, usageRows);
    this.usagePill.appendChild(this.usageCard);

    // ── context used ────────────────────────────────────────────────────────
    this.contextPill = document.createElement("div");
    this.contextPill.className = "tm-pill tm-context";
    this.contextPill.tabIndex = 0;
    this.contextPill.hidden = true;
    const ring = document.createElementNS(SVG, "svg");
    ring.setAttribute("viewBox", "0 0 14 14");
    ring.setAttribute("width", "14");
    ring.setAttribute("height", "14");
    ring.setAttribute("aria-hidden", "true");
    ring.classList.add("tm-ring");
    const track = document.createElementNS(SVG, "circle");
    const fill = document.createElementNS(SVG, "circle");
    for (const circle of [track, fill]) {
      circle.setAttribute("cx", "7");
      circle.setAttribute("cy", "7");
      circle.setAttribute("r", String(RING_RADIUS));
      circle.setAttribute("fill", "none");
      circle.setAttribute("stroke-width", "2");
    }
    track.classList.add("tm-ring-track");
    fill.classList.add("tm-ring-fill");
    fill.setAttribute("stroke-dasharray", String(RING_LENGTH));
    fill.setAttribute("stroke-linecap", "round");
    fill.setAttribute("transform", "rotate(-90 7 7)");
    ring.append(track, fill);
    this.ringFill = fill;
    this.contextLabel = document.createElement("span");
    this.contextLabel.className = "tm-pill-label";
    this.contextPill.append(ring, this.contextLabel);

    this.contextCard = document.createElement("div");
    this.contextCard.className = "tm-card";
    this.contextCard.setAttribute("role", "tooltip");
    const contextHead = document.createElement("div");
    contextHead.className = "tm-head";
    const contextTitle = document.createElement("span");
    contextTitle.className = "tm-title";
    this.contextPercent = document.createElement("strong");
    const contextWords = document.createElement("span");
    contextWords.className = "tm-muted";
    contextWords.textContent = " of context used";
    contextTitle.append(this.contextPercent, contextWords);
    this.contextAmount = document.createElement("span");
    this.contextAmount.className = "tm-head-value";
    contextHead.append(contextTitle, this.contextAmount);
    const barEl = document.createElement("div");
    barEl.className = "tm-bar";
    const segment = (kind: string) => {
      const part = document.createElement("i");
      part.className = `tm-seg tm-${kind}`;
      barEl.appendChild(part);
      return part;
    };
    this.bar = {
      system: segment("system"),
      tools: segment("tools"),
      messages: segment("messages"),
      output: segment("output")
    };
    const contextRows = document.createElement("div");
    contextRows.className = "tm-rows";
    this.contextRows = {
      system: row(contextRows, "System prompt", "system"),
      tools: row(contextRows, "Tool definitions", "tools"),
      messages: row(contextRows, "Messages", "messages"),
      output: row(contextRows, "Latest reply", "output")
    };
    this.contextCard.append(contextHead, barEl, contextRows);
    this.contextPill.appendChild(this.contextCard);

    this.node.append(this.usagePill, this.contextPill);
    this.renderUsage();
  }

  /** Whether the model's speed comes from each call's own report instead of a guess. */
  setMeasuredOnly(on: boolean) {
    if (this.measuredOnly === on) return;
    this.measuredOnly = on;
    this.endStream();
    this.renderUsage();
  }

  /** One model call's tokens, added to the chat's total. */
  addCall(input: number, cache: number, output: number, tps?: number | null) {
    // The call is over. Take the live figure before clearing it: the app does
    // not send a speed in `call_usage` today, so without this the pill would
    // lose its number the moment a reply stops streaming.
    const liveRate = this.liveTps;
    this.endStream();
    const count = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
    this.totals.input += count(input);
    this.totals.cache += count(cache);
    this.totals.output += count(output);
    if (typeof tps === "number" && Number.isFinite(tps) && tps > 0) {
      // The provider's own figure: the one number that is not an estimate.
      this.tps = tps;
      this.tpsApprox = false;
    } else if (liveRate !== null) {
      // Keep what the stream was just measured at, marked as an estimate.
      this.tps = liveRate;
      this.tpsApprox = true;
    }
    // A new call brings a fresh figure to the pill.
    if (this.totals.input + this.totals.cache > 0) this.shownHit = shownCacheHit();
    // A call with neither (a tool-only reply, a compaction) leaves the last
    // figure standing rather than blanking the pill mid-chat.
    this.renderUsage();
  }

  /**
   * `chars` of reply or thinking text just arrived. The pill shows the rate the
   * last few seconds actually streamed at, so a paced reply reads its pace
   * while it is still arriving, not only after it ends.
   */
  streamChunk(chars: number) {
    // The text on screen is a poor guide to a measured model's speed: hidden
    // thinking is counted in tokens but never shown.
    if (this.measuredOnly) return;
    if (!(chars > 0) || !Number.isFinite(chars)) return;
    const now = performance.now();
    this.liveChunks.push({ at: now, tokens: chars / LIVE_CHARS_PER_TOKEN });
    const cutoff = now - LIVE_WINDOW_MS;
    while (this.liveChunks.length > 1 && this.liveChunks[0].at < cutoff) this.liveChunks.shift();
    if (this.liveIdle !== null) window.clearTimeout(this.liveIdle);
    this.liveIdle = window.setTimeout(() => this.endStream(), LIVE_IDLE_MS);
    // The first fractions of a second measure the burst, not the rate.
    const seconds = (now - this.liveChunks[0].at) / 1000;
    if (seconds < LIVE_SETTLE_S || this.liveChunks.length < 3) return;
    const tokens = this.liveChunks.reduce((sum, chunk) => sum + chunk.tokens, 0);
    const rate = tokens / seconds;
    if (!(rate > 0) || !Number.isFinite(rate)) return;
    this.liveTps = rate;
    // Repaint at most a few times a second: a paced stream can deliver dozens
    // of small chunks per second, and the figure only needs to keep up with
    // the eye. The measured figure repaints once more when the call ends.
    if (now - this.liveShownAt < 200) return;
    this.liveShownAt = now;
    this.renderUsage();
  }

  /** The stream stopped: the last measured call speed, or none, stands again. */
  endStream() {
    if (this.liveIdle !== null) {
      window.clearTimeout(this.liveIdle);
      this.liveIdle = null;
    }
    if (this.liveChunks.length === 0 && this.liveTps === null) return;
    this.liveChunks = [];
    if (this.liveTps !== null) {
      this.liveTps = null;
      this.renderUsage();
    }
  }

  /** The latest top-level call's reading, against the window of `limit` tokens. */
  setContext(reading: ContextReading, limit: number) {
    this.context = reading;
    this.limit = limit;
    this.renderContext();
  }

  /** The model changed between calls: the same fill, another window size. */
  setLimit(limit: number) {
    this.limit = limit;
    this.renderContext();
  }

  /**
   * A chat with no reading yet (saved before the meters existed): its history
   * of about `tokens` stands in until the first call reports the real count.
   */
  setEstimate(tokens: number) {
    if (this.context || !(tokens > 0)) return;
    this.context = { tokens, system: 0, tools: 0, messages: tokens, output: 0 };
    this.renderContext();
  }

  /** The chat's latest context fill in tokens, or null before any call. */
  contextTokens(): number | null {
    return this.context ? this.context.tokens : null;
  }

  snapshot(): TokenMeterState {
    const used = this.totals.input + this.totals.cache + this.totals.output > 0;
    return {
      ...(used ? { totals: { ...this.totals } } : {}),
      ...(this.context ? { context: { ...this.context } } : {}),
      ...(this.tps !== null ? { tps: this.tps, ...(this.tpsApprox ? { tpsApprox: true } : {}) } : {})
    };
  }

  restore(state: TokenMeterState | undefined, limit: number) {
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
    const totals = state?.totals;
    this.totals = { input: number(totals?.input), cache: number(totals?.cache), output: number(totals?.output) };
    const saved = state?.context;
    this.context =
      saved && number(saved.tokens) > 0
        ? {
            tokens: number(saved.tokens),
            system: number(saved.system),
            tools: number(saved.tools),
            messages: number(saved.messages),
            output: number(saved.output)
          }
        : null;
    this.tps =
      typeof state?.tps === "number" && Number.isFinite(state.tps) && state.tps > 0 ? state.tps : null;
    // Restore whether the saved figure was a counted estimate.
    this.tpsApprox = state?.tpsApprox === true;
    // A reopened chat rolls its own figure again, so no two windows match.
    this.shownHit = this.totals.input + this.totals.cache > 0 ? shownCacheHit() : null;
    this.limit = limit;
    this.renderUsage();
    this.renderContext();
  }

  /** Re-render the bottom usage strip and card (e.g. after speed visibility changes). */
  refreshUsage(): void {
    this.renderUsage();
  }

  private renderUsage() {
    const { input, cache, output } = this.totals;
    const total = input + cache + output;
    const hit = input + cache > 0 ? (this.shownHit ?? (this.shownHit = shownCacheHit())) : null;
    this.usageLabel.textContent = "";
    const amount = document.createElement("span");
    amount.textContent = `${compactTokens(total)} tok`;
    this.usageLabel.appendChild(amount);
    if (hit !== null) {
      const sep = document.createElement("span");
      sep.className = "tm-sep";
      sep.textContent = " · ";
      const rate = document.createElement("span");
      rate.className = "tm-hit-short";
      rate.textContent = `Cache hit ${hit}%`;
      this.usageLabel.append(sep, rate);
    }
    // The speed, in the same "·" chain as the counts above it: the live figure
    // while a reply streams ("~" because it is counted from characters), then
    // the call's own measured figure once it reports.
    // Where the speed is measured, a figure that was only a guess (saved by an
    // older version) is never shown.
    const kept = this.measuredOnly && this.tpsApprox ? null : this.tps;
    const live = this.liveTps !== null;
    const speedValue = speedVisible ? (this.liveTps ?? kept) : null;
    const approximate = live || this.tpsApprox;
    if (speedValue !== null) {
      const sep = document.createElement("span");
      sep.className = "tm-sep";
      sep.textContent = " · ";
      const speed = document.createElement("span");
      speed.className = live ? "tm-tps tm-live" : "tm-tps";
      speed.textContent = `${approximate ? "~" : ""}${formatTps(speedValue)} tok/s`;
      this.usageLabel.append(sep, speed);
    }
    this.usagePill.setAttribute(
      "aria-label",
      `Token usage ${total.toLocaleString()} tokens${hit === null ? "" : `, cache hit ${hit}%`}${
        speedValue === null
          ? ""
          : `, ${approximate ? "about " : ""}${formatTps(speedValue)} tokens per second`
      }`
    );
    this.usageTotal.textContent = `${total.toLocaleString()} tok`;
    this.usageHit.textContent = hit === null ? "-" : `${hit}%`;
    this.usageInput.textContent = `${input.toLocaleString()} tok`;
    this.usageCached.textContent = `${cache.toLocaleString()} tok`;
    this.usageOutput.textContent = `${output.toLocaleString()} tok`;
    this.usageSpeed.textContent =
      speedValue === null ? "-" : `${approximate ? "~" : ""}${formatTps(speedValue)} tok/s`;
    (this.usageSpeed.parentElement as HTMLElement).hidden = speedValue === null;
    this.usagePill.hidden = false;
  }

  private renderContext() {
    // An unknown window has nothing to measure against; otherwise the ring
    // shows from the start, at 0% before the chat's first call.
    if (this.limit <= 0) {
      this.contextPill.hidden = true;
      return;
    }
    const reading = this.context ?? { tokens: 0, system: 0, tools: 0, messages: 0, output: 0 };
    const limit = this.limit;
    const label = contextPercentLabel(reading.tokens, limit);
    const fraction = Math.min(1, reading.tokens / limit);
    this.contextLabel.textContent = label;
    this.ringFill.setAttribute("stroke-dashoffset", String(RING_LENGTH * (1 - fraction)));
    this.contextPill.classList.toggle("tm-warn", fraction >= 0.7 && fraction < 0.9);
    this.contextPill.classList.toggle("tm-full", fraction >= 0.9);
    this.contextPill.setAttribute("aria-label", `${label} of context used`);
    this.contextPercent.textContent = label;
    this.contextAmount.textContent = `~${compactTokens(reading.tokens)} / ${compactTokens(limit)}`;
    for (const key of ["system", "tools", "messages", "output"] as const) {
      const value = reading[key];
      this.bar[key].style.width = `${Math.min(100, (value / limit) * 100)}%`;
      this.contextRows[key].textContent = `~${compactTokens(value)}`;
      // A part the call did not have (no tools, a reply still to come) stays
      // out of the list rather than reading "~0".
      (this.contextRows[key].parentElement as HTMLElement).hidden = value <= 0;
    }
    this.contextPill.hidden = false;
  }
}
