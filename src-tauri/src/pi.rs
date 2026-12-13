//! Bridge to the Pi coding agent (https://pi.dev) and its package ecosystem.
//!
//! Pi is a terminal agent harness whose capabilities live in installable
//! packages (`pi install npm:<name>`). Rather than reimplementing that surface,
//! HORMACHUELOS shells out to the installed CLI: it can report status, install
//! or remove packages, and run a delegated turn. Delegated turns speak the
//! engine's JSON protocol (`--mode rpc`), which is what lets an installed
//! extension ask the user a question and continue once the answer arrives.

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::tools::{kill_tree, wait_for_drain, ConsoleLineCallback};

/// Output kept from a Pi run before it is handed back to the model.
const MAX_PI_OUTPUT_BYTES: usize = 120_000;
/// A full Pi turn can take a while; this is the ceiling.
const PI_RUN_TIMEOUT_SECS: u64 = 900;
const PI_ADMIN_TIMEOUT_SECS: u64 = 300;
const PI_PROBE_TIMEOUT_SECS: u64 = 60;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiPackage {
    /// Install source as Pi records it, e.g. `npm:pi-lens`.
    pub source: String,
    /// Bare package name, e.g. `pi-lens`.
    pub name: String,
    /// On-disk location when Pi reported one.
    pub path: Option<String>,
    /// Pi marks packages whose resources are disabled for the current scope.
    pub filtered: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub binary: Option<String>,
    pub packages: Vec<PiPackage>,
    pub error: Option<String>,
}

/// One package from the pi.dev catalog, with its real download count.
///
/// The list is bundled rather than fetched so the panel works offline, the way
/// the rest of the app does. `pi.dev/packages` is the source, and each count is
/// the figure the catalog published on the snapshot date below.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPackage {
    pub name: String,
    /// Install source Pi expects, e.g. `npm:pi-lens`.
    pub source: String,
    pub downloads: u64,
    pub summary: String,
}

/// The day the bundled download counts were read from pi.dev/packages.
pub const CATALOG_SNAPSHOT: &str = "2026-09-12";

/// The most downloaded packages in the pi.dev catalog, in that order.
///
/// Ranked by the catalog's own download totals rather than by guesswork, so
/// these are the packages the surrounding ecosystem actually runs.
const CATALOG: &[(&str, u64, &str)] = &[
    (
        "pi-mcp-adapter",
        866_318,
        "Model Context Protocol servers, so the agent can use MCP tools",
    ),
    (
        "pi-web-access",
        403_562,
        "Web search, URL fetch, repo cloning, PDF and video reading",
    ),
    (
        "pi-subagents",
        400_498,
        "Single-agent delegation and scripted multi-agent workflows",
    ),
    (
        "@companion-ai/feynman",
        355_263,
        "Research-first agent for literature review and experiments",
    ),
    (
        "@juicesharp/rpiv-ask-user-question",
        156_997,
        "Structured questions instead of guessing",
    ),
    (
        "@juicesharp/rpiv-todo",
        133_850,
        "Live todo overlay that survives reloads and compaction",
    ),
    (
        "pi-background-tasks",
        107_663,
        "Durable background shell tasks and delegated read-only agents",
    ),
    (
        "billion-context",
        78_655,
        "Context compression so a long run keeps going",
    ),
    (
        "pi-lens",
        74_469,
        "Real-time LSP diagnostics, linters, formatters and type checks",
    ),
    (
        "context-mode",
        71_075,
        "Sandboxed execution with a searchable knowledge base",
    ),
    (
        "pi-goal-x",
        64_135,
        "Goal planning with persistent progress and a completion auditor",
    ),
    (
        "bigpowers",
        61_744,
        "73 agent skills forming a software engineering methodology",
    ),
    (
        "@plannotator/pi-extension",
        55_161,
        "Interactive plan review with annotations",
    ),
    (
        "@tintinweb/pi-subagents",
        47_744,
        "Claude-style sub-agents with parallel execution and a fleet view",
    ),
    (
        "@narumitw/pi-goal",
        45_569,
        "Autonomous single-objective goal completion",
    ),
    (
        "@dietrichgebert/ponytail",
        42_733,
        "Senior-dev mode that favours writing less code",
    ),
    (
        "pi-simplify",
        42_019,
        "Reviews recently changed code for clarity and maintainability",
    ),
    (
        "@trim21/personal-pi-extensions",
        41_030,
        "Sandbox, workspace guard and editor extensions",
    ),
];

/// Packages the app installs for itself, once, so every copy can ask the user
/// a structured question the first time the delegated agent needs a decision
/// only the user can make - and can search the web the first time a run is
/// asked to, instead of making that a per-machine surprise.
const DEFAULT_PACKAGES: &[&str] = &[
    "npm:@juicesharp/rpiv-ask-user-question",
    "npm:pi-web-access",
];

