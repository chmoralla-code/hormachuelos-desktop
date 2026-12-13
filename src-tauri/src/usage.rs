use crate::llm::TokenUsage;
use crate::state::AppState;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// Rolling window of the short cap: switched on per client from the dashboard.
pub const FIVE_HOUR_WINDOW_MS: u64 = 5 * 60 * 60 * 1000;

/// Rolling window for the weekly limit: the plan's widest window.
pub const WEEKLY_WINDOW_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// Entries older than this are dropped; the windows never look back further.
const RETENTION_MS: u64 = 32 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES: usize = 40_000;

pub const CURRENCY: &str = "PHP";

const BASE_INPUT_USD_PER_M: f64 = 0.10;
const BASE_OUTPUT_USD_PER_M: f64 = 0.20;
const BASE_CACHE_USD_PER_M: f64 = 0.002;

/// Peso per dollar; every conversion in this module uses it. Mid-market,
/// checked 2026-09-22 (roughly 61-63 that week). A card payment adds its own
/// spread on top, so this is the optimistic end of what a plan really costs.
pub const USD_TO_PHP: f64 = 62.0;

/// What the website charges for the base Plus plan, in pesos.
pub const PLAN_PRICE_PHP: f64 = 280.0;

pub const OPERATOR_COST_RATIO: f64 = 1.0 / 6.0;

pub const OPERATOR_COST_RATIO_UNBOOSTED: f64 = 0.25;

pub const TARGET_MARGIN: f64 = 0.50;

pub const TARGET_MARGIN_FLOOR: f64 = 0.25;

pub const EARNINGS_MULTIPLIER: f64 = 2.0;

const PLUS_WEEKLY_TOKENS: u64 = 420_000_000;

/// The monthly tiers, matching what the website sells, cheapest first. A
/// tier's multiplier is its price over Plus's ₱280, so a peso buys the same
/// tokens on every plan - Lite's ₱99 is 99 / 280. Keep in step with the plan
/// list the dashboard saves (plan_catalog); the server's limits win whenever
/// the account reports them.
///
/// The labels are the website's own words for each id, which are not the ids:
/// the ₱560 tier (`pro`) sells as "Plus", the ₱1,400 one (`pro5x`) as "Pro".
/// The retired ₱280 `plus` keeps its old name for accounts still on it. They
/// show only when the account's own plan label is missing.
const PLAN_TIERS: &[(&str, &str, f64)] = &[
    ("lite", "Lite", 0.3536),
    ("plus", "Plus", 1.0),
    ("pro", "Plus", 2.0),
    ("pro5x", "Pro", 5.0),
    // The Max plans carry fewer tokens per peso than Pro since Oct 12: 3.36B,
    // 5.88B and (Max 20x, Nov 7) 10.08B a week, the database's numbers.
    ("pro10x", "Max 5x", 8.0),
    ("pro20x", "Max 10x", 14.0),
    ("max20x", "Max 20x", 24.0),
    // The Roblox plan: P999 (founders, 16 Nov 2026), sized by price like Lite
    // to Pro: 999 / 280. Keep in step with plan_catalog in the database.
    ("roblox", "Roblox", 3.5679),
];

/// The tier an unknown or retired plan id falls back to.
const DEFAULT_TIER: (&str, &str, f64) = ("plus", "Plus", 1.0);

/// The free month: Plus limits at a quarter, so a trial cannot cost a fortune
/// if it is burned all the way through. It is not for sale, so it stays out of
/// PLAN_TIERS and the picker - only claim_trial() in the database sets it.
pub const TRIAL_TIER: (&str, &str, f64) = ("trial", "Free trial", 0.25);

/// The tier in force: the trial is a real tier with its own budget.
fn tier_for(plan: &str) -> (&'static str, &'static str, f64) {
    if plan == TRIAL_TIER.0 {
        return TRIAL_TIER;
    }
    plan_tier(plan)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// One model call's token usage, attributed to the model that produced it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageEntry {
    pub ts: u64,
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub cache: u64,
    /// What the entry spent against the plan, fixed when it was recorded.
    ///
    /// The weight used to be worked out again on every read, from the raw
    /// counts and whatever rates the app held that day. A new build's rates or
    /// a multiple changed on the dashboard then re-priced the whole week: the
    /// By-model list drifted away from the account's window (which keeps the
    /// weights each report was sent with), by 23% on one account after the
    /// Sep 30 rate change, with nothing new spent. Stamped once, an entry costs
    /// what it cost when it ran. `None` on a ledger written before this field:
    /// such an entry is stamped at the current rates when the ledger loads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<u64>,
}

impl UsageEntry {
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache
    }

    pub fn weighted_total(&self) -> u64 {
        self.weight.unwrap_or_else(|| self.fresh_weight())
    }

    /// The weight at the rates this build holds now: what `record` stamps.
    pub fn fresh_weight(&self) -> u64 {
        if self.model == SET_MODEL {
            return self.total();
        }
        let weights = stream_weights_for(&self.model);
        let rate = rate_for(&self.model);
        let weighted = (self.input as f64 * weights.input
            + self.output as f64 * weights.output
            + self.cache as f64 * weights.cache)
            * rate;
        // Haiku 5.5 bills 5x above 100K prompt tokens (input + cache), before peak doubling.
        let long_context = if self.model == crate::config::HAIKU_ALIAS
            && self.input.saturating_add(self.cache) > 100_000
        {
            5
        } else {
            1
        };
        let base = (weighted.round() as u64).saturating_mul(long_context);
        if is_peak(self.ts) {
            base * 2
        } else {
            base
        }
    }
}

fn stream_weights() -> Price {
    let typical = blend_of(
        BASE_INPUT_USD_PER_M,
        BASE_OUTPUT_USD_PER_M,
        BASE_CACHE_USD_PER_M,
    );
    Price {
        input: BASE_INPUT_USD_PER_M / typical,
        output: BASE_OUTPUT_USD_PER_M / typical,
        cache: BASE_CACHE_USD_PER_M / typical,
    }
}

