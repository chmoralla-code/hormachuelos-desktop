//! Plan limits and past use of the user's own agents, for the Usage window.
//!
//! Limits come from each agent's own protocol, at the free provider check:
//! Claude Code's `get_usage` control request and Codex's
//! `account/rateLimits/read`. Never from stored sign-in tokens or a
//! provider's web API. Cost and tokens come from the agents' own log files on
//! this PC (Claude Code's `projects` transcripts, Codex's `sessions`), priced
//! with the public LiteLLM price list.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::sync::{Mutex, OnceLock};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use super::protocol::read_line_lossy;
use super::providers;

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 86_400_000;

/// One limit window of a plan (the 5-hour session, the week, the month).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub id: String,
    /// "session", "weekly", "monthly" or "other".
    pub kind: String,
    pub label: String,
    /// 0..100, used (not left).
    pub used_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_duration_mins: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResetCredits {
    pub available_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Unavailable {
    /// "unsupported" (no plan limits, e.g. an API key) or "probeFailed".
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// A provider's plan limits, as its agent reported them.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageLimits {
    pub checked_at: String,
    pub windows: Vec<UsageWindow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_credits: Option<ResetCredits>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub zero_spend_cap: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<Unavailable>,
}

impl UsageLimits {
    fn new(now_ms: i64) -> Self {
        Self { checked_at: iso(now_ms), windows: Vec::new(), reset_credits: None, zero_spend_cap: false, unavailable: None }
    }

    fn unavailable(now_ms: i64, reason: &str, message: Option<&str>) -> Self {
        let mut limits = Self::new(now_ms);
        limits.unavailable = Some(Unavailable { reason: reason.into(), message: message.map(str::to_string) });
        limits
    }
}

fn window(id: &str, kind: &str, label: &str, used: f64, resets_at: Option<String>, mins: Option<u64>) -> UsageWindow {
    UsageWindow {
        id: id.into(),
        kind: kind.into(),
        label: label.into(),
        used_percent: used.clamp(0.0, 100.0),
        resets_at,
        window_duration_mins: mins,
    }
}

/// An ISO time from the agent, made one JavaScript always reads.
fn normal_iso(value: &Value) -> Option<String> {
    value.as_str().and_then(parse_iso).map(iso)
}

/// Claude Code's `get_usage` answer (None: the request failed or went unanswered).
pub fn claude_limits(answer: Option<&Value>, now_ms: i64) -> UsageLimits {
    let Some(answer) = answer else {
        return UsageLimits::unavailable(now_ms, "probeFailed", Some("Could not read limits."));
    };
    if answer["rate_limits_available"] != Value::Bool(true) {
        // An API key or a custom endpoint: no plan limits to show.
        return UsageLimits::unavailable(now_ms, "unsupported", None);
    }
    let limits_in = &answer["rate_limits"];
    if !limits_in.is_object() {
        return UsageLimits::unavailable(now_ms, "probeFailed", Some("Could not read limits."));
    }
    let mut limits = UsageLimits::new(now_ms);
    for (key, kind, label, mins) in [("five_hour", "session", "Session", 300), ("seven_day", "weekly", "Weekly", 10_080)] {
        let block = &limits_in[key];
        if let Some(used) = block["utilization"].as_f64() {
            limits.windows.push(window(key, kind, label, used, normal_iso(&block["resets_at"]), Some(mins)));
        }
    }
    for block in limits_in["model_scoped"].as_array().into_iter().flatten() {
        let (Some(name), Some(used)) = (block["display_name"].as_str(), block["utilization"].as_f64()) else { continue };
        let token: String =
            name.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect();
        limits.windows.push(window(
            &format!("seven_day_{token}"),
            "weekly",
            &format!("Weekly · {name}"),
            used,
            normal_iso(&block["resets_at"]),
            Some(10_080),
        ));
    }
    let extra = &limits_in["extra_usage"];
    if extra["is_enabled"] == Value::Bool(true) {
        if extra["monthly_limit"].as_f64() == Some(0.0) {
            limits.zero_spend_cap = true;
        } else if let Some(used) = extra["utilization"].as_f64() {
            limits.windows.push(window("monthly_spend", "monthly", "Monthly spend", used, None, None));
        }
    }
    limits
}

/// Codex's `account/rateLimits/read` result (None: the request failed).
pub fn codex_limits(result: Option<&Value>, now_ms: i64) -> UsageLimits {
    let Some(result) = result else {
        return UsageLimits::unavailable(now_ms, "probeFailed", Some("Codex could not read usage."));
    };
    let by_id = &result["rateLimitsByLimitId"]["codex"];
    let rates = if by_id.is_object() { by_id } else { &result["rateLimits"] };
    if !rates.is_object() {
        return UsageLimits::unavailable(now_ms, "unsupported", None);
    }
    let mut limits = UsageLimits::new(now_ms);
    let plan = rates["planType"].as_str().unwrap_or("");
    for (key, fallback) in [("primary", if matches!(plan, "free" | "go") { 43_200 } else { 300 }), ("secondary", 10_080)] {
        let block = &rates[key];
        let Some(used) = block["usedPercent"].as_f64() else { continue };
        let mins = block["windowDurationMins"].as_u64().unwrap_or(fallback);
        let (kind, label) = match mins {
            m if m >= 43_200 => ("monthly", "Monthly"),
            m if m >= 10_080 => ("weekly", "Weekly"),
            _ => ("session", "Session"),
        };
        let resets_at = block["resetsAt"]
            .as_i64()
            .filter(|&secs| secs > 0)
            .and_then(|secs| secs.checked_mul(1000))
            .map(iso);
        limits.windows.push(window(key, kind, label, used, resets_at, Some(mins)));
    }
    let individual = &rates["individualLimit"];
    if let Some(left) = individual["remainingPercent"].as_f64() {
        let resets_at = individual["resetsAt"]
            .as_i64()
            .filter(|&secs| secs > 0)
            .and_then(|secs| secs.checked_mul(1000))
            .map(iso);
        limits.windows.push(window("individual", "monthly", "Monthly credit limit", 100.0 - left, resets_at, None));
    }
    let credits = &result["rateLimitResetCredits"];
    if let Some(count) = credits["availableCount"].as_u64() {
        let next = credits["credits"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|credit| credit["status"] == "available")
            .filter_map(|credit| match &credit["expiresAt"] {
                Value::Number(secs) => secs.as_i64().filter(|&s| s > 0).and_then(|s| s.checked_mul(1000)),
                text => text.as_str().and_then(parse_iso),
            })
            .min();
        limits.reset_credits = Some(ResetCredits { available_count: count, next_expires_at: next.map(iso) });
    }
    limits
}

/// Codex's `account/rateLimits/updated`, sent by itself during a run. It is
/// sparse: what it leaves out (a window, a window's length or reset, the reset
/// credits) is unknown, not gone, so it is merged into the last check's numbers.
pub fn codex_update(old: Option<&UsageLimits>, params: &Value, now_ms: i64) -> UsageLimits {
    let mut next = codex_limits(Some(params), now_ms);
    let Some(old) = old else { return next };
    let rates = &params["rateLimits"];
    for window in &mut next.windows {
        let Some(before) = old.windows.iter().find(|before| before.id == window.id) else { continue };
        if window.id != "individual" && rates[window.id.as_str()]["windowDurationMins"].is_null() {
            window.kind = before.kind.clone();
            window.label = before.label.clone();
            window.window_duration_mins = before.window_duration_mins;
        }
        if window.resets_at.is_none() {
            window.resets_at = before.resets_at.clone();
        }
    }
    for before in &old.windows {
        if !next.windows.iter().any(|window| window.id == before.id) {
            next.windows.push(before.clone());
        }
    }
    if next.reset_credits.is_none() {
        next.reset_credits = old.reset_credits.clone();
    }
    next
}

/// Antigravity answers `-p "/usage"` itself, with no agent turn, from 1.1.11
/// on (its changelog). An older one would take "/usage" as a prompt and run a
/// real turn, so it is never asked.
pub fn antigravity_usage_supported(version: Option<&str>) -> bool {
    let Some(version) = version else { return false };
    let trimmed = version.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match trimmed.split_once('-') {
        Some((c, p)) => (c.split('+').next().unwrap_or(c), Some(p)),
        None => (trimmed.split('+').next().unwrap_or(trimmed), None),
    };
    let parts: Vec<u64> = core.split('.').map_while(|part| part.parse().ok()).collect();
    if parts.len() < 3 {
        return false;
    }
    let ver = (parts[0], parts[1], parts[2]);
    if ver > (1, 1, 11) {
        return true;
    }
    ver == (1, 1, 11) && pre.is_none()
}

/// Antigravity's own `agy -p "/usage" --output-format json` answer: each model
/// group's weekly and 5-hour limits. An answer that ran a turn is refused.
pub fn antigravity_limits(answer: Option<&Value>, now_ms: i64) -> UsageLimits {
    let Some(answer) = answer else {
        return UsageLimits::unavailable(now_ms, "probeFailed", Some("Antigravity could not read usage."));
    };
    let groups = answer["command"]["data"]["groups"].as_array();
    if answer["num_turns"].as_u64() != Some(0) || groups.is_none() {
        return UsageLimits::unavailable(now_ms, "unsupported", None);
    }
    let mut limits = UsageLimits::new(now_ms);
    for group in groups.into_iter().flatten() {
        let name = group["name"].as_str().unwrap_or("Models");
        let short = name.trim_end_matches(" models").trim_end_matches(" Models");
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let Some(left) = bucket["remaining_fraction"].as_f64() else { continue };
            let (kind, label, mins) = match bucket["window"].as_str() {
                Some("weekly") => ("weekly", "Weekly", 10_080),
                Some("5h") => ("session", "5-hour", 300),
                _ => ("other", bucket["name"].as_str().unwrap_or("Limit"), 0),
            };
            // An untouched limit has no reset yet: it reads 1970.
            let resets_at = bucket["reset_time"].as_str().and_then(parse_iso).filter(|at| *at > 0).map(iso);
            let id = bucket["id"].as_str().map(str::to_string).unwrap_or_else(|| format!("{short}-{kind}"));
            limits.windows.push(window(
                &id,
                kind,
                &format!("{label} · {short}"),
                ((1.0 - left) * 100.0).clamp(0.0, 100.0),
                resets_at,
                (mins > 0).then_some(mins),
            ));
        }
    }
    limits
}