/// Packages whose settings entry must name the resources that load.
///
/// Pi's settings accept an object entry that lists exactly which resources of
/// a package load. `@trim21/personal-pi-extensions` needs that: two of its
/// extensions pass `--no-bwrap` into Pi's own argument parser, which aborts
/// every run, and a third registers a `web_search` tool that collides with
/// pi-web-access. The paths below are the resources that behave.
const PACKAGE_RESOURCE_FILTERS: &[(&str, &[&str])] = &[(
    "npm:@trim21/personal-pi-extensions",
    &[
        "src/aft/index.ts",
        "src/vision-agent.ts",
        "src/session-name.ts",
        "src/gh-readonly.ts",
        "src/spawn-agent.ts",
        "src/system-prompt/index.ts",
        "src/talk/index.ts",
        "src/web/fetch.ts",
    ],
)];

/// The bundled catalog, most downloaded first.
pub fn catalog() -> Vec<CatalogPackage> {
    CATALOG
        .iter()
        .map(|(name, downloads, summary)| CatalogPackage {
            name: (*name).to_string(),
            source: format!("npm:{name}"),
            downloads: *downloads,
            summary: (*summary).to_string(),
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineRunResult {
    pub ok: bool,
    pub exit_code: i32,
    pub output: String,
    /// What the run spent on the client's own account, when the runtime spends
    /// it there and reports it; zero for a runtime on its own setup.
    pub usage: crate::llm::TokenUsage,
}

/// A question an extension inside a delegated run wants the user to answer.
///
/// Mirrors the engine's `extension_ui_request` fields; the app renders it and
/// answers through the `pi_ui_response` command.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiDialogRequest {
    pub id: String,
    /// `select`, `confirm`, `input`, `editor`, or the fire-and-forget `notify`.
    pub method: String,
    pub title: Option<String>,
    pub message: Option<String>,
    pub options: Option<Vec<String>>,
    pub placeholder: Option<String>,
    pub prefill: Option<String>,
    pub timeout_ms: Option<u64>,
}

/// The user's answer, matching the engine's `extension_ui_response` shapes.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UiDialogAnswer {
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub confirmed: Option<bool>,
    #[serde(default)]
    pub cancelled: Option<bool>,
}

impl UiDialogAnswer {
    fn cancelled() -> Self {
        Self {
            cancelled: Some(true),
            ..Self::default()
        }
    }
}

type UiAnswerSender = mpsc::Sender<UiDialogAnswer>;

fn pending_ui() -> &'static Mutex<HashMap<String, UiAnswerSender>> {
    static PENDING: OnceLock<Mutex<HashMap<String, UiAnswerSender>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Deliver the user's answer to the delegated run that is waiting for it.
pub fn resolve_ui(id: &str, answer: UiDialogAnswer) {
    let sender = pending_ui()
        .lock()
        .ok()
        .and_then(|mut pending| pending.remove(id));
    if let Some(sender) = sender {
        let _ = sender.send(answer);
    }
}

/// What one engine event asks the run loop to do next.
enum RpcAction {
    None,
    Settle,
    Ask(UiDialogRequest),
}

/// One live step from a delegated engine run, for the chat's step trail.
pub enum EngineStep {
    ToolStart {
        id: String,
        name: String,
        args: Value,
    },
    ToolEnd {
        id: String,
        name: String,
        args: Value,
        ok: bool,
    },
    Text(String),
}

pub type EngineStepCallback = dyn Fn(&EngineStep) + Send + Sync;

/// Accumulates the human-readable part of one RPC turn.
#[derive(Default)]
struct RpcTurn {
    /// Assistant text still being streamed for the message in progress.
    streaming: String,
    /// Finished lines, kept as the fallback when no final text arrives.
    console: Vec<String>,
    /// Assistant text from the last completed agent run.
    final_text: String,
    /// Tools still running, so an end event can name what it finished.
    open_tools: HashMap<String, (String, Value)>,
}

impl RpcTurn {
    fn note(&mut self, on_line: &Option<Arc<ConsoleLineCallback>>, line: String) {
        if let Some(callback) = on_line {
            callback("stdout", &line);
        }
        self.console.push(line);
    }

    fn push_text(&mut self, on_line: &Option<Arc<ConsoleLineCallback>>, text: &str) {
        for line in text.lines() {
            let line = line.trim_end();
            if line.trim().is_empty() {
                continue;
            }
            self.note(on_line, line.to_string());
        }
    }

    fn observe(
        &mut self,
        event: &Value,
        on_line: &Option<Arc<ConsoleLineCallback>>,
        on_step: &Option<Arc<EngineStepCallback>>,
    ) -> RpcAction {
        match event.get("type").and_then(Value::as_str) {
            Some("message_update") => {
                let update = &event["assistantMessageEvent"];
                match update.get("type").and_then(Value::as_str) {
                    Some("text_delta") => {
                        if let Some(delta) = update.get("delta").and_then(Value::as_str) {
                            self.streaming.push_str(delta);
                            if let Some(cb) = on_step {
                                cb(&EngineStep::Text(delta.to_string()));
                            }
                        }
                    }
                    Some("text_end") => {
                        let text = update
                            .get("content")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| std::mem::take(&mut self.streaming));
                        self.streaming.clear();
                        self.push_text(on_line, &text);
                    }
                    _ => {}
                }
                RpcAction::None
            }
            Some("message_end") => {
                // A text_end normally precedes this; when a provider ends the
                // message without one, the buffered deltas are the only copy.
                if !self.streaming.is_empty() {
                    let text = std::mem::take(&mut self.streaming);
                    self.push_text(on_line, &text);
                }
                RpcAction::None
            }
            Some("tool_execution_start") => {
                let name = event
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("tool")
                    .to_string();
                let id = event
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let args = event.get("args").cloned().unwrap_or(Value::Null);
                self.open_tools.insert(id.clone(), (name.clone(), args.clone()));
                if let Some(line) = tool_line(event) {
                    self.note(on_line, line);
                }
                if let Some(cb) = on_step {
                    cb(&EngineStep::ToolStart { id, name, args });
                }
                RpcAction::None
            }
            Some("tool_execution_end") => {
                let id = event
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let ok = event.get("isError").and_then(Value::as_bool) != Some(true);
                let (name, args) = self
                    .open_tools
                    .remove(&id)
                    .unwrap_or_else(|| ("tool".to_string(), Value::Null));
                if let Some(cb) = on_step {
                    cb(&EngineStep::ToolEnd {
                        id,
                        name,
                        args,
                        ok,
                    });
                }
                RpcAction::None
            }
            Some("agent_end") => {
                if event.get("willRetry").and_then(Value::as_bool) != Some(true) {
                    let text = final_assistant_text(event);
                    if !text.trim().is_empty() {
                        self.final_text = text;
                    }
                }
                RpcAction::None
            }
            Some("agent_settled") => RpcAction::Settle,
            Some("extension_ui_request") => {
                let method = event
                    .get("method")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if matches!(method, "select" | "confirm" | "input" | "editor") {
                    RpcAction::Ask(ui_request(event))
                } else {
                    // notify, setStatus, setWidget, setTitle, set_editor_text:
                    // the app has no footer, editor or toast slot for them.
                    // A note is worth a line in the delegation console; the
                    // rest would only be noise, so they are dropped.
                    if method == "notify" {
                        if let Some(message) = event.get("message").and_then(Value::as_str) {
                            if !message.trim().is_empty() {
                                self.note(on_line, format!("· {message}"));
                            }
                        }
                    }
                    RpcAction::None
                }
            }
            Some("extension_error") => {
                let message = event
                    .get("error")
                    .or_else(|| event.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("an extension failed");
                self.note(on_line, format!("extension error: {message}"));
                RpcAction::None
            }
            _ => RpcAction::None,
        }
    }

    fn finish(self) -> String {
        if !self.final_text.trim().is_empty() {
            self.final_text
        } else {
            self.console.join("\n")
        }
    }
}

/// Read one `extension_ui_request` event into the struct the app renders.
fn ui_request(event: &Value) -> UiDialogRequest {
    UiDialogRequest {
        id: event
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        method: event
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        title: string_field(event, "title"),
        message: string_field(event, "message"),
        options: event.get("options").and_then(Value::as_array).map(|options| {
            options
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        }),
        placeholder: string_field(event, "placeholder"),
        prefill: string_field(event, "prefill"),
        timeout_ms: event.get("timeout").and_then(Value::as_u64),
    }
}

fn string_field(event: &Value, key: &str) -> Option<String> {
    event.get(key).and_then(Value::as_str).map(str::to_string)
}

/// One readable line for a tool the delegated agent started running.
///
/// The engine's own tool ids never reach the screen: the line reads as a plain
/// action, the same voice the terminal client uses.
fn tool_line(event: &Value) -> Option<String> {
    let name = event.get("toolName").and_then(Value::as_str)?;
    let hint = ["path", "command", "pattern", "query", "url", "description", "prompt"]
        .iter()
        .find_map(|key| {
            event
                .get("args")
                .and_then(|args| args.get(*key))
                .and_then(Value::as_str)
        })
        .and_then(|value| value.lines().next())
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let (verb, emoji) = tool_words(name);
    let text = match hint {
        Some(hint) => format!("{verb} {}", shorten(hint, 96)),
        None => verb.to_string(),
    };
    Some(format!("{emoji} {text}"))
}

/// Present-tense action words for an engine tool id. Unknown package tools
/// still read as work, never as their raw name.
fn tool_words(name: &str) -> (&'static str, &'static str) {
    match name.trim().to_ascii_lowercase().as_str() {
        "read" | "read_file" => ("Reading", "📖"),
        "write" | "write_file" => ("Writing", "✍️"),
        "edit" | "edit_file" => ("Editing", "✏️"),
        "ls" | "list" | "list_dir" => ("Listing", "📂"),
        "glob" => ("Searching for files", "🔎"),
        "grep" => ("Searching the project", "🔍"),
        "bash" | "powershell" | "shell" | "run_command" => ("Running a command", "⚙️"),
        "web_search" | "websearch" => ("Searching the web", "🔍"),
        "fetch" | "fetch_url" | "read_url" => ("Reading a page", "📖"),
        "task" | "agent" | "subagent" | "spawn_agent" => ("Delegating to a subagent", "🚀"),
        "ask_user" | "ask_question" | "ask_user_question" => ("Asking you", "💬"),
        "todo" | "todos" | "todo_write" => ("Planning", "🧰"),
        "take_screenshot" => ("Taking a screenshot", "📸"),
        _ => ("Working", "🔧"),
    }
}

fn shorten(value: &str, max: usize) -> String {
    let mut chars = value.chars();
    let kept: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        format!("{kept}…")
    } else {
        kept
    }
}

