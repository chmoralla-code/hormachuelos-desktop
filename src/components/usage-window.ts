/**
 * The Usage window. On the Bridge side: what the user's own agents (Claude
 * Code, Codex...) have left of their plan limits, and what they spent in cost
 * and tokens, read from the agents' own log files. On Code and Chat: what the
 * HORMACHUELOS plan has left, and the account's usage from every device
 * (my_usage_history), split into Chat and Code. Opened from the "Usage"
 * button, or Ctrl+U (Cmd+U on a Mac).
 */
import "./usage-window.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ProviderStatus, UsageLimits, UsageModel, UsageSummary, UsageWindow } from "../bridge";
import { api } from "../ipc";
import {
  CHART_H,
  CHART_W,
  EMPTY_SPLIT,
  type Pace,
  type UsageTotals,
  areaPath,
  byProvider,
  chartY,
  countdown,
  elapsed,
  formatShare,
  formatTokens,
  formatUsd,
  leftPercent,
  monotonePath,
  niceScale,
  pace,
  resetAt,
  shownWindow,
  sortWindows,
  splitTotal,
  timeLeftPercent,
  totalsOf
} from "../usage-math";
import { historySummary, limitsOfStatus, planLimits, planTabs, type PlanState } from "../plan-usage";
import { bridgeMark } from "./bridge-picker";
import { icon } from "./icons";

type Metric = "cost" | "tokens" | "limits";
type Days = 1 | 7 | 30 | 90;
interface Prefs {
  metric: Metric;
  windowDays: Days;
  hiddenProviders: string[];
}

const PREFS_KEY = "hm:usage-window:v1";
/** Background limit checks run at most this often; the refresh button skips the wait. */
const REFRESH_COOLDOWN_MS = 5 * 60_000;
/**
 * While the window is open and on screen, the limits are read again this
 * often, from each agent itself (the same as typing /usage). Never faster:
 * a person checks now and then, a bot every few seconds.
 */
const LIVE_EVERY_MS = 2 * 60_000;
/** "Checked 3 min ago" counts up this often while the window is open. */
const TICK_MS = 30_000;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? "Cmd" : "Ctrl";

/** Each agent's name and signature telemetry accent colour. */
const PROVIDERS: Record<string, { label: string; color: string }> = {
  codex: { label: "Codex", color: "#10b981" },
  claude: { label: "Claude Code", color: "#e07a52" },
  grok: { label: "Grok Build", color: "color-mix(in oklab, var(--text) 72%, var(--bg))" },
  cursor: { label: "Cursor", color: "#8b8b8b" },
  opencode: { label: "OpenCode", color: "#5b9bbd" },
  deepseek: { label: "DeepSeek", color: "#4d6bfe" },
  // The plan's own view: the account's usage split by side.
  code: { label: "Code", color: "#5b8def" },
  chat: { label: "Chat", color: "#2bbd98" },
  hormachuelos: { label: "HORMACHUELOS", color: "color-mix(in oklab, var(--text) 80%, var(--bg))" },
  antigravity: { label: "Antigravity", color: "#8b7cf6" },
  pi: { label: "Pi", color: "#4d9f8a" }
};

const PERIODS: Array<[Days, string]> = [
  [1, "Past 24h"],
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"]
];
const METRICS: Array<[Metric, string, string]> = [
  ["cost", "Cost", "C"],
  ["tokens", "Tokens", "T"],
  ["limits", "Limits", "L"]
];
const PACE_LOOK: Record<Pace, [string, string]> = {
  ahead: ["trendingUp", "Ahead of pace: spending faster than the window elapses"],
  on: ["gauge", "On pace with the window"],
  under: ["trendingDown", "Under pace: headroom left for the rest of the window"]
};

// ── State ────────────────────────────────────────────────────────────────

let prefs = readPrefs();
let backdrop: HTMLElement | null = null;
let dialog: HTMLElement;
let body: HTMLElement;
let launcher: HTMLButtonElement | null = null;
let returnFocus: HTMLElement | null = null;

let statuses: ProviderStatus[] | null = null;
let statusError = "";
let lastLimitsCheck = 0;
let limitsCheck: Promise<void> | null = null;
/** Countdowns are read against this; it moves on each tab switch and refresh, not by the second. */
let now = Date.now();

let summary: { days: Days; offsetMinutes: number; data?: UsageSummary; error?: string } | null = null;
let summaryAsk = 0;

let liveTimer = 0;

/** What the window shows: the Bridge agents, or the HORMACHUELOS plan (Code and Chat). */
type Source = "plan" | "agents";
let source: Source = "agents";
/** The plan as the app last read it (main.ts hands it over), with when. */
let planNow: { plan: PlanState; at: number } | null = null;
let planHistory: ((days: number, offsetMinutes: number) => Promise<unknown>) | null = null;
let pickSource: () => Source = () => "agents";

/** The plan's windows, from the app's own usage read: the window never reads them itself. */
export function setPlanUsage(plan: PlanState): void {
  planNow = { plan, at: Date.now() };
  if (backdrop && source === "plan" && metricNow() === "limits") renderBody();
}

/** How the window reads the account's history: (days, minutes east of UTC) -> my_usage_history()'s answer. */
export function setPlanHistoryLoader(load: (days: number, offsetMinutes: number) => Promise<unknown>): void {
  planHistory = load;
}

/** Which view the button and Ctrl+U open: main.ts answers by the side on screen. */
export function setUsageSourcePicker(pick: () => Source): void {
  pickSource = pick;
}

/** The tab on screen: the plan has no Cost tab, so a saved Cost shows Tokens there. */
function metricNow(): Metric {
  return planTabs(source).includes(prefs.metric) ? prefs.metric : "tokens";
}

/**
 * What the window already read of each agent's limits, for the phone. Never
 * checks: empty until the limits were read once this run. An agent that was
 * checked and reports none says so instead of reading as not checked.
 */
export function knownAgentLimits(): Array<{ agent: string; name: string; driver: string; limits: UsageLimits | null }> {
  return (statuses ?? [])
    .filter((s) => s.instance.enabled)
    .map((s) => ({
      agent: s.instance.id,
      name: s.instance.displayName || s.name,
      driver: s.instance.driver,
      limits: limitsOfStatus(s)
    }));
}

let limitsChanged: () => void = () => {};
/** Told whenever the agents' limits change (a check, a live update), so main.ts can tell the phone. */
export function onAgentLimitsChange(listener: () => void): void {
  limitsChanged = listener;
}

/** Read every agent's limits now (the phone's Refresh); main.ts keeps its own cooldown. */
export async function checkAgentLimits(): Promise<void> {
  await fetchStatuses(true);
  if (backdrop && source === "agents" && metricNow() === "limits") {
    now = Date.now();
    renderBody();
  }
}

