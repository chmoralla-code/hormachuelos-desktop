/**
 * The plan's windows and the account's usage history, in the shapes the Usage
 * views draw: the desk's Usage window (src/components/usage-window.ts, built
 * for Bridge agents and reused for Code and Chat) and the phone's Usage
 * screen. Pure: no app state, safe to import from the phone.
 */
import type { UsageLimits, UsageSummary as AgentUsageSummary, UsageWindow } from "./bridge";

/** One plan window as the app holds it: `limit` 0 means no cap right now. */
export interface PlanWindowState {
  limit: number;
  /** 0-100, what is still available. */
  remainingPct: number;
  /** Epoch ms when it frees up, or null. */
  resetsAt: number | null;
}

export interface PlanState {
  planLabel?: string;
  /** The account's long window: a rolling week (default), a day, or a month. */
  period?: "day" | "week" | "month";
  fiveHour: PlanWindowState;
  weekly: PlanWindowState;
}

const clampPct = (value: number) => Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));

/** The plan's 5-hour and weekly windows as the Usage window's limit rows. */
export function planLimits(plan: PlanState, checkedAt: number): UsageLimits {
  const windows: UsageWindow[] = [];
  const add = (id: string, kind: UsageWindow["kind"], label: string, state: PlanWindowState) => {
    if (!(state.limit > 0)) return;
    windows.push({
      id,
      kind,
      label,
      usedPercent: 100 - clampPct(state.remainingPct),
      ...(state.resetsAt ? { resetsAt: new Date(state.resetsAt).toISOString() } : {})
    });
  };
  add("five-hour", "session", "5 hours", plan.fiveHour);
  const period = plan.period ?? "week";
  if (period === "day") add("weekly", "other", "Today", plan.weekly);
  else if (period === "month") add("weekly", "monthly", "Month", plan.weekly);
  else add("weekly", "weekly", "Week", plan.weekly);
  const limits: UsageLimits = { checkedAt: new Date(checkedAt).toISOString(), windows };
  if (windows.length === 0) limits.unavailable = { reason: "unsupported", message: "No limit right now" };
  return limits;
}

/** `account_usage()`'s answer (the same fields src/cloud.ts toServerUsage reads) as plan windows. */
export function planFromAccountUsage(raw: unknown): PlanState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const time = (value: unknown) => {
    const ms = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  const window = (used: unknown, limit: unknown, resets: unknown): PlanWindowState => {
    const cap = Number(limit) || 0;
    const spent = Number(used) || 0;
    return { limit: cap, remainingPct: cap > 0 ? clampPct(Math.round((1 - spent / cap) * 100)) : 100, resetsAt: time(resets) };
  };
  return {
    planLabel: typeof row.plan_label === "string" ? row.plan_label : "",
    period: row.window === "day" || row.window === "month" ? row.window : "week",
    weekly: window(row.weekly_used, row.weekly_limit, row.weekly_resets_at),
    fiveHour: window(row.five_hour_used, row.five_hour_limit, row.five_hour_resets_at)
  };
}

/**
 * `my_usage_history()`'s answer as the Usage window's summary; null when it
 * is not that shape. Each model's "provider" is its side (chat or code), so
 * the window's chart and list split Chat from Code; `sessions` counts replies.
 */
export function historySummary(raw: unknown): AgentUsageSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (!Array.isArray(row.buckets) || !Array.isArray(row.models)) return null;
  const buckets = (row.buckets as unknown[]).map((b) => Date.parse(String(b)));
  if (buckets.some((b) => !Number.isFinite(b))) return null;
  const num = (value: unknown) => Number(value) || 0;
  const sessions: Record<string, number> = {};
  const models = (row.models as unknown[]).flatMap((entry) => {
    const item = (entry ?? null) as Record<string, unknown> | null;
    if (!item || typeof item.model !== "string") return [];
    const line = Array.isArray(item.buckets) ? (item.buckets as unknown[]) : [];
    const side = sideOfModel(item.model);
    sessions[side] = (sessions[side] ?? 0) + num(item.requests);
    return [
      {
        provider: side,
        model: item.model,
        tokens: { input: num(item.input), cacheRead: num(item.cache), cacheWrite: 0, output: num(item.output) },
        cost: null,
        buckets: buckets.map((_, i) => ({ tokens: num(line[i]), cost: 0 }))
      }
    ];
  });
  return {
    resolution: row.resolution === "hour" ? "hour" : "day",
    start: Date.parse(String(row.start)) || buckets[0] || 0,
    end: Date.parse(String(row.end)) || 0,
    buckets,
    models,
    sessions
  };
}