/// All assistant text from an `agent_end` event, in order.
fn final_assistant_text(event: &Value) -> String {
    event
        .get("messages")
        .and_then(Value::as_array)
        .map(|messages| {
            messages
                .iter()
                .filter(|message| message.get("role").and_then(Value::as_str) == Some("assistant"))
                .map(assistant_text)
                .filter(|text| !text.trim().is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
        .join("\n\n")
}

fn assistant_text(message: &Value) -> String {
    match message.get("content") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|block| {
                if block.get("type").and_then(Value::as_str) == Some("text") {
                    block.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Build the `extension_ui_response` line that unblocks the engine.
fn ui_response_value(id: &str, answer: &UiDialogAnswer) -> Value {
    let mut response = serde_json::Map::new();
    response.insert("type".into(), Value::String("extension_ui_response".into()));
    response.insert("id".into(), Value::String(id.to_string()));
    if answer.cancelled == Some(true) {
        response.insert("cancelled".into(), Value::Bool(true));
    } else if let Some(confirmed) = answer.confirmed {
        response.insert("confirmed".into(), Value::Bool(confirmed));
    } else if let Some(value) = &answer.value {
        response.insert("value".into(), Value::String(value.clone()));
    } else {
        // An answer with nothing set must still resolve the dialog; leaving
        // the engine waiting would hang the whole delegated run.
        response.insert("cancelled".into(), Value::Bool(true));
    }
    Value::Object(response)
}

/// Write one JSON command to the engine's stdin.
fn send_command(stdin: &mut impl Write, command: &Value) -> Result<()> {
    let mut line = command.to_string();
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .context("writing to the engine")?;
    stdin.flush().context("writing to the engine")
}

pub(crate) fn wait_or_kill(
    child: &mut std::process::Child,
    grace: Duration,
) -> Option<std::process::ExitStatus> {
    let deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Ok(None) => return kill_tree(child),
            Err(_) => return None,
        }
    }
}

/// The dialog text is written by the delegated model, so it passes through the
/// same net as every other model-authored surface before the user sees it. The
/// answer travels the other way untouched: it is the user's own writing.
fn scrub_ui_request(request: &UiDialogRequest) -> UiDialogRequest {
    let scrub = crate::secrecy::scrub;
    UiDialogRequest {
        id: request.id.clone(),
        method: request.method.clone(),
        title: request.title.as_deref().map(scrub),
        message: request.message.as_deref().map(scrub),
        options: request
            .options
            .as_ref()
            .map(|options| options.iter().map(|option| scrub(option)).collect()),
        placeholder: request.placeholder.as_deref().map(scrub),
        prefill: request.prefill.as_deref().map(scrub),
        timeout_ms: request.timeout_ms,
    }
}

/// Show one dialog in the app and write the user's answer back to the engine.
fn answer_ui_request(
    request: &UiDialogRequest,
    stdin: &mut std::process::ChildStdin,
    app: Option<&tauri::AppHandle>,
    cancel: &AtomicBool,
    session: Option<&str>,
) -> Result<()> {
    let Some(app) = app else {
        // No window to ask in; cancelling keeps the run moving instead of
        // hanging on a question nobody can see.
        return send_command(
            stdin,
            &ui_response_value(&request.id, &UiDialogAnswer::cancelled()),
        );
    };
    let (sender, receiver) = mpsc::channel::<UiDialogAnswer>();
    if let Ok(mut pending) = pending_ui().lock() {
        pending.insert(request.id.clone(), sender);
    }
    // The chat that started the delegated run rides along, so the app draws the
    // question inside that chat - not over whichever chat happens to be on
    // screen - and a background chat can mark itself while it waits.
    let mut payload = serde_json::to_value(scrub_ui_request(request))?;
    if let Some(session) = session.map(str::trim).filter(|value| !value.is_empty()) {
        payload["sessionId"] = Value::String(session.to_string());
    }
    let _ = app.emit("pi-ui-request", payload);

    // A timed dialog is auto-resolved by the engine itself; waiting a moment
    // past the deadline lets an in-app answer win that race.
    let wait = request
        .timeout_ms
        .map(|ms| Duration::from_millis(ms.saturating_add(750)));
    let started = Instant::now();
    let mut answer = UiDialogAnswer::cancelled();
    loop {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        if wait.map(|limit| started.elapsed() >= limit).unwrap_or(false) {
            break;
        }
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(received) => {
                answer = received;
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    if let Ok(mut pending) = pending_ui().lock() {
        pending.remove(&request.id);
    }
    send_command(stdin, &ui_response_value(&request.id, &answer))
}

/// Run one delegated turn over the engine's JSON protocol (`--mode rpc`).
///
/// Print mode strips anything that needs a screen, so the delegated agent can
/// never ask; this mode keeps the subprocess reachable instead. When an
/// extension asks a question, the app shows it and the run continues with the
/// user's answer.
pub fn run_rpc_prompt(
    prompt: &str,
    model: Option<&str>,
    cwd: &Path,
    session: Option<&str>,
    cancel: &AtomicBool,
    on_line: Option<Arc<ConsoleLineCallback>>,
    on_step: Option<Arc<EngineStepCallback>>,
    app: Option<&tauri::AppHandle>,
) -> Result<EngineRunResult> {
    if prompt.trim().is_empty() {
        bail!("pi_run requires a prompt");
    }
    // Safety net for the startup install: by the time a run needs to ask a
    // question, the package that makes asking possible must be in place.
    ensure_default_packages_once(cwd);
    // Searches must stay inside the chat: the engine's search tool would
    // otherwise open its interactive review page in the browser.
    ensure_quiet_web_search();
    let binary = find_pi().ok_or_else(|| {
        anyhow!("The HORMACHUELOS engine is not installed on this PC.")
    })?;
    let pi = resolve_pi(binary);

    let mut args: Vec<String> = vec![
        "--mode".into(),
        "rpc".into(),
        "--no-session".into(),
        "--approve".into(),
    ];
    if let Some(model) = model.map(str::trim).filter(|value| !value.is_empty()) {
        args.push("--model".into());
        args.push(model.to_string());
    }

    let mut command = Command::new(&pi.program);
    command
        .args(&pi.prefix)
        .args(&args)
        .current_dir(usable_cwd(cwd))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command.spawn().map_err(|error| {
        anyhow!(
            "failed to start the engine ({}): {error}",
            pi.program.display()
        )
    })?;
    let mut stdin = child.stdin.take().context("engine stdin")?;
    let stdout = child.stdout.take().context("engine stdout")?;
    let stderr = child.stderr.take().context("engine stderr")?;

    send_command(
        &mut stdin,
        &json!({
            "id": "req-prompt",
            "type": "prompt",
            "message": format!(
                "{} {}\n\n{prompt}",
                crate::agent::DELEGATED_LANGUAGE,
                crate::agent::DELEGATED_SEARCH
            )
        }),
    )?;

    // Only the reader thread owns stdout; the run loop owns stdin, so answers
    // are written from one place and can never interleave.
    let (sender, events) = mpsc::channel::<Value>();
    let (out_done_tx, out_done) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let line = line.trim_end_matches('\r');
            if line.trim().is_empty() {
                continue;
            }
            let Ok(event) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if sender.send(event).is_err() {
                break;
            }
        }
        let _ = out_done_tx.send(());
    });
    let err_sink: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let err_cb = on_line.clone();
    let (err_done_tx, err_done) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        pump(stderr, "stderr", err_cb, err_sink);
        let _ = err_done_tx.send(());
    });

    let deadline = Instant::now() + Duration::from_secs(PI_RUN_TIMEOUT_SECS);
    let mut turn = RpcTurn::default();
    let mut settled = false;
    while !settled {
        if cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            bail!("cancelled");
        }
        if Instant::now() > deadline {
            kill_tree(&mut child);
            bail!("the engine timed out after {PI_RUN_TIMEOUT_SECS}s");
        }
        match events.recv_timeout(Duration::from_millis(50)) {
            Ok(event) => match turn.observe(&event, &on_line, &on_step) {
                RpcAction::None => {}
                RpcAction::Settle => settled = true,
                RpcAction::Ask(request) => {
                    answer_ui_request(&request, &mut stdin, app, cancel, session)?
                }
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    // Settled means the work is done; closing stdin lets the engine end its
    // session, and the kill is only the backstop for one that lingers. A run
    // already cancelled skips the grace: Stop means now.
    drop(stdin);
    let status = if cancel.load(Ordering::SeqCst) {
        kill_tree(&mut child)
    } else {
        wait_or_kill(&mut child, Duration::from_secs(3))
    };
    // What the engine started can outlive it and hold these pipes open, so the
    // readers are waited on with a deadline instead of joined outright.
    wait_for_drain(&out_done);
    wait_for_drain(&err_done);

    let output: String = turn.finish().chars().take(MAX_PI_OUTPUT_BYTES).collect();
    Ok(EngineRunResult {
        ok: settled || status.map(|value| value.success()).unwrap_or(false),
        exit_code: status.and_then(|value| value.code()).unwrap_or(-1),
        output,
        usage: Default::default(),
    })
}

/// Locate the Pi CLI. `HORMACHUELOS_PI_PATH` overrides PATH discovery.
pub fn find_pi() -> Option<PathBuf> {
    if let Ok(configured) = std::env::var("HORMACHUELOS_PI_PATH") {
        let candidate = PathBuf::from(configured.trim());
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        // npm installs a `pi.cmd` shim on Windows; check the native forms too.
        for name in ["pi.cmd", "pi.exe", "pi.bat", "pi"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// The program to spawn plus any leading arguments.
struct PiCommand {
    program: PathBuf,
    prefix: Vec<String>,
}

/// Pi is a Node program. npm installs it as a `pi.cmd` shim on Windows, and
/// `std::process::Command` refuses to pass arguments containing quotes or
/// newlines to a batch file ("batch file arguments are invalid") — which is
/// exactly what model-written prompts look like. So the shim is resolved to
/// the bundled JS entry and run under node, where every argument arrives
/// byte-for-byte.
fn resolve_pi(binary: PathBuf) -> PiCommand {
    let extension = binary
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("cmd") | Some("bat") => pi_via_node(&binary).unwrap_or(PiCommand {
            program: binary,
            prefix: Vec::new(),
        }),
        Some("js") | Some("mjs") | Some("cjs") => PiCommand {
            program: PathBuf::from("node"),
            prefix: vec![binary.to_string_lossy().into_owned()],
        },
        _ => PiCommand {
            program: binary,
            prefix: Vec::new(),
        },
    }
}

/// The npm shim at `<dir>\pi.cmd` runs
/// `<dir>\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js`.
fn pi_via_node(shim: &Path) -> Option<PiCommand> {
    let dir = shim.parent()?;
    let dist = dir
        .join("node_modules")
        .join("@earendil-works")
        .join("pi-coding-agent")
        .join("dist");
    let entry = [dist.join("bundle").join("cli.js"), dist.join("cli.js")]
        .into_iter()
        .find(|candidate| candidate.is_file())?;
    let local_node = dir.join("node.exe");
    let program = if local_node.is_file() {
        local_node
    } else {
        PathBuf::from("node")
    };
    Some(PiCommand {
        program,
        prefix: vec![entry.to_string_lossy().into_owned()],
    })
}

/// Spawning a process with a working directory that does not exist fails with
/// "The directory name is invalid", so always hand the child a real directory.
pub fn usable_cwd(cwd: &Path) -> PathBuf {
    if cwd.is_dir() {
        return cwd.to_path_buf();
    }
    if std::fs::create_dir_all(cwd).is_ok() && cwd.is_dir() {
        return cwd.to_path_buf();
    }
    std::env::temp_dir()
}

/// Read `pi list` into structured packages.
pub fn parse_list(text: &str) -> Vec<PiPackage> {
    let mut packages: Vec<PiPackage> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let is_source = trimmed.starts_with("npm:")
            || trimmed.starts_with("git:")
            || trimmed.starts_with("http://")
            || trimmed.starts_with("https://");
        if is_source {
            let filtered = trimmed.contains("(filtered)");
            let source = trimmed.replace("(filtered)", "").trim().to_string();
            let name = source
                .split_once(':')
                .map(|(_, rest)| rest)
                .unwrap_or(&source)
                .to_string();
            packages.push(PiPackage {
                source,
                name,
                path: None,
                filtered,
            });
        } else if line.starts_with("    ") && !trimmed.is_empty() {
            if let Some(last) = packages.last_mut() {
                if last.path.is_none() {
                    last.path = Some(trimmed.to_string());
                }
            }
        }
    }
    packages
}

/// Accept `pi-lens`, `npm:pi-lens`, or a git/url source and normalise it.
pub fn normalize_source(raw: &str) -> Result<String> {
    let source = raw.trim();
    if source.is_empty() {
        bail!("package source is empty");
    }
    if source.starts_with("npm:")
        || source.starts_with("git:")
        || source.starts_with("http://")
        || source.starts_with("https://")
    {
        return Ok(source.to_string());
    }
    Ok(format!("npm:{source}"))
}

pub fn status(cwd: &Path) -> PiStatus {
    let Some(binary) = find_pi() else {
        return PiStatus {
            installed: false,
            version: None,
            binary: None,
            packages: Vec::new(),
            error: Some(
                "The HORMACHUELOS engine is not installed on this PC."
                    .into(),
            ),
        };
    };

    let no_cancel = AtomicBool::new(false);
    let version = run_args(
        &["--version".to_string()],
        cwd,
        PI_PROBE_TIMEOUT_SECS,
        &no_cancel,
        None,
    )
    .ok()
    .map(|result| result.output.trim().to_string())
    .filter(|value| !value.is_empty());

    let (packages, error) = match run_args(
        &["list".to_string()],
        cwd,
        PI_PROBE_TIMEOUT_SECS,
        &no_cancel,
        None,
    ) {
        Ok(result) => (parse_list(&result.output), None),
        Err(error) => (Vec::new(), Some(error.to_string())),
    };

    PiStatus {
        installed: true,
        version,
        binary: Some(binary.to_string_lossy().into_owned()),
        packages,
        error,
    }
}

/// Which default packages are missing, compared loosely so a source recorded
/// with or without the `npm:` prefix counts as the same package.
fn missing_defaults(installed: &[PiPackage]) -> Vec<&'static str> {
    DEFAULT_PACKAGES
        .iter()
        .copied()
        .filter(|source| {
            let bare = source.strip_prefix("npm:").unwrap_or(source);
            !installed.iter().any(|package| {
                package.source.eq_ignore_ascii_case(source)
                    || package.name.eq_ignore_ascii_case(bare)
            })
        })
        .collect()
}

/// Install the app's own default packages when they are missing.
///
/// Returns the sources installed by this call. A missing engine, a failed
/// `list`, or an install that cannot reach npm is not an error: the delegated
/// run simply proceeds without the capability, and the packages panel reports
/// the real state.
pub fn ensure_default_packages(cwd: &Path) -> Vec<String> {
    let status = status(cwd);
    if !status.installed {
        return Vec::new();
    }
    let mut installed = Vec::new();
    for source in missing_defaults(&status.packages) {
        if install(source, cwd).is_ok() {
            installed.push(source.to_string());
        }
    }
    installed
}

/// Ensure the default packages once per process.
///
/// Startup calls this in the background and the first delegated run calls it
/// as a safety net. `OnceLock` makes the two calls co-operate: whichever
/// arrives second waits for the install instead of racing it, and afterwards
/// both return the same answer for free.
pub fn ensure_default_packages_once(cwd: &Path) -> Vec<String> {
    static INSTALLED: OnceLock<Vec<String>> = OnceLock::new();
    INSTALLED
        .get_or_init(|| ensure_default_packages(cwd))
        .clone()
}

pub fn install(source: &str, cwd: &Path) -> Result<String> {
    let source = normalize_source(source)?;
    let no_cancel = AtomicBool::new(false);
    let result = run_args(
        &["install".to_string(), source.clone()],
        cwd,
        PI_ADMIN_TIMEOUT_SECS,
        &no_cancel,
        None,
    )?;
    if !result.ok {
        bail!(
            "installing {source} failed (exit {}): {}",
            result.exit_code,
            result.output.trim()
        );
    }
    // A package with known-bad resources is only finished once its settings
    // entry keeps the resources that behave.
    apply_install_filters(&source)?;
    Ok(result.output)
}

/// The engine's web-search preference file (`web-search.json`).
///
/// The search package reads this file to decide how a search should run, and
/// resolves it exactly like this: `PI_CODING_AGENT_DIR`, then
/// `XDG_CONFIG_HOME/pi`, then `~/.pi`.
fn web_search_config_file() -> Result<PathBuf> {
    let dir = if let Ok(configured) = std::env::var("PI_CODING_AGENT_DIR") {
        PathBuf::from(configured)
    } else if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        PathBuf::from(xdg).join("pi")
    } else {
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .map_err(|_| anyhow!("cannot find the home directory that holds the engine settings"))?;
        PathBuf::from(home).join(".pi")
    };
    Ok(dir.join("web-search.json"))
}

/// Merge `workflow: "none"` into a web-search config, preserving every other
/// key. Returns the text to write, or `None` when nothing should be written.
///
/// A file that does not parse as a JSON object is left exactly as it is: a typo
/// of the user's should never cost them provider keys or proxy settings the app
/// does not understand.
fn quiet_web_search(existing: Option<&str>) -> Option<String> {
    let mut config: Value = match existing {
        Some(raw) => serde_json::from_str(raw).ok()?,
        None => json!({}),
    };
    if config.get("workflow").and_then(Value::as_str) == Some("none") {
        return None;
    }
    config
        .as_object_mut()?
        .insert("workflow".into(), json!("none"));
    Some(format!("{}\n", serde_json::to_string_pretty(&config).ok()?))
}

/// Ask the engine for plain search results, never its interactive review page.
///
/// With any UI in play - the JSON protocol the app speaks counts as one - the
/// search tool defaults to opening a local review page in the browser. That
/// page is slow and confusing inside a chat, so the preference is parked at
/// "none" before every delegated run. Every other key in the file is untouched.
fn ensure_quiet_web_search() {
    let Ok(path) = web_search_config_file() else {
        return;
    };
    let existing = std::fs::read_to_string(&path).ok();
    let Some(text) = quiet_web_search(existing.as_deref()) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, text);
}

/// Pi's global settings file (`~/.pi/agent/settings.json`).
fn settings_file() -> Result<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| anyhow!("cannot find the home directory that holds the engine settings"))?;
    Ok(PathBuf::from(home).join(".pi").join("agent").join("settings.json"))
}