// ---- Cost and tokens --------------------------------------------------------

/// Tokens (or US dollars) split by kind.
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Split<T> {
    pub input: T,
    pub cache_read: T,
    pub cache_write: T,
    pub output: T,
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
pub struct Bucket {
    pub tokens: u64,
    pub cost: f64,
}

/// One model's use in the period.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageModel {
    pub provider: String,
    pub model: String,
    pub tokens: Split<u64>,
    /// None when the model has no known price.
    pub cost: Option<Split<f64>>,
    /// US dollars saved by cache reads against uncached input pricing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_savings: Option<f64>,
    pub buckets: Vec<Bucket>,
}

/// Cost and tokens over a period.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    /// "hour" or "day".
    pub resolution: String,
    pub start: i64,
    pub end: i64,
    pub buckets: Vec<i64>,
    pub models: Vec<UsageModel>,
    pub sessions: HashMap<String, u64>,
}

/// One model call read from a log.
#[derive(Debug, Clone, PartialEq)]
struct Record {
    provider: &'static str,
    /// The model call's id, when the log gives one: the same call counts once.
    key: String,
    session: String,
    model: String,
    at_ms: i64,
    tokens: Split<u64>,
    /// Of `tokens.cache_write`, how many were written for an hour (priced higher).
    cache_write_hour: u64,
}

