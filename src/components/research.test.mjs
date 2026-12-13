// The Chat side's Research choice: node --test src/components/research.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LENGTH,
  RESERVE_BASE,
  RESEARCH_LENGTHS,
  fitMessage,
  fitAfterRefresh,
  isPeak,
  reportFits,
  researchChip
} from "./research.ts";

test("the chip reads Research and the length, with a middle dot", () => {
  assert.equal(researchChip("standard"), "Research · Standard");
  assert.equal(researchChip("long"), "Research · Long");
});

test("the lengths run short, standard, long", () => {
  assert.deepEqual(
    RESEARCH_LENGTHS.map((length) => length.id),
    ["short", "standard", "long"]
  );
});

test("Standard is the length picked at first", () => {
  assert.equal(DEFAULT_LENGTH, "standard");
});

// A window as the meter reports it; only used, limit and resetsAt matter here.
const win = (used, limit, resetsAt = null) => ({ window: "x", used, limit, remainingPct: 0, resetsAt });
const BASE = { short: 50, standard: 100, long: 150 };
const roomy = win(0, 1000);

test("a report fits when every window has room", () => {
  assert.deepEqual(reportFits({ fiveHour: roomy, weekly: roomy }, 1, "standard", BASE), { ok: true });
});

test("a short 5-hour window is named, with when it frees up", () => {
  const fit = reportFits({ fiveHour: win(950, 1000, 111), weekly: roomy }, 1, "standard", BASE);
  assert.equal(fit.ok, false);
  assert.equal(fit.window, "5-hour");
  assert.equal(fit.resetsAt, 111);
});

test("the weekly window wins when both are short", () => {
  const fit = reportFits({ fiveHour: win(950, 1000, 111), weekly: win(960, 1000, 222) }, 1, "standard", BASE);
  assert.equal(fit.window, "weekly");
  assert.equal(fit.resetsAt, 222);
});

test("a switched-off window (limit 0) is skipped", () => {
  assert.deepEqual(reportFits({ fiveHour: win(0, 0), weekly: roomy }, 1, "standard", BASE), { ok: true });
});

test("the name's rate scales the reserve", () => {
  const summary = { fiveHour: win(0, 0), weekly: win(850, 1000) };
  assert.equal(reportFits(summary, 1, "standard", BASE).ok, true);
  assert.equal(reportFits(summary, 2, "standard", BASE).ok, false);
});

test("exactly enough left still fits", () => {
  assert.equal(reportFits({ fiveHour: win(0, 0), weekly: win(900, 1000) }, 1, "standard", BASE).ok, true);
});

test("peak hours double the reserve", () => {
  const summary = { fiveHour: win(0, 0), weekly: win(850, 1000) };
  assert.equal(reportFits(summary, 1, "standard", BASE, false).ok, true);
  assert.equal(reportFits(summary, 1, "standard", BASE, true).ok, false);
});

test("it says whether a Short report would fit", () => {
  const summary = { fiveHour: win(0, 0), weekly: win(920, 1000) };
  assert.equal(reportFits(summary, 1, "standard", BASE).shortFits, true);
  // Short needs 50; with 30 left it does not fit either.
  assert.equal(reportFits({ fiveHour: win(0, 0), weekly: win(970, 1000) }, 1, "standard", BASE).shortFits, false);
});

test("Short must fit both windows, not just the one that stopped the report", () => {
  const fit = reportFits({ fiveHour: win(960, 1000), weekly: win(900, 1000) }, 1, "standard", BASE);
  assert.equal(fit.window, "5-hour");
  assert.equal(fit.shortFits, false);
});

test("the reserve never gets smaller for a longer report", () => {
  assert.ok(RESERVE_BASE.short <= RESERVE_BASE.standard);
  assert.ok(RESERVE_BASE.standard <= RESERVE_BASE.long);
});

test("messages read plainly", () => {
  const at = new Date(2026, 10, 23, 15, 40); // Monday, local time
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = at.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
  const now = new Date(2026, 10, 21, 9, 0);
  const first = "A research report needs more than you have left in this 5-hour window.";
  const five = { ok: false, window: "5-hour", resetsAt: at.getTime(), shortFits: false };
  assert.equal(fitMessage(five, now), `${first} It frees up at ${time}.`);
  assert.equal(fitMessage({ ...five, resetsAt: null }, now), first);
  const week = { ok: false, window: "weekly", resetsAt: at.getTime(), shortFits: true };
  assert.equal(
    fitMessage(week, now),
    `A research report needs more than you have left this week. It frees up on ${day} at ${time}.`
  );
  assert.equal(fitMessage({ ...week, resetsAt: null }, now), "A research report needs more than you have left this week.");
});

