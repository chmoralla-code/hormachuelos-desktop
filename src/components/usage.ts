import { api, type UsageSummary, type UsageWindow } from "../ipc";
import { icon } from "./icons";
import { PROVIDERS } from "./models";

/** When an account's usage comes back: each step's moment and tokens, and when
 *  the window is empty again (account_usage's `refills`). */
export interface UsageRefills {
  window: "day" | "week" | "month";
  steps: { at: number; tokens: number }[];
  fullAt: number | null;
}

function formatTokens(value: number): string {
  if (value >= 1_000_000_000) {
    const billions = value / 1_000_000_000;
    return `${billions >= 10 ? billions.toFixed(0) : billions.toFixed(1)}B`;
  }
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${millions >= 10 ? millions.toFixed(0) : millions.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    return `${thousands >= 10 ? thousands.toFixed(0) : thousands.toFixed(1)}K`;
  }
  return String(value);
}

/** The absolute read of one window: tokens spent against its budget. */
function tokenLine(window: UsageWindow): string {
  const used = formatTokens(window.used);
  if (window.limit <= 0) return `${used} tokens used`;
  return `${used} / ${formatTokens(window.limit)} tokens used`;
}

function formatMoney(value: number, currency: string): string {
  return `${currency} ${value.toFixed(2)}`;
}

/** Where the panel remembers being folded, so a restart keeps it that way. */
const COLLAPSED_KEY = "hm.usage.collapsed";

/** How full a window's bar looks: plenty, running low, or nearly spent. */
export function levelFor(remainingPct: number): "ok" | "low" | "empty" {
  if (remainingPct <= 5) return "empty";
  if (remainingPct <= 20) return "low";
  return "ok";
}

/** Resolve a model id to the label shown in the picker. */
function modelLabel(id: string): string {
  for (const provider of PROVIDERS) {
    const match = provider.models.find((option) => option.model === id);
    if (match) return match.label;
  }
  return id;
}

/**
 * Sidebar block mirroring the assistant "Usage remaining" panel: the rolling
 * 5-hour headroom (while the account has that cap switched on) and the rolling
 * weekly one, plus the plan status the account provides. Token counts, the
 * per-model breakdown and the internal resale economics sit behind the
 * showTokens / showModels / showEconomics switches, all off by default: the
 * client reads percentages, and the token figures live in the admin dashboard.
 */
/** How long a signed-in panel waits for the account's numbers before showing
 *  the local read anyway (offline, or the account is slow to answer). */
const ACCOUNT_WAIT_MS = 20_000;

export class UsagePanel {
  node: HTMLElement;
  private body: HTMLElement;
  private planValue: HTMLElement;
  /** "Total used": everything this account has used since it joined. */
  private totalRow: HTMLElement;
  private totalValue: HTMLElement;
  private fiveBlock: HTMLElement;
  private fivePct: HTMLElement;
  private fiveReset: HTMLElement;
  private fiveFill: HTMLElement;
  private fiveTokens: HTMLElement;
  private weeklyPct: HTMLElement;
  private weeklyReset: HTMLElement;
  private weeklyFill: HTMLElement;
  private weeklyTokens: HTMLElement;
  private weeklyName: HTMLElement;
  private moneyCost: HTMLElement;
  private moneyEarnedLabel: HTMLElement;
  private moneyEarned: HTMLElement;
  private moneyProfit: HTMLElement;
  private modelsBox: HTMLElement;
  /** The folded panel's one-line read: a small bar and the percentage left. */
  private mini: HTMLElement;
  private miniFill: HTMLElement;
  private miniPct: HTMLElement;
  private collapsed = false;
  private pending = false;
  /**
   * Until the account's own numbers arrive, a signed-in app shows "Syncing"
   * rather than this PC's local tally: at launch the local ledger can be empty
   * or behind, and a client saw "100% left" for a moment on an account with
   * 10% left. Cleared by the account's answer, by signing out, or after
   * ACCOUNT_WAIT_MS so an offline app still shows its local read.
   */
  private awaitingAccount = true;
  private awaitTimer: number | undefined;
  private showEconomics: boolean;
  private showModels: boolean;
  private showTokens: boolean;
  private planStatus: string | null = null;
  /** Fired after every successful refresh, for the account sync. */
  onSummary?: (summary: UsageSummary) => void;
  /** Told on every drawing - a fresh read or a summary handed in - so a second
   *  view of the same numbers (the sidebar's slim row) can never lag behind. */
  onRender?: (summary: UsageSummary) => void;
  /** "Details" under the card: the Usage window with the plan's history. */
  onDetails?: () => void;
  /** Told instead of onRender while the account's numbers are still on the way. */
  onSyncing?: () => void;