/// Per-stream weights for `model`: normalized to its picker price card when it
/// has one (`c_stream / blend(c)`), so `in`, `out` and `cache` each burn in
/// exact proportion to the card while `TYPICAL_MIX` still blends to 1.0 and
/// keeps every plan's quota untouched. Falls back to `stream_weights()` for
/// non-house models or zero-priced cards.
fn stream_weights_for(model: &str) -> Price {
    if let Some(card) = crate::config::picker_card(model) {
        let typical = blend_of(card.input, card.output, card.cache);
        if typical > 0.0 {
            return Price {
                input: card.input / typical,
                output: card.output / typical,
                cache: card.cache / typical,
            };
        }
    }
    stream_weights()
}

fn rate_for(model: &str) -> f64 {
    let base = match (dashboard_price(model), crate::config::house_alias(model)) {
        (Some(price), _) => price_rate(price),
        (None, Some(alias)) => shipped_rate(alias),
        (None, None) => return 1.0,
    };
    base * multiple_scale(crate::config::usage_multiple(model))
}

/// The price card the dashboard set for `model`, if it set one.
fn dashboard_price(model: &str) -> Option<crate::config::AliasPrice> {
    crate::config::house_settings(model).and_then(|settings| settings.price)
}

/// How a name's rate moves with the multiple the dashboard set for it. The
/// shipped rates are sized on the shipped 3×, so 3× keeps them exactly, 6×
/// halves them - twice the usage, on every plan - and 1.5× doubles them.
fn multiple_scale(multiple: f64) -> f64 {
    crate::config::SHIPPED_USAGE_MULTIPLE / multiple
}

/// A house name's rate at the shipped 3×.
fn shipped_rate(alias: &crate::config::HouseAlias) -> f64 {
    match alias.deal {
        // The house prices this name itself, on every stream, and the figure
        // already carries far more than the promised multiple. The cut is for
        // the maker-priced rows, so a flat deal stands as written.
        crate::config::AliasDeal::Flat(multiple) => multiple,
        crate::config::AliasDeal::Published(price) => price_rate(price),
    }
}

fn price_rate(price: crate::config::AliasPrice) -> f64 {
    clamp_rate(blended(price.input, price.output, price.cache) / cut_divisor())
}

pub const PROMISED_MULTIPLE: f64 = 3.0;

fn cut_divisor() -> f64 {
    let monthly_tokens = PLUS_WEEKLY_TOKENS as f64 * 52.0 / 12.0;
    let base_multiple = monthly_tokens / 1_000_000.0
        * blend_of(BASE_INPUT_USD_PER_M, BASE_OUTPUT_USD_PER_M, BASE_CACHE_USD_PER_M)
        * USD_TO_PHP / PLAN_PRICE_PHP;
    PROMISED_MULTIPLE / base_multiple
}

fn blended(input: f64, output: f64, cache: f64) -> f64 {
    blend_of(input, output, cache)
        / blend_of(
            BASE_INPUT_USD_PER_M,
            BASE_OUTPUT_USD_PER_M,
            BASE_CACHE_USD_PER_M,
        )
}

/// What 1M tokens of a model costs over `TYPICAL_MIX`, at its published rates,
/// in USD. The one mix on both sides of every rate, so the mix cancels and a
/// client's own traffic shape cannot change what the plan promises.
fn blend_of(input: f64, output: f64, cache: f64) -> f64 {
    (TYPICAL_MIX.0 * input + TYPICAL_MIX.1 * output + TYPICAL_MIX.2 * cache)
        / (TYPICAL_MIX.0 + TYPICAL_MIX.1 + TYPICAL_MIX.2)
}

/// The shape agent traffic arrives in: fresh input, output and cached tokens
/// per 50,010 of traffic. This is the same "typical cache-heavy agent request"
/// the plan budgets are sized against (see the test helper of the same name),
/// which is why a rate derived from it holds the offer a client actually sees.
const TYPICAL_MIX: (f64, f64, f64) = (850.0, 160.0, 49_000.0);

fn clamp_rate(ratio: f64) -> f64 {
    ratio.clamp(RATE_FLOOR, RATE_CEILING)
}

const RATE_FLOOR: f64 = 0.5;
const RATE_CEILING: f64 = 10.0;

#[derive(Debug, Clone, Copy)]
struct Price {
    input: f64,
    output: f64,
    cache: f64,
}

fn is_peak(ts: u64) -> bool {
    const HOUR_MS: u64 = 60 * 60 * 1000;
    const DAY_MS: u64 = 24 * HOUR_MS;
    // 0 = Monday: the epoch, 1970-01-01, was a Thursday.
    let weekday = (ts / DAY_MS + 3) % 7;
    let hour = (ts % DAY_MS) / HOUR_MS;
    weekday < 5 && matches!(hour, 1..=3 | 6..=9)
}

fn price_for(model: &str, ts: u64) -> Price {
    // The published peak windows bill double.
    let peak = if is_peak(ts) { 2.0 } else { 1.0 };
    let at = |usd_per_m: f64| usd_per_m * peak * USD_TO_PHP;
    let base = |rate: f64| Price {
        input: at(BASE_INPUT_USD_PER_M) * rate,
        output: at(BASE_OUTPUT_USD_PER_M) * rate,
        cache: at(BASE_CACHE_USD_PER_M) * rate,
    };
    // The ledger books the alias id, so the alias's own row decides both what
    // it costs and how fast it burns - never the default arm, which would
    // price a flagship as a placeholder.
    if crate::config::house_alias(model).is_some() || dashboard_price(model).is_some() {
        return base(rate_for(model));
    }
    match model {
        "meta/muse-spark-1.3-contributor" => base(1.0),
        "deepseek/deepseek-v4.1-flash" => base(1.0),
        "deepseek/deepseek-v4-pro" => Price {
            input: at(0.66),
            output: at(1.98),
            cache: at(0.022),
        },
        "deepseek/deepseek-v4-flash" => base(1.0),
        "gpt-5.6-luna" => Price {
            input: 210.0,
            output: 840.0,
            cache: 42.0,
        },
        "claude-sonnet-5" => Price {
            input: 260.0,
            output: 1040.0,
            cache: 52.0,
        },
        _ => Price {
            input: 50.0,
            output: 200.0,
            cache: 10.0,
        },
    }
}