test("a weekly reset weeks away names its date, so it never reads as tomorrow", () => {
  const at = new Date(2026, 11, 20, 8, 0); // Sunday 20 December, 29 days after now
  const now = new Date(2026, 10, 21, 17, 50);
  const week = { ok: false, window: "weekly", resetsAt: at.getTime(), shortFits: true };
  const text = fitMessage(week, now);
  assert.ok(text.includes(at.toLocaleDateString([], { month: "long" })), text);
  assert.ok(text.includes(String(at.getDate())), text);
});

// isPeak mirrors usage.rs: Monday to Friday, 01:00-04:00 and 06:00-10:00 UTC.
test("peak is a weekday in the early or mid-morning UTC windows", () => {
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 22, 2))), true); // Tuesday 02:00
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 22, 6))), true); // Tuesday 06:00
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 21, 1))), true); // Monday 01:00, first hour in
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 25, 9, 59))), true); // Friday 09:59, last minute in
});

test("peak ends on the dot and skips the gaps", () => {
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 21, 0, 59))), false); // Monday 00:59
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 22, 4))), false); // Tuesday 04:00
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 22, 5))), false); // Tuesday 05:00
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 25, 10))), false); // Friday 10:00
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 22, 12))), false); // Tuesday noon
});

test("a weekend is never peak", () => {
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 26, 2))), false); // Saturday 02:00
  assert.equal(isPeak(new Date(Date.UTC(2026, 8, 27, 7))), false); // Sunday 07:00
});

test("peak agrees with the instants usage.rs tests", () => {
  assert.equal(isPeak(new Date(1_790_056_800_000)), true); // Tuesday 06:00 UTC
  assert.equal(isPeak(new Date(1_790_049_600_000)), false); // Tuesday 04:00 UTC
  assert.equal(isPeak(new Date(1_790_071_200_000)), false); // Tuesday 10:00 UTC
});

// The app's copy of the account window can be out of date (a rolling window refills a day at a time), so a
// "no" is checked once more against the account before it stops a report.
const NO = { ok: false, window: "weekly", resetsAt: null, shortFits: false };

test("a no is read again after the usage is refreshed, and stands only if it is still no", async () => {
  // The refreshed copy has room: the report goes, and the refresh ran once.
  let copy = NO;
  const calls = [];
  const read = async () => (calls.push("read"), copy);
  const refresh = async () => (calls.push("refresh"), (copy = { ok: true }), true);
  assert.deepEqual(await fitAfterRefresh(read, refresh), { ok: true });
  assert.deepEqual(calls, ["read", "refresh", "read"]);
  // Still no after the refresh: refused, and the account was asked once, not again.
  calls.length = 0;
  assert.deepEqual(await fitAfterRefresh(async () => (calls.push("read"), NO), async () => (calls.push("refresh"), true)), NO);
  assert.deepEqual(calls, ["read", "refresh", "read"]);
});

test("a fit that holds is never refreshed", async () => {
  let refreshed = false;
  assert.deepEqual(await fitAfterRefresh(async () => ({ ok: true }), async () => ((refreshed = true), true)), { ok: true });
  assert.equal(refreshed, false);
});

test("when the refresh gives nothing or fails, the local answer is kept", async () => {
  for (const refresh of [async () => false, async () => Promise.reject(new Error("offline"))]) {
    let reads = 0;
    assert.deepEqual(await fitAfterRefresh(async () => (reads++, NO), refresh), NO);
    assert.equal(reads, 1, "no second read when nothing was refreshed");
  }
});

test("citation styles list APA, MLA, Chicago, IEEE with APA default and chip helper", async () => {
  const {
    CITATION_STYLES,
    DEFAULT_CITATION_STYLE,
    loadCitationStyle,
    saveCitationStyle,
    researchChip
  } = await import("./research.ts");
  assert.deepEqual(
    CITATION_STYLES.map((s) => s.id),
    ["apa", "mla", "chicago", "ieee"]
  );
  assert.equal(DEFAULT_CITATION_STYLE, "apa");
  assert.equal(loadCitationStyle(), "apa");
  assert.doesNotThrow(() => saveCitationStyle("ieee"));
  assert.equal(researchChip("standard"), "Research · Standard");
  assert.equal(researchChip("standard", "ieee"), "Research · Standard · IEEE");
  assert.equal(researchChip("long", "chicago"), "Research · Long · Chicago");
});