  constructor(options: { showEconomics?: boolean; showModels?: boolean; showTokens?: boolean } = {}) {
    this.showEconomics = options.showEconomics === true;
    this.showModels = options.showModels === true;
    this.showTokens = options.showTokens === true;
    // Waiting from the first paint; a sign-in check that never comes still ends it.
    this.awaitTimer = window.setTimeout(() => this.waitForAccount(false), ACCOUNT_WAIT_MS);
    this.node = document.createElement("section");
    this.node.className = "usage-panel";

    const head = document.createElement("button");
    head.type = "button";
    head.className = "usage-head";
    head.appendChild(icon("clock", 14));
    const title = document.createElement("span");
    title.className = "usage-title";
    title.textContent = "Usage remaining";
    head.appendChild(title);
    // Shown only while the panel is folded, so the usage stays in view
    // during a run without opening the panel.
    this.mini = document.createElement("span");
    this.mini.className = "usage-mini";
    const miniTrack = document.createElement("span");
    miniTrack.className = "usage-mini-track";
    this.miniFill = document.createElement("span");
    this.miniFill.className = "usage-mini-fill";
    miniTrack.appendChild(this.miniFill);
    this.miniPct = document.createElement("span");
    this.miniPct.className = "usage-mini-pct";
    this.mini.appendChild(miniTrack);
    this.mini.appendChild(this.miniPct);
    this.mini.hidden = true;
    head.appendChild(this.mini);
    const chevron = icon("chevron", 12);
    chevron.classList.add("usage-chevron");
    head.appendChild(chevron);
    head.addEventListener("click", () => this.toggle());

    this.body = document.createElement("div");
    this.body.className = "usage-body";

    // The 5-hour cap sits above the week, and only while the account has it
    // switched on; the render folds the row away when there is no cap.
    const fiveRow = this.windowRow("5h");
    this.fiveBlock = fiveRow.block;
    this.fivePct = fiveRow.pct;
    this.fiveReset = fiveRow.reset;
    this.fiveFill = fiveRow.fill;
    this.fiveTokens = fiveRow.tokens;

    const weeklyRow = this.windowRow("Weekly");
    this.weeklyPct = weeklyRow.pct;
    this.weeklyReset = weeklyRow.reset;
    this.weeklyFill = weeklyRow.fill;
    this.weeklyTokens = weeklyRow.tokens;
    this.weeklyName = weeklyRow.name;

    const planRow = document.createElement("div");
    planRow.className = "usage-plan-row usage-plan-name";
    const planLabel = document.createElement("span");
    planLabel.textContent = "Plan";
    // Plan status only: the account (the website login) is the source of
    // truth, so there is nothing to switch here.
    this.planValue = document.createElement("span");
    this.planValue.className = "usage-plan-value";
    planRow.appendChild(planLabel);
    planRow.appendChild(this.planValue);

    // The lifetime total sits beside the plan: it never resets, so it reads
    // as a fact about the account rather than as a window.
    this.totalRow = document.createElement("div");
    this.totalRow.className = "usage-plan-row";
    const totalLabel = document.createElement("span");
    totalLabel.textContent = "Total used";
    this.totalValue = document.createElement("span");
    this.totalValue.className = "usage-plan-value";
    this.totalRow.append(totalLabel, this.totalValue);
    this.totalRow.hidden = true;

    // After a payment, until the client picks Weekly or Daily on the website.
    this.setupPrompt = document.createElement("button");
    this.setupPrompt.type = "button";
    this.setupPrompt.className = "usage-setup-prompt";
    this.setupPrompt.textContent = "Choose how your tokens refill →";
    this.setupPrompt.title = "One-time setup for your new plan: Weekly or Daily, and an optional 5-hour pace";
    this.setupPrompt.hidden = true;
    this.setupPrompt.addEventListener("click", () => this.onSetup?.());

    const money = document.createElement("div");
    money.className = "usage-money";
    // Cost, earnings and profit are internal economics; the shipped panel
    // shows only the usage windows. Flip showEconomics to bring them back.
    money.hidden = !this.showEconomics;
    const cost = this.moneyRow("Cost");
    this.moneyCost = cost.value;
    const earned = this.moneyRow("Earned");
    this.moneyEarnedLabel = earned.label;
    this.moneyEarned = earned.value;
    const profit = this.moneyRow("Profit", true);
    this.moneyProfit = profit.value;
    money.appendChild(cost.row);
    money.appendChild(earned.row);
    money.appendChild(profit.row);

    const modelsHead = document.createElement("div");
    modelsHead.className = "usage-section";
    modelsHead.textContent = "By model (7d)";
    modelsHead.title =
      "Cap-weighted tokens per model in the rolling week; the account's own list once signed in.";
    modelsHead.hidden = !this.showModels;
    this.modelsBox = document.createElement("div");
    this.modelsBox.className = "usage-models";
    this.modelsBox.hidden = !this.showModels;

    this.body.appendChild(fiveRow.block);
    this.body.appendChild(weeklyRow.block);
    this.body.appendChild(planRow);
    this.body.appendChild(this.totalRow);
    this.body.appendChild(this.setupPrompt);
    this.body.appendChild(money);
    this.body.appendChild(modelsHead);
    this.body.appendChild(this.modelsBox);

    this.node.appendChild(head);
    const details = document.createElement("button");
    details.type = "button";
    details.className = "usage-details";
    details.textContent = "Details";
    details.title = "Your usage by day and model";
    details.addEventListener("click", () => this.onDetails?.());
    this.body.appendChild(details);
    this.node.appendChild(this.body);

    try {
      if (window.localStorage.getItem(COLLAPSED_KEY) === "1") this.setCollapsed(true);
    } catch {
      /* storage is a convenience; the panel simply starts open */
    }
  }