fn plan_tier(plan: &str) -> (&'static str, &'static str, f64) {
    PLAN_TIERS
        .iter()
        .find(|(id, _, _)| *id == plan)
        .copied()
        .unwrap_or(DEFAULT_TIER)
}

/// Fall back to the base plan when a stored plan id is unknown, which is also
/// how the retired tiers (max, max5x, ...) migrate. The free month is a real
/// tier the server hands the app, so it survives here untouched.
pub fn normalize_plan(value: &str) -> &'static str {
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed == TRIAL_TIER.0 {
        return TRIAL_TIER.0;
    }
    PLAN_TIERS
        .iter()
        .find(|(id, _, _)| *id == trimmed)
        .map(|(id, _, _)| *id)
        .unwrap_or(DEFAULT_TIER.0)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanInfo {
    pub id: String,
    pub label: String,
    pub weekly_limit: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSummary {
    pub window: String,
    /// Cap-weighted tokens: peak-hour traffic counts double, as it bills.
    pub used: u64,
    pub limit: u64,
    /// Percent of the window still available, 0-100.
    pub remaining_pct: u32,
    /// When the oldest usage in this window expires, if there is any.
    pub resets_at: Option<u64>,
    /// Set on the 5-hour window when the week has less left than it does: the
    /// window named here ("Weekly") is what holds it back, and `remaining_pct`
    /// is the share of the 5-hour cap the week still allows.
    pub held_by: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    pub model: String,
    /// Cap-weighted tokens, the same count the plan's windows spend, so a
    /// model list can be read against the window above it.
    pub tokens: u64,
    pub input: u64,
    pub output: u64,
    pub cache: u64,
    pub cost: f64,
    pub earnings: f64,
    pub profit: f64,
}

impl ModelUsage {
    fn empty(model: &str) -> Self {
        Self {
            model: model.to_string(),
            tokens: 0,
            input: 0,
            output: 0,
            cache: 0,
            cost: 0.0,
            earnings: 0.0,
            profit: 0.0,
        }
    }

    fn accumulate(&mut self, entry: &UsageEntry) {
        self.tokens += entry.weighted_total();
        self.input += entry.input;
        self.output += entry.output;
        self.cache += entry.cache;
        let price = price_for(&self.model, entry.ts);
        let per_token = OPERATOR_COST_RATIO / 1_000_000.0;
        self.cost += (entry.input as f64 * price.input
            + entry.output as f64 * price.output
            + entry.cache as f64 * price.cache)
            * per_token;
    }

    fn settle(&mut self) {
        self.earnings = self.cost * EARNINGS_MULTIPLIER;
        self.profit = self.earnings - self.cost;
    }
}

/// One model's account-wide totals, as the server sums them: cap-weighted
/// tokens plus the raw split they came from. The dashboard's chips read the
/// same shape, so the two surfaces can never tell a different story.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerModel {
    pub model: String,
    /// Cap-weighted tokens spent on this model in the rolling week.
    pub tokens: u64,
    pub input: u64,
    pub output: u64,
    pub cache: u64,
}

/// The account's windows as the website computed them.
///
/// The app reports what each model call spent; the server adds those reports
/// up across every PC on the account and answers with this. It is the number
/// the account page shows, so adopting it is what makes the two agree.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerWindow {
    /// Cap-weighted tokens spent in the rolling week, across every device.
    pub used: u64,
    /// The plan's weekly budget, as the server reads it.
    pub limit: u64,
    /// When the oldest usage in the window ages out, in epoch milliseconds.
    pub resets_at: Option<u64>,
    /// Cap-weighted tokens spent in the rolling 5 hours, across every device.
    pub five_hour_used: u64,
    /// The plan's 5-hour cap, 0 while the account has the switch off.
    pub five_hour_limit: u64,
    /// When the oldest hour in the 5-hour window ages out.
    pub five_hour_resets_at: Option<u64>,
    /// Per-model cap-weighted totals for the rolling week, across every
    /// device. Empty for an account the server has no model ledger for yet, in
    /// which case the local ledger answers instead.
    #[serde(default)]
    pub models: Vec<ServerModel>,
    /// The newest entry of this PC's own ledger these numbers already hold
    /// (the last landed report's boundary). Anything recorded after it is
    /// spending the account has not seen yet, and counts against the caps at
    /// once. `None` adds nothing, the old behaviour.
    #[serde(default)]
    pub counted_through: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub plan: String,
    pub plan_label: String,
    pub multiplier: f64,
    pub currency: String,
    pub five_hour: WindowSummary,
    pub weekly: WindowSummary,
    pub models: Vec<ModelUsage>,
    pub totals: ModelUsage,
    pub plans: Vec<PlanInfo>,
}

/// Weekly cap-weighted token budget of a tier: the base Plus allowance times
/// its multiplier.
fn weekly_tokens(multiplier: f64) -> u64 {
    (PLUS_WEEKLY_TOKENS as f64 * multiplier) as u64
}

/// The plan's 5-hour cap: three fifths of its weekly budget, raised from two
/// fifths on Oct 9 (migration 20261009120000). Keep in step with
/// plan_5h_tokens() in the database - an admin-set level is planted against
/// this figure, so a stale share shows the dashboard's percentage wrong.
fn five_hour_tokens(multiplier: f64) -> u64 {
    weekly_tokens(multiplier) * 3 / 5
}

fn plan_list() -> Vec<PlanInfo> {
    PLAN_TIERS
        .iter()
        .map(|(id, label, multiplier)| PlanInfo {
            id: (*id).to_string(),
            label: (*label).to_string(),
            weekly_limit: weekly_tokens(*multiplier),
        })
        .collect()
}

