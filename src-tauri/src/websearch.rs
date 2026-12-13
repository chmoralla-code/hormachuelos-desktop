//! Web search, done by the app itself.
//!
//! One search is one HTTPS request to DuckDuckGo's plain HTML page, parsed
//! right here. Nothing else is needed: no engine, no Node, no package on the
//! machine, no browser. That matters because the app used to borrow the search
//! code from an engine package, so on a PC where the engine was never installed
//! the model could only answer "web search is not set up on this PC yet" - and
//! then asked the user to run a terminal command to fix it.
//!
//! The engine's own package is still used as a fallback when it happens to be
//! installed, so a machine that already had it keeps working exactly as before.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

use crate::tools::{kill_tree, wait_for_drain};

/// The runner and its type-stripping loader, embedded so a packaged app never
/// depends on extra files next to the executable. They are written to a small
/// folder on disk before each use (the loader has to be a real file for Node).
const SEARCH_RUNNER: &str = include_str!("../resources/websearch/search.mjs");
const TYPE_LOADER: &str = include_str!("../resources/websearch/ts-loader.mjs");

/// How long one search may take before it is called off.
const SEARCH_TIMEOUT: Duration = Duration::from_secs(45);
/// Results the model gets by default, and the most it may ask for.
const DEFAULT_RESULTS: u64 = 5;
const MAX_RESULTS: u64 = 10;

// ── the app's own search ────────────────────────────────────────────────────

/// DuckDuckGo's no-JavaScript pages, which is what a plain HTTPS request gets.
const DDG_ENDPOINT: &str = "https://html.duckduckgo.com/html/";
/// How long the app's own search waits on the network.
const DDG_TIMEOUT: Duration = Duration::from_secs(20);
const DDG_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                         (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// The tool as the model sees it.
pub fn schema() -> Value {
    json!({
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Search the web and get back the top results - a title, a link and a short snippet for each. Use it whenever the answer depends on current or outside information: news, prices, versions, releases, documentation, a product or place the user names, or any fact you cannot confirm from this conversation or the open project. Search once, then answer the user directly in your own words and mention the links you used. It needs no project and no setup.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "The search query, written the way a person would type it into a search box" },
                    "max": { "type": "number", "description": "How many results to return (default 5, up to 10)" }
                },
                "required": ["query"]
            }
        }
    })
}

/// Run one search. `cancel` is the run's own stop flag, so Stop ends a search
/// that is still on the wire exactly like it ends any other tool.
///
/// The app's own search answers first, because it needs nothing installed. The
/// engine's package is only tried when that one cannot reach the internet, so a
/// blocked endpoint on one route is not the end of the search.
pub fn run(args: &Value, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing string argument 'query'"))?;
    let max = args
        .get("max")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_RESULTS)
        .clamp(1, MAX_RESULTS);

    // Debug builds only: straight to the hidden browser, so it can be tried.
    if hidden_only_for_testing() {
        return hidden_browser_search(query, max, cancel);
    }

    // The same question asked again inside a few minutes answers at once.
    if let Some(value) = cached(query, max) {
        return Ok(value);
    }
    let streak_key = Arc::as_ptr(cancel) as usize;
    // A run whose searches keep failing is told to stop, instead of spending a
    // model call per retry on a search that is not coming back.
    if failure_streak(streak_key) >= MAX_FAILED_SEARCHES {
        bail!("{SEARCH_GAVE_UP}");
    }

    if let Some(value) = free_exa_search(query, max, cancel) {
        remember(query, max, &value);
        reset_streak(streak_key);
        return Ok(value);
    }

    if let Some(value) = server_search(query, max, cancel) {
        remember(query, max, &value);
        reset_streak(streak_key);
        return Ok(value);
    }

    let native_failure = match native_search(query, max, cancel) {
        Ok(value) => {
            remember(query, max, &value);
            reset_streak(streak_key);
            return Ok(value);
        }
        Err(error) => {
            if cancel.load(Ordering::SeqCst) {
                bail!("cancelled");
            }
            note_failure(streak_key);
            error.to_string()
        }
    };

    // A real browser with no window, when the plain requests got bot checks
    // or junk.
    match hidden_browser_search(query, max, cancel) {
        Ok(value) => {
            remember(query, max, &value);
            reset_streak(streak_key);
            return Ok(value);
        }
        Err(_) if cancel.load(Ordering::SeqCst) => bail!("cancelled"),
        Err(_) => {}
    }

    // The engine's package, when this PC happens to have it.
    let Some(package_dir) = package_dir().filter(|dir| dir.is_dir()) else {
        bail!(
            "web search could not reach the internet right now ({native_failure}). Tell the \
             user plainly that the search did not go through, and answer from what you know \
             without inventing a source."
        );
    };
    match run_package_search(&package_dir, query, max, cancel) {
        Ok(value) => Ok(value),
        Err(_) => bail!(
            "web search could not reach the internet right now ({native_failure}). Tell the \
             user plainly that the search did not go through, and answer from what you know \
             without inventing a source."
        ),
    }
}