/** Put one provider's fresh check in the list, and on screen when the window shows limits. */
function mergeStatus(next: ProviderStatus) {
  if (!statuses) return;
  statuses = statuses.map((s) => (s.instance.id === next.instance.id ? next : s));
  limitsChanged();
  if (backdrop && metricNow() === "limits") {
    now = Date.now();
    renderBody();
  }
}

/**
 * Read one provider's limits again (after a Bridge reply, or the window's
 * timer). Only once the Usage window has been opened this run: nobody looking
 * means no checks. The app's own cooldowns still hold (a minute between checks).
 */
export function refreshProviderLimits(agent: string) {
  const known = statuses?.find((s) => s.instance.id === agent);
  if (!known?.usageLimits || known.usageLimits.unavailable) return;
  invoke<ProviderStatus>("bridge_provider_limits", { agent }).then(mergeStatus, (err) =>
    console.error("Usage: could not check the limits again", err)
  );
}

// Codex sends its limits by itself while it works: shown as they come.
void listen<{ agent: string; limits: UsageLimits }>("bridge-usage-live", ({ payload }) => {
  const known = statuses?.find((s) => s.instance.id === payload.agent);
  if (known) mergeStatus({ ...known, usageLimits: payload.limits });
});

/** Every half minute while open: the "Checked" times count up, and every two minutes the limits are read again. */
function liveTick() {
  if (!backdrop || document.hidden) return;
  now = Date.now();
  for (const span of body.querySelectorAll<HTMLElement>(".uw-checked[data-at]")) span.textContent = checkedText(span.dataset["at"] ?? "");
  if (metricNow() !== "limits" || !statuses || limitsCheck || Date.now() - lastLimitsCheck < LIVE_EVERY_MS) return;
  lastLimitsCheck = Date.now();
  for (const s of statuses) refreshProviderLimits(s.instance.id);
}

/** Reset cached limits and log summaries when providers or accounts change. */
export function invalidateUsageCache(): void {
  lastLimitsCheck = 0;
  statuses = null;
  summary = null;
  limitsChanged();
}
let busy = 0;
let breakdown: "model" | "time" = "model";

const header = {
  periodSeg: null as HTMLElement | null,
  metricSeg: null as HTMLElement | null,
  refresh: null as HTMLButtonElement | null,
  providerLabel: null as HTMLElement | null,
  range: null as HTMLElement | null
};

function readPrefs(): Prefs {
  const fallback: Prefs = { metric: "limits", windowDays: 30, hiddenProviders: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
    if (!saved) return fallback;
    return {
      metric: METRICS.some(([m]) => m === saved.metric) ? (saved.metric as Metric) : fallback.metric,
      windowDays: PERIODS.some(([d]) => d === saved.windowDays) ? (saved.windowDays as Days) : fallback.windowDays,
      hiddenProviders: Array.isArray(saved.hiddenProviders) ? saved.hiddenProviders.filter((p) => typeof p === "string") : []
    };
  } catch (err) {
    console.error("Usage: could not read the saved choices", err);
    return fallback;
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (err) {
    console.error("Usage: could not save the choices", err);
  }
}

// ── Small builders ───────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(name: string, label: string, tip: string): HTMLButtonElement {
  const b = el("button", "uw-icon-btn");
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.title = tip;
  b.append(icon(name, 16));
  return b;
}

function providerLabel(key: string): string {
  return PROVIDERS[key]?.label ?? statuses?.find((s) => s.instance.driver === key)?.name ?? key;
}

function providerColor(key: string): string {
  return PROVIDERS[key]?.color ?? "var(--text)";
}

function mark(driver: string, size = 16): HTMLElement {
  const box = el("span", "uw-mark");
  box.style.setProperty("--uw-mark", `${size}px`);
  // The plan's view groups by side: Chat and Code get the app's own icons.
  box.append(driver === "chat" || driver === "code" ? icon(driver, size) : bridgeMark(driver, size));
  return box;
}