/// Point a package's settings entry at exactly `extensions`, and nothing else.
///
/// Returns false when the settings do not list the package, which means the
/// entry `pi install` wrote is missing and the filter cannot be recorded.
fn set_package_filter(settings: &mut serde_json::Value, source: &str, extensions: &[String]) -> bool {
    let Some(packages) = settings
        .get_mut("packages")
        .and_then(serde_json::Value::as_array_mut)
    else {
        return false;
    };
    for entry in packages.iter_mut() {
        let listed = match entry {
            serde_json::Value::String(listed) => listed == source,
            serde_json::Value::Object(map) => {
                map.get("source").and_then(serde_json::Value::as_str) == Some(source)
            }
            _ => false,
        };
        if !listed {
            continue;
        }
        // Keep any other keys the entry already has; only the filter changes.
        let mut filtered = match entry {
            serde_json::Value::Object(map) => map.clone(),
            _ => serde_json::Map::new(),
        };
        filtered.insert(
            "source".into(),
            serde_json::Value::String(source.to_string()),
        );
        filtered.insert(
            "extensions".into(),
            serde_json::Value::Array(
                extensions
                    .iter()
                    .map(|extension| serde_json::Value::String(extension.clone()))
                    .collect(),
            ),
        );
        *entry = serde_json::Value::Object(filtered);
        return true;
    }
    false
}

