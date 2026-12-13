/**
 * The Usage window's numbers: plan-limit countdowns and pace, and the cost /
 * token sums of the Cost and Tokens tabs. Kept free of the DOM, so its test
 * runs under plain node (usage-math.test.mjs).
 */
import type { TokenSplit, UsageLimits, UsageModel, UsageSummary, UsageWindow } from "./bridge";

export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type Pace = "ahead" | "on" | "under";

const clamp100 = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0);

/** What is left of a window, as the window shows it: 0..100, whole. */
export function leftPercent(usedPercent: number): number {
  return Math.round(100 - clamp100(usedPercent));
}

/** "4d 2h", "3h 12m", "7m". */
export function duration(ms: number): string {
  const n = Math.max(0, ms);
  const d = Math.floor(n / DAY);
  const h = Math.floor((n % DAY) / HOUR);
  const m = Math.floor((n % HOUR) / MINUTE);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function resetAt(w: UsageWindow): number | null {
  if (w.resetsAt === undefined) return null;
  const t = Date.parse(w.resetsAt);
  return Number.isFinite(t) ? t : null;
}

/** The time until a window resets: "↻ 4d 2h" (refill), "resets in 4d 2h" (full) or "in 4d 2h" (in). */
export function countdown(w: UsageWindow, now: number, form: "refill" | "full" | "in" = "full"): string | null {
  const at = resetAt(w);
  if (at === null) return null;
  if (at <= now) return "resets now";
  if (at - now < MINUTE) return "Resets momentarily";
  const d = duration(at - now);
  return form === "in" ? `in ${d}` : form === "refill" ? `↻ ${d}` : `resets in ${d}`;
}

/** How much of the window has run, 0..1; null without both a reset time and a length. */
export function elapsed(w: UsageWindow, now: number): number | null {
  const at = resetAt(w);
  if (at === null || w.windowDurationMins === undefined) return null;
  const span = w.windowDurationMins * MINUTE;
  return span <= 0 ? null : Math.max(0, Math.min(1, (span - (at - now)) / span));
}

/** The share of the window still to run, 0..100: where the even-pace line sits. */
export function timeLeftPercent(w: UsageWindow, now: number): number | null {
  const e = elapsed(w, now);
  return e === null ? null : Math.round((1 - e) * 100);
}

/** Spending faster than the window runs (ahead), about even (on), or slower (under). */
export function pace(usedPercent: number, elapsedShare: number): Pace {
  const d = usedPercent - elapsedShare * 100;
  return d > 5 ? "ahead" : d < -5 ? "under" : "on";
}

const KIND_ORDER: Record<UsageWindow["kind"], number> = { session: 0, weekly: 1, monthly: 2, other: 3 };

/**
 * By model family first ("Weekly · Gemini": the part after " · "), in the order
 * the agent lists them, plain windows first; then session, weekly, monthly,
 * other; then by id.
 */
export function sortWindows(windows: UsageWindow[]): UsageWindow[] {
  const family = (w: UsageWindow) => w.label.split(" · ")[1] ?? "";
  const firstAt = new Map<string, number>();
  windows.forEach((w, at) => {
    if (!firstAt.has(family(w))) firstAt.set(family(w), family(w) ? at + 1 : 0);
  });
  return [...windows].sort(
    (a, b) =>
      firstAt.get(family(a))! - firstAt.get(family(b))! ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.id.localeCompare(b.id)
  );
}

/**
 * A window as its bar shows it, and the share that comes back at its next
 * reset. A session window is no use while the week is spent: it then shows as
 * fully used, without a pace line, and refills when the week (or the session,
 * when that is also spent and resets later) does.
 */
export function shownWindow(
  driver: string,
  limits: UsageLimits,
  w: UsageWindow,
  now: number
): { window: UsageWindow; refill: number } {
  const week =
    w.kind === "session"
      ? limits.windows.find(
          (x) => x.usedPercent >= 100 && (driver === "claude" ? x.id === "seven_day" : driver === "codex" && x.kind === "weekly")
        )
      : undefined;
  if (!week) return { window: w, refill: w.usedPercent };
  const weekAt = resetAt(week);
  const sessionAt = resetAt(w);
  const from = Math.max(now, Date.parse(limits.checkedAt) || 0);
  let resetsAt: string | undefined;
  let refill = 0;
  if (weekAt !== null && sessionAt !== null && weekAt > from && sessionAt > from) {
    if (sessionAt <= weekAt) {
      resetsAt = week.resetsAt;
      refill = 100;
    } else if (w.usedPercent >= 100) {
      resetsAt = w.resetsAt;
      refill = 100;
    } else {
      resetsAt = week.resetsAt;
      refill = 100 - clamp100(w.usedPercent);
    }
  }
  return { window: { ...w, usedPercent: 100, resetsAt, windowDurationMins: undefined }, refill };
}

// ── Cost and tokens ──────────────────────────────────────────────────────

const usdFormat = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

export function formatUsd(v: number): string {
  return usdFormat.format(Number.isFinite(v) ? v : 0);
}

/** 950, 1.25K, 12.5K, 125K, 1.25M... */
export function formatTokens(v: number): string {
  if (!Number.isFinite(v)) return "0";
  if (Math.abs(v) < 1000) return String(Math.round(v));
  const units = ["K", "M", "B", "T"];
  let n = v;
  let i = -1;
  while (Math.abs(n) >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  const a = Math.abs(n);
  return `${n.toFixed(a < 10 ? 2 : a < 100 ? 1 : 0)}${units[i]}`;
}

/** A share of 0..100 with one decimal; "<0.1%" when tiny but not nothing. */
export function formatShare(percent: number): string {
  if (!Number.isFinite(percent)) return "0.0%";
  if (percent > 0 && percent < 0.1) return "<0.1%";
  return `${percent.toFixed(1)}%`;
}

export const splitTotal = (s: TokenSplit) => s.input + s.cacheRead + s.cacheWrite + s.output;

const addSplit = (a: TokenSplit, b: TokenSplit): TokenSplit => ({
  input: a.input + b.input,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  output: a.output + b.output
});

export const EMPTY_SPLIT: TokenSplit = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

/** One provider's (or the whole period's) sums. */
export interface UsageTotals {
  tokens: TokenSplit;
  /** Priced models only. */
  cost: TokenSplit;
  /** Tokens of models with no known price. */
  unpricedTokens: number;
  /** What cache reads saved against the input price, US dollars. */
  savings: number;
  /** Per bucket: tokens and cost. */
  buckets: Array<{ tokens: number; cost: number }>;
}

export function totalsOf(models: UsageModel[], bucketCount: number): UsageTotals {
  const t: UsageTotals = {
    tokens: EMPTY_SPLIT,
    cost: EMPTY_SPLIT,
    unpricedTokens: 0,
    savings: 0,
    buckets: Array.from({ length: bucketCount }, () => ({ tokens: 0, cost: 0 }))
  };
  for (const m of models) {
    t.tokens = addSplit(t.tokens, m.tokens);
    if (m.cost) {
      t.cost = addSplit(t.cost, m.cost);
      if (typeof m.cacheSavings === "number" && Number.isFinite(m.cacheSavings)) {
        t.savings += Math.max(0, m.cacheSavings);
      } else if (m.tokens.input > 0) {
        // Fallback when summary omits cacheSavings: infer input rate from uncached input spend.
        t.savings += Math.max(0, m.tokens.cacheRead * (m.cost.input / m.tokens.input) - m.cost.cacheRead);
      }
    } else {
      t.unpricedTokens += splitTotal(m.tokens);
    }
    m.buckets.forEach((b, i) => {
      if (!t.buckets[i]) return;
      t.buckets[i].tokens += b.tokens;
      t.buckets[i].cost += b.cost;
    });
  }
  return t;
}

/** The summary's models, by provider, in order of first appearance. */
export function byProvider(summary: UsageSummary, hidden: string[] = []): Map<string, UsageModel[]> {
  const out = new Map<string, UsageModel[]>();
  for (const m of summary.models) {
    if (hidden.includes(m.provider)) continue;
    const list = out.get(m.provider);
    if (list) list.push(m);
    else out.set(m.provider, [m]);
  }
  return out;
}

// ── The chart ────────────────────────────────────────────────────────────

export const CHART_W = 960;
export const CHART_H = 260;

/** A round top for the y axis and its `intervals` + 1 ticks. */
export function niceScale(max: number, intervals = 4): { max: number; ticks: number[] } {
  if (!Number.isFinite(max) || max <= 0) return { max: 0, ticks: [0] };
  const raw = max / intervals;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  const step = (r > 5 ? 10 : r > 2 ? 5 : r > 1 ? 2 : 1) * mag;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step * 1e-6; v += step) ticks.push(v);
  return { max: top, ticks };
}

export function chartY(value: number, max: number): number {
  return max === 0 ? CHART_H : CHART_H - (value / max) * (CHART_H - 8);
}

/** A smooth line through the points that never overshoots them (monotone cubic, Fritsch-Carlson). */
export function monotonePath(points: Array<{ x: number; y: number }>): string {
  const n = points.length;
  if (n < 2) return "";
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    slopes.push(dx === 0 ? 0 : (points[i + 1].y - points[i].y) / dx);
  }
  const tangents = Array.from({ length: n }, () => 0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    const a = slopes[i - 1];
    const b = slopes[i];
    tangents[i] = a * b <= 0 ? 0 : (a + b) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    const s = slopes[i];
    if (s === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = tangents[i] / s;
    const b = tangents[i + 1] / s;
    const h = a * a + b * b;
    if (h > 9) {
      const k = 3 / Math.sqrt(h);
      tangents[i] = k * a * s;
      tangents[i + 1] = k * b * s;
    }
  }
  const f = (v: number) => v.toFixed(2);
  let d = `M${f(points[0].x)},${f(points[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const p = points[i];
    const q = points[i + 1];
    const dx = q.x - p.x;
    d += ` C${f(p.x + dx / 3)},${f(p.y + (tangents[i] * dx) / 3)} ${f(q.x - dx / 3)},${f(q.y - (tangents[i + 1] * dx) / 3)} ${f(q.x)},${f(q.y)}`;
  }
  return d;
}

/** The area under a line from `monotonePath`. */
export function areaPath(line: string): string {
  return line === "" ? "" : `${line} L${CHART_W},${CHART_H} L0,${CHART_H} Z`;
}