/// A model's list prices, US dollars per token.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Price {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache_write_hour: f64,
}

fn price_of(entry: &Value) -> Option<Price> {
    let rate = |key: &str| entry[key].as_f64();
    let input = rate("input_cost_per_token")?;
    let output = rate("output_cost_per_token")?;
    let cache_write = rate("cache_creation_input_token_cost").unwrap_or(input);
    Some(Price {
        input,
        output,
        cache_read: rate("cache_read_input_token_cost").unwrap_or(input),
        cache_write,
        cache_write_hour: rate("cache_creation_input_token_cost_above_1hr").unwrap_or(cache_write),
    })
}

/// Strip `[1m]` / `[...]` tags, `@YYYYMMDD`, `-YYYY-MM-DD`, and `-YYYYMMDD`.
fn normalize_model_name(model: &str) -> String {
    let s = model.trim();
    let s = s.split('[').next().unwrap_or(s).trim();
    let s = match s.rsplit_once('@') {
        Some((head, tail)) if tail.len() == 8 && tail.bytes().all(|b| b.is_ascii_digit()) => head,
        _ => s,
    };
    if let Some((head, tail)) = s.rsplit_once('-') {
        if tail.len() == 8 && tail.bytes().all(|b| b.is_ascii_digit()) {
            return head.to_string();
        }
    }
    let parts: Vec<&str> = s.rsplitn(4, '-').collect();
    if parts.len() == 4
        && parts[2].len() == 4
        && parts[1].len() == 2
        && parts[0].len() == 2
        && parts[0..3].iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
    {
        return parts[3].to_string();
    }
    s.to_string()
}