  private windowRow(label: string) {
    // One window as a small card: the numbers on the top line, the bar under
    // them filling with whatever is left of the window.
    const block = document.createElement("div");
    block.className = "usage-window";
    const row = document.createElement("div");
    row.className = "usage-row";
    const name = document.createElement("span");
    name.className = "usage-win";
    name.textContent = label;
    const pct = document.createElement("span");
    pct.className = "usage-pct";
    const reset = document.createElement("span");
    reset.className = "usage-reset";
    row.appendChild(name);
    row.appendChild(pct);
    row.appendChild(reset);
    const track = document.createElement("div");
    track.className = "usage-track";
    const fill = document.createElement("div");
    fill.className = "usage-fill";
    track.appendChild(fill);
    // What the bar is made of, in plain tokens: the absolute read that sits
    // under the percentage.
    const tokens = document.createElement("div");
    tokens.className = "usage-tokens";
    tokens.hidden = !this.showTokens;
    block.appendChild(row);
    block.appendChild(track);
    block.appendChild(tokens);
    block.title = "Peak-hour use counts double toward this window.";
    return { block, name, pct, reset, fill, tokens };
  }

  private moneyRow(label: string, profit = false) {
    const row = document.createElement("div");
    row.className = `usage-money-row${profit ? " profit" : ""}`;
    const name = document.createElement("span");
    name.textContent = label;
    const value = document.createElement("span");
    value.className = "usage-money-value";
    row.appendChild(name);
    row.appendChild(value);
    return { row, label: name, value };
  }