/// Aggregate usage for the rolling weekly window and, while the account has it
/// switched on, the rolling 5-hour one. Pass the account's windows and they
/// replace the local tally - the account's numbers are the truth, so a second
/// PC cannot spend the same allowance twice.
pub fn summarize_with(
    entries: &[UsageEntry],
    plan: &str,
    account: Option<&ServerWindow>,
) -> UsageSummary {
    let (plan_id, plan_label, multiplier) = tier_for(plan);
    let now = now_ms();

    // The 5-hour cap is the account's switch to throw: it is only carried
    // while the server reports one, and reads as "no limit" otherwise. There
    // is no local fallback - the switch is server policy, not a tally.
    // What this PC spent since the account's numbers were read: the account
    // only moves when a report lands, and a run must not outpace it. A planted
    // admin level is already in the account's numbers, so it never counts here.
    let unreported = |window_ms: u64| -> u64 {
        match account.and_then(|window| window.counted_through) {
            Some(at) => entries
                .iter()
                .filter(|entry| {
                    entry.model != SET_MODEL && entry.ts > at && within(entry, now, window_ms)
                })
                .map(UsageEntry::weighted_total)
                .sum(),
            None => 0,
        }
    };
    let (five_used, five_limit, five_resets) = match account {
        Some(window) => (
            window.five_hour_used + unreported(FIVE_HOUR_WINDOW_MS),
            window.five_hour_limit,
            window.five_hour_resets_at,
        ),
        None => (0, 0, None),
    };
    let mut five_hour = WindowSummary {
        window: "5h".to_string(),
        used: five_used,
        limit: five_limit,
        remaining_pct: remaining_pct(five_used, five_limit),
        resets_at: if five_limit > 0 { five_resets } else { None },
        held_by: None,
    };

    let weekly = match account {
        Some(window) => {
            let used = window.used + unreported(WEEKLY_WINDOW_MS);
            WindowSummary {
                window: "Weekly".to_string(),
                used,
                limit: window.limit,
                remaining_pct: remaining_pct(used, window.limit),
                resets_at: window.resets_at,
                held_by: None,
            }
        }
        None => window_summary(
            entries,
            now,
            WEEKLY_WINDOW_MS,
            "Weekly",
            weekly_tokens(multiplier),
        ),
    };

    // The 5-hour window never offers more than the week has left. With the
    // week spent, a fresh 5-hour window read "100% left" beside "Weekly 0%"
    // while nothing could be used. It shows what can really be spent in it,
    // its own count stays as it is, and `held_by` says what holds it back.
    if five_hour.limit > 0 && weekly.limit > 0 {
        let five_left = five_hour.limit.saturating_sub(five_hour.used);
        let week_left = weekly.limit.saturating_sub(weekly.used);
        if week_left < five_left {
            five_hour.remaining_pct = remaining_pct(five_hour.limit - week_left, five_hour.limit);
            five_hour.held_by = Some(weekly.window.clone());
        }
    }

    // Per-model totals for the weekly window, which is the widest view. The
    // planted admin level is not a model, so it stays out of the list the way
    // the dashboard has always filtered it.
    let mut local_models: Vec<ModelUsage> = Vec::new();
    for entry in entries
        .iter()
        .filter(|entry| entry.model != SET_MODEL && within(entry, now, WEEKLY_WINDOW_MS))
    {
        match local_models
            .iter_mut()
            .find(|usage| usage.model == entry.model)
        {
            Some(existing) => existing.accumulate(entry),
            None => {
                let mut usage = ModelUsage::empty(&entry.model);
                usage.accumulate(entry);
                local_models.push(usage);
            }
        }
    }
    for usage in &mut local_models {
        usage.settle();
    }
    local_models.sort_by(|a, b| b.cost.partial_cmp(&a.cost).unwrap_or(std::cmp::Ordering::Equal));

    let mut totals = ModelUsage::empty("total");
    for usage in &local_models {
        totals.tokens += usage.tokens;
        totals.input += usage.input;
        totals.output += usage.output;
        totals.cache += usage.cache;
        totals.cost += usage.cost;
        totals.earnings += usage.earnings;
        totals.profit += usage.profit;
    }

    // A model list signed in is the account's own - every PC added up, the
    // same list the dashboard shows - so the sidebar and the dashboard can
    // never disagree. The local ledger still supplies the internal economics
    // for whichever models it knows.
    let models = match account {
        Some(window) if !window.models.is_empty() => window
            .models
            .iter()
            .map(|server| {
                let local = local_models
                    .iter()
                    .find(|usage| usage.model == server.model);
                ModelUsage {
                    model: server.model.clone(),
                    tokens: server.tokens,
                    input: server.input,
                    output: server.output,
                    cache: server.cache,
                    cost: local.map(|usage| usage.cost).unwrap_or(0.0),
                    earnings: local.map(|usage| usage.earnings).unwrap_or(0.0),
                    profit: local.map(|usage| usage.profit).unwrap_or(0.0),
                }
            })
            .collect(),
        _ => local_models,
    };

    UsageSummary {
        plan: plan_id.to_string(),
        plan_label: plan_label.to_string(),
        multiplier: EARNINGS_MULTIPLIER,
        currency: CURRENCY.to_string(),
        five_hour,
        weekly,
        models,
        totals,
        plans: plan_list(),
    }
}

/// Aggregate usage on this machine's own ledger alone.
/// How fast a model spends plan allowance next to the base model (1.0), off
/// peak, for a typical agent request: the same rate the meter charges with
/// (`rate_for`), so the picker's "4x" badge is exactly what a run costs. The
/// free house name answers 0.
pub fn rate_multiplier(model: &str) -> f64 {
    rate_for(model)
}

pub fn summarize(entries: &[UsageEntry], plan: &str) -> UsageSummary {
    summarize_with(entries, plan, None)
}

/// True when a plan window has nothing left to spend. This is the line the
/// engine stops a run at, and the one the UI parks the composer with, so both
/// agree on what "the limit is reached" means. Pass the account's windows when
/// there are any: the caps the account paid for are the server's to decide.
pub fn spent_with(entries: &[UsageEntry], plan: &str, account: Option<&ServerWindow>) -> bool {
    let summary = summarize_with(entries, plan, account);
    let empty = |window: &WindowSummary| window.limit > 0 && window.remaining_pct == 0;
    // The 5-hour window's own room, not the share the week leaves it: the
    // week has a line of its own, so "spent" means exactly what it always did.
    let five = &summary.five_hour;
    let five_spent = five.limit > 0 && remaining_pct(five.used, five.limit) == 0;
    five_spent || empty(&summary.weekly)
}

/// The same check on this machine's own ledger alone.
pub fn spent(entries: &[UsageEntry], plan: &str) -> bool {
    spent_with(entries, plan, None)
}