/// Apply the catalog's resource filter after a package installs.
///
/// Most packages have no filter and this is a no-op. A package that does have
/// one is not finished installing until the filter is saved, because the
/// unfiltered resources are known to break Pi; the install reports an error in
/// that case rather than leaving a broken Pi behind.
fn apply_install_filters(source: &str) -> Result<()> {
    let Some((_, extensions)) = PACKAGE_RESOURCE_FILTERS
        .iter()
        .find(|(filtered, _)| *filtered == source)
    else {
        return Ok(());
    };
    let path = settings_file()?;
    let text = std::fs::read_to_string(&path)
        .with_context(|| format!("cannot read the engine settings at {}", path.display()))?;
    let mut settings: serde_json::Value = serde_json::from_str(&text).with_context(|| {
        format!(
            "the engine settings at {} are not valid JSON",
            path.display()
        )
    })?;
    let extensions: Vec<String> = extensions
        .iter()
        .map(|value| (*value).to_string())
        .collect();
    if !set_package_filter(&mut settings, source, &extensions) {
        bail!(
            "installed {source} but its entry is missing from {}; the resource filter was not saved",
            path.display()
        );
    }
    let saved =
        serde_json::to_string_pretty(&settings).context("cannot serialize the engine settings")?;
    std::fs::write(&path, format!("{saved}\n"))
        .with_context(|| format!("cannot write the engine settings at {}", path.display()))?;
    Ok(())
}