fn native_search(query: &str, max: u64, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let (tx, rx) = mpsc::channel::<(&'static str, Result<Vec<Value>>)>();
    for engine in ["DuckDuckGo", "Bing"] {
        let tx = tx.clone();
        let query = query.to_string();
        let cancel = cancel.clone();
        std::thread::spawn(move || {
            // A page the reader chokes on is that engine's failure, said out
            // loud - not a silent thread death that leaves only the other one.
            let found = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if engine == "DuckDuckGo" {
                    fetch_ddg(&query, &cancel).map(|body| parse_ddg(&body, MAX_RESULTS as usize))
                } else {
                    fetch_bing(&query, &cancel).map(|body| parse_bing(&body, MAX_RESULTS as usize))
                }
            }))
            .unwrap_or_else(|_| Err(anyhow::anyhow!("{engine} sent a page the search could not read")));
            let _ = tx.send((engine, found));
        });
    }
    drop(tx);
    let mut failures: Vec<String> = Vec::new();
    for (engine, found) in rx {
        match found {
            Ok(results) => {
                let relevant = relevant_results(results, query, max as usize);
                if !relevant.is_empty() {
                    return Ok(json!({ "ok": true, "query": query, "results": relevant }));
                }
                failures.push(format!("{engine} returned nothing about this query"));
            }
            Err(error) => {
                if cancel.load(Ordering::SeqCst) {
                    bail!("cancelled");
                }
                failures.push(error.to_string());
            }
        }
    }
    bail!("{}", failures.join("; "))
}

// ── relevance, memory and give-up ───────────────────────────────────────────

/// Words too common to tell a relevant page from a random one.
const STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "what", "which", "who", "how", "why", "when", "where", "are",
    "was", "is", "vs", "versus", "best", "top", "new", "from", "about", "that", "this", "does",
    "can", "you", "your", "into", "near", "latest", "price", "prices", "review", "reviews",
];

/// The words of a query that a relevant page must contain.
fn query_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for word in query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() >= 3 && !STOPWORDS.contains(word))
    {
        if !terms.iter().any(|term| term == word) {
            terms.push(word.to_string());
        }
    }
    terms
}

/// Keep the results that share enough words with the question: at least one
/// for a one- or two-word query, at least half of them otherwise. A query with
/// no telling words at all keeps everything rather than nothing.
fn relevant_results(results: Vec<Value>, query: &str, max: usize) -> Vec<Value> {
    let terms = query_terms(query);
    if terms.is_empty() {
        return results.into_iter().take(max).collect();
    }
    let needed = if terms.len() <= 2 { 1 } else { terms.len().div_ceil(2) };
    results
        .into_iter()
        .filter(|result| {
            let text = format!(
                "{} {} {}",
                result["title"].as_str().unwrap_or(""),
                result["snippet"].as_str().unwrap_or(""),
                result["url"].as_str().unwrap_or("")
            )
            .to_lowercase();
            terms.iter().filter(|term| text.contains(term.as_str())).count() >= needed
        })
        .take(max)
        .collect()
}

/// How long a search result is reused for the same question.
const CACHE_FOR: Duration = Duration::from_secs(15 * 60);
const CACHE_SIZE: usize = 200;

fn cache() -> &'static Mutex<Vec<(String, Instant, Value)>> {
    static CACHE: std::sync::OnceLock<Mutex<Vec<(String, Instant, Value)>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

fn cache_key(query: &str, max: u64) -> String {
    format!("{max}|{}", query.trim().to_lowercase())
}

fn cached(query: &str, max: u64) -> Option<Value> {
    let key = cache_key(query, max);
    let entries = cache().lock().unwrap();
    entries
        .iter()
        .find(|(entry, at, _)| *entry == key && at.elapsed() < CACHE_FOR)
        .map(|(_, _, value)| value.clone())
}

fn remember(query: &str, max: u64, value: &Value) {
    let key = cache_key(query, max);
    let mut entries = cache().lock().unwrap();
    entries.retain(|(entry, at, _)| *entry != key && at.elapsed() < CACHE_FOR);
    entries.push((key, Instant::now(), value.clone()));
    let excess = entries.len().saturating_sub(CACHE_SIZE);
    entries.drain(0..excess);
}

/// Failed searches in a row a run may make before it is told to stop.
const MAX_FAILED_SEARCHES: u32 = 3;

const SEARCH_GAVE_UP: &str = "web search is not returning anything useful right now - it failed \
     several times in a row in this task. Do not call web_search again in this task. Answer from \
     what you already know, tell the user plainly that a live search was not possible, and never \
     invent a source or a link.";

fn streaks() -> &'static Mutex<Vec<(usize, u32, Instant)>> {
    static STREAKS: std::sync::OnceLock<Mutex<Vec<(usize, u32, Instant)>>> = std::sync::OnceLock::new();
    STREAKS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Failed searches in a row for one run, keyed by the run's stop flag (one per
/// run). A streak older than an hour belongs to a run long gone.
fn failure_streak(run: usize) -> u32 {
    let mut entries = streaks().lock().unwrap();
    entries.retain(|(_, _, at)| at.elapsed() < Duration::from_secs(3600));
    entries.iter().find(|(key, _, _)| *key == run).map(|(_, count, _)| *count).unwrap_or(0)
}