fn within(entry: &UsageEntry, now: u64, window: u64) -> bool {
    entry.ts + window > now
}

/// The cap-weighted tokens a rolling window holds at `now`.
fn entries_used(entries: &[UsageEntry], now: u64) -> u64 {
    entries
        .iter()
        .filter(|entry| within(entry, now, WEEKLY_WINDOW_MS))
        .map(UsageEntry::weighted_total)
        .sum()
}

/// The newest entry inside the rolling window, 0 when it holds none: the
/// boundary of what a report measured.
fn newest_in_window(entries: &[UsageEntry], now: u64) -> u64 {
    entries
        .iter()
        .filter(|entry| within(entry, now, WEEKLY_WINDOW_MS))
        .map(|entry| entry.ts)
        .max()
        .unwrap_or(0)
}

/// The cap-weighted tokens of `entries` a report measured: everything recorded
/// no later than the newest entry it covered.
fn counted_through(entries: &[UsageEntry], at: u64) -> u64 {
    entries
        .iter()
        .filter(|entry| entry.ts <= at)
        .map(UsageEntry::weighted_total)
        .sum()
}

/// This machine's own weekly window: the sum the local ledger holds, with no
/// account numbers mixed in. This is what a report is measured against.
fn local_used(entries: &[UsageEntry]) -> u64 {
    entries_used(entries, now_ms())
}

/// The share of a window still open, 0-100. A zero limit means no cap at all,
/// which reads as everything still open. Rounded up, so 0 means the window is
/// truly used up: rounding to nearest stopped runs with up to half a percent
/// of the plan still left.
fn remaining_pct(used: u64, limit: u64) -> u32 {
    if limit == 0 {
        100
    } else {
        let remaining = 1.0 - (used as f64 / limit as f64);
        (remaining * 100.0).ceil().clamp(0.0, 100.0) as u32
    }
}

fn window_summary(
    entries: &[UsageEntry],
    now: u64,
    window: u64,
    label: &str,
    limit: u64,
) -> WindowSummary {
    let mut used = 0u64;
    let mut oldest: Option<u64> = None;
    for entry in entries.iter().filter(|e| within(e, now, window)) {
        used += entry.weighted_total();
        oldest = Some(match oldest {
            Some(current) => current.min(entry.ts),
            None => entry.ts,
        });
    }
    WindowSummary {
        window: label.to_string(),
        used,
        limit,
        remaining_pct: remaining_pct(used, limit),
        // The window empties when its oldest entry ages out.
        resets_at: oldest.map(|ts| ts + window),
        held_by: None,
    }
}

/// The ledger file name. One file per account, so signing out and into another
/// account never shows - or pushes - the previous account's numbers.
fn ledger_name(account: Option<&str>) -> String {
    match account.map(sanitize_account).filter(|id| !id.is_empty()) {
        Some(id) => format!("usage-{id}.json"),
        None => "usage.json".to_string(),
    }
}

/// Account ids arrive from the website (UUIDs). Anything that is not safe in a
/// file name is folded to an underscore rather than trusted as a path.
fn sanitize_account(id: &str) -> String {
    id.trim()
        .chars()
        .take(64)
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .context("no app data dir")?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn usage_path(app: &AppHandle, account: Option<&str>) -> Result<PathBuf> {
    Ok(data_dir(app)?.join(ledger_name(account)))
}

/// The account the in-memory ledger belongs to, if any.
fn current_account(state: &AppState) -> Option<String> {
    state.account.lock().unwrap().clone()
}

pub fn load(app: &AppHandle, account: Option<&str>) -> Vec<UsageEntry> {
    let mut entries: Vec<UsageEntry> = usage_path(app, account)
        .ok()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    stamp_unweighted(&mut entries);
    entries
}

/// Fix the weight of every entry a ledger from before stamping left open, at
/// the rates in force now, so no later rate change can move it again. Saved
/// with the next recorded call.
fn stamp_unweighted(entries: &mut [UsageEntry]) {
    for entry in entries.iter_mut().filter(|entry| entry.weight.is_none()) {
        entry.weight = Some(entry.fresh_weight());
    }
}

fn persist(app: &AppHandle, account: Option<&str>, entries: &[UsageEntry]) -> Result<()> {
    let path = usage_path(app, account)?;
    std::fs::write(&path, serde_json::to_vec(entries)?)?;
    Ok(())
}

/// Point the ledger at `account` (its user id), or at the signed-out one when
/// it is `None`. The entries in memory are replaced by whatever that account
/// has on file, so switching logins swaps the numbers instead of carrying the
/// previous account's usage over.
pub fn switch_account(app: &AppHandle, state: &AppState, account: Option<String>) -> Result<()> {
    let next = account
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty());
    // The ledger stays locked until the new account's entries are in, so no
    // report can read the new account's marker beside the old account's (or no)
    // entries. The ledger commands run off the window thread and can overlap;
    // a report that measured an empty ledger there landed as "nothing
    // reported yet" and the next report sent the whole week again (Oct 5).
    let mut guard = state.usage.lock().unwrap();
    {
        let mut current = state.account.lock().unwrap();
        if *current == next {
            return Ok(());
        }
        *current = next.clone();
    }
    // A build from before the per-account split kept everyone in one file.
    // The first account to sign in adopts it, so a paying customer keeps the
    // usage they already recorded instead of reading zero and pushing that
    // zero back to the account. Renaming means only one account can claim it.
    if let Some(id) = next.as_deref() {
        if !usage_path(app, Some(id))?.exists() {
            let legacy = usage_path(app, None)?;
            if legacy.exists() {
                std::fs::rename(&legacy, usage_path(app, Some(id))?)?;
            }
        }
        let legacy_meta = meta_path(app, None)?;
        if !meta_path(app, Some(id))?.exists() && legacy_meta.exists() {
            std::fs::rename(&legacy_meta, meta_path(app, Some(id))?)?;
        }
    }
    *guard = load(app, next.as_deref());
    Ok(())
}

/// Whether a call goes on the ledger at all. A reply the gateway paid from the
/// account's free Haiku time never does: what the ledger holds is what plan
/// windows count and what reports carry to the account, and free time is
/// neither.
fn books(usage: &TokenUsage) -> bool {
    usage.total() > 0 && !usage.free
}