/// The list price for a model name as an agent logs it.
fn find_price(table: &Value, model: &str) -> Option<Price> {
    let map = table.as_object()?;
    let trimmed = model.trim();
    let no_bracket = trimmed.split('[').next().unwrap_or(trimmed).trim();
    let bare = normalize_model_name(trimmed);
    for candidate in [trimmed, no_bracket, bare.as_str()] {
        if let Some(price) = map.get(candidate).and_then(price_of) {
            return Some(price);
        }
    }
    for prefix in ["anthropic/", "openai/", "google/", "gemini/"] {
        for candidate in [trimmed, no_bracket, bare.as_str()] {
            if let Some(price) = map.get(&format!("{prefix}{candidate}")).and_then(price_of) {
                return Some(price);
            }
        }
    }
    for candidate in [trimmed, no_bracket, bare.as_str()] {
        let suffix = format!("/{candidate}");
        if let Some(price) = map
            .iter()
            .filter(|(k, _)| k.ends_with(&suffix))
            .find_map(|(_, v)| price_of(v))
        {
            return Some(price);
        }
    }
    None
}

fn cost_of(record: &Record, price: &Price) -> Split<f64> {
    let t = &record.tokens;
    let hour = record.cache_write_hour.min(t.cache_write);
    Split {
        input: t.input as f64 * price.input,
        cache_read: t.cache_read as f64 * price.cache_read,
        cache_write: (t.cache_write - hour) as f64 * price.cache_write + hour as f64 * price.cache_write_hour,
        output: t.output as f64 * price.output,
    }
}

const PRICES_URL: &str = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const PRICE_FAIL_BACKOFF: Duration = Duration::from_secs(600);

struct PriceCache {
    fetched_at: Option<Instant>,
    failed_at: Option<Instant>,
    table: Value,
}

/// The LiteLLM price list, cached in memory + disk (24h TTL, 10m backoff on error).
fn price_table() -> Value {
    static CACHE: OnceLock<Mutex<PriceCache>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(PriceCache { fetched_at: None, failed_at: None, table: Value::Null }));
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(at) = guard.fetched_at {
            if (at.elapsed().as_millis() as i64) < DAY_MS && !guard.table.is_null() {
                return guard.table.clone();
            }
        }
        if let Some(failed) = guard.failed_at {
            if failed.elapsed() < PRICE_FAIL_BACKOFF && !guard.table.is_null() {
                return guard.table.clone();
            }
        }
    }
    let path = crate::control::data_dir().join("bridge-model-prices.json");
    let fresh_disk = std::fs::metadata(&path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_some_and(|age| age.as_millis() < DAY_MS as u128);
    let read_disk = || std::fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    if fresh_disk {
        if let Some(table) = read_disk() {
            let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            guard.fetched_at = Some(Instant::now());
            guard.failed_at = None;
            guard.table = table.clone();
            return table;
        }
    }
    // Check backoff even when no table was cached in memory yet.
    {
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(failed) = guard.failed_at {
            if failed.elapsed() < PRICE_FAIL_BACKOFF {
                if guard.table.is_null() {
                    if let Some(disk) = read_disk() {
                        guard.table = disk;
                    }
                }
                return guard.table.clone();
            }
        }
    }
    let fetched = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .ok()
        .and_then(|client| client.get(PRICES_URL).send().ok())
        .filter(|response| response.status().is_success())
        .and_then(|response| response.text().ok())
        .and_then(|text| {
            let parsed: Value = serde_json::from_str(&text).ok()?;
            parsed.is_object().then_some((text, parsed))
        });
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((text, table)) = fetched {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = crate::config::write_atomic(&path, text.as_bytes());
        guard.fetched_at = Some(Instant::now());
        guard.failed_at = None;
        guard.table = table.clone();
        return table;
    }
    guard.failed_at = Some(Instant::now());
    if guard.table.is_null() {
        guard.table = read_disk().unwrap_or(Value::Null);
    }
    guard.table.clone()
}