function empty(text: string): HTMLElement {
  return el("p", "uw-empty", text);
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${n === 1 ? word : word === "reply" ? "replies" : `${word}s`}`;
}

/** Typing into a text field: the window's letter keys stay out of the way. */
function typing(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (!(node instanceof HTMLElement)) return false;
  if (node.isContentEditable || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return true;
  return node instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "range"].includes(node.type);
}

function setBusy(delta: number) {
  busy = Math.max(0, busy + delta);
  header.refresh?.classList.toggle("spinning", busy > 0);
  header.refresh?.setAttribute("aria-busy", String(busy > 0));
  if (header.refresh) header.refresh.disabled = busy > 0;
}

// ── Data ─────────────────────────────────────────────────────────────────

/** Read the providers' limits; cached for 5 minutes unless manually refreshed. */
async function loadLimits(force: boolean) {
  if (source === "plan") {
    // The plan's windows come from the app's own reads (setPlanUsage).
    now = Date.now();
    renderBody();
    return;
  }
  const expired = Date.now() - lastLimitsCheck >= REFRESH_COOLDOWN_MS;
  if (!force && !limitsCheck && statuses && !expired) return;
  setBusy(1);
  await fetchStatuses(force);
  setBusy(-1);
  now = Date.now();
  renderBody();
}

/** One check of every agent at a time; a second caller waits on the first. */
function fetchStatuses(force: boolean): Promise<void> {
  limitsCheck ??= api
    .bridgeProviders(force, true)
    .then(
      (list) => {
        statuses = list;
        statusError = "";
        limitsChanged();
      },
      (err) => {
        statusError = String(err);
      }
    )
    .finally(() => {
      lastLimitsCheck = Date.now();
      limitsCheck = null;
    });
  return limitsCheck;
}

async function loadSummary() {
  const days = prefs.windowDays;
  const offsetMinutes = new Date().getTimezoneOffset();
  const ask = ++summaryAsk;
  summary = { days, offsetMinutes };
  renderBody();
  setBusy(1);
  try {
    let data: UsageSummary;
    if (source === "plan") {
      if (!planHistory) throw new Error("Usage is not ready yet. Try again in a moment.");
      // getTimezoneOffset is minutes west of UTC; the account's history wants east.
      const read = historySummary(await planHistory(days, -offsetMinutes));
      if (!read) throw new Error("Could not read your usage.");
      data = read;
    } else {
      data = await invoke<UsageSummary>("bridge_usage_summary", { days, offsetMinutes });
    }
    if (ask === summaryAsk) summary = { days, offsetMinutes, data };
  } catch (err) {
    if (ask === summaryAsk) summary = { days, offsetMinutes, error: String(err) };
  } finally {
    setBusy(-1);
  }
  if (ask === summaryAsk) renderBody();
}

/** Every provider the filter offers: the two that report, those set up, and any in the logs. */
function providerKeys(): string[] {
  const keys = new Set<string>(["claude", "codex"]);
  statuses?.forEach((s) => s.instance.enabled && keys.add(s.instance.driver));
  summary?.data?.models.forEach((m) => keys.add(m.provider));
  return [...keys];
}

// ── Open and close ───────────────────────────────────────────────────────

export function isUsageOpen(): boolean {
  return backdrop !== null;
}

export function toggleUsage() {
  if (backdrop) closeUsage();
  else openUsage(pickSource());
}

export function openUsage(from: Source = pickSource()) {
  if (backdrop) return;
  if (from !== source) {
    source = from;
    summary = null;
  }
  returnFocus = document.activeElement as HTMLElement | null;
  backdrop = el("div", "uw-backdrop");
  dialog = el("div", "uw");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "Usage");
  dialog.tabIndex = -1;
  body = el("div", "uw-body");
  dialog.append(buildHeader(), body);
  backdrop.append(dialog);

  // Only a click that starts and ends on the dim backdrop closes the window.
  let downOnBackdrop = false;
  backdrop.addEventListener("pointerdown", (e) => (downOnBackdrop = e.target === backdrop));
  backdrop.addEventListener("pointerup", (e) => {
    if (downOnBackdrop && e.target === backdrop) closeUsage();
    downOnBackdrop = false;
  });
  window.addEventListener("keydown", onKey, true);
  document.body.append(backdrop);
  requestAnimationFrame(() => backdrop?.classList.add("open"));
  dialog.focus();
  now = Date.now();
  paintHeader();
  renderBody();
  void (metricNow() === "limits" ? loadLimits(false) : loadSummary());
  liveTimer = window.setInterval(liveTick, TICK_MS);
}

export function closeUsage() {
  if (!backdrop) return;
  window.clearTimeout(popTimer);
  popTimer = 0;
  window.clearInterval(liveTimer);
  liveTimer = 0;
  closeMenu();
  hidePop();
  window.removeEventListener("keydown", onKey, true);
  backdrop.remove();
  backdrop = null;
  header.periodSeg = null;
  header.metricSeg = null;
  header.refresh = null;
  header.providerLabel = null;
  header.range = null;
  if (returnFocus?.isConnected) returnFocus.focus();
  returnFocus = null;
}

function onKey(e: KeyboardEvent) {
  if (!backdrop) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    if (menu) closeMenu();
    else if (!e.repeat) closeUsage();
    return;
  }
  if (e.key === "Tab") {
    trapFocus(e);
    return;
  }
  if (typing(e.target) || e.altKey) return;
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  if (mod && e.shiftKey && /^Digit[1-4]$/.test(e.code)) {
    if (metricNow() === "limits") return;
    e.preventDefault();
    e.stopPropagation();
    setPeriod(PERIODS[Number(e.code.slice(5)) - 1][0]);
    return;
  }
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  const metric = METRICS.find(([, , key]) => key.toLowerCase() === e.key.toLowerCase());
  if (!metric) return;
  e.preventDefault();
  e.stopPropagation();
  setMetric(metric[0]);
}

/** Tab stays inside the window. */
function trapFocus(e: KeyboardEvent) {
  const scope = menu ?? dialog;
  const focusable = [...scope.querySelectorAll<HTMLElement>("button:not([disabled]), input, [tabindex='0']")].filter(
    (n) => n.offsetParent !== null
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !scope.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !scope.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

function setMetric(metric: Metric) {
  if (metricNow() === metric) return;
  prefs.metric = metric;
  savePrefs();
  now = Date.now();
  paintHeader();
  renderBody();
  if (metric === "limits") void loadLimits(false);
  else if (summary?.days !== prefs.windowDays || summary.error) void loadSummary();
}

function setPeriod(days: Days) {
  if (prefs.windowDays === days) return;
  prefs.windowDays = days;
  savePrefs();
  paintHeader();
  void loadSummary();
}

// ── Header ───────────────────────────────────────────────────────────────

function segmented(label: string, items: Array<[string, string, string]>, pick: (id: string) => void, cls = "uw-seg-group", itemCls = "uw-seg-item"): HTMLElement {
  const group = el("div", cls);
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  for (const [id, text, shortcut] of items) {
    const b = el("button", itemCls, text);
    b.type = "button";
    b.dataset.id = id;
    b.title = `${text} (${shortcut})`;
    b.addEventListener("click", () => pick(id));
    group.append(b);
  }
  return group;
}

/**
 * Two rows: the title with what the window shows, refresh and close; then the
 * Limits / Cost / Tokens tabs, with the period and the provider filter on the right.
 */
function buildHeader(): HTMLElement {
  const head = el("header", "uw-head");

  const top = el("div", "uw-head-top");
  const titleBlock = el("div", "uw-title-block");
  const badge = el("span", "uw-title-icon");
  badge.append(icon("barChart", 16));
  const words = el("div", "uw-title-words");
  words.append(
    el("h1", "uw-title", "Usage"),
    el(
      "p",
      "uw-subtitle",
      source === "plan"
        ? "What your plan has left, and your usage on every device"
        : "Plan limits and spending of the coding agents on this PC"
    )
  );
  titleBlock.append(badge, words);
  const actions = el("div", "uw-head-actions");
  header.refresh = iconButton("refresh", "Refresh limits", "Refresh");
  header.refresh.classList.add("uw-refresh");
  header.refresh.addEventListener("click", () => {
    if (metricNow() === "limits") void loadLimits(true);
    else void loadSummary();
  });
  const close = iconButton("x", "Close", "Close (Esc)");
  close.addEventListener("click", closeUsage);
  actions.append(header.refresh, close);
  top.append(titleBlock, actions);

  const bar = el("div", "uw-head-bar");
  header.metricSeg = segmented(
    "Usage view",
    [METRICS[2], METRICS[0], METRICS[1]].filter(([id]) => planTabs(source).includes(id)),
    (id) => setMetric(id as Metric),
    "uw-tabs",
    "uw-tab"
  );
  const filters = el("div", "uw-filters");
  header.range = el("span", "uw-range");
  header.periodSeg = segmented(
    "Usage period",
    PERIODS.map(([d, text], i) => [String(d), text, `${MOD}+Shift+${i + 1}`]),
    (id) => setPeriod(Number(id) as Days)
  );
  const drop = el("button", "uw-filter-drop");
  drop.type = "button";
  drop.setAttribute("aria-haspopup", "menu");
  drop.setAttribute("aria-label", "Providers shown");
  header.providerLabel = el("span", "uw-filter-label");
  drop.append(icon("sliders", 13), header.providerLabel, icon("down", 13));
  drop.addEventListener("click", () => (menu ? closeMenu() : openProviderMenu(drop)));
  // The plan is one account: nothing to filter.
  filters.append(header.range, header.periodSeg);
  if (source === "agents") filters.append(drop);
  bar.append(header.metricSeg, filters);

  head.append(top, bar);
  return head;
}

function paintHeader() {
  const keys = providerKeys();
  const shown = keys.filter((k) => !prefs.hiddenProviders.includes(k));
  if (header.providerLabel) {
    header.providerLabel.textContent =
      shown.length === keys.length
        ? "All providers"
        : shown.length === 0
          ? "No providers"
          : shown.length === 1
            ? providerLabel(shown[0])
            : `${shown.length} providers`;
  }
  const onLimits = metricNow() === "limits";
  header.periodSeg?.toggleAttribute("hidden", onLimits);
  header.periodSeg?.querySelectorAll<HTMLElement>(".uw-seg-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.id === String(prefs.windowDays));
    b.setAttribute("aria-pressed", String(b.dataset.id === String(prefs.windowDays)));
  });
  header.metricSeg?.querySelectorAll<HTMLElement>(".uw-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.id === metricNow());
    b.setAttribute("aria-pressed", String(b.dataset.id === metricNow()));
  });
  header.refresh?.setAttribute("aria-label", onLimits ? "Refresh limits" : "Refresh usage");
  if (header.refresh) header.refresh.title = onLimits ? "Refresh limits" : "Refresh usage";
  if (header.range) {
    const data = summary?.data;
    header.range.textContent =
      !onLimits && data
        ? `${bucketLabel(data.start, data.resolution, false, summary?.offsetMinutes)} to ${bucketLabel(data.end, data.resolution, false, summary?.offsetMinutes)}`
        : "";
  }
}

// ── Provider filter menu ─────────────────────────────────────────────────

let menu: HTMLElement | null = null;
let menuOutside: ((e: PointerEvent) => void) | null = null;

function openProviderMenu(anchor: HTMLElement) {
  closeMenu();
  menu = el("div", "uw-menu");
  menu.setAttribute("role", "menu");
  const keys = providerKeys();
  const row = (label: string, checked: boolean, driver: string | null, toggle: () => void) => {
    const item = el("label", "uw-menu-item");
    const box = el("input");
    box.type = "checkbox";
    box.checked = checked;
    box.addEventListener("change", () => {
      toggle();
      savePrefs();
      paintHeader();
      renderBody();
      openProviderMenu(anchor);
    });
    item.append(box);
    if (driver) item.append(mark(driver, 14));
    item.append(el("span", "", label));
    return item;
  };
  const allShown = keys.every((k) => !prefs.hiddenProviders.includes(k));
  menu.append(
    row("All providers", allShown, null, () => {
      prefs.hiddenProviders = allShown ? keys : [];
    })
  );
  menu.append(el("div", "uw-menu-sep"));
  for (const key of keys) {
    const hidden = prefs.hiddenProviders.includes(key);
    menu.append(
      row(providerLabel(key), !hidden, key, () => {
        prefs.hiddenProviders = hidden ? prefs.hiddenProviders.filter((k) => k !== key) : [...prefs.hiddenProviders, key];
      })
    );
  }
  dialog.append(menu);
  const a = anchor.getBoundingClientRect();
  const d = dialog.getBoundingClientRect();
  menu.style.left = `${Math.max(8, a.right - d.left - menu.offsetWidth)}px`;
  menu.style.top = `${a.bottom - d.top + 4}px`;
  anchor.classList.add("open");
  menu.querySelector<HTMLInputElement>("input")?.focus();
  menuOutside = (e) => {
    if (menu && !menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) closeMenu();
  };
  document.addEventListener("pointerdown", menuOutside, true);
}

function closeMenu() {
  if (menuOutside) document.removeEventListener("pointerdown", menuOutside, true);
  menuOutside = null;
  menu?.remove();
  menu = null;
  dialog?.querySelector(".uw-filter-drop.open")?.classList.remove("open");
}

// ── Body ─────────────────────────────────────────────────────────────────

function renderBody() {
  if (!backdrop) return;
  hidePop();
  paintHeader();
  const page = el("div", "uw-page");
  const metric = metricNow();
  page.append(metric === "limits" ? limitsView() : usageView(metric));
  body.replaceChildren(page);
}

// ── Limits ───────────────────────────────────────────────────────────────

/** The plan as one panel, drawn the same way as an agent's. */
function planLimitsView(): HTMLElement {
  const page = el("div", "uw-limits");
  if (!planNow) {
    page.append(empty("Reading your plan…"));
    return page;
  }
  const limits = planLimits(planNow.plan, planNow.at);
  if (limits.unavailable) {
    page.append(empty(limits.unavailable.message || "No limit right now"));
    return page;
  }
  const plan = {
    instance: { id: "hormachuelos", driver: "hormachuelos", enabled: true, accentColor: "" },
    name: "HORMACHUELOS",
    installed: true,
    status: "ready",
    auth: { status: "authenticated", label: planNow.plan.planLabel || null }
  } as unknown as ProviderStatus;
  page.append(legend(), providerSection(plan, limits));
  return page;
}

function limitsView(): HTMLElement {
  if (source === "plan") return planLimitsView();
  const page = el("div", "uw-limits");
  if (!statuses) {
    page.append(statusError ? empty(statusError) : empty("Checking providers…"));
    return page;
  }
  const notices: string[] = [];
  // Said once at the bottom, so a missing provider is never a mystery.
  const off: string[] = [];
  const silent: string[] = [];
  for (const s of statuses) {
    const driver = s.instance.driver;
    if (prefs.hiddenProviders.includes(driver)) continue;
    if (!s.instance.enabled || s.status === "disabled") {
      if (s.installed && LIMIT_DRIVERS.has(driver)) off.push(s.name);
      continue;
    }
    const limits = s.usageLimits;
    if (!limits) {
      if (s.installed && s.auth.status === "authenticated") silent.push(s.name);
      continue;
    }
    if (limits.unavailable) {
      const { reason, message } = limits.unavailable;
      if (reason === "unsupported" && !message) continue;
      notices.push(`${s.name}: ${message || (reason === "unsupported" ? "This account has no subscription limits." : "Could not read limits.")}`);
      continue;
    }
    if (!limits.windows.length) {
      notices.push(`${s.name}: No limits reported.`);
      continue;
    }
    page.append(providerSection(s, limits));
  }
  if (page.childElementCount) page.prepend(legend());
  if (notices.length) {
    const alert = el("div", "uw-alert");
    alert.setAttribute("role", "alert");
    const lines = el("div", "uw-alert-lines");
    notices.forEach((n) => lines.append(el("p", "", n)));
    alert.append(icon("alertTriangle", 16), lines);
    page.append(alert);
  }
  if (off.length) page.append(el("p", "uw-limits-note", `${listed(off)} ${off.length === 1 ? "is" : "are"} turned off in Providers. Turn ${off.length === 1 ? "it" : "them"} on to see ${off.length === 1 ? "its" : "their"} limits.`));
  if (silent.length) page.append(el("p", "uw-limits-note", `${listed(silent)} ${silent.length === 1 ? "doesn't" : "don't"} report plan limits.`));
  if (!page.childElementCount) page.append(empty(statusError || "No provider on this PC reports plan limits."));
  return page;
}

/** The agents whose own apps report plan limits (bridge/usage.rs). */
const LIMIT_DRIVERS = new Set(["claude", "codex", "antigravity"]);

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** "Checked just now", "Checked 4 min ago", "Checked 2 h ago". */
function checkedText(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const mins = Math.max(0, Math.round((now - at) / 60_000));
  if (mins < 1) return "Checked just now";
  if (mins < 60) return `Checked ${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `Checked ${hours} h ago` : `Checked ${Math.round(hours / 24)} d ago`;
}

/** The reset as a clock time: "6:40 AM" today, "Fri 12:00 PM" this week, "Dec 23" later. */
function resetClock(at: number): string {
  const d = new Date(at);
  const days = (at - now) / 86_400_000;
  if (d.toDateString() === new Date(now).toDateString()) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (days < 6) return d.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const PACE_WORDS: Record<Pace, string> = { ahead: "Ahead of pace", on: "On pace", under: "Under pace" };

/** One panel per provider: its name, plan and when it was read, then one row per limit. */
function providerSection(s: ProviderStatus, limits: UsageLimits): HTMLElement {
  const driver = s.instance.driver;
  const color = s.instance.accentColor || providerColor(driver);
  const section = el("section", "uw-panel");
  section.style.setProperty("--uw-color", color);
  const head = el("header", "uw-panel-head");
  const who = el("h2", "uw-panel-name");
  who.append(mark(driver, 18), el("span", "", s.name));
  if (s.auth.label) who.append(el("span", "uw-plan", s.auth.label));
  const checked = el("span", "uw-checked", checkedText(limits.checkedAt));
  checked.dataset["at"] = limits.checkedAt;
  head.append(who, checked);
  section.append(head);
  for (const w of sortWindows(limits.windows)) section.append(limitRow(s, limits, w));
  return section;
}

/**
 * One limit: its name and reset on the left, then the meter (used, with the
 * share of the window that has passed on a thin line under it, so the gap
 * between the two is the pace), then what is left.
 */
function limitRow(s: ProviderStatus, limits: UsageLimits, raw: UsageWindow): HTMLElement {
  const { window: w } = shownWindow(s.instance.driver, limits, raw, now);
  const used = Math.max(0, Math.min(100, w.usedPercent));
  const left = leftPercent(w.usedPercent);
  const ran = elapsed(w, now);
  const timeLeft = timeLeftPercent(w, now);
  const credits = limits.resetCredits?.availableCount ?? 0;
  const level = left <= 10 ? "critical" : left <= 20 ? "low" : "ok";

  const row = el("div", "uw-row");
  row.dataset["level"] = level;

  const info = el("div", "uw-row-info");
  info.append(el("div", "uw-row-title", w.label));
  const at = resetAt(w);
  const inText = countdown(w, now, "in");
  if (at !== null && inText) {
    const sub = el("div", "uw-row-sub");
    const when = inText.startsWith("in ") ? `Resets ${inText}` : inText.charAt(0).toUpperCase() + inText.slice(1);
    sub.append(el("span", "", when), el("span", "uw-row-clock", resetClock(at)));
    info.append(sub);
  }
  if (credits > 0) {
    const chip = el("span", "uw-credit-chip");
    chip.append(icon("ticket", 12), el("span", "", `${credits} reset credit${credits === 1 ? "" : "s"}`));
    info.append(chip);
  }

  const meter = el("button", "uw-meter");
  meter.type = "button";
  const rail = el("span", "uw-meter-rail");
  const track = el("span", "uw-meter-track");
  const scale = el("span", "uw-meter-scale");
  track.append(scale);
  const fill = el("span", "uw-meter-fill");
  fill.style.width = `${left}%`;
  if (left <= 0) fill.dataset["empty"] = "true";
  else if (left >= 99.5) fill.dataset["full"] = "true";
  track.append(fill);
  if (ran !== null) {
    const timePct = Math.max(0, Math.min(100, (1 - ran) * 100));
    const delta = left - timePct;
    if (Math.abs(delta) >= 0.8) {
      const band = el("span", "uw-meter-delta");
      band.dataset["zone"] = delta > 0 ? "buffer" : "burn";
      band.style.left = `${delta > 0 ? timePct : left}%`;
      band.style.width = `${Math.abs(delta)}%`;
      track.append(band);
    }
    const tick = el("span", "uw-meter-tick");
    tick.style.left = `${timePct}%`;
    rail.append(track, tick);
  } else {
    rail.append(track);
  }
  meter.append(rail);
  const aria = [`${w.label}: ${left}% left`, `${Math.round(used)}% used`];
  if (ran !== null) aria.push(`${Math.round((1 - ran) * 100)}% of the window's time left`);
  if (inText) aria.push(inText.startsWith("in ") ? `resets ${inText}` : inText.toLowerCase());
  meter.setAttribute("aria-label", aria.join(", "));
  const showCard = () => showPop(meter, accountPop(s, limits, w, left, timeLeft));
  meter.addEventListener("mouseenter", showCard);
  meter.addEventListener("focus", showCard);
  meter.addEventListener("mouseleave", hidePopSoon);
  meter.addEventListener("blur", hidePopSoon);

  const figure = el("div", "uw-row-figure");
  const big = el("div", "uw-big");
  big.append(el("span", "", String(left)), el("span", "uw-big-unit", "% left"));
  figure.append(big);
  const status = el("div", "uw-row-status");
  if (ran !== null) {
    const p = pace(used, ran);
    const pill = el("span", "uw-pace-pill");
    pill.dataset["pace"] = p;
    pill.title = PACE_LOOK[p][1];
    pill.append(el("span", "uw-pace-dot"), el("span", "", PACE_WORDS[p]));
    status.append(pill);
  } else if (used <= 0) {
    // A limit with no reset time has not been touched in this window yet.
    status.append(el("span", "uw-row-left", "Not used yet"));
  }
  figure.append(status);

  row.append(info, meter, figure);
  return row;
}

/** What the telemetry gauge elements mean. */
function legend(): HTMLElement {
  const box = el("div", "uw-legend");
  const leftItem = el("span", "uw-legend-item");
  leftItem.append(el("span", "uw-legend-left"), el("span", "", "Quota left"));
  const time = el("span", "uw-legend-item");
  time.append(el("span", "uw-legend-time"), el("span", "", "Time left"));
  const buffer = el("span", "uw-legend-item");
  buffer.append(el("span", "uw-legend-buffer"), el("span", "", "Pace headroom"));
  box.append(leftItem, time, buffer);
  box.title = "Fill past the diamond cursor means you are under pace (green headroom). Falling short reveals an amber burn gap.";
  return box;
}

// ── The account popover ──────────────────────────────────────────────────

let pop: HTMLElement | null = null;
let popTimer = 0;

function accountPop(s: ProviderStatus, limits: UsageLimits, w: UsageWindow, left: number, timeLeft: number | null): HTMLElement {
  const box = el("div", "uw-pop");
  const head = el("div", "uw-pop-head");
  head.append(mark(s.instance.driver, 16), el("span", "uw-pop-name", s.name));
  box.append(head);
  if (s.email) {
    const email = el("button", "uw-pop-email redacted", s.email);
    email.type = "button";
    email.title = "Click to reveal email";
    email.addEventListener("click", () => {
      const hidden = email.classList.toggle("redacted");
      email.title = hidden ? "Click to reveal email" : "Click to hide email";
    });
    box.append(email);
  }
  const group = (rows: Array<[string, string]>) => {
    if (!rows.length) return;
    const g = el("dl", "uw-pop-rows");
    for (const [k, v] of rows) g.append(el("dt", "", k), el("dd", "", v));
    box.append(g);
  };
  group([
    ...(s.auth.label ? ([["Plan", s.auth.label]] as Array<[string, string]>) : []),
    ["Signed in", s.device || "This PC"]
  ]);
  const at = resetAt(w);
  const rows: Array<[string, string]> = [["Left", `${left}%`]];
  if (at !== null) {
    const when = new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    rows.push(["Resets", `${when} · ${countdown(w, now, "in")}`]);
  }
  if (timeLeft !== null) rows.push(["Even pace", `${timeLeft}% left by now`]);
  group(rows);
  const rc = limits.resetCredits;
  if (rc) {
    const count = rc.availableCount;
    const expires = rc.nextExpiresAt ? Date.parse(rc.nextExpiresAt) : NaN;
    const expiresIn = countdown({ ...w, resetsAt: rc.nextExpiresAt }, now, "in");
    const line =
      count <= 0
        ? "No reset credits banked"
        : Number.isFinite(expires) && expires > now
          ? expiresIn?.startsWith("in ")
            ? `${count} banked · expires ${expiresIn}`
            : `${count} banked · expires momentarily`
          : `${count} banked`;
    group([["Credits", line]]);
  }
  box.addEventListener("mouseenter", () => window.clearTimeout(popTimer));
  box.addEventListener("mouseleave", hidePopSoon);
  return box;
}

function showPop(anchor: HTMLElement, content: HTMLElement) {
  window.clearTimeout(popTimer);
  hidePop();
  pop = content;
  dialog.append(pop);
  const a = anchor.getBoundingClientRect();
  const d = dialog.getBoundingClientRect();
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const leftPx = Math.max(8, Math.min(d.width - width - 8, a.left - d.left + a.width / 2 - width / 2));
  const above = a.top - d.top - height - 6;
  pop.style.left = `${leftPx}px`;
  pop.style.top = `${above >= 8 ? above : a.bottom - d.top + 6}px`;
}

function hidePopSoon() {
  window.clearTimeout(popTimer);
  popTimer = window.setTimeout(hidePop, 120);
}

function hidePop() {
  pop?.remove();
  pop = null;
}

// ── Cost and tokens ──────────────────────────────────────────────────────

function bucketLabel(ms: number, resolution: "hour" | "day", withDay = false, offsetMinutes?: number): string {
  if (!Number.isFinite(ms)) return "";
  if (resolution === "day" && typeof offsetMinutes === "number" && Number.isFinite(offsetMinutes)) {
    const shifted = new Date(ms - offsetMinutes * 60_000);
    return shifted.toLocaleDateString(undefined, { timeZone: "UTC", month: "short", day: "numeric" });
  }
  const d = new Date(ms);
  if (resolution === "day") return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const hour = d.toLocaleTimeString(undefined, { hour: "numeric" });
  return withDay ? `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${hour}` : hour;
}

function usageView(metric: "cost" | "tokens"): HTMLElement {
  const page = el("div", "uw-usage");
  if (!summary?.data && !summary?.error) {
    page.classList.add("uw-loading");
    page.append(el("div", "uw-skel uw-skel-total"), el("div", "uw-skel uw-skel-line"), el("div", "uw-skel uw-skel-chart"));
    return page;
  }
  if (summary.error || !summary.data) {
    page.append(empty(summary.error || "Could not read usage."));
    return page;
  }
  const data = summary.data;
  const groups = byProvider(data, source === "plan" ? [] : prefs.hiddenProviders);
  const n = data.buckets.length;
  const totals = new Map<string, UsageTotals>([...groups].map(([p, models]) => [p, totalsOf(models, n)]));
  const all = totalsOf([...groups.values()].flat(), n);
  if (splitTotal(all.tokens) === 0) {
    page.append(empty("No activity in this window."));
    return page;
  }
  const valueOf = (t: UsageTotals) => (metric === "cost" ? splitTotal(t.cost) : splitTotal(t.tokens));
  const fmt = (v: number) => (metric === "cost" ? formatUsd(v) : formatTokens(v));
  const providers = [...totals.keys()].sort((a, b) => valueOf(totals.get(b)!) - valueOf(totals.get(a)!) || splitTotal(totals.get(b)!.tokens) - splitTotal(totals.get(a)!.tokens));

  const top = el("div", "uw-top");
  top.append(summaryBlock(data, metric, providers, totals, all, valueOf, fmt), chart(data, metric, providers, totals, fmt));
  page.append(top, totalsRow(all), byType(metric, all), breakdownBlock(data, metric, groups, totals, fmt));
  return page;
}

function summaryBlock(
  data: UsageSummary,
  metric: "cost" | "tokens",
  providers: string[],
  totals: Map<string, UsageTotals>,
  all: UsageTotals,
  valueOf: (t: UsageTotals) => number,
  fmt: (v: number) => string
): HTMLElement {
  const box = el("div", "uw-sum");
  const grand = valueOf(all);
  box.append(el("div", "uw-sum-total", fmt(grand)));
  const sessions = providers.reduce((n, p) => n + (data.sessions[p] ?? 0), 0);
  const unit = source === "plan" ? "reply" : "session";
  const meta = el("div", "uw-sum-meta", plural(sessions, unit));
  if (metric === "cost") {
    meta.append(" · API estimate");
    const allTokens = splitTotal(all.tokens);
    if (all.unpricedTokens > 0) {
      const tip = `API estimate excludes ${formatShare((all.unpricedTokens / allTokens) * 100)} unpriced tokens.`;
      const info = el("span", "uw-info");
      info.title = tip;
      info.setAttribute("aria-label", tip);
      info.setAttribute("role", "img");
      info.append(icon("info", 13));
      meta.append(info);
    }
  }
  box.append(meta);
  const list = el("ul", "uw-sum-list");
  const grandTokens = splitTotal(all.tokens);
  for (const p of providers) {
    const t = totals.get(p)!;
    const value = valueOf(t);
    const tokens = splitTotal(t.tokens);
    const li = el("li", "uw-sum-row");
    const dot = el("span", "uw-dot-swatch");
    dot.style.background = providerColor(p);
    const name = el("span", "uw-sum-name");
    name.append(dot, mark(p, 14), el("span", "", providerLabel(p)), el("span", "uw-sum-sessions", plural(data.sessions[p] ?? 0, unit)));
    const unpricedOnly = metric === "cost" && value === 0 && t.unpricedTokens > 0;
    li.append(name, el("span", "uw-sum-value", unpricedOnly ? "Unpriced" : fmt(value)));
    const sub =
      metric === "cost"
        ? `${formatShare(grand > 0 ? (value / grand) * 100 : 0)} of cost · ${formatTokens(tokens)} tokens`
        : source === "plan"
          ? `${formatShare(grandTokens > 0 ? (tokens / grandTokens) * 100 : 0)} of tokens`
          : `${formatShare(grandTokens > 0 ? (tokens / grandTokens) * 100 : 0)} of tokens · ${formatUsd(splitTotal(t.cost))}`;
    li.append(el("span", "uw-sum-sub", sub));
    list.append(li);
  }
  box.append(list);
  return box;
}

function chart(
  data: UsageSummary,
  metric: "cost" | "tokens",
  providers: string[],
  totals: Map<string, UsageTotals>,
  fmt: (v: number) => string
): HTMLElement {
  const box = el("div", "uw-chart");
  const hourly = data.resolution === "hour";
  box.append(el("div", "uw-chart-title", `${hourly ? "Hourly" : "Daily"} ${metric === "cost" ? "cost" : "processed tokens"}`));
  const n = data.buckets.length;
  const series = providers.map((p) => ({ p, values: totals.get(p)!.buckets.map((b) => (metric === "cost" ? b.cost : b.tokens)) }));
  const peak = Math.max(0, ...series.flatMap((s) => s.values));
  const scale = peak > 0 ? { ...niceScale(peak), labeled: true } : { max: 4, ticks: [0, 1, 2, 3, 4], labeled: false };
  const step = n < 2 ? 0 : CHART_W / (n - 1);

  const frame = el("div", "uw-chart-frame");
  const yAxis = el("div", "uw-chart-y");
  const plot = el("div", "uw-chart-plot");
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${CHART_W} ${CHART_H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  for (const tick of scale.ticks) {
    const y = chartY(tick, scale.max);
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", "0");
    line.setAttribute("x2", String(CHART_W));
    line.setAttribute("y1", String(y));
    line.setAttribute("y2", String(y));
    line.setAttribute("class", "uw-grid");
    line.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(line);
    if (scale.labeled) {
      const label = el("span", "", fmt(tick));
      label.style.top = `${(y / CHART_H) * 100}%`;
      yAxis.append(label);
    }
  }
  // Biggest first, so the smaller lines draw on top.
  for (const s of series) {
    const line = monotonePath(s.values.map((v, i) => ({ x: i * step, y: chartY(v, scale.max) })));
    if (!line) continue;
    const area = document.createElementNS(ns, "path");
    area.setAttribute("d", areaPath(line));
    area.setAttribute("fill", providerColor(s.p));
    area.setAttribute("fill-opacity", "0.12");
    const stroke = document.createElementNS(ns, "path");
    stroke.setAttribute("d", line);
    stroke.setAttribute("fill", "none");
    stroke.setAttribute("stroke", providerColor(s.p));
    stroke.setAttribute("stroke-width", "2");
    stroke.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(area, stroke);
  }
  const hover = el("div", "uw-chart-hover");
  const tip = el("div", "uw-chart-tip");
  plot.append(svg, hover, tip);
  plot.addEventListener("pointermove", (e) => {
    if (n < 1) return;
    const r = plot.getBoundingClientRect();
    if (r.width <= 0) return;
    const i = n < 2 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
    const x = n < 2 ? 0 : (i / (n - 1)) * 100;
    hover.style.left = `${x}%`;
    hover.classList.add("on");
    tip.replaceChildren(el("div", "uw-tip-head", bucketLabel(data.buckets[i], data.resolution, true, summary?.offsetMinutes)));
    let total = 0;
    for (const s of series) {
      const v = s.values[i] ?? 0;
      total += v;
      const row = el("div", "uw-tip-row");
      const dot = el("span", "uw-dot-swatch");
      dot.style.background = providerColor(s.p);
      row.append(dot, el("span", "", providerLabel(s.p)), el("span", "uw-tip-value", fmt(v)));
      tip.append(row);
    }
    const sum = el("div", "uw-tip-row uw-tip-total");
    sum.append(el("span", "", "Total"), el("span", "uw-tip-value", fmt(total)));
    tip.append(sum);
    tip.classList.add("on");
    const right = x > 60;
    tip.style.left = right ? "" : `calc(${x}% + 10px)`;
    tip.style.right = right ? `calc(${100 - x}% + 10px)` : "";
  });
  plot.addEventListener("pointerleave", () => {
    hover.classList.remove("on");
    tip.classList.remove("on");
  });
  frame.append(yAxis, plot);

  const xAxis = el("div", "uw-chart-x");
  if (n > 0) {
    const picks = [...new Set([0, Math.floor((n - 1) / 2), n - 1])];
    picks.forEach((i) => xAxis.append(el("span", "", bucketLabel(data.buckets[i], data.resolution, false, summary?.offsetMinutes))));
  }
  box.append(frame, xAxis);

  // The same numbers as a table, for screen readers.
  const table = el("table", "uw-sr");
  const headRow = el("tr");
  headRow.append(el("th", "", hourly ? "Hour" : "Day"), ...series.map((s) => el("th", "", providerLabel(s.p))));
  table.append(headRow);
  data.buckets.forEach((b, i) => {
    const tr = el("tr");
    tr.append(el("td", "", bucketLabel(b, data.resolution, true, summary?.offsetMinutes)), ...series.map((s) => el("td", "", fmt(s.values[i] ?? 0))));
    table.append(tr);
  });
  box.append(table);
  return box;
}

function totalsRow(all: UsageTotals): HTMLElement {
  const dl = el("dl", "uw-totals");
  const items: Array<[string, string]> = [
    ["Processed tokens", formatTokens(splitTotal(all.tokens))],
    ["Cached input", formatTokens(all.tokens.cacheRead)],
    ["Uncached input", formatTokens(all.tokens.input + all.tokens.cacheWrite)],
    ["Output", formatTokens(all.tokens.output)],
    ["Cache savings", formatUsd(all.savings)]
  ];
  // The plan is not billed per token: no savings to show.
  if (source === "plan") items.pop();
  for (const [k, v] of items) {
    const cell = el("div", "uw-total");
    cell.append(el("dt", "", k), el("dd", "", v));
    dl.append(cell);
  }
  return dl;
}

const TYPE_LOOK: Array<[keyof typeof EMPTY_SPLIT, string, number]> = [
  ["input", "Input", 60],
  ["cacheRead", "Cache read", 30],
  ["cacheWrite", "Cache write", 72],
  ["output", "Output", 100]
];

function byType(metric: "cost" | "tokens", all: UsageTotals): HTMLElement {
  const wrap = el("div", "uw-types");
  const split = metric === "cost" ? all.cost : all.tokens;
  const total = splitTotal(split);
  const fmt = (v: number) => (metric === "cost" ? formatUsd(v) : formatTokens(v));
  const card = el("section", "uw-type");
  card.append(el("h3", "uw-section-title", metric === "cost" ? "Cost by type" : "Tokens by type"));
  const bar = el("div", "uw-type-bar");
  const legend = el("ul", "uw-type-legend");
  for (const [key, label, p] of TYPE_LOOK) {
    // The plan's history does not count cache writes.
    if (source === "plan" && key === "cacheWrite") continue;
    const v = split[key];
    const color = `color-mix(in oklab, var(--text) ${p}%, var(--bg))`;
    if (v > 0 && total > 0) {
      const part = el("span");
      part.style.flex = `${v} 1 0`;
      part.style.background = color;
      part.title = `${label}: ${fmt(v)}`;
      bar.append(part);
    }
    const li = el("li");
    const dot = el("span", "uw-dot-swatch");
    dot.style.background = color;
    li.append(dot, el("span", "uw-type-label", label), el("span", "uw-type-value", fmt(v)), el("span", "uw-type-share", formatShare(total > 0 ? (v / total) * 100 : 0)));
    legend.append(li);
  }
  card.append(bar, legend);
  wrap.append(card);
  return wrap;
}

function breakdownBlock(
  data: UsageSummary,
  metric: "cost" | "tokens",
  groups: Map<string, UsageModel[]>,
  totals: Map<string, UsageTotals>,
  fmt: (v: number) => string
): HTMLElement {
  const box = el("section", "uw-breakdown");
  const hourly = data.resolution === "hour";
  const seg = segmented(
    "Breakdown",
    [
      ["model", "Model", "Model"],
      ["time", hourly ? "Hour" : "Day", hourly ? "Hour" : "Day"]
    ],
    (id) => {
      breakdown = id as "model" | "time";
      renderBody();
    }
  );
  seg.querySelectorAll<HTMLElement>(".uw-seg-item").forEach((b) => {
    b.removeAttribute("title");
    b.classList.toggle("active", b.dataset.id === breakdown);
    b.setAttribute("aria-pressed", String(b.dataset.id === breakdown));
  });
  const head = el("div", "uw-breakdown-head");
  head.append(el("h3", "uw-section-title", "Breakdown"), seg);
  box.append(head);

  const table = el("table", `uw-table ${breakdown}`);
  const row = (cells: Array<string | HTMLElement>, cls = "", tag: "td" | "th" = "td") => {
    const tr = el("tr", cls);
    for (const c of cells) {
      const cell = el(tag);
      cell.append(c);
      tr.append(cell);
    }
    return tr;
  };
  if (breakdown === "model") {
    const models = [...groups.values()].flat();
    const value = (m: UsageModel) => (metric === "cost" ? (m.cost ? splitTotal(m.cost) : 0) : splitTotal(m.tokens));
    models.sort((a, b) => value(b) - value(a) || splitTotal(b.tokens) - splitTotal(a.tokens));
    const max = Math.max(0, ...models.map(value));
    const grand = models.reduce((n, m) => n + value(m), 0);
    const priced = source !== "plan";
    table.append(row(["#", "Model", ...(priced ? ["Cost"] : []), "Share", "Tokens"], "", "th"));
    models.forEach((m, i) => {
      const cell = el("div", "uw-model");
      const name = el("div", "uw-model-name");
      name.append(mark(m.provider, 14), el("span", "", m.model));
      const bar = el("div", "uw-model-bar");
      const v = value(m);
      bar.style.width = `max(0.5rem, ${max > 0 ? (v / max) * 100 : 0}%)`;
      bar.style.background = providerColor(m.provider);
      cell.append(name, bar);
      table.append(
        row([
          String(i + 1),
          cell,
          ...(priced ? [m.cost ? formatUsd(splitTotal(m.cost)) : "Unpriced"] : []),
          formatShare(grand > 0 ? (v / grand) * 100 : 0),
          formatTokens(splitTotal(m.tokens))
        ])
      );
    });
  } else {
    const providers = [...groups.keys()];
    // The plan only counts tokens, so its Total already is the tokens.
    const tokensColumn = source !== "plan";
    table.append(row([hourly ? "Hour" : "Day", ...providers.map(providerLabel), "Total", ...(tokensColumn ? ["Tokens"] : [])], "", "th"));
    for (let i = data.buckets.length - 1; i >= 0; i--) {
      const values = providers.map((p) => totals.get(p)!.buckets[i] ?? { tokens: 0, cost: 0 });
      const tokens = values.reduce((n, b) => n + b.tokens, 0);
      if (tokens === 0) continue;
      const pick = (b: { tokens: number; cost: number }) => (metric === "cost" ? b.cost : b.tokens);
      table.append(
        row([
          bucketLabel(data.buckets[i], data.resolution, true, summary?.offsetMinutes),
          ...values.map((b) => fmt(pick(b))),
          fmt(values.reduce((n, b) => n + pick(b), 0)),
          ...(tokensColumn ? [formatTokens(tokens)] : [])
        ])
      );
    }
  }
  const scroll = el("div", "uw-table-wrap");
  scroll.append(table);
  box.append(scroll);
  return box;
}

// ── The composer button and Ctrl+U ───────────────────────────────────────

/** The "Usage" button for every composer, made once (it moves with the chat on screen); Ctrl+U (Cmd+U) works while it is on screen. */
export function usageButton(): HTMLButtonElement {
  if (launcher) return launcher;
  launcher = el("button", "uw-launch");
  launcher.type = "button";
  launcher.title = `Usage and plan limits (${MOD}+U)`;
  launcher.append(icon("barChart", 14), el("span", "", "Usage"));
  launcher.addEventListener("click", toggleUsage);
  document.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "u" || !(IS_MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    const inBridgeComposer = Boolean(target?.closest(".chat"));
    const blockingUi = !backdrop && Boolean(document.querySelector(".modal-overlay:not(.hidden), .settings-overlay, .bp-dialog-backdrop, [role='dialog'][aria-modal='true']"));
    if (!backdrop && (blockingUi || (typing(target) && !inBridgeComposer) || !launcher?.isConnected || launcher.offsetParent === null)) return;
    e.preventDefault();
    toggleUsage();
  });
  return launcher;
}