fn note_failure(run: usize) {
    let mut entries = streaks().lock().unwrap();
    match entries.iter_mut().find(|(key, _, _)| *key == run) {
        Some(entry) => {
            entry.1 += 1;
            entry.2 = Instant::now();
        }
        None => entries.push((run, 1, Instant::now())),
    }
}

fn reset_streak(run: usize) {
    streaks().lock().unwrap().retain(|(key, _, _)| *key != run);
}


const SERVER_SEARCH_URL: &str = "https://harkwgkotfovpsctoxuy.supabase.co/functions/v1/web-search";
/// The server answers fast or not at all; a slow one falls back to the engines.
const SERVER_TIMEOUT: Duration = Duration::from_secs(8);

/// The signed-in account's session, set whenever the app adopts it (the same
/// token the house gateway is called with). None while signed out.
fn session_slot() -> &'static Mutex<Option<String>> {
    static SLOT: std::sync::OnceLock<Mutex<Option<String>>> = std::sync::OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

/// Adopt (or clear) the account session the server search is called with.
pub fn set_session(token: Option<&str>) {
    *session_slot().lock().unwrap() = token.map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    // Image and video generation is offered per account; ask again now.
    crate::media::refresh_access();
}

pub(crate) fn session_token() -> Option<String> {
    session_slot().lock().unwrap().clone()
}

/// When the server last said it has no search service: asked again only after
/// a while, so an unconfigured server costs nothing on every search.
fn unconfigured_until() -> &'static Mutex<Option<Instant>> {
    static UNTIL: std::sync::OnceLock<Mutex<Option<Instant>>> = std::sync::OnceLock::new();
    UNTIL.get_or_init(|| Mutex::new(None))
}

fn server_search(query: &str, max: u64, cancel: &Arc<AtomicBool>) -> Option<Value> {
    let token = session_slot().lock().unwrap().clone()?;
    if unconfigured_until().lock().unwrap().is_some_and(|until| Instant::now() < until) {
        return None;
    }
    let client = reqwest::Client::builder().timeout(SERVER_TIMEOUT).build().ok()?;
    let request = client
        .post(SERVER_SEARCH_URL)
        .bearer_auth(token)
        .json(&json!({ "query": query, "max": max }));
    let cancel = cancel.clone();
    let reply: Option<(u16, Value)> = tauri::async_runtime::block_on(async move {
        let response = tokio::select! {
            biased;
            _ = wait_for_stop(&cancel) => return None,
            response = request.send() => response.ok()?,
        };
        let status = response.status().as_u16();
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        Some((status, body))
    });
    let (status, body) = reply?;
    if status == 501 || status == 503 && body["error"] == "not_configured" {
        *unconfigured_until().lock().unwrap() = Some(Instant::now() + Duration::from_secs(600));
        return None;
    }
    if status != 200 {
        return None;
    }
    // A real search engine's answer is kept as it ranks it: the word filter is
    // for the scraped engines, and on a wordy question ("is the name X already
    // taken by an existing app or company") it threw every good result away.
    let results: Vec<Value> = body["results"].as_array()?.iter().take(max as usize).cloned().collect();
    (!results.is_empty()).then(|| json!({ "ok": true, "query": query, "results": results }))
}

// ── Exa's free public search ────────────────────────────────────────────────

/// Exa's hosted search for AI tools, open without a key. Its `web_search_exa`
/// tool answers over MCP's JSON-RPC, as one event-stream message.
const FREE_EXA_URL: &str = "https://mcp.exa.ai/mcp?tools=web_search_exa";
/// Fast or not at all: a slow answer moves on to the next source.
const FREE_EXA_TIMEOUT: Duration = Duration::from_secs(8);

/// When the free search last failed: it is skipped for a while after, so a
/// limited or unreachable endpoint costs nothing on every search.
fn free_exa_resting_until() -> &'static Mutex<Option<Instant>> {
    static UNTIL: std::sync::OnceLock<Mutex<Option<Instant>>> = std::sync::OnceLock::new();
    UNTIL.get_or_init(|| Mutex::new(None))
}

/// Ask Exa's free search. None means "try the next source": unreachable,
/// limited, an error, or no results.
fn free_exa_search(query: &str, max: u64, cancel: &Arc<AtomicBool>) -> Option<Value> {
    if free_exa_resting_until().lock().unwrap().is_some_and(|until| Instant::now() < until) {
        return None;
    }
    // A request with no User-Agent is answered "rate limited" from the first
    // call; the app names itself, as any client should.
    let client = reqwest::Client::builder()
        .timeout(FREE_EXA_TIMEOUT)
        .user_agent(concat!("HORMACHUELOS/", env!("CARGO_PKG_VERSION")))
        .build()
        .ok()?;
    let request = client
        .post(FREE_EXA_URL)
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": "web_search_exa", "arguments": { "query": query, "numResults": max } }
        }));
    let cancel = cancel.clone();
    let reply: Option<(u16, String)> = tauri::async_runtime::block_on(async move {
        let response = tokio::select! {
            biased;
            _ = wait_for_stop(&cancel) => return None,
            response = request.send() => response.ok()?,
        };
        let status = response.status().as_u16();
        Some((status, response.text().await.unwrap_or_default()))
    });
    let rest = |seconds: u64| {
        *free_exa_resting_until().lock().unwrap() = Some(Instant::now() + Duration::from_secs(seconds));
        None
    };
    let Some((status, body)) = reply else { return rest(60) };
    // Rate-limited - a 429, or a normal answer marked limited, whose text is a
    // sign-up notice and not results: rest longer, the server search covers
    // the meantime.
    if status == 429 || body.contains("\"ai.exa/rateLimited\":true") {
        return rest(600);
    }
    if status != 200 {
        return rest(60);
    }
    // Kept as Exa ranks them, as the server search's are.
    let results: Vec<Value> = parse_free_exa(&body).into_iter().take(max as usize).collect();
    (!results.is_empty()).then(|| json!({ "ok": true, "query": query, "results": results }))
}

