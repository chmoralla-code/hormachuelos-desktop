// The plan's windows and the account's usage history, in the shapes the Usage
// views draw (desk Usage window and the phone's Usage screen).
//   node --test src/plan-usage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { historySummary, limitsOfStatus, withLastKnown, phoneLimits, phoneRefreshWait, planFromAccountUsage, planLimits, planTabs, sideOfModel, sideTotals } from "./plan-usage.ts";

const at = Date.parse("2026-12-05T06:00:00Z");
const win = (limit, remainingPct, resetsAt = at + 3_600_000) => ({ limit, remainingPct, resetsAt });

test("plan windows read as used percent, with an ISO reset time", () => {
  const limits = planLimits({ fiveHour: win(100, 35), weekly: win(500, 80, null) }, at);
  assert.equal(limits.checkedAt, new Date(at).toISOString());
  assert.deepEqual(
    limits.windows.map((w) => [w.id, w.kind, w.label, w.usedPercent]),
    [
      ["five-hour", "session", "5 hours", 65],
      ["weekly", "weekly", "Week", 20]
    ]
  );
  assert.equal(limits.windows[0].resetsAt, new Date(at + 3_600_000).toISOString());
  assert.equal(limits.windows[1].resetsAt, undefined);
  assert.equal(limits.unavailable, undefined);
});

test("a window with no cap is left out; no caps at all says so", () => {
  const weeklyOnly = planLimits({ fiveHour: win(0, 100), weekly: win(500, 50) }, at);
  assert.deepEqual(weeklyOnly.windows.map((w) => w.id), ["weekly"]);
  const none = planLimits({ fiveHour: win(0, 100), weekly: win(0, 100) }, at);
  assert.deepEqual(none.windows, []);
  assert.equal(none.unavailable?.message, "No limit right now");
});

test("a percent out of range is clamped", () => {
  const limits = planLimits({ fiveHour: win(10, 120), weekly: win(10, -5) }, at);
  assert.deepEqual(limits.windows.map((w) => w.usedPercent), [0, 100]);
});

test("account_usage() reads as the plan's two windows", () => {
  const plan = planFromAccountUsage({
    plan: "pro",
    plan_label: "Pro",
    weekly_used: 250,
    weekly_limit: 1000,
    weekly_resets_at: "2026-12-08T00:00:00Z",
    five_hour_used: 600,
    five_hour_limit: 600,
    five_hour_resets_at: null
  });
  assert.equal(plan.planLabel, "Pro");
  assert.deepEqual(plan.weekly, { limit: 1000, remainingPct: 75, resetsAt: Date.parse("2026-12-08T00:00:00Z") });
  assert.deepEqual(plan.fiveHour, { limit: 600, remainingPct: 0, resetsAt: null });
  assert.equal(planFromAccountUsage(null), null);
  assert.equal(planFromAccountUsage("nope"), null);
});

const history = {
  resolution: "day",
  start: "2026-11-29T00:00:00+00:00",
  end: "2026-12-06T00:00:00+00:00",
  buckets: ["2026-11-29T00:00:00+00:00", "2026-11-30T00:00:00+00:00", "2026-12-01T00:00:00+00:00"],
  models: [
    { model: "hormachuelos-code", tokens: 1600, input: 800, output: 400, cache: 400, requests: 4, buckets: [600, 0, 1000] },
    { model: "hormachuelos-chat-uncensored", tokens: 400, input: 200, output: 100, cache: 100, requests: 2, buckets: [0, 400, 0] }
  ]
};

test("history reads as the Usage window's summary", () => {
  const summary = historySummary(history);
  assert.equal(summary.resolution, "day");
  assert.deepEqual(summary.buckets, history.buckets.map((b) => Date.parse(b)));
  assert.equal(summary.start, Date.parse(history.start));
  assert.equal(summary.models.length, 2);
  const code = summary.models[0];
  assert.equal(code.provider, "code", "grouped by side: the chart shows Chat and Code");
  assert.equal(summary.models[1].provider, "chat");
  assert.equal(code.model, "hormachuelos-code");
  assert.deepEqual(code.tokens, { input: 800, cacheRead: 400, cacheWrite: 0, output: 400 });
  assert.equal(code.cost, null);
  assert.deepEqual(code.buckets, [
    { tokens: 600, cost: 0 },
    { tokens: 0, cost: 0 },
    { tokens: 1000, cost: 0 }
  ]);
  assert.deepEqual(summary.sessions, { code: 4, chat: 2 }, "replies per side");
});

test("a malformed history is nothing, not a broken chart", () => {
  assert.equal(historySummary(null), null);
  assert.equal(historySummary({}), null);
  assert.equal(historySummary({ resolution: "day", buckets: "x", models: [] }), null);
  const empty = historySummary({ ...history, models: [] });
  assert.deepEqual(empty.models, []);
  assert.equal(empty.buckets.length, 3);
});

test("Chat models are Chat; everything else is Code", () => {
  assert.equal(sideOfModel("hormachuelos-chat"), "chat");
  assert.equal(sideOfModel("hormachuelos-chat-uncensored"), "chat");
  assert.equal(sideOfModel("hormachuelos-code"), "code");
  assert.deepEqual(sideTotals(historySummary(history)), { chat: 400, code: 1600 });
});

