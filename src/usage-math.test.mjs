// The Usage window's numbers: countdowns, pace, the spent-week session rule, sums and formats.
//   node --test src/usage-math.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countdown,
  duration,
  elapsed,
  formatShare,
  formatTokens,
  formatUsd,
  leftPercent,
  monotonePath,
  niceScale,
  pace,
  shownWindow,
  sortWindows,
  timeLeftPercent,
  totalsOf
} from "./usage-math.ts";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const at = (ms) => new Date(NOW + ms).toISOString();
const H = 3_600_000;

test("countdown words", () => {
  assert.equal(duration(4 * 24 * H + 2 * H + 59 * 60_000), "4d 2h");
  assert.equal(duration(3 * H + 12 * 60_000), "3h 12m");
  assert.equal(duration(7 * 60_000 + 5_000), "7m");
  assert.equal(countdown({ id: "a", kind: "session", label: "", usedPercent: 0, resetsAt: at(2 * H) }, NOW, "refill"), "↻ 2h 0m");
  assert.equal(countdown({ id: "a", kind: "session", label: "", usedPercent: 0, resetsAt: at(-1) }, NOW), "resets now");
  assert.equal(countdown({ id: "a", kind: "session", label: "", usedPercent: 0, resetsAt: at(30_000) }, NOW), "Resets momentarily");
  assert.equal(countdown({ id: "a", kind: "session", label: "", usedPercent: 0 }, NOW), null);
});

test("pace and the even-pace line", () => {
  const w = { id: "five_hour", kind: "session", label: "Session", usedPercent: 5, resetsAt: at(2 * H), windowDurationMins: 300 };
  assert.equal(elapsed(w, NOW), 0.6);
  assert.equal(timeLeftPercent(w, NOW), 40);
  assert.equal(pace(5, 0.6), "under");
  assert.equal(pace(62, 0.6), "on");
  assert.equal(pace(70, 0.6), "ahead");
  assert.equal(elapsed({ ...w, windowDurationMins: undefined }, NOW), null);
  assert.equal(leftPercent(13.4), 87);
  assert.equal(leftPercent(120), 0);
});

test("a session while the week is spent shows full and refills with the week", () => {
  const week = { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 100, resetsAt: at(30 * H), windowDurationMins: 10080 };
  const session = { id: "five_hour", kind: "session", label: "Session", usedPercent: 20, resetsAt: at(2 * H), windowDurationMins: 300 };
  const limits = { checkedAt: new Date(NOW).toISOString(), windows: [session, week] };
  const shown = shownWindow("claude", limits, session, NOW);
  assert.equal(shown.window.usedPercent, 100);
  assert.equal(shown.window.windowDurationMins, undefined);
  assert.equal(shown.window.resetsAt, week.resetsAt);
  assert.equal(shown.refill, 100);
  // The session resets after the week: what it has left comes back with the week.
  const late = { ...session, resetsAt: at(40 * H) };
  assert.equal(shownWindow("claude", { ...limits, windows: [late, week] }, late, NOW).refill, 80);
  // Not spent: unchanged.
  const open = { ...week, usedPercent: 60 };
  assert.deepEqual(shownWindow("claude", { ...limits, windows: [session, open] }, session, NOW), { window: session, refill: 20 });
});

test("formats", () => {
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(1250), "1.25K");
  assert.equal(formatTokens(12_500), "12.5K");
  assert.equal(formatTokens(125_000), "125K");
  assert.equal(formatTokens(3_400_000), "3.40M");
  assert.equal(formatShare(0.04), "<0.1%");
  assert.equal(formatShare(42.26), "42.3%");
  assert.equal(formatShare(0), "0.0%");
});

test("sums, unpriced tokens and cache savings", () => {
  const priced = {
    provider: "claude",
    model: "a",
    tokens: { input: 1000, cacheRead: 10_000, cacheWrite: 0, output: 500 },
    cost: { input: 0.003, cacheRead: 0.003, cacheWrite: 0, output: 0.0075 },
    buckets: [{ tokens: 11_500, cost: 0.0135 }]
  };
  const unpriced = { provider: "claude", model: "b", tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, cost: null, buckets: [{ tokens: 15, cost: 0 }] };
  const t = totalsOf([priced, unpriced], 1);
  assert.equal(t.tokens.input, 1010);
  assert.equal(t.unpricedTokens, 15);
  assert.ok(Math.abs(t.savings - 0.027) < 1e-9);
  assert.deepEqual(t.buckets, [{ tokens: 11_515, cost: 0.0135 }]);
});

test("chart scale and line", () => {
  assert.deepEqual(niceScale(7.3), { max: 8, ticks: [0, 2, 4, 6, 8] });
  assert.deepEqual(niceScale(0), { max: 0, ticks: [0] });
  assert.equal(monotonePath([{ x: 0, y: 10 }]), "");
  assert.match(monotonePath([{ x: 0, y: 10 }, { x: 10, y: 10 }]), /^M0\.00,10\.00 C/);
});

test("limits group by model family in the agent's order, session before weekly", () => {
  const w = (id, kind, label) => ({ id, kind, label, usedPercent: 0 });
  const antigravity = [
    w("gemini-weekly", "weekly", "Weekly · Gemini"),
    w("gemini-5h", "session", "5-hour · Gemini"),
    w("3p-weekly", "weekly", "Weekly · Claude and GPT"),
    w("3p-5h", "session", "5-hour · Claude and GPT")
  ];
  assert.deepEqual(sortWindows(antigravity).map((x) => x.id), ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"]);
  const claude = [w("model-fable", "weekly", "Weekly · Fable"), w("seven_day", "weekly", "Weekly"), w("five_hour", "session", "Session")];
  assert.deepEqual(sortWindows(claude).map((x) => x.id), ["five_hour", "seven_day", "model-fable"]);
});

test("cacheSavings counts when input tokens are zero and non-finite inputs stay clean", () => {
  const zeroInput = {
    provider: "claude",
    model: "cached-only",
    tokens: { input: 0, cacheRead: 10_000, cacheWrite: 0, output: 100 },
    cost: { input: 0, cacheRead: 0.003, cacheWrite: 0, output: 0.0015 },
    cacheSavings: 0.05,
    buckets: [{ tokens: 10_100, cost: 0.0045 }]
  };
  assert.equal(totalsOf([zeroInput], 1).savings, 0.05);
  assert.equal(leftPercent(NaN), 100);
  assert.equal(formatTokens(NaN), "0");
  assert.equal(formatShare(NaN), "0.0%");
  assert.ok(!formatUsd(Infinity).includes("NaN") && !formatUsd(Infinity).includes("Infinity"));
  assert.deepEqual(niceScale(NaN), { max: 0, ticks: [0] });
});