/// Read the free search's answer: a JSON-RPC message, possibly wrapped in an
/// event stream, whose text holds blocks of "Title:", "URL:" and "Highlights:".
fn parse_free_exa(body: &str) -> Vec<Value> {
    let message = body
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(str::trim)
        .find_map(|data| serde_json::from_str::<Value>(data).ok())
        .or_else(|| serde_json::from_str::<Value>(body.trim()).ok());
    let Some(message) = message else { return Vec::new() };
    if message.get("error").is_some() || message["result"]["isError"].as_bool() == Some(true) {
        return Vec::new();
    }
    let text: String = message["result"]["content"]
        .as_array()
        .map(|parts| parts.iter().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default();
    let mut results = Vec::new();
    for block in text.split("\nTitle: ").map(|block| block.trim_start_matches("Title: ")) {
        let mut lines = block.lines();
        let title = lines.next().unwrap_or("").trim().to_string();
        let mut url = String::new();
        let mut snippet = String::new();
        let mut in_highlights = false;
        for line in lines {
            if let Some(value) = line.strip_prefix("URL: ") {
                url = value.trim().to_string();
            } else if line.starts_with("Highlights:") || line.starts_with("Text:") {
                in_highlights = true;
            } else if line.trim() == "---" {
                break;
            } else if in_highlights && line.trim() != "..." && !line.trim().is_empty() {
                if !snippet.is_empty() {
                    snippet.push(' ');
                }
                snippet.push_str(line.trim());
            }
        }
        let is_web = url.starts_with("http://") || url.starts_with("https://");
        if title.is_empty() || !is_web {
            continue;
        }
        let snippet: String = snippet.chars().take(400).collect();
        results.push(json!({ "title": title, "url": url, "snippet": snippet }));
    }
    results
}

// ── a hidden browser, last ─────────────────────────────────────────────────

/// A test switch, honoured by debug builds only: while the file
/// `%TEMP%\horma-search-hidden-only` exists (or HORMA_SEARCH_HIDDEN_ONLY=1),
/// every search goes straight to the hidden browser. Released apps ignore it.
fn hidden_only_for_testing() -> bool {
    cfg!(debug_assertions)
        && (std::env::var("HORMA_SEARCH_HIDDEN_ONLY").is_ok_and(|value| value == "1")
            || std::env::temp_dir().join("horma-search-hidden-only").exists())
}

/// How long the hidden browser may take for one results page.
const HIDDEN_PAGE_TIMEOUT: Duration = Duration::from_secs(15);

/// One hidden search at a time: they share a browser profile, and a second
/// browser on the same profile would only hand its page to the first.
fn hidden_browser_lock() -> &'static Mutex<()> {
    static LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// The fallback when every other source failed: a real browser engine loads
/// the results page with no window at all - Bing, then DuckDuckGo. A plain
/// request gets Bing's unrelated junk and DuckDuckGo's bot check; a browser
/// gets the page a person would (Oct 12: "best milk tea in manila" came back
/// with Tatler and Booky lists this way, and with dictionary pages for "best"
/// as a plain request). Google answers a hidden browser with a captcha at once,
/// so it is not asked. The browser runs on its own profile, never the person's
/// own, so none of their accounts or cookies is touched; nothing opens on
/// screen, and the chat shows it as the same "Searching the web" step.
fn hidden_browser_search(query: &str, max: u64, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let browser = crate::tools::chromium_browser().ok_or_else(|| anyhow::anyhow!("no browser on this PC"))?;
    let _one_at_a_time = hidden_browser_lock().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let pages: [(&str, &str, &[(&str, &str)], fn(&str, usize) -> Vec<Value>); 2] = [
        ("Bing", BING_ENDPOINT, &[("setlang", "en")], parse_bing),
        ("DuckDuckGo", DDG_ENDPOINT, &[], parse_ddg),
    ];
    let mut failures: Vec<String> = Vec::new();
    for (engine, endpoint, extra, parse) in pages {
        if cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        let mut params: Vec<(&str, &str)> = vec![("q", query)];
        params.extend_from_slice(extra);
        let Ok(url) = reqwest::Url::parse_with_params(endpoint, &params) else { continue };
        match hidden_page(&browser, url.as_str(), cancel) {
            Ok(dom) => {
                let relevant = relevant_results(parse(&dom, MAX_RESULTS as usize), query, max as usize);
                if !relevant.is_empty() {
                    return Ok(json!({ "ok": true, "query": query, "engine": format!("{engine} (hidden browser)"), "results": relevant }));
                }
                failures.push(format!("{engine} in the browser returned nothing about this query"));
            }
            Err(error) => failures.push(error.to_string()),
        }
    }
    bail!("{}", failures.join("; "))
}

/// Load one page in a windowless browser and hand back its finished HTML.
fn hidden_page(browser: &Path, url: &str, cancel: &Arc<AtomicBool>) -> Result<String> {
    // A profile of its own that is kept between searches, so the engines see a
    // returning visitor rather than a brand-new one every time.
    let profile = std::env::temp_dir().join("horma-websearch-profile");
    let _ = std::fs::create_dir_all(&profile);
    let mut command = Command::new(browser);
    command
        .arg("--headless=new")
        .arg("--disable-gpu")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-extensions")
        .arg("--mute-audio")
        .arg(format!("--user-data-dir={}", profile.display()))
        // The headless browser names itself "HeadlessChrome"; it says what a
        // normal browser says instead.
        .arg(format!("--user-agent={DDG_AGENT}"))
        .arg("--virtual-time-budget=5000")
        .arg("--dump-dom")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut command);
    let mut child = command.spawn().context("start the hidden browser")?;
    let (output, _done) = collect(child.stdout.take().context("browser output")?);
    let deadline = Instant::now() + HIDDEN_PAGE_TIMEOUT;
    let finished = loop {
        if cancel.load(Ordering::SeqCst) {
            break false;
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            break true;
        }
        if Instant::now() > deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    if !finished {
        kill_tree(&mut child);
        if cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        bail!("the hidden browser took too long");
    }
    wait_for_drain(&_done);
    let bytes = output.lock().unwrap().clone();
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Bing's ordinary results page, which a plain browser request gets.
const BING_ENDPOINT: &str = "https://www.bing.com/search";

/// Fetch Bing's results page, raced against the run's stop flag like DuckDuckGo.
fn fetch_bing(query: &str, cancel: &Arc<AtomicBool>) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(DDG_TIMEOUT)
        .user_agent(DDG_AGENT)
        .build()
        .map_err(|error| anyhow::anyhow!("web search could not start ({error})"))?;
    let request = client
        .get(BING_ENDPOINT)
        .query(&[("q", query), ("setlang", "en")])
        .header("Accept-Language", "en-US,en;q=0.9");
    let cancel = cancel.clone();
    tauri::async_runtime::block_on(async move {
        let response = tokio::select! {
            biased;
            _ = wait_for_stop(&cancel) => return Err(anyhow::anyhow!("cancelled")),
            response = request.send() => response
                .map_err(|error| anyhow::anyhow!("web search could not reach Bing: {error}"))?,
        };
        if !response.status().is_success() {
            bail!("Bing answered with status {}", response.status());
        }
        response
            .text()
            .await
            .map_err(|error| anyhow::anyhow!("web search read failed: {error}"))
    })
}

/// Read Bing's organic results: each is an `<li class="b_algo">` holding the
/// title link in its `<h2>` and the snippet in the first `<p>` after it.
fn parse_bing(html: &str, max: usize) -> Vec<Value> {
    let mut results: Vec<Value> = Vec::new();
    for block in html.split("class=\"b_algo\"").skip(1) {
        if results.len() >= max {
            break;
        }
        // A block ends where the next list item starts.
        let block = &block[..block.find("<li class=").unwrap_or(block.len())];
        let Some(h2) = block.find("<h2") else { continue };
        let Some(a_rel) = block[h2..].find("<a ") else { continue };
        let a = h2 + a_rel;
        let Some(tag_len) = block[a..].find('>') else { continue };
        let tag = &block[a..=a + tag_len];
        let text_start = a + tag_len + 1;
        let Some(close_len) = block[text_start..].find("</a>") else { continue };
        let title = html_text(&block[text_start..text_start + close_len]);
        let Some(url) = attribute(tag, "href").and_then(|href| bing_target(&decode_entities(href.trim())))
        else {
            continue;
        };
        let after = &block[text_start + close_len..];
        let snippet = after
            .find("<p")
            .and_then(|p| {
                let open = after[p..].find('>')? + p + 1;
                let close = after[open..].find("</p>")? + open;
                Some(html_text(&after[open..close]))
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        results.push(json!({ "title": title, "url": url, "snippet": snippet }));
    }
    results
}

/// The real address behind a Bing result link. Bing wraps it in its own click
/// redirect, with the destination base64-encoded in `u` after an `a1` prefix.
fn bing_target(href: &str) -> Option<String> {
    use base64::Engine;
    let is_web = |url: &str| url.starts_with("http://") || url.starts_with("https://");
    if !href.contains("bing.com/ck/") {
        return is_web(href).then(|| href.to_string());
    }
    let query = href.split_once('?')?.1;
    let encoded = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("u="))?
        .strip_prefix("a1")?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded.trim_end_matches('='))
        .ok()?;
    let target = String::from_utf8(bytes).ok()?;
    is_web(&target).then_some(target)
}

/// Fetch the results page. The request is raced against the run's stop flag, so
/// Stop ends a search in flight instead of waiting out the timeout.
fn fetch_ddg(query: &str, cancel: &Arc<AtomicBool>) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(DDG_TIMEOUT)
        .user_agent(DDG_AGENT)
        .build()
        .map_err(|error| anyhow::anyhow!("web search could not start ({error})"))?;
    let request = client.get(DDG_ENDPOINT).query(&[("q", query)]);
    let cancel = cancel.clone();
    tauri::async_runtime::block_on(async move {
        let response = tokio::select! {
            biased;
            _ = wait_for_stop(&cancel) => return Err(anyhow::anyhow!("cancelled")),
            response = request.send() => response
                .map_err(|error| anyhow::anyhow!("web search could not reach DuckDuckGo: {error}"))?,
        };
        // 202 is DuckDuckGo's "prove you are not a bot" page: a success code
        // with no results in it.
        if !response.status().is_success() || response.status().as_u16() == 202 {
            bail!("DuckDuckGo answered with status {}", response.status());
        }
        response
            .text()
            .await
            .map_err(|error| anyhow::anyhow!("web search read failed: {error}"))
    })
}