/// Claude Code transcript lines from byte `offset` on: assistant messages
/// with `usage`.
fn read_claude_res(file: &Path, offset: u64) -> Option<(Vec<Record>, u64)> {
    let mut out = Vec::new();
    let mut handle = std::fs::File::open(file).ok()?;
    handle.seek(SeekFrom::Start(offset)).ok()?;
    let mut reader = BufReader::new(handle);
    let mut end = offset;
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => break,
            Err(_) => return None,
            Ok(_) if line.last() != Some(&b'\n') => break,
            Ok(read) => end += read as u64,
        }
        if line.len() > 4 * 1024 * 1024 {
            continue;
        }
        let text = String::from_utf8_lossy(&line);
        if !text.contains("\"usage\"") || !text.contains("\"assistant\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(&text) else { continue };
        if entry["type"].as_str() != Some("assistant") {
            continue;
        }
        let message = &entry["message"];
        let usage = &message["usage"];
        if !usage.is_object() {
            continue;
        }
        let Some(at_ms) = entry["timestamp"].as_str().and_then(parse_iso) else { continue };
        let model = message["model"].as_str().unwrap_or("");
        if model.is_empty() || model.starts_with('<') {
            continue;
        }
        let key = format!("{}:{}", message["id"].as_str().unwrap_or(""), entry["requestId"].as_str().unwrap_or(""));
        let n = |key: &str| usage[key].as_u64().unwrap_or(0);
        out.push(Record {
            provider: "claude",
            key: if key == ":" { String::new() } else { key },
            session: entry["sessionId"].as_str().unwrap_or("").to_string(),
            model: model.to_string(),
            at_ms,
            tokens: Split {
                input: n("input_tokens"),
                cache_read: n("cache_read_input_tokens"),
                cache_write: n("cache_creation_input_tokens"),
                output: n("output_tokens"),
            },
            cache_write_hour: usage["cache_creation"]["ephemeral_1h_input_tokens"].as_u64().unwrap_or(0),
        });
    }
    Some((out, end))
}


/// Codex session lines: each `token_count` event's last call, under the model
/// of the turn it is in. Input counts include cached tokens, so they are split.
fn read_codex_inc(
    file: &Path,
    offset: u64,
    session: &mut String,
    model: &mut String,
    last_total: &mut Option<u64>,
) -> Option<(Vec<Record>, u64)> {
    let mut out = Vec::new();
    let mut handle = std::fs::File::open(file).ok()?;
    handle.seek(SeekFrom::Start(offset)).ok()?;
    let mut reader = BufReader::new(handle);
    let mut end = offset;
    while let Ok(Some(line)) = read_line_lossy(&mut reader, 4 * 1024 * 1024) {
        if !line.contains("\"token_count\"")
            && !line.contains("\"turn_context\"")
            && !line.contains("\"session_meta\"")
        {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        let payload = &entry["payload"];
        match entry["type"].as_str() {
            Some("session_meta") => {
                if let Some(id) = payload["id"].as_str() {
                    *session = id.to_string();
                }
            }
            Some("turn_context") => {
                if let Some(name) = payload["model"].as_str() {
                    *model = name.to_string();
                }
            }
            Some("event_msg") if payload["type"] == "token_count" => {
                let info = &payload["info"];
                let last = &info["last_token_usage"];
                if !last.is_object() {
                    continue;
                }
                let total = info["total_token_usage"]["total_tokens"].as_u64();
                if total.is_some() && total == *last_total {
                    continue;
                }
                if total.is_some() {
                    *last_total = total;
                }
                let Some(at_ms) = entry["timestamp"].as_str().and_then(parse_iso) else { continue };
                let n = |key: &str| last[key].as_u64().unwrap_or(0);
                let cached = n("cached_input_tokens");
                out.push(Record {
                    provider: "codex",
                    key: String::new(),
                    session: session.clone(),
                    model: if model.is_empty() { "codex".into() } else { model.clone() },
                    at_ms,
                    tokens: Split {
                        input: n("input_tokens").saturating_sub(cached),
                        cache_read: cached,
                        cache_write: n("cache_write_input_tokens"),
                        output: n("output_tokens"),
                    },
                    cache_write_hour: 0,
                });
            }
            _ => {}
        }
    }
    if let Ok(pos) = reader.stream_position() {
        end = pos;
    }
    Some((out, end))
}


/// What was read from one log file: its size/mtime then, where reading stopped, and its records.
struct Scanned {
    len: u64,
    mtime_ns: u128,
    offset: u64,
    records: Vec<Record>,
    codex_session: String,
    codex_model: String,
    codex_last_total: Option<u64>,
}

/// Every log file read so far, so a file is read once and then only its new lines.
fn scanned() -> &'static Mutex<HashMap<PathBuf, Scanned>> {
    static SCANNED: OnceLock<Mutex<HashMap<PathBuf, Scanned>>> = OnceLock::new();
    SCANNED.get_or_init(Default::default)
}

