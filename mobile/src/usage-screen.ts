// The phone's Usage screen: what the plan has left, the account's usage
// history (Chat and Code, from every device), and what the computer already
// read of its coding agents' limits. Plan and history come straight from the
// server (same account); agents' limits ride on the desk's own row and are
// only checked again when the person taps Refresh.

import type { UsageWindow } from "../../src/bridge";
import {
  historySummary,
  planFromAccountUsage,
  planLimits,
  sideOfModel,
  type PhoneAgentLimits,
  type PlanState
} from "../../src/plan-usage";
import { readPlanUsage, readUsageHistory, type RemoteCatalog } from "./cloud";

type Days = 1 | 7 | 30 | 90;
type IconName = "x" | "chat" | "code" | "plug" | "history";

export interface UsageContext {
  el: <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];
  icon: (name: IconName, size?: number) => SVGSVGElement;
  /** The paired computer's published menu, or null. */
  catalog: () => RemoteCatalog | null;
  /** Whether the paired computer answered in the last minute and a half. */
  deskOnline: () => boolean;
  /** The name a model id is shown under. */
  modelLabel: (id: string) => string;
  /** Asks the computer to check its agents again; answers its refusal, or null. */
  refreshAgents: () => Promise<string | null>;
}

const DAYS_KEY = "hm-usage-days";
const PERIODS: Array<[Days, string]> = [
  [1, "24h"],
  [7, "7d"],
  [30, "30d"],
  [90, "90d"]
];

let plan: PlanState | null = null;
let planAt = 0;
let planError = "";
let days: Days = readDays();
let history: ReturnType<typeof historySummary> = null;
let historyError = "";
let historyAsk = 0;
let view: HTMLElement | null = null;
let ctx: UsageContext | null = null;
let refreshNote = "";
let refreshing = false;

function readDays(): Days {
  const stored = Number(localStorage.getItem(DAYS_KEY));
  return stored === 1 || stored === 30 || stored === 90 ? stored : 7;
}

/** Reads the plan's windows again; quiet on failure (the last reading stays). */
export async function loadPlanUsage(): Promise<PlanState | null> {
  try {
    const next = planFromAccountUsage(await readPlanUsage());
    if (next) {
      plan = next;
      planAt = Date.now();
      planError = "";
    }
  } catch (error) {
    planError = error instanceof Error ? error.message : String(error);
  }
  if (view) paint();
  return plan;
}

/** The lowest "% left" of the plan's capped windows when it is 20 or less, else null. */
export function planLowPercent(): number | null {
  if (!plan) return null;
  const left = [plan.fiveHour, plan.weekly].filter((w) => w.limit > 0).map((w) => w.remainingPct);
  if (!left.length) return null;
  const low = Math.min(...left);
  return low <= 20 ? Math.round(low) : null;
}

export function usageScreenOpen(): boolean {
  return view !== null;
}

export function openUsageScreen(context: UsageContext): void {
  if (view) return;
  ctx = context;
  refreshNote = "";
  view = context.el("div", "usage-view");
  document.body.appendChild(view);
  paint();
  void loadPlanUsage();
  void loadHistory();
}

export function closeUsageScreen(): void {
  view?.remove();
  view = null;
  ctx = null;
}

/** The computer's row moved (a fresh catalog): the agents' part follows. */
export function repaintUsageScreen(): void {
  if (view) paint();
}

async function loadHistory(): Promise<void> {
  const ask = ++historyAsk;
  const want = days;
  historyError = "";
  if (history && history.buckets.length !== (want === 1 ? 24 : want)) history = null;
  if (view) paint();
  try {
    const raw = await readUsageHistory(want);
    if (ask !== historyAsk) return;
    history = historySummary(raw);
    if (!history) historyError = "Could not read your usage.";
  } catch (error) {
    if (ask !== historyAsk) return;
    historyError = error instanceof Error ? error.message : String(error);
  }
  if (view) paint();
}

// ── Drawing ──────────────────────────────────────────────────────────────