/// What one call's weight becomes under the run's switches. Fast doubles it,
/// Fusion takes 30% off. A name sells one switch or the other, never both, so
/// the order only decides what a stale flag on both charges - and Fast is read
/// first because that is the flag the slower, dearer setting was sold as.
fn switched_weight(fresh: u64, fast: bool, fusion: bool) -> u64 {
    let switch = if fast {
        2.0
    } else if fusion {
        crate::config::FUSION_RATE_DISCOUNT
    } else {
        1.0
    };
    (fresh as f64 * switch).round() as u64
}

/// Record one model call. Accounting must never break a run, so failures are
/// swallowed by the caller.
pub fn record(
    app: &AppHandle,
    state: &AppState,
    model: &str,
    usage: &TokenUsage,
    fast: bool,
    fusion: bool,
) -> Result<()> {
    if !books(usage) {
        return Ok(());
    }
    let mut guard = state.usage.lock().unwrap();
    let account = current_account(state);
    // An empty ledger is a machine that has never reported, so nothing it is
    // about to spend can already be on the account: stamp the zero marker
    // before the first entry. A report that only lands later then still
    // carries the whole first batch. A ledger that already holds entries may
    // predate this marker, so it keeps the safe "assume it was all counted"
    // reading instead.
    if guard.is_empty() && !meta_exists(app, account.as_deref()) {
        let meta = UsageMeta {
            reported_used: Some(0),
            ..UsageMeta::default()
        };
        // Best effort: without it, the first batch rides on the old reading.
        let _ = save_meta(app, account.as_deref(), &meta);
    }
    let mut entry = UsageEntry {
        ts: now_ms(),
        model: model.to_string(),
        input: usage.input,
        output: usage.output,
        cache: usage.cache,
        weight: None,
    };
    // The fast switch bills every token of the run at twice the name's rate.
    // A fused run on Claude Opus 5.5 or Sonnet 5.5 bills at 70% of it instead:
    // two separate switches, never both on one name. Stamped here, like every
    // weight, so a later rate change cannot re-price what was already spent.
    entry.weight = Some(switched_weight(entry.fresh_weight(), fast, fusion));
    guard.push(entry);
    // Trim to the retention window, then to the entry cap.
    let now = now_ms();
    guard.retain(|entry| entry.ts + RETENTION_MS > now);
    if guard.len() > MAX_ENTRIES {
        let excess = guard.len() - MAX_ENTRIES;
        guard.drain(0..excess);
    }
    persist(app, account.as_deref(), &guard)
}

/// Drop every entry recorded before `cutoff_ms`, once per reset marker. The
/// dashboard writes the marker, and the app applies it on the next launch so
/// the local windows match what the admin sees. The account emptied its side
/// of the window at the same moment, so from here it holds only what a report
/// already carried - the entries up to the last one a report measured. Any
/// tail after that is still owed, so the next report sends it; a meta file
/// from before the marker existed keeps the old read, which treats what is
/// left here as this machine's starting point.
pub fn keep_after(
    app: &AppHandle,
    state: &AppState,
    cutoff_ms: u64,
    reset_at: &str,
) -> Result<()> {
    let account = current_account(state);
    let mut meta = load_meta(app, account.as_deref());
    if !reset_at.is_empty() && meta.applied_reset_at.as_deref() == Some(reset_at) {
        // Already applied at an earlier launch; trimming again would also
        // count the week's usage as reported a second time.
        return Ok(());
    }
    let mut guard = state.usage.lock().unwrap();
    guard.retain(|entry| entry.ts > cutoff_ms);
    meta.applied_reset_at = Some(reset_at.to_string());
    meta.reported_used = Some(match meta.reported_at {
        // Entries a report measured are the account's side of the new window;
        // everything after that boundary is still owed to it.
        Some(at) => counted_through(&guard, at),
        None => local_used(&guard),
    });
    persist(app, account.as_deref(), &guard)?;
    drop(guard);
    save_meta(app, account.as_deref(), &meta)
}

/// The placeholder model stamped on entries a usage set planted, so they are
/// recognisable in the ledger.
const SET_MODEL: &str = "admin-set";

/// What this machine spent per model since its last landed report: cap-weighted
/// tokens plus the raw split, over exactly the entries the weekly delta
/// carries. The server adds these to its per-model ledger the way it adds
/// `due`, so the model list beside a window always sums to the window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDelta {
    pub model: String,
    pub tokens: u64,
    pub input: u64,
    pub output: u64,
    pub cache: u64,
}

/// The per-model part of a report: entries newer than the last landed report,
/// inside the rolling week. A meta file with no boundary owes nothing - the
/// same safe reading the token total takes - and a planted admin level is not
/// a model.
fn owed_models(entries: &[UsageEntry], now: u64, boundary: Option<u64>) -> Vec<ModelDelta> {
    let Some(at) = boundary else {
        return Vec::new();
    };
    let mut list: Vec<ModelDelta> = Vec::new();
    for entry in entries.iter().filter(|entry| {
        entry.model != SET_MODEL && entry.ts > at && within(entry, now, WEEKLY_WINDOW_MS)
    }) {
        let tokens = entry.weighted_total();
        match list.iter_mut().find(|delta| delta.model == entry.model) {
            Some(existing) => {
                existing.tokens += tokens;
                existing.input += entry.input;
                existing.output += entry.output;
                existing.cache += entry.cache;
            }
            None => list.push(ModelDelta {
                model: entry.model.clone(),
                tokens,
                input: entry.input,
                output: entry.output,
                cache: entry.cache,
            }),
        }
    }
    list.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    list
}

/// A report frozen until the account answers it. Retries carry the same key
/// and the same numbers, so a reply lost after the server committed cannot
/// make a later flush add the same tokens again.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingReport {
    key: String,
    used: u64,
    due: u64,
    at: u64,
    /// The per-model part of the same delta, frozen with the key so a retry
    /// carries identical numbers. `default` reads a meta file written before
    /// this field existed.
    #[serde(default)]
    models: Vec<ModelDelta>,
}