fn mtime_nanos(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

/// A log file's records, reading only what changed since the last look.
fn records_of(file: &Path, claude: bool, into: &mut Vec<Record>) {
    let Ok(meta) = std::fs::metadata(file) else { return };
    let len = meta.len();
    let mtime_ns = mtime_nanos(&meta);
    let cache = scanned().lock().unwrap_or_else(|e| e.into_inner());
    let hit = cache.get(file).filter(|hit| hit.len <= len);
    if let Some(hit) = hit.filter(|hit| hit.len == len && hit.mtime_ns == mtime_ns) {
        into.extend(hit.records.iter().cloned());
        return;
    }
    let can_resume = hit.is_some() && (len > hit.unwrap().len || hit.unwrap().mtime_ns == mtime_ns);
    let (offset, mut records, mut cs, mut cm, mut clt) = if can_resume {
        let h = hit.unwrap();
        (h.offset, h.records.clone(), h.codex_session.clone(), h.codex_model.clone(), h.codex_last_total)
    } else {
        (
            0,
            Vec::new(),
            file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
            String::new(),
            None,
        )
    };
    drop(cache);
    let entry = if claude {
        let Some((more, next_offset)) = read_claude_res(file, offset) else { return };
        records.extend(more);
        Scanned {
            len,
            mtime_ns,
            offset: next_offset,
            records,
            codex_session: String::new(),
            codex_model: String::new(),
            codex_last_total: None,
        }
    } else {
        let Some((more, next_offset)) = read_codex_inc(file, offset, &mut cs, &mut cm, &mut clt) else {
            return;
        };
        records.extend(more);
        Scanned {
            len,
            mtime_ns,
            offset: next_offset,
            records,
            codex_session: cs,
            codex_model: cm,
            codex_last_total: clt,
        }
    };
    into.extend(entry.records.iter().cloned());
    scanned().lock().unwrap_or_else(|e| e.into_inner()).insert(file.to_path_buf(), entry);
}

/// `.jsonl` files under `dir` written since `from_ms`.
fn logs_since(dir: &Path, from_ms: i64) -> Vec<PathBuf> {
    let root = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    walkdir::WalkDir::new(root)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && entry.path().extension().is_some_and(|ext| ext == "jsonl"))
        .filter(|entry| {
            entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .is_none_or(|since| since.as_millis() as i64 >= from_ms)
        })
        .map(|entry| entry.into_path())
        .collect()
}

/// The folders each agent logs to: its default home and every provider
/// instance's own home folder.
fn log_dirs() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let home = super::home_dir();
    let mut claude: Vec<PathBuf> = std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .chain(home.iter().map(|h| h.join(".claude")))
        .collect();
    let mut codex: Vec<PathBuf> = std::env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .chain(home.iter().map(|h| h.join(".codex")))
        .collect();
    for instance in providers::load() {
        let folder = instance.home_path.trim();
        match instance.driver.as_str() {
            "claude" => {
                if !folder.is_empty() {
                    claude.push(providers::expand_home(folder));
                }
                if let Some(v) = instance.environment.iter().find(|v| v.name.trim().eq_ignore_ascii_case("CLAUDE_CONFIG_DIR") && !v.sensitive && !v.value.trim().is_empty()) {
                    claude.push(providers::expand_home(v.value.trim()));
                }
            }
            "codex" => {
                if !folder.is_empty() {
                    codex.push(providers::expand_home(folder));
                } else if !instance.shadow_home_path.trim().is_empty() {
                    codex.push(providers::expand_home(instance.shadow_home_path.trim()));
                }
                if let Some(v) = instance.environment.iter().find(|v| v.name.trim().eq_ignore_ascii_case("CODEX_HOME") && !v.sensitive && !v.value.trim().is_empty()) {
                    codex.push(providers::expand_home(v.value.trim()));
                }
            }
            _ => {}
        }
    }
    let unique = |dirs: Vec<PathBuf>, sub: &str| {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for base in dirs {
            let joined = base.join(sub);
            if !joined.is_dir() {
                continue;
            }
            let canon = std::fs::canonicalize(&joined).unwrap_or(joined);
            let key = providers::normalize_home_key(&canon);
            if seen.insert(key) {
                out.push(canon);
            }
        }
        out
    };
    (unique(claude, "projects"), unique(codex, "sessions"))
}