function paint(): void {
  if (!view || !ctx) return;
  const { el, icon } = ctx;
  const keep = view.querySelector<HTMLElement>(".usage-scroll")?.scrollTop ?? 0;
  view.textContent = "";

  const bar = el("div", "usage-bar");
  const close = el("button", "icon-btn");
  close.appendChild(icon("x", 20));
  close.title = "Close";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => closeUsageScreen());
  const heading = el("div", "usage-heading");
  heading.append(el("div", "usage-title", "Usage"), el("div", "usage-sub", "What's left, and your use on every device"));
  bar.append(close, heading);
  view.appendChild(bar);

  const scroll = el("div", "usage-scroll");
  scroll.append(planSection(), historySection());
  const agents = agentsSection();
  if (agents) scroll.appendChild(agents);
  view.appendChild(scroll);
  scroll.scrollTop = keep;
}

function planSection(): HTMLElement {
  const { el } = ctx!;
  const card = el("section", "usage-card");
  const head = el("div", "usage-card-head");
  head.appendChild(el("span", "usage-card-name", "Your plan"));
  if (plan?.planLabel) head.appendChild(el("span", "usage-pill", plan.planLabel));
  card.appendChild(head);
  if (!plan) {
    card.appendChild(el("div", "usage-empty", planError || "Reading your plan..."));
    return card;
  }
  const limits = planLimits(plan, planAt);
  if (!limits.windows.length) {
    card.appendChild(el("div", "usage-empty", limits.unavailable?.message ?? "No limit right now"));
    return card;
  }
  for (const window of limits.windows) card.appendChild(windowRow(window));
  return card;
}

function windowRow(window: UsageWindow): HTMLElement {
  const { el } = ctx!;
  const left = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
  const row = el("div", "usage-window");
  const top = el("div", "usage-window-top");
  top.append(el("span", "usage-window-label", window.label), el("span", "usage-window-left", `${left}% left`));
  const meter = el("div", `usage-meter${left <= 20 ? " low" : ""}`);
  const fill = el("span");
  fill.style.width = `${left}%`;
  meter.appendChild(fill);
  meter.setAttribute("role", "img");
  meter.setAttribute("aria-label", `${window.label}: ${left}% left`);
  row.append(top, meter);
  const resets = resetText(window.resetsAt);
  if (resets) row.appendChild(el("div", "usage-window-meta", resets));
  return row;
}