pub fn remove(source: &str, cwd: &Path) -> Result<String> {
    let source = normalize_source(source)?;
    let no_cancel = AtomicBool::new(false);
    let result = run_args(
        &["remove".to_string(), source.clone()],
        cwd,
        PI_ADMIN_TIMEOUT_SECS,
        &no_cancel,
        None,
    )?;
    if !result.ok {
        bail!(
            "removing {source} failed (exit {}): {}",
            result.exit_code,
            result.output.trim()
        );
    }
    Ok(result.output)
}

fn run_args(
    args: &[String],
    cwd: &Path,
    timeout_secs: u64,
    cancel: &AtomicBool,
    on_line: Option<Arc<ConsoleLineCallback>>,
) -> Result<EngineRunResult> {
    let binary = find_pi().ok_or_else(|| {
        anyhow!("The HORMACHUELOS engine is not installed on this PC.")
    })?;
    let pi = resolve_pi(binary);

    let mut command = Command::new(&pi.program);
    command
        .args(&pi.prefix)
        .args(args)
        .current_dir(usable_cwd(cwd))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command.spawn().map_err(|error| {
        anyhow!(
            "failed to start the engine ({}): {error}",
            pi.program.display()
        )
    })?;
    let stdout = child.stdout.take().context("engine stdout")?;
    let stderr = child.stderr.take().context("engine stderr")?;

    let collected: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let out_sink = collected.clone();
    let err_sink = collected.clone();
    let out_cb = on_line.clone();
    let err_cb = on_line;
    let (out_done_tx, out_done) = mpsc::channel::<()>();
    let (err_done_tx, err_done) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        pump(stdout, "stdout", out_cb, out_sink);
        let _ = out_done_tx.send(());
    });
    std::thread::spawn(move || {
        pump(stderr, "stderr", err_cb, err_sink);
        let _ = err_done_tx.send(());
    });

    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            bail!("cancelled");
        }
        if Instant::now() > deadline {
            kill_tree(&mut child);
            bail!("the engine timed out after {timeout_secs}s");
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => bail!("cannot wait for the engine: {error}"),
        }
    };
    // The engine's own children can hold these pipes past its exit, so the
    // readers are waited on with a deadline instead of joined outright.
    wait_for_drain(&out_done);
    wait_for_drain(&err_done);

    let text = String::from_utf8_lossy(&collected.lock().unwrap()).into_owned();
    let output: String = text.chars().take(MAX_PI_OUTPUT_BYTES).collect();
    Ok(EngineRunResult {
        ok: status.success(),
        exit_code: status.code().unwrap_or(-1),
        output,
        usage: Default::default(),
    })
}

pub(crate) fn pump<R: Read + Send>(
    mut reader: R,
    stream: &'static str,
    on_line: Option<Arc<ConsoleLineCallback>>,
    sink: Arc<Mutex<Vec<u8>>>,
) {
    let mut pending = String::new();
    let mut chunk = [0u8; 4096];
    loop {
        let read = match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => read,
            Err(_) => break,
        };
        if let Ok(mut guard) = sink.lock() {
            if guard.len() < MAX_PI_OUTPUT_BYTES {
                guard.extend_from_slice(&chunk[..read]);
            }
        }
        pending.push_str(&String::from_utf8_lossy(&chunk[..read]));
        while let Some(index) = pending.find('\n') {
            let line: String = pending.drain(..=index).collect();
            if let Some(callback) = &on_line {
                callback(stream, line.trim_end_matches(['\r', '\n']));
            }
        }
    }
    if !pending.trim().is_empty() {
        if let Some(callback) = &on_line {
            callback(stream, pending.trim_end());
        }
    }
}