test("the plan has no Cost tab; agents keep all three", () => {
  assert.deepEqual(planTabs("plan"), ["tokens", "limits"]);
  assert.deepEqual(planTabs("agents"), ["cost", "tokens", "limits"]);
});

test("Bridge agents' limits for the phone: capped, and plain about agents that report none", () => {
  const windows = Array.from({ length: 9 }, (_, i) => ({ id: `w${i}`, kind: "other", label: `W${i}`, usedPercent: i }));
  const list = Array.from({ length: 15 }, (_, i) => ({
    agent: `a${i}`,
    name: `Agent ${i}`,
    driver: "claude",
    limits: i === 1 ? { checkedAt: "2026-12-05T05:00:00Z", windows: [], unavailable: { reason: "unsupported" } } : i === 2 ? null : { checkedAt: "2026-12-05T05:00:00Z", windows }
  }));
  const out = phoneLimits(list);
  assert.equal(out.length, 12);
  assert.equal(out[0].windows.length, 6);
  assert.equal(out[0].checkedAt, "2026-12-05T05:00:00Z");
  assert.equal(out[1].note, "This agent does not report limits");
  assert.deepEqual(out[1].windows, []);
  assert.equal(out[2].checkedAt, null);
  assert.equal(out[2].note, "Not checked yet");
});

test("the phone's Refresh checks the agents at most once in 5 minutes", () => {
  const t = Date.parse("2026-12-05T06:00:00Z");
  assert.equal(phoneRefreshWait(0, t), 0, "never checked: go");
  assert.equal(phoneRefreshWait(t - 5 * 60_000, t), 0, "5 minutes on: go");
  assert.equal(phoneRefreshWait(t - 10_000, t), 5, "seconds ago: about 5 minutes to wait");
  assert.equal(phoneRefreshWait(t - 4 * 60_000 - 30_000, t), 1, "rounded up, never 0 while waiting");
  assert.equal(phoneRefreshWait(t + 60_000, t), 5, "a clock that went back still waits");
});

test("a daily or monthly plan is named for its own window, not Week", () => {
  const day = planLimits({ period: "day", fiveHour: win(0, 100), weekly: win(500, 40) }, at);
  assert.deepEqual(day.windows.map((w) => [w.label, w.kind]), [["Today", "other"]]);
  const month = planLimits({ period: "month", fiveHour: win(0, 100), weekly: win(500, 40) }, at);
  assert.deepEqual(month.windows.map((w) => [w.label, w.kind]), [["Month", "monthly"]]);
  assert.equal(planLimits({ fiveHour: win(0, 100), weekly: win(500, 40) }, at).windows[0].label, "Week");
  assert.equal(planFromAccountUsage({ window: "day", weekly_limit: 10, weekly_used: 1 }).period, "day");
  assert.equal(planFromAccountUsage({ window: "nonsense", weekly_limit: 10 }).period, "week");
});

test("a failed or signed-out check never reads as 'does not report limits'", () => {
  const one = (limits) => phoneLimits([{ agent: "a", name: "A", driver: "claude", limits }])[0];
  const t = "2026-12-05T05:00:00Z";
  assert.equal(one({ checkedAt: t, windows: [], unavailable: { reason: "unsupported" } }).note, "This agent does not report limits");
  assert.equal(one({ checkedAt: t, windows: [], unavailable: { reason: "probeFailed" } }).note, "Could not check limits");
  assert.equal(one({ checkedAt: t, windows: [], unavailable: { reason: "probeFailed", message: "Signed out on the computer" } }).note, "Signed out on the computer");

  const at = Date.parse(t);
  const status = (over) => ({ checkedAt: at, status: "ready", auth: { status: "authenticated" }, usageLimits: null, ...over });
  const limits = { checkedAt: t, windows: [] };
  assert.equal(limitsOfStatus(status({ usageLimits: limits })), limits, "what the agent reported, as is");
  assert.equal(limitsOfStatus(status({ checkedAt: 0 })), null, "never checked: Not checked yet, not 56 years ago");
  assert.equal(limitsOfStatus(status({ auth: { status: "unauthenticated" } })).unavailable.message, "Signed out on the computer");
  assert.equal(limitsOfStatus(status({ status: "error" })).unavailable.reason, "probeFailed");
  assert.equal(limitsOfStatus(status({})).unavailable.reason, "unsupported");
  assert.equal(limitsOfStatus(status({})).checkedAt, new Date(at).toISOString());
});

test("an agent not checked this run keeps its last reading for the phone", () => {
  const old = { checkedAt: "2026-12-05T01:00:00Z", windows: [{ id: "w", kind: "weekly", label: "Week", usedPercent: 30 }] };
  const fresh = { checkedAt: "2026-12-05T05:00:00Z", windows: [] };
  const out = withLastKnown(
    [
      { agent: "claude", name: "Claude Code", limits: null },
      { agent: "codex", name: "Codex", limits: fresh },
      { agent: "pi", name: "Pi", limits: null }
    ],
    { claude: old, codex: old }
  );
  assert.equal(out[0].limits, old, "restart: last reading, with its own checked time");
  assert.equal(out[0].name, "Claude Code");
  assert.equal(out[1].limits, fresh, "a fresh check wins");
  assert.equal(out[2].limits, null, "never read: still not checked");
  assert.deepEqual(withLastKnown([{ agent: "x", limits: null }], null)[0].limits, null, "no store yet");
});