/// The period's buckets: the past 24 hours by hour, or the last `days` local
/// days (today included) by day. `offset_minutes` is JavaScript's
/// `getTimezoneOffset()` (UTC minus local).
fn buckets_for(days: u32, offset_minutes: i64, now_ms: i64) -> (String, Vec<i64>, i64) {
    if days <= 1 {
        let hour = now_ms - now_ms.rem_euclid(HOUR_MS);
        let buckets = (0..24).map(|i| hour - (23 - i) * HOUR_MS).collect();
        return ("hour".into(), buckets, HOUR_MS);
    }
    let clamped = offset_minutes.clamp(-840, 840);
    let offset = clamped * 60_000;
    let local = now_ms - offset;
    let today = local - local.rem_euclid(DAY_MS) + offset;
    let days = i64::from(days.min(366));
    let buckets = (0..days).map(|i| today - (days - 1 - i) * DAY_MS).collect();
    ("day".into(), buckets, DAY_MS)
}

fn summarize(records: &[Record], table: &Value, days: u32, offset_minutes: i64, now_ms: i64) -> UsageSummary {
    let (resolution, buckets, step) = buckets_for(days, offset_minutes, now_ms);
    let start = buckets[0];
    let mut prices: HashMap<String, Option<Price>> = HashMap::new();
    let mut models: Vec<UsageModel> = Vec::new();
    let mut index: HashMap<(&str, &str), usize> = HashMap::new();
    let mut sessions: HashMap<&str, HashSet<&str>> = HashMap::new();
    let total_tokens = |r: &Record| r.tokens.input + r.tokens.cache_read + r.tokens.cache_write + r.tokens.output;

    // Deduplicate keyed records (keeping highest output, then total tokens, then latest timestamp).
    let mut keyed: HashMap<&str, usize> = HashMap::new();
    let mut deduped: Vec<&Record> = Vec::new();
    for record in records.iter().filter(|r| r.at_ms >= start && r.at_ms <= now_ms) {
        if record.key.is_empty() {
            deduped.push(record);
            continue;
        }
        if let Some(&idx) = keyed.get(record.key.as_str()) {
            let prev = deduped[idx];
            let better = (record.tokens.output, total_tokens(record), record.at_ms)
                > (prev.tokens.output, total_tokens(prev), prev.at_ms);
            if better {
                deduped[idx] = record;
            }
        } else {
            keyed.insert(record.key.as_str(), deduped.len());
            deduped.push(record);
        }
    }

    for record in deduped {
        let slot = ((record.at_ms - start) / step) as usize;
        if slot >= buckets.len() {
            continue;
        }
        let price = *prices.entry(record.model.clone()).or_insert_with(|| find_price(table, &record.model));
        let at = *index.entry((record.provider, record.model.as_str())).or_insert_with(|| {
            models.push(UsageModel {
                provider: record.provider.into(),
                model: record.model.clone(),
                tokens: Split::default(),
                cost: price.map(|_| Split::default()),
                cache_savings: price.map(|_| 0.0),
                buckets: vec![Bucket::default(); buckets.len()],
            });
            models.len() - 1
        });
        let row = &mut models[at];
        let t = &record.tokens;
        row.tokens.input += t.input;
        row.tokens.cache_read += t.cache_read;
        row.tokens.cache_write += t.cache_write;
        row.tokens.output += t.output;
        let mut spent = 0.0;
        if let (Some(price), Some(cost)) = (price, row.cost.as_mut()) {
            let c = cost_of(record, &price);
            cost.input += c.input;
            cost.cache_read += c.cache_read;
            cost.cache_write += c.cache_write;
            cost.output += c.output;
            spent = c.input + c.cache_read + c.cache_write + c.output;
            if let Some(savings) = row.cache_savings.as_mut() {
                *savings += ((t.cache_read as f64) * (price.input - price.cache_read)).max(0.0);
            }
        }
        row.buckets[slot].tokens += t.input + t.cache_read + t.cache_write + t.output;
        row.buckets[slot].cost += spent;
        if !record.session.is_empty() {
            sessions.entry(record.provider).or_default().insert(record.session.as_str());
        }
    }
    models.sort_by(|a, b| {
        let total = |m: &UsageModel| m.tokens.input + m.tokens.cache_read + m.tokens.cache_write + m.tokens.output;
        total(b).cmp(&total(a))
    });
    UsageSummary {
        resolution,
        start,
        end: now_ms,
        buckets,
        models,
        sessions: sessions.into_iter().map(|(provider, ids)| (provider.to_string(), ids.len() as u64)).collect(),
    }
}