/// What this machine remembers about the dashboard edits it has applied, and
/// how much of its own week the account has already counted.
#[derive(Debug, Default, Serialize, Deserialize)]
struct UsageMeta {
    /// The last usage set applied, so a relaunch does not re-apply it and wipe
    /// what was recorded since.
    #[serde(default)]
    applied_set_at: Option<String>,
    /// The last admin reset applied, so a relaunch does not trim the same one
    /// again.
    #[serde(default)]
    applied_reset_at: Option<String>,
    /// Tokens of this machine's weekly window the account already holds. `None`
    /// on a meta file from before this field existed: the safe reading is "all
    /// of it", so nothing already counted is reported a second time.
    #[serde(default)]
    reported_used: Option<u64>,
    /// The newest ledger entry that number measured. A reset marker uses it to
    /// tell what the account still holds from this machine apart from what is
    /// still owed to it. `None` on a meta file from before this field existed.
    #[serde(default)]
    reported_at: Option<u64>,
    /// A report waiting for an answer, retried with the same key each flush.
    #[serde(default)]
    pending: Option<PendingReport>,
    /// Bumped for every new report key, so a machine never reuses one.
    #[serde(default)]
    seq: u64,
}

fn meta_path(app: &AppHandle, account: Option<&str>) -> Result<PathBuf> {
    let name = match account.map(sanitize_account).filter(|id| !id.is_empty()) {
        Some(id) => format!("usage_meta-{id}.json"),
        None => "usage_meta.json".to_string(),
    };
    Ok(data_dir(app)?.join(name))
}

/// Whether this machine has a meta file for the account at all, as opposed to
/// a meta file from before one of its fields existed.
fn meta_exists(app: &AppHandle, account: Option<&str>) -> bool {
    meta_path(app, account)
        .map(|path| path.exists())
        .unwrap_or(false)
}

fn load_meta(app: &AppHandle, account: Option<&str>) -> UsageMeta {
    meta_path(app, account)
        .ok()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_meta(app: &AppHandle, account: Option<&str>, meta: &UsageMeta) -> Result<()> {
    std::fs::write(meta_path(app, account)?, serde_json::to_vec(meta)?)?;
    Ok(())
}

/// Rebuild `entries` so the plan's windows read `pct` of their limits: one
/// synthetic entry carries the 5-hour level inside its window, and a second
/// carries the rest of the weekly level just outside it, so the tracker shows
/// exactly what the dashboard set. With the 5-hour cap switched off there is
/// only the weekly entry.
fn rebuild_for_set(entries: &mut Vec<UsageEntry>, plan: &str, pct: u32, now: u64, five_hour: bool) {
    let (_, _, multiplier) = tier_for(plan);
    let share = pct.min(100) as f64 / 100.0;
    let five_target = if five_hour {
        (five_hour_tokens(multiplier) as f64 * share).round() as u64
    } else {
        0
    };
    let weekly_target = (weekly_tokens(multiplier) as f64 * share).round() as u64;

    entries.clear();
    if five_target > 0 {
        entries.push(UsageEntry {
            ts: now,
            model: SET_MODEL.to_string(),
            input: five_target,
            output: 0,
            cache: 0,
            weight: None,
        });
    }
    if weekly_target > five_target {
        entries.push(UsageEntry {
            ts: now.saturating_sub(FIVE_HOUR_WINDOW_MS + 1_000),
            model: SET_MODEL.to_string(),
            input: weekly_target - five_target,
            output: 0,
            cache: 0,
            weight: None,
        });
    }
}

/// Apply the usage level an admin set on the dashboard. Applied at most once
/// per marker - the meta file remembers the last one - so usage recorded after
/// the set survives a relaunch. `pct` 0 clears everything, 100 fills both
/// windows and blocks the account until they roll over.
pub fn apply_set(app: &AppHandle, state: &AppState, set_at: &str, pct: u32) -> Result<()> {
    let account = current_account(state);
    let mut meta = load_meta(app, account.as_deref());
    if meta.applied_set_at.as_deref() == Some(set_at) {
        return Ok(());
    }
    let plan = state.settings.lock().unwrap().plan.clone();
    let window = state.server_window.lock().unwrap().clone();
    let five_hour = window.map(|w| w.five_hour_limit > 0).unwrap_or(false);
    let mut guard = state.usage.lock().unwrap();
    let at = now_ms();
    rebuild_for_set(&mut guard, &plan, pct, at, five_hour);
    // The dashboard planted this same level in the account's ledger, so the
    // rebuild is already counted there: only what is spent after it is owed.
    meta.reported_used = Some(local_used(&guard));
    meta.reported_at = Some(at);
    // The whole window was replaced, so a report still in flight belongs to
    // the old one and must not be retried against the new.
    meta.pending = None;
    persist(app, account.as_deref(), &guard)?;
    drop(guard);
    meta.applied_set_at = Some(set_at.to_string());
    save_meta(app, account.as_deref(), &meta)
}

/// The tokens this machine still has to report, and the total they are
/// measured from. The account adds the delta; the total is what gets marked as
/// counted once the report lands.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportDue {
    pub used: u64,
    pub due: u64,
    /// Newest ledger entry the report measured. Once the report lands, the
    /// account counts everything up to this moment of the ledger.
    pub at: u64,
    /// Stamped on the report so a retry is recognisable as one.
    pub key: String,
    /// Cap-weighted tokens per model since the last landed report, the
    /// per-model half of `due`.
    pub models: Vec<ModelDelta>,
    /// More is owed after this report: send the next one as soon as it lands.
    pub more: bool,
}

/// The most one report carries. The account refuses any single report above
/// 500M as absurd, and on Oct 5 a PC that had saved up 1.63B sent it whole:
/// capped to 500M, then trimmed to nothing, while the PC marked it all
/// counted. A backlog now goes in pieces under the account's ceiling, oldest
/// first, each landing before the next is measured.
const REPORT_CHUNK_TOKENS: u64 = 400_000_000;