/// Resolve the moment the run is stopped.
async fn wait_for_stop(cancel: &Arc<AtomicBool>) {
    while !cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

/// Read DuckDuckGo's result blocks into the tool's answer.
///
/// The page is ordinary HTML with no scripts: every organic result is an anchor
/// carrying `result__a` and its snippet a `result__snippet` anchor right after.
/// Two details matter and are handled below - the real address hides behind a
/// `uddg` parameter, and both the text and the address arrive HTML-escaped.
fn parse_ddg(html: &str, max: usize) -> Vec<Value> {
    let mut results: Vec<Value> = Vec::new();
    let mut cursor = 0usize;
    while results.len() < max {
        let Some(offset) = html[cursor..].find("result__a") else {
            break;
        };
        let at = cursor + offset;
        // A sponsored block is marked on its own container, and there is no
        // other honest way to tell an ad from a result: it carries the same
        // classes. It must never be shown as an answer.
        if in_ad_block(html, at) {
            cursor = at + 1;
            continue;
        }
        let tag_start = html[..at].rfind("<a").unwrap_or(at);
        let Some(tag_len) = html[at..].find('>') else {
            break;
        };
        let tag_end = at + tag_len;
        let tag = &html[tag_start..=tag_end];
        let text_start = tag_end + 1;
        let Some(close_len) = html[text_start..].find("</a>") else {
            break;
        };
        let close = text_start + close_len;
        let title = html_text(&html[text_start..close]);
        let snippet = snippet_after(&html[close..]);
        cursor = close + 4;
        let Some(url) = result_url(tag) else {
            continue;
        };
        results.push(json!({ "title": title, "url": url, "snippet": snippet }));
    }
    results
}

/// Whether a result anchor sits inside a sponsored block.
///
/// The page puts every result in a container of its own whose class starts with
/// `result`, so the nearest such container before the anchor is the one the
/// anchor belongs to - and an advertisement's container is the one carrying
/// `result--ad`.
fn in_ad_block(html: &str, at: usize) -> bool {
    // Start on a character boundary: a fixed byte back can land inside "…".
    let mut window_start = at.saturating_sub(1_500);
    while !html.is_char_boundary(window_start) {
        window_start += 1;
    }
    let window = &html[window_start..at];
    let Some(offset) = window.rfind("class=\"result") else {
        return false;
    };
    let rest = &window[offset..];
    let end = rest.find('>').unwrap_or(rest.len());
    rest[..end].contains("result--ad")
}

/// The snippet that belongs to the result just read. The search window is
/// capped so a result without a snippet can never borrow the next one's.
fn snippet_after(rest: &str) -> String {
    // Cut on a character boundary: a fixed byte inside "…" panics.
    let mut cut = rest.len().min(4_000);
    while !rest.is_char_boundary(cut) {
        cut -= 1;
    }
    let window = &rest[..cut];
    let Some(offset) = window.find("result__snippet") else {
        return String::new();
    };
    let at = offset;
    let Some(tag_len) = window[at..].find('>') else {
        return String::new();
    };
    let text_start = at + tag_len + 1;
    let Some(close_len) = window[text_start..].find("</a>") else {
        return String::new();
    };
    html_text(&window[text_start..text_start + close_len])
}

/// The real address behind a result anchor: either a plain https link or one
/// wrapped in DuckDuckGo's own redirect, where `uddg` holds the destination.
fn result_url(tag: &str) -> Option<String> {
    let href = attribute(tag, "href")?;
    let href = decode_entities(href.trim());
    if href.starts_with("http://") || href.starts_with("https://") {
        return Some(href);
    }
    let query = href.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((key, value)) = pair.split_once('=') {
            if key == "uddg" {
                let decoded = percent_decode(value);
                if decoded.starts_with("http://") || decoded.starts_with("https://") {
                    return Some(decoded);
                }
            }
        }
    }
    None
}