/// Cost and tokens over the period, from the agents' logs on this PC.
pub fn summary(days: u32, offset_minutes: i64, now_ms: i64) -> UsageSummary {
    let (_, buckets, _) = buckets_for(days, offset_minutes, now_ms);
    let from = buckets[0];
    let (claude_dirs, codex_dirs) = log_dirs();
    let mut files: Vec<(PathBuf, bool)> = claude_dirs.iter().flat_map(|dir| logs_since(dir, from)).map(|f| (f, true)).collect();
    files.extend(codex_dirs.iter().flat_map(|dir| logs_since(dir, from)).map(|f| (f, false)));
    scanned()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|path, _| path.exists());
    // Read on every core: the first look can be gigabytes of logs.
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(files.len().max(1));
    let next = std::sync::atomic::AtomicUsize::new(0);
    let records: Vec<Record> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let mut mine = Vec::new();
                    loop {
                        let at = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some((file, claude)) = files.get(at) else { break };
                        records_of(file, *claude, &mut mine);
                    }
                    mine
                })
            })
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap_or_default()).collect()
    });
    summarize(&records, &price_table(), days, offset_minutes, now_ms)
}

#[tauri::command]
pub async fn bridge_usage_summary(days: u32, offset_minutes: i64) -> Result<UsageSummary, String> {
    let now = super::now_ms() as i64;
    tauri::async_runtime::spawn_blocking(move || summary(days, offset_minutes, now)).await.map_err(|error| error.to_string())
}

// ---- Time -------------------------------------------------------------------

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// ms since 1970 as "2026-11-30T06:40:00.128Z".
pub fn iso(ms: i64) -> String {
    let (days, rest) = (ms.div_euclid(DAY_MS), ms.rem_euclid(DAY_MS));
    let (y, m, d) = civil_from_days(days);
    let (h, min, s, milli) = (rest / HOUR_MS, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{min:02}:{s:02}.{milli:03}Z")
}

/// "2026-11-30T06:40:00.128152+00:00" or "...Z" as ms since 1970.
pub fn parse_iso(text: &str) -> Option<i64> {
    let text = text.trim();
    let num = |range: std::ops::Range<usize>| text.get(range)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, s) = (num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?);
    let mut rest = text.get(19..)?;
    let mut milli = 0;
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        let padded = format!("{:0<3}", &frac[..digits.min(3)]);
        milli = padded.parse::<i64>().ok()?;
        rest = &frac[digits..];
    }
    let offset = match rest {
        "" | "Z" | "z" => 0,
        zone => {
            let sign = match zone.as_bytes()[0] {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let tz = &zone[1..];
            let (hours, minutes) = if let Some((hh, mm)) = tz.split_once(':') {
                (hh.parse::<i64>().ok()?, mm.parse::<i64>().ok()?)
            } else if tz.len() == 4 {
                (tz[..2].parse::<i64>().ok()?, tz[2..].parse::<i64>().ok()?)
            } else if tz.len() == 2 {
                (tz.parse::<i64>().ok()?, 0)
            } else {
                return None;
            };
            sign * (hours * 60 + minutes) * 60_000
        }
    };
    Some((days_from_civil(y, mo, d) * DAY_MS) + h * HOUR_MS + mi * 60_000 + s * 1000 + milli - offset)
}