/// Where a report's piece of the backlog ends: the newest entry it takes, and
/// whether entries after it are still owed. Owed entries are taken oldest first
/// until the next would pass `cap`; the first is always taken, however big, so
/// a report always moves the boundary. `None` when nothing is owed.
fn chunk_cutoff(entries: &[UsageEntry], now: u64, boundary: u64, cap: u64) -> Option<(u64, bool)> {
    let mut owed: Vec<&UsageEntry> = entries
        .iter()
        .filter(|entry| entry.ts > boundary && within(entry, now, WEEKLY_WINDOW_MS))
        .collect();
    owed.sort_by_key(|entry| entry.ts);
    let mut taken = 0u64;
    let mut cutoff = None;
    for entry in &owed {
        let weight = entry.weighted_total();
        // Entries sharing the cutoff's moment go together: the boundary is a
        // moment, so one left behind at it would never be sent.
        let same_moment = cutoff == Some(entry.ts);
        if cutoff.is_some() && !same_moment && taken + weight > cap {
            return cutoff.map(|at| (at, true));
        }
        taken += weight;
        cutoff = Some(entry.ts);
    }
    cutoff.map(|at| (at, false))
}

/// What this machine owes the account: its own weekly window, minus whatever
/// the account already counted of it. The number the panel shows cannot be
/// used for this - that one is the account's window, with every machine
/// already added in.
pub fn report_due(app: &AppHandle, state: &AppState) -> ReportDue {
    // Held for the whole measurement: the account, its marker and its entries
    // are read as one (see switch_account).
    let guard = state.usage.lock().unwrap();
    let account = current_account(state);
    let mut meta = load_meta(app, account.as_deref());
    // A report already in flight keeps its first numbers and key: the account
    // may hold it, and the key is what lets it say so instead of adding the
    // same spend twice when a reply was lost.
    if let Some(pending) = &meta.pending {
        // A retry: the rest of a backlog, if any, is measured once it lands.
        return ReportDue {
            used: pending.used,
            due: pending.due,
            at: pending.at,
            key: pending.key.clone(),
            models: pending.models.clone(),
            more: true,
        };
    }
    let now = now_ms();
    // Entries newer than the last landed report are still owed. No marker on
    // file means an install from before the fields existed; the safe reading
    // is that the account already counted it all, and a fresh ledger stamps
    // the zero marker that says the opposite.
    let boundary = meta.reported_at.or(match meta.reported_used {
        Some(0) => Some(0),
        _ => None,
    });
    // A backlog over the account's ceiling goes in pieces: measure only the
    // entries up to this piece's cutoff, and say more is owed.
    let cut = boundary.and_then(|at| chunk_cutoff(&guard, now, at, REPORT_CHUNK_TOKENS));
    let more = cut.is_some_and(|(_, more)| more);
    let piece: Vec<UsageEntry> = match cut {
        Some((cutoff, true)) => guard.iter().filter(|entry| entry.ts <= cutoff).cloned().collect(),
        _ => guard.clone(),
    };
    drop(guard);
    let used = entries_used(&piece, now);
    let at = newest_in_window(&piece, now);
    let models = owed_models(&piece, now, boundary);
    // No marker on file means an install from before the field existed; the
    // safe reading is that the account already counted it all.
    let due = due_tokens(&piece, now, used, meta.reported_used, boundary);
    meta.seq = meta.seq.wrapping_add(1);
    let key = format!("{now}-{}", meta.seq);
    meta.pending = Some(PendingReport {
        key: key.clone(),
        used,
        due,
        at,
        models: models.clone(),
    });
    // Best effort: without the file, a lost reply just gets fresh numbers,
    // which is the behaviour a build with no key had.
    let _ = save_meta(app, account.as_deref(), &meta);
    ReportDue {
        used,
        due,
        at,
        key,
        models,
        more,
    }
}

/// How many cap-weighted tokens a report still owes the account: every entry
/// recorded after the last landed report, inside the rolling week - exactly
/// the entries the per-model part of the same report carries.
///
/// It used to be "the week now minus the week at the last report". The week
/// shrinks as old days age out of it, so that difference hid new spending -
/// a client who used the app every day was under-counted every day, and the
/// model list stopped summing to the window. Counting the entries themselves
/// cannot drift.
fn due_tokens(
    entries: &[UsageEntry],
    now: u64,
    used: u64,
    reported_used: Option<u64>,
    boundary: Option<u64>,
) -> u64 {
    match boundary {
        Some(at) => entries
            .iter()
            .filter(|entry| entry.ts > at && within(entry, now, WEEKLY_WINDOW_MS))
            .map(UsageEntry::weighted_total)
            .sum(),
        // A meta file from before the boundary existed: the old reading, once.
        // The report it sends stamps the boundary for every later one. No
        // marker at all is the safe "already counted" reading.
        None => used.saturating_sub(reported_used.unwrap_or(used)),
    }
}

/// The newest ledger entry the account already holds from this PC, for the
/// account window just read: the last landed report's boundary, or 0 on a
/// ledger that has never reported. `None` when unknown (an old meta file).
pub fn counted_boundary(app: &AppHandle, state: &AppState) -> Option<u64> {
    let meta = load_meta(app, current_account(state).as_deref());
    meta.reported_at.or(match meta.reported_used {
        Some(0) => Some(0),
        _ => None,
    })
}

/// The account has counted `used` tokens of this machine's weekly window, the
/// last of them at `at`.
pub fn mark_reported(app: &AppHandle, state: &AppState, used: u64, at: u64) -> Result<()> {
    let _guard = state.usage.lock().unwrap();
    let account = current_account(state);
    let mut meta = load_meta(app, account.as_deref());
    // The boundary only moves forward. A report that measured an older point
    // of the ledger (or an empty one, at 0) cannot pull it back: moved back,
    // every entry after it reads as unreported and is sent again. Only a
    // dashboard reset or set rewrites it, and they do so themselves.
    if let Some(at) = advanced_boundary(meta.reported_at, at) {
        meta.reported_used = Some(used);
        meta.reported_at = Some(at);
    }
    meta.pending = None;
    save_meta(app, account.as_deref(), &meta)
}

/// Where a landed report leaves the boundary: `Some(at)` when it moves it
/// forward (or sets the first one), `None` when it would move it back.
fn advanced_boundary(current: Option<u64>, at: u64) -> Option<u64> {
    match current {
        Some(previous) if at < previous => None,
        _ => Some(at),
    }
}