/// Read one attribute out of a tag. Values here may be single- or double-quoted.
fn attribute(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=");
    let at = tag.find(&needle)? + needle.len();
    let rest = tag[at..].trim_start();
    let (quote, rest) = match rest.chars().next()? {
        '"' => ('"', &rest[1..]),
        '\'' => ('\'', &rest[1..]),
        _ => (' ', rest),
    };
    let end = rest.find(quote).unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

/// A stretch of HTML as the user reads it: tags gone, entities decoded, runs of
/// whitespace collapsed.
pub(crate) fn html_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    decode_entities(&out)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Decode the handful of entities a search page actually uses.
pub(crate) fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        // Entities are short ASCII. The window is cut on a character boundary:
        // cut at a fixed byte, a "…" right after an "&" panicked the search
        // thread, and Bing - the engine that answers once DuckDuckGo starts
        // refusing - died with it, so every search after the first failed (Oct 12).
        let window = tail.char_indices().nth(12).map_or(tail.len(), |(index, _)| index);
        let Some(end) = tail[..window].find(';') else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let entity = &tail[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" | "#x27" | "#X27" => Some('\''),
            "nbsp" => Some(' '),
            "hellip" => Some('…'),
            "mdash" => Some('—'),
            "ndash" => Some('–'),
            other => decode_numeric(other),
        };
        match decoded {
            Some(ch) => {
                out.push(ch);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// `&#8217;` and `&#x2019;` as their character.
fn decode_numeric(entity: &str) -> Option<char> {
    let digits = entity.strip_prefix('#')?;
    let value = match digits.strip_prefix(['x', 'X']) {
        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
        None => digits.parse::<u32>().ok()?,
    };
    char::from_u32(value)
}

/// `%20` and `+` back into ordinary text.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut at = 0usize;
    while at < bytes.len() {
        match bytes[at] {
            b'%' if at + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[at + 1..at + 3])
                    .ok()
                    .and_then(|hex| u8::from_str_radix(hex, 16).ok());
                match hex {
                    Some(byte) => {
                        out.push(byte);
                        at += 3;
                    }
                    None => {
                        out.push(b'%');
                        at += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                at += 1;
            }
            byte => {
                out.push(byte);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ── the engine's own package, as a fallback ─────────────────────────────────

/// One search through the engine's web-access package, when this PC has it.
fn run_package_search(
    package_dir: &Path,
    query: &str,
    max: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<Value> {
    let workdir = runner_dir()?;

    let mut command = Command::new(find_node());
    command
        .arg(workdir.join("search.mjs"))
        .arg(package_dir)
        .arg(max.to_string())
        .arg(query)
        .current_dir(&workdir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| anyhow::anyhow!("web search could not start on this PC ({error})"))?;

    let stdout = child.stdout.take().context("search stdout")?;
    let stderr = child.stderr.take().context("search stderr")?;
    let (out_sink, out_done) = collect(stdout);
    // Stderr is drained so a noisy child can never fill the pipe and stall, but
    // its text is not part of the answer.
    let (_err_sink, err_done) = collect(stderr);

    let deadline = Instant::now() + SEARCH_TIMEOUT;
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            bail!("cancelled");
        }
        if Instant::now() > deadline {
            kill_tree(&mut child);
            bail!("the search took too long");
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(error) => bail!("wait failed: {error}"),
        }
    };
    // The child has exited; its readers get a moment to hand over what is still
    // in the pipe, then the result is read as-is.
    wait_for_drain(&out_done);
    wait_for_drain(&err_done);
    let text = String::from_utf8_lossy(&out_sink.lock().unwrap()).into_owned();
    interpret_reply(status.success(), &text)
}

/// Decide what to make of a finished run.
///
/// A printed payload is the answer, even when the process exits badly: on
/// Windows Node can abort while tearing down after the JSON is already on
/// stdout, and such an answer must not be thrown away. The exit status only
/// names the failure when stdout held nothing usable.
fn interpret_reply(success: bool, stdout: &str) -> Result<Value> {
    match parse_response(stdout) {
        Ok(value) => Ok(value),
        Err(error) if success => Err(error),
        Err(_) => bail!("web search is not available right now"),
    }
}

/// Turn the runner's JSON reply into the tool result the model reads.
fn parse_response(stdout: &str) -> Result<Value> {
    let payload: Value = serde_json::from_str(stdout.trim())
        .with_context(|| "web search returned no usable answer")?;
    if payload.get("ok").and_then(Value::as_bool) != Some(true) {
        let reason = payload
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("no results");
        bail!("search failed: {}", reason.trim());
    }
    let results = payload
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if results.is_empty() {
        bail!("search returned no results");
    }
    Ok(json!({
        "ok": true,
        "query": payload.get("query").cloned().unwrap_or(Value::Null),
        "results": results
    }))
}

/// Where the engine installs its npm packages, when this PC has the engine at
/// all. Only the fallback path needs it. A few layouts are possible when the
/// engine's data directory is overridden, so every candidate is checked.
fn package_dir() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    let agent = std::env::var_os("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".pi").join("agent"));
    let candidates = [
        agent.join("npm").join("node_modules").join("pi-web-access"),
        agent
            .join("agent")
            .join("npm")
            .join("node_modules")
            .join("pi-web-access"),
        home
            .join(".pi")
            .join("npm")
            .join("node_modules")
            .join("pi-web-access"),
    ];
    candidates.into_iter().find(|dir| dir.is_dir())
}

/// The small folder that holds the runner scripts, refreshed whenever the
/// embedded copy changes.
fn runner_dir() -> Result<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("HORMACHUELOS").join("websearch");
    std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    write_if_changed(&dir.join("search.mjs"), SEARCH_RUNNER)?;
    write_if_changed(&dir.join("ts-loader.mjs"), TYPE_LOADER)?;
    Ok(dir)
}

fn write_if_changed(path: &Path, text: &str) -> Result<()> {
    let unchanged = std::fs::read_to_string(path)
        .map(|current| current == text)
        .unwrap_or(false);
    if unchanged {
        return Ok(());
    }
    std::fs::write(path, text).with_context(|| format!("write {}", path.display()))
}

/// The Node that runs the search. npm installs a copy of Node beside the
/// engine, so that one is preferred: it exists even when Node is not on PATH.
fn find_node() -> PathBuf {
    if let Some(shim) = crate::pi::find_pi() {
        if let Some(dir) = shim.parent() {
            let local = dir.join("node.exe");
            if local.is_file() {
                return local;
            }
        }
    }
    PathBuf::from("node")
}

/// Read a pipe into memory on its own thread. The sender reports end-of-file so
/// the caller can give a slow reader a moment without ever hanging on one.
fn collect(pipe: impl Read + Send + 'static) -> (Arc<Mutex<Vec<u8>>>, mpsc::Receiver<()>) {
    let sink = Arc::new(Mutex::new(Vec::new()));
    let (tx, done) = mpsc::channel::<()>();
    let target = sink.clone();
    std::thread::spawn(move || {
        let mut pipe = pipe;
        let mut buffer = [0u8; 8192];
        loop {
            match pipe.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => target.lock().unwrap().extend_from_slice(&buffer[..read]),
            }
        }
        let _ = tx.send(());
    });
    (sink, done)
}

#[cfg(target_os = "windows")]
fn hide_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn hide_window(_command: &mut Command) {}

/// Where a search result's site logo comes from: DuckDuckGo's icon service.
/// It is told the site's name only, never the search.
const ICON_SERVICE: &str = "https://icons.duckduckgo.com/ip3/";
const ICON_TIMEOUT: Duration = Duration::from_secs(6);
/// A logo bigger than this is not a logo.
const ICON_MAX_BYTES: usize = 64 * 1024;

/// Logos asked for this run, by host; a site with none is remembered as none.
static SITE_ICONS: std::sync::OnceLock<Mutex<std::collections::HashMap<String, Option<String>>>> =
    std::sync::OnceLock::new();

/// A plain host name ("github.com"), lowercased; None for anything else, so
/// nothing but a name ever reaches the icon service's address.
pub fn icon_host(raw: &str) -> Option<String> {
    let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    let label_ok = |label: &str| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    };
    (host.len() <= 253 && host.contains('.') && host.split('.').all(label_ok)).then_some(host)
}

/// Picture bytes as a data URL the chat can show; None unless they are a small
/// PNG, ICO, GIF, JPEG or WebP. SVG never passes: it can carry script.
pub fn icon_data_url(bytes: &[u8]) -> Option<String> {
    picture_data_url(bytes, ICON_MAX_BYTES)
}

/// Picture bytes up to `max_bytes` as a data URL; None unless they are a PNG,
/// ICO, GIF, JPEG or WebP (never SVG).
pub fn picture_data_url(bytes: &[u8], max_bytes: usize) -> Option<String> {
    use base64::Engine as _;
    if bytes.is_empty() || bytes.len() > max_bytes {
        return None;
    }
    // The bytes decide, not the header: services mislabel icons.
    let mime = if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else if bytes.starts_with(&[0, 0, 1, 0]) {
        "image/x-icon"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.len() > 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// A search result's site logo as a data URL, or None when the site has none.
/// Asked once a run per site; a network failure is not remembered, so a later
/// search tries again.
pub async fn site_icon(raw_host: &str) -> Option<String> {
    let host = icon_host(raw_host)?;
    let cache = SITE_ICONS.get_or_init(Default::default);
    if let Some(known) = cache.lock().ok()?.get(&host) {
        return known.clone();
    }
    let client = reqwest::Client::builder().timeout(ICON_TIMEOUT).user_agent(DDG_AGENT).build().ok()?;
    let mut response = client.get(format!("{ICON_SERVICE}{host}.ico")).send().await.ok()?;
    // The service answers 404 (with a stand-in picture) for a site it has no logo for.
    let found = if response.status().is_success() {
        // Read only as far as a logo can be: past that it is not one.
        let mut bytes = Vec::new();
        let mut too_big = false;
        while let Some(chunk) = response.chunk().await.ok()? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > ICON_MAX_BYTES {
                too_big = true;
                break;
            }
        }
        if too_big { None } else { icon_data_url(&bytes) }
    } else {
        None
    };
    if let Ok(mut known) = cache.lock() {
        known.insert(host, found.clone());
    }
    found
}