/** Chat-side models (CHAT_MODELS in src/components/models.ts and their variants) are Chat; the rest is Code. */
export function sideOfModel(model: string): "chat" | "code" {
  return model === "hormachuelos-chat" || model.startsWith("hormachuelos-chat-") ? "chat" : "code";
}

export function sideTotals(summary: AgentUsageSummary): { chat: number; code: number } {
  const totals = { chat: 0, code: 0 };
  for (const model of summary.models) {
    totals[sideOfModel(model.model)] += model.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0);
  }
  return totals;
}

/** The Usage window's tabs: the plan is not billed per token, so it has no Cost. */
export function planTabs(source: "plan" | "agents"): Array<"cost" | "tokens" | "limits"> {
  return source === "plan" ? ["tokens", "limits"] : ["cost", "tokens", "limits"];
}

/** A Bridge agent's limits as the phone's catalog carries them. */
export interface PhoneAgentLimits {
  agent: string;
  name: string;
  driver: string;
  checkedAt: string | null;
  windows: UsageWindow[];
  note?: string;
}

const PHONE_AGENTS = 12;
const PHONE_WINDOWS = 6;

/** What the desk already knows of each agent's limits, small enough for the phone's catalog. */
export function phoneLimits(
  list: Array<{ agent: string; name: string; driver: string; limits: UsageLimits | null | undefined }>
): PhoneAgentLimits[] {
  return list.slice(0, PHONE_AGENTS).map(({ agent, name, driver, limits }) => {
    if (!limits) return { agent, name, driver, checkedAt: null, windows: [], note: "Not checked yet" };
    if (limits.unavailable) {
      const note =
        limits.unavailable.reason === "unsupported"
          ? "This agent does not report limits"
          : limits.unavailable.message || "Could not check limits";
      return { agent, name, driver, checkedAt: limits.checkedAt ?? null, windows: [], note };
    }
    return { agent, name, driver, checkedAt: limits.checkedAt ?? null, windows: limits.windows.slice(0, PHONE_WINDOWS) };
  });
}

/** The phone's Refresh asks the agents for their limits at most this often. */
export const PHONE_REFRESH_MS = 5 * 60_000;

/** Whole minutes the phone's Refresh still waits after a check at `lastMs`; 0 = check now. */
export function phoneRefreshWait(lastMs: number, nowMs: number): number {
  if (!(lastMs > 0)) return 0;
  // A clock that went back waits the whole time rather than checking again.
  if (lastMs > nowMs) return Math.ceil(PHONE_REFRESH_MS / 60_000);
  const left = lastMs + PHONE_REFRESH_MS - nowMs;
  return left > 0 ? Math.ceil(left / 60_000) : 0;
}

/**
 * One agent's limits from the desk's last check of it: what it reported, or
 * why there is nothing. Null when it was never checked.
 */
export function limitsOfStatus(status: {
  checkedAt: number;
  status: string;
  auth: { status: string };
  usageLimits?: UsageLimits | null;
}): UsageLimits | null {
  if (status.usageLimits) return status.usageLimits;
  if (!(status.checkedAt > 0)) return null;
  const checkedAt = new Date(status.checkedAt).toISOString();
  if (status.auth.status === "unauthenticated") {
    return { checkedAt, windows: [], unavailable: { reason: "probeFailed", message: "Signed out on the computer" } };
  }
  if (status.status === "error") return { checkedAt, windows: [], unavailable: { reason: "probeFailed" } };
  return { checkedAt, windows: [], unavailable: { reason: "unsupported" } };
}

/** Each agent's limits, or its last reading from an earlier run when this run has none yet. */
export function withLastKnown<T extends { agent: string; limits: UsageLimits | null }>(
  current: T[],
  last: Record<string, UsageLimits> | null | undefined
): T[] {
  return current.map((entry) => (entry.limits || !last?.[entry.agent] ? entry : { ...entry, limits: last[entry.agent] }));
}