function historySection(): HTMLElement {
  const { el, icon } = ctx!;
  const box = el("section", "usage-section");
  const head = el("div", "usage-section-head");
  head.appendChild(el("h2", "usage-section-title", "Your usage"));
  const chips = el("div", "usage-chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "Period");
  for (const [value, label] of PERIODS) {
    const chip = el("button", value === days ? "on" : "", label);
    chip.setAttribute("aria-pressed", String(value === days));
    chip.addEventListener("click", () => {
      if (value === days) return;
      days = value;
      localStorage.setItem(DAYS_KEY, String(value));
      void loadHistory();
    });
    chips.appendChild(chip);
  }
  head.appendChild(chips);
  box.appendChild(head);

  if (!history) {
    box.appendChild(el("div", "usage-empty", historyError || "Reading your usage..."));
    return box;
  }
  const sideTokens = { chat: 0, code: 0 };
  const perBucket = history.buckets.map(() => ({ chat: 0, code: 0 }));
  for (const model of history.models) {
    const side = sideOfModel(model.model);
    model.buckets.forEach((bucket, i) => {
      sideTokens[side] += bucket.tokens;
      perBucket[i][side] += bucket.tokens;
    });
  }
  const total = sideTokens.chat + sideTokens.code;
  if (total === 0) {
    box.appendChild(el("div", "usage-empty", "No activity in this window."));
    return box;
  }
  const replies = Object.values(history.sessions).reduce((sum, n) => sum + n, 0);
  const summary = el("div", "usage-total");
  summary.append(el("span", "usage-total-value", tokens(total)), el("span", "usage-total-unit", `tokens · ${count(replies, "reply", "replies")}`));
  box.appendChild(summary);

  const legend = el("div", "usage-legend");
  for (const side of ["chat", "code"] as const) {
    const item = el("div", `usage-legend-item side-${side}`);
    item.append(el("span", "usage-dot"), icon(side, 14), el("span", "", side === "chat" ? "Chat" : "Code"));
    item.appendChild(el("span", "usage-legend-value", tokens(sideTokens[side])));
    legend.appendChild(item);
  }
  box.appendChild(legend);

  const max = Math.max(1, ...perBucket.map((b) => b.chat + b.code));
  const chart = el("div", "usage-chart");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", `Chat ${tokens(sideTokens.chat)}, Code ${tokens(sideTokens.code)} tokens`);
  perBucket.forEach((bucket, i) => {
    const column = el("div", "usage-col");
    column.title = `${bucketLabel(history!.buckets[i], history!.resolution)}: ${tokens(bucket.chat + bucket.code)}`;
    for (const side of ["code", "chat"] as const) {
      if (!bucket[side]) continue;
      const part = el("span", `side-${side}`);
      part.style.height = `${(bucket[side] / max) * 100}%`;
      column.appendChild(part);
    }
    chart.appendChild(column);
  });
  box.appendChild(chart);
  const axis = el("div", "usage-axis");
  const first = history.buckets[0];
  const last = history.buckets[history.buckets.length - 1];
  axis.append(el("span", "", bucketLabel(first, history.resolution)), el("span", "", bucketLabel(last, history.resolution)));
  box.appendChild(axis);

  const list = el("div", "usage-models");
  const usedBy = (model: { buckets: Array<{ tokens: number }> }) => model.buckets.reduce((sum, b) => sum + b.tokens, 0);
  for (const model of [...history.models].sort((x, y) => usedBy(y) - usedBy(x))) {
    const used = usedBy(model);
    if (!used) continue;
    const side = sideOfModel(model.model);
    const row = el("div", "usage-model");
    const name = el("span", "usage-model-name");
    name.append(icon(side, 14), el("span", "", ctx!.modelLabel(model.model)));
    row.append(name, el("span", "usage-model-share", `${Math.round((used / total) * 100)}%`), el("span", "usage-model-value", tokens(used)));
    list.appendChild(row);
  }
  box.appendChild(list);
  return box;
}

function agentsSection(): HTMLElement | null {
  const { el, icon } = ctx!;
  const catalog = ctx!.catalog();
  const agents: PhoneAgentLimits[] = catalog?.bridgeLimits ?? [];
  if (!agents.length) return null;
  const online = ctx!.deskOnline();
  const box = el("section", "usage-section");
  const head = el("div", "usage-section-head");
  head.appendChild(el("h2", "usage-section-title", "Bridge agents"));
  const refresh = el("button", "usage-refresh", refreshing ? "Checking..." : "Refresh");
  refresh.disabled = refreshing || !online || !catalog?.features?.includes("agent-limits");
  refresh.addEventListener("click", () => void refreshAgents());
  head.appendChild(refresh);
  box.appendChild(head);
  if (!online) box.appendChild(el("div", "usage-note", "Your computer is offline. These are its last readings."));
  else if (refreshNote) box.appendChild(el("div", "usage-note", refreshNote));

  for (const agent of agents) {
    const card = el("div", "usage-card");
    const top = el("div", "usage-card-head");
    const name = el("span", "usage-card-name");
    name.append(icon("plug", 14), el("span", "", agent.name));
    top.appendChild(name);
    if (agent.checkedAt) top.appendChild(el("span", "usage-checked", checkedText(agent.checkedAt)));
    card.appendChild(top);
    if (agent.note || !agent.windows.length) card.appendChild(el("div", "usage-empty", agent.note ?? "No limits reported"));
    for (const window of agent.windows) card.appendChild(windowRow(window));
    box.appendChild(card);
  }
  return box;
}

async function refreshAgents(): Promise<void> {
  if (!ctx || refreshing) return;
  refreshing = true;
  refreshNote = "";
  paint();
  const problem = await ctx.refreshAgents();
  refreshing = false;
  refreshNote = problem ?? "";
  if (view) paint();
}

// ── Words ────────────────────────────────────────────────────────────────

function tokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function span(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ${mins % 60 ? `${mins % 60} min` : ""}`.trim();
  return `${Math.floor(hours / 24)} d ${hours % 24 ? `${hours % 24} h` : ""}`.trim();
}

function resetText(iso: string | undefined): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const left = at - Date.now();
  return left > 0 ? `Resets in ${span(left)}` : "Resets any moment";
}

function checkedText(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const ago = Date.now() - at;
  return ago < 60_000 ? "Checked just now" : `Checked ${span(ago)} ago`;
}

function bucketLabel(ms: number, resolution: "hour" | "day"): string {
  const date = new Date(ms);
  return resolution === "hour"
    ? date.toLocaleTimeString(undefined, { hour: "numeric" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