  private toggle() {
    this.setCollapsed(!this.collapsed);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, this.collapsed ? "1" : "0");
    } catch {
      /* storage is a convenience; the fold still works for this session */
    }
  }

  private setCollapsed(collapsed: boolean) {
    this.collapsed = collapsed;
    this.node.classList.toggle("collapsed", collapsed);
    // Before the first reading there is no number to show, so the mini read
    // appears with the first render rather than as an empty bar.
    this.mini.hidden = !collapsed || !this.miniPct.textContent;
  }

  /** Why the 5-hour row reads low while its own window is fresh: the week
   *  (or day, or month) has less left. */
  private heldText(remainingPct: number): string {
    const name = this.windowKind === "day" ? "daily" : this.windowKind === "month" ? "monthly" : "weekly";
    return remainingPct <= 0
      ? `${name.charAt(0).toUpperCase()}${name.slice(1)} limit reached`
      : `Limited by the ${name} limit`;
  }

  /** Which window the account runs on: "Weekly" (rolling 7 days), "Daily"
   *  (a day from midnight PH time) or "Month" (rolling 30 days). The numbers on
   *  screen are redrawn at once, so a summary taken under the old window never
   *  shows beside the new name. */
  setWindow(kind: "day" | "week" | "month") {
    const changed = this.windowKind !== kind;
    this.windowKind = kind;
    this.weeklyName.textContent = kind === "month" ? "Month" : kind === "day" ? "Daily" : "Weekly";
    if (changed && this.lastSummary) this.render(this.lastSummary);
  }

  private lastSummary: UsageSummary | null = null;
  /** When the account's usage comes back (account_usage's `refills`). */
  private refills: UsageRefills | null = null;

  private setupPrompt: HTMLButtonElement;
  private onSetup: (() => void) | null = null;

  /** Shows the one-time setup link while the account has it pending. */
  setSetupPrompt(show: boolean, onSetup: () => void) {
    this.onSetup = onSetup;
    this.setupPrompt.hidden = !show;
  }

  /** A day resets at a time of day; the week and the month on a date. */
  private windowKind: "day" | "week" | "month" = "week";

  /** Everything the account has used since it joined; hidden until known. */
  setTotal(realTokens: number, planTokens: number, since: string | null) {
    this.totalValue.textContent = `${formatTokens(realTokens)} tokens`;
    const from = since
      ? ` since ${new Date(since).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`
      : "";
    this.totalRow.title = `Every token the AI has processed for you${from}, on every model - HORMACHUELOS Fusion (free) included. ${formatTokens(planTokens)} of it counted against your plan.`;
    this.totalRow.hidden = false;
  }

  /** The account's plan status, shown instead of the local accounting tier. */
  setPlanStatus(text: string) {
    this.planStatus = text;
    this.planValue.textContent = text;
  }

  async refresh(force = false) {
    if (this.pending && !force) return;
    this.pending = true;
    try {
      const summary = await api.usageSummary();
      this.render(summary);
      this.onSummary?.(summary);
    } catch {
      /* the panel is informational; a failed refresh keeps the last values */
    } finally {
      this.pending = false;
    }
  }

  /**
   * Show a summary the app already has, without asking again. Used when the
   * account hands back its own windows: that answer is newer than anything a
   * fresh local read would produce.
   */
  applySummary(summary: UsageSummary) {
    this.waitForAccount(false, false);
    this.render(summary);
  }

  /**
   * Whether the panel is waiting for the account's numbers (see
   * awaitingAccount). On: signed in, the account has not answered yet. Off:
   * the account answered, or there is no account.
   */
  waitForAccount(on: boolean, redraw = true) {
    window.clearTimeout(this.awaitTimer);
    this.awaitingAccount = on;
    if (on) this.awaitTimer = window.setTimeout(() => this.waitForAccount(false), ACCOUNT_WAIT_MS);
    if (redraw && this.lastSummary) this.render(this.lastSummary);
  }

  private renderSyncing() {
    this.fiveBlock.hidden = true;
    for (const pct of [this.weeklyPct, this.miniPct]) pct.textContent = "…";
    for (const fill of [this.weeklyFill, this.miniFill]) {
      fill.style.width = "0%";
      fill.dataset["level"] = "ok";
    }
    this.weeklyReset.textContent = "Syncing with your account…";
    this.weeklyTokens.textContent = "";
    this.mini.title = "Syncing usage with your account…";
    this.mini.hidden = !this.collapsed;
    this.onSyncing?.();
  }

  private render(summary: UsageSummary) {
    this.lastSummary = summary;
    if (this.awaitingAccount) {
      this.renderSyncing();
      return;
    }
    this.onRender?.(summary);
    const { fiveHour, weekly, currency } = summary;

    // The 5-hour cap only shows while the account has it switched on: a zero
    // limit means no cap, and the row folds away.
    this.fiveBlock.hidden = fiveHour.limit <= 0;
    this.fivePct.textContent = `${fiveHour.remainingPct}%`;
    this.fiveReset.textContent = this.resetLabel(fiveHour.resetsAt, "time");
    this.fiveFill.style.width = `${Math.min(100, Math.max(0, fiveHour.remainingPct))}%`;
    this.fiveTokens.textContent = tokenLine(fiveHour);
    // Held back by the week: its reset time would bring nothing back, so the
    // row says what is really in the way.
    if (fiveHour.heldBy) this.fiveReset.textContent = this.heldText(fiveHour.remainingPct);

    this.weeklyPct.textContent = `${weekly.remainingPct}%`;
    this.weeklyReset.textContent = this.refillText(weekly.limit) ?? this.resetLabel(this.windowResetsAt(weekly.resetsAt), this.windowKind === "day" ? "time" : "date");
    // The bar says the same thing the number does - what is left - so the two
    // can never disagree.
    this.weeklyFill.style.width = `${Math.min(100, Math.max(0, weekly.remainingPct))}%`;
    this.weeklyTokens.textContent = tokenLine(weekly);

    this.fiveFill.dataset["level"] = levelFor(fiveHour.remainingPct);
    this.weeklyFill.dataset["level"] = levelFor(weekly.remainingPct);
    this.renderMini(summary);

    this.planValue.textContent = this.planStatus ?? summary.planLabel;

    this.moneyEarnedLabel.textContent = this.moneyRowLabel(summary);
    this.moneyCost.textContent = formatMoney(summary.totals.cost, currency);
    this.moneyEarned.textContent = formatMoney(summary.totals.earnings, currency);
    this.moneyProfit.textContent = formatMoney(summary.totals.profit, currency);

    if (!this.showModels) return;

    this.modelsBox.innerHTML = "";
    if (summary.models.length === 0) {
      const empty = document.createElement("div");
      empty.className = "usage-empty";
      empty.textContent = "No usage recorded yet.";
      this.modelsBox.appendChild(empty);
      return;
    }
    for (const model of summary.models) {
      const row = document.createElement("div");
      row.className = "usage-model";
      const top = document.createElement("div");
      top.className = "usage-model-top";
      const name = document.createElement("span");
      name.className = "usage-model-name";
      name.textContent = modelLabel(model.model);
      name.title = model.model;
      top.appendChild(name);
      // The token count is the one number the dashboard shows for a model, so
      // it stays visible whatever the economics switch says.
      const tokens = document.createElement("span");
      tokens.className = "usage-model-tokens";
      tokens.textContent = `${formatTokens(model.tokens)} tokens`;
      tokens.title = `${formatTokens(model.tokens)} cap-weighted tokens in the last 7 days`;
      top.appendChild(tokens);
      if (this.showEconomics) {
        const amount = document.createElement("span");
        amount.className = "usage-model-earn";
        amount.textContent = formatMoney(model.earnings, currency);
        top.appendChild(amount);
      }
      const detail = document.createElement("div");
      detail.className = "usage-model-detail";
      detail.textContent = `${formatTokens(model.input)} in - ${formatTokens(
        model.output
      )} out - ${formatTokens(model.cache)} cache`;
      row.appendChild(top);
      row.appendChild(detail);
      if (this.showEconomics) {
        const profit = document.createElement("div");
        profit.className = "usage-model-profit";
        profit.textContent = `cost ${formatMoney(model.cost, currency)} - profit ${formatMoney(
          model.profit,
          currency
        )}`;
        row.appendChild(profit);
      }
      this.modelsBox.appendChild(row);
    }
  }

  /**
   * The folded read shows the window that will stop the user first: the
   * 5-hour one when it is switched on and has less left, the wide one
   * otherwise.
   */
  private renderMini(summary: UsageSummary) {
    const { fiveHour, weekly } = summary;
    const useFive = fiveHour.limit > 0 && fiveHour.remainingPct < weekly.remainingPct;
    const tightest = useFive ? fiveHour : weekly;
    const name = useFive ? "5-hour" : this.weeklyName.textContent || "Weekly";
    const pct = Math.min(100, Math.max(0, tightest.remainingPct));
    this.miniFill.style.width = `${pct}%`;
    this.miniFill.dataset["level"] = levelFor(tightest.remainingPct);
    this.miniPct.textContent = `${tightest.remainingPct}%`;
    const reset = this.resetLabel(useFive ? tightest.resetsAt : this.windowResetsAt(tightest.resetsAt), useFive || this.windowKind === "day" ? "time" : "date");
    const refill = useFive ? null : this.refillText(weekly.limit);
    this.mini.title = `${name}: ${tightest.remainingPct}% left${refill ? ` - ${refill}` : reset ? `, resets ${reset}` : ""}`;
    this.mini.hidden = !this.collapsed;
  }

  private moneyRowLabel(summary: UsageSummary): string {
    const multiplier = Number.isInteger(summary.multiplier)
      ? summary.multiplier.toFixed(0)
      : summary.multiplier.toFixed(1);
    return `Earned (${multiplier}x)`;
  }

  /** A Daily window always refills at the next midnight PH time. A reset that
   *  is missing, already past or more than a day away (a local 7-day estimate)
   *  is replaced by that midnight, so the bar never shows a guessed date. */
  private windowResetsAt(resetsAt: number | null): number | null {
    if (this.windowKind !== "day") return resetsAt;
    const now = Date.now();
    const plausible = resetsAt !== null && resetsAt > now && resetsAt - now <= 25 * 3_600_000;
    if (plausible) return resetsAt;
    // Midnight in Manila (UTC+8, no daylight saving) is 16:00 UTC.
    const next = new Date(now);
    next.setUTCHours(16, 0, 0, 0);
    if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
    return next.getTime();
  }

  /** The account's refill schedule, from its latest answer. */
  setRefills(refills: UsageRefills | null) {
    this.refills = refills;
    if (this.lastSummary) this.render(this.lastSummary);
  }

  /**
   * When usage comes back, exactly. A Weekly or Monthly window is rolling: each
   * day's usage returns 7 (or 30) days later at 8:00 AM Manila time, so
   * "resets Oct 7" read as a full plan on Oct 7. Now: "+13% back Oct 7, 8:00 AM
   * - full Oct 12, 8:00 AM". A Daily window: "full again 12:00 AM".
   */
  refillText(limit: number): string | null {
    const steps = this.refills?.steps ?? [];
    if (steps.length === 0) return null;
    const when = (at: number) => this.resetLabel(at, "date");
    const fullAt = this.refills?.fullAt ?? steps[steps.length - 1].at;
    if (this.refills?.window === "day" || steps.length === 1) return `full again ${this.resetLabel(fullAt, this.refills?.window === "day" ? "time" : "date")}`;
    const share = limit > 0 ? Math.max(1, Math.round((steps[0].tokens / limit) * 100)) : 0;
    return `${share ? `+${share}% back` : "more back"} ${when(steps[0].at)} - full ${when(fullAt)}`;
  }

  private resetLabel(resetsAt: number | null, kind: "time" | "date"): string {
    if (!resetsAt) return "";
    const date = new Date(resetsAt);
    if (Number.isNaN(date.getTime())) return "";
    // A week or a month resets on a date - and at a time of day, which people
    // asked about: "Oct 6, 8:00 AM", not just "Oct 6".
    return kind === "time"
      ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
}
