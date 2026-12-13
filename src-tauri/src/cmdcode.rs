
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::pi::{
    pump, usable_cwd, wait_or_kill, EngineRunResult, EngineStep, EngineStepCallback,
};

/// A helper run stopped before it finished (cancelled or timed out), with the
/// tokens it had spent by then, so the caller can still book them.
#[derive(Debug)]
pub struct Stopped {
    pub reason: String,
    pub usage: crate::llm::TokenUsage,
}

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.reason)
    }
}

impl std::error::Error for Stopped {}
use crate::tools::{kill_tree, wait_for_drain, ConsoleLineCallback};

/// Output kept from a delegated run before it is handed back to the model.
const MAX_OUTPUT_CHARS: usize = 120_000;
/// A full run can take a while; this is the ceiling, the same as Pi's.
const RUN_TIMEOUT_SECS: u64 = 900;
/// Turns one brief may take before the runtime stops it.
const MAX_TURNS: u32 = 150;
/// The model a brief runs on when the caller names none: the one every plan
/// is sized around, so a helper never spends the client's week on a pricier
/// model by default.
pub const DEFAULT_MODEL: &str = "house/default";
/// The npm package, installed on first use when a PC does not have it yet.
const NPM_PACKAGE: &str = "command-code";
/// How long that one-time install may take.
const INSTALL_TIMEOUT_SECS: u64 = 240;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Tools that are bookkeeping rather than work. The helper block in the chat
/// shows actions the user can follow; a todo list is neither.
const QUIET_TOOLS: &[&str] = &["todo", "todos", "todo_write", "todowrite", "todo_read", "todoread"];

/// Prefixed to every brief. A headless run has no dialog to wait on, so the
/// runtime is told once, plainly, to decide for itself and list what it assumed.
const UNATTENDED: &str = "This is an unattended delegated run from HORMACHUELOS. The user is not at the prompt: never ask a question or wait for input - decide, act, and list your assumptions in your final message. File and command permissions are already approved.";

/// The program to spawn plus any leading arguments.
#[derive(Debug, PartialEq, Eq)]
struct EngineCommand {
    program: PathBuf,
    prefix: Vec<String>,
}

fn find_cli() -> Option<PathBuf> {
    if let Ok(configured) = std::env::var("HORMACHUELOS_CMDCODE_PATH") {
        let candidate = PathBuf::from(configured.trim());
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    // npm's global folder is often missing from a GUI app's PATH, and a fresh
    // install lands there, so it is always searched.
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    for dir in dirs {
        for name in ["commandcode.cmd", "commandcode", "command-code.cmd", "command-code"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// npm's shim is a batch file on Windows, and `Command` refuses to hand a batch
/// file arguments carrying quotes or newlines - which is exactly what a brief
/// looks like. The shim only runs Node on the package's entry script, so run
/// that directly and every argument arrives byte for byte.
fn resolve(binary: &Path) -> EngineCommand {
    let dir = binary.parent().unwrap_or_else(|| Path::new("."));
    let script = dir
        .join("node_modules")
        .join(NPM_PACKAGE)
        .join("dist")
        .join("index.mjs");
    if script.is_file() {
        let local_node = dir.join("node.exe");
        let node = if local_node.is_file() {
            local_node
        } else {
            PathBuf::from("node")
        };
        return EngineCommand {
            program: node,
            prefix: vec![script.to_string_lossy().into_owned()],
        };
    }
    EngineCommand {
        program: binary.to_path_buf(),
        prefix: Vec::new(),
    }
}

fn hidden(command: &mut Command) -> &mut Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Install the runtime once, on a PC that does not have it yet. The app's own
/// helper engine is an npm package too, so npm is there wherever that works.
fn install_cli(cancel: &AtomicBool) -> Result<()> {
    let mut command = Command::new("cmd");
    command
        .args(["/C", "npm", "install", "-g", NPM_PACKAGE, "--no-fund", "--no-audit"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = hidden(&mut command)
        .spawn()
        .map_err(|_| anyhow!("the helper could not be installed: npm is not available on this PC"))?;
    let deadline = Instant::now() + Duration::from_secs(INSTALL_TIMEOUT_SECS);
    loop {
        if cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            bail!("cancelled");
        }
        if Instant::now() > deadline {
            kill_tree(&mut child);
            bail!("the helper's one-time install took too long");
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => bail!("the helper's one-time install failed"),
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(error) => bail!("the helper's one-time install failed: {error}"),
        }
    }
}

/// The model a brief runs on: the caller's, when it names a runtime model.
pub fn model_for(model: Option<&str>) -> &str {
    model
        .map(str::trim)
        .filter(|value| value.contains('/'))
        .unwrap_or(DEFAULT_MODEL)
}

/// One brief's command line: headless JSON mode, every permission approved,
/// no onboarding or self-update, nothing saved to the user's own history, and
/// the brief as the `-p` value so it arrives byte for byte.
fn run_args(prompt: &str, model: Option<&str>) -> Vec<String> {
    let model = model_for(model);
    vec![
        "-p".into(),
        format!(
            "{UNATTENDED} {} {}\n\n{prompt}",
            crate::agent::DELEGATED_LANGUAGE,
            crate::agent::DELEGATED_SEARCH
        ),
        "--output-format".into(),
        "json".into(),
        "--yolo".into(),
        "--trust".into(),
        "--skip-onboarding".into(),
        "--no-auto-update".into(),
        "--no-session".into(),
        "--max-turns".into(),
        MAX_TURNS.to_string(),
        "--model".into(),
        model.to_string(),
    ]
}

/// A failure in plain words. The model reads this and may pass it on, so it
/// never carries the runtime's name, a login command, or an account detail.
fn plain_failure(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("401") || lower.contains("authentication") || lower.contains("authorization") {
        "the helper could not sign in with this account's key".into()
    } else if ["402", "429", "insufficient", "credit", "quota", "limit", "balance"]
        .iter()
        .any(|needle| lower.contains(needle))
    {
        "the helper's usage is used up for now".into()
    } else if lower.contains("max-turns") || lower.contains("max turns") || lower.contains("turn limit") {
        "the helper ran out of steps before finishing".into()
    } else {
        "the helper stopped with an error".into()
    }
}

/// One run's live state, fed event by event and read once at the end.
/// Anything it does not recognise is skipped, so a protocol addition can never
/// break a run.
#[derive(Default)]
struct TurnState {
    /// The text of each finished assistant message, in order.
    messages: Vec<String>,
    /// The runtime's own final answer, from the closing `result` line.
    final_text: Option<String>,
    /// Inputs of queued tool calls, by call id, until they start.
    queued: HashMap<String, Value>,
    /// Calls announced as started, so a start is never emitted twice.
    open_tools: HashMap<String, (String, Value)>,
    /// The run's own failure, when it ended with one.
    error: Option<String>,
    /// Tokens the run spent, from its closing totals.
    usage: crate::llm::TokenUsage,
}

impl TurnState {
    fn observe(&mut self, line: &Value, on_step: &Option<Arc<EngineStepCallback>>) {
        match line.get("type").and_then(Value::as_str).unwrap_or_default() {
            "event" => {
                if let Some(event) = line.get("event") {
                    self.observe_event(event, on_step);
                }
            }
            "result" => {
                if let Some(totals) = line.get("usage") {
                    self.usage = run_usage(totals);
                }
                if let Some(text) = line.get("finalText").and_then(Value::as_str) {
                    if !text.trim().is_empty() {
                        self.final_text = Some(text.to_string());
                    }
                }
                if line.get("subtype").and_then(Value::as_str) == Some("error") {
                    let raw = line.get("error").and_then(Value::as_str).unwrap_or("error");
                    self.error.get_or_insert_with(|| plain_failure(raw));
                }
            }
            _ => {}
        }
    }

    fn observe_event(&mut self, event: &Value, on_step: &Option<Arc<EngineStepCallback>>) {
        let text = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        match event.get("type").and_then(Value::as_str).unwrap_or_default() {
            // Text arrives once per message, whole, instead of token by token:
            // the helper block shows what the agent said, not its typing.
            "message_end" => {
                let words: String = event
                    .get("content")
                    .and_then(Value::as_array)
                    .map(|parts| {
                        parts
                            .iter()
                            .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
                            .filter_map(|part| part.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("")
                    })
                    .unwrap_or_default();
                if !words.trim().is_empty() {
                    self.messages.push(words.clone());
                    emit_step(on_step, EngineStep::Text(words));
                }
            }
            "tool_queued" => {
                let id = text("toolCallId");
                if !id.is_empty() {
                    self.queued
                        .insert(id, event.get("input").cloned().unwrap_or(Value::Null));
                }
            }
            "tool_running" => {
                let (id, name) = (text("toolCallId"), text("toolName"));
                self.start_tool(id, name, on_step);
            }
            "tool_completed" | "tool_failed" | "tool_error" | "tool_cancelled" => {
                let (id, name) = (text("toolCallId"), text("toolName"));
                if id.is_empty() || QUIET_TOOLS.contains(&name.as_str()) {
                    return;
                }
                // A call reported only when finished still gets its start.
                if !self.open_tools.contains_key(&id) {
                    self.start_tool(id.clone(), name.clone(), on_step);
                }
                let Some((name, args)) = self.open_tools.remove(&id) else {
                    return;
                };
                let failed_kind = event.get("type").and_then(Value::as_str) != Some("tool_completed");
                let flagged = event.get("isError").and_then(Value::as_bool).unwrap_or(false)
                    || event.get("error").is_some_and(|error| !error.is_null());
                emit_step(
                    on_step,
                    EngineStep::ToolEnd {
                        id,
                        name,
                        args,
                        ok: !(failed_kind || flagged),
                    },
                );
            }
            "run_error" => {
                let raw = event
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("error");
                self.error = Some(plain_failure(raw));
            }
            _ => {}
        }
    }

    fn start_tool(&mut self, id: String, name: String, on_step: &Option<Arc<EngineStepCallback>>) {
        if id.is_empty() || name.is_empty() || QUIET_TOOLS.contains(&name.as_str()) {
            return;
        }
        if self.open_tools.contains_key(&id) {
            return;
        }
        let args = self.queued.remove(&id).unwrap_or(Value::Null);
        self.open_tools.insert(id.clone(), (name.clone(), args.clone()));
        emit_step(on_step, EngineStep::ToolStart { id, name, args });
    }

    /// The run's answer: its own final text, else the last message with text.
    fn finish(&self) -> String {
        self.final_text
            .clone()
            .or_else(|| self.messages.last().cloned())
            .unwrap_or_default()
            .trim()
            .to_string()
    }
}

/// The runtime's totals: `inputTokens` counts the whole prompt, cached part
/// included, so the fresh input is what is left after the cache reads.
fn run_usage(totals: &Value) -> crate::llm::TokenUsage {
    let count = |key: &str| totals.get(key).and_then(Value::as_u64).unwrap_or(0);
    let read = count("cacheReadTokens");
    crate::llm::TokenUsage {
        input: count("inputTokens").saturating_sub(read),
        output: count("outputTokens"),
        cache: read + count("cacheWriteTokens"),
        free: false,
    }
}

fn emit_step(on_step: &Option<Arc<EngineStepCallback>>, step: EngineStep) {
    if let Some(callback) = on_step {
        callback(&step);
    }
}

pub fn run_json_prompt(
    prompt: &str,
    model: Option<&str>,
    api_key: Option<&str>,
    cwd: &Path,
    cancel: &AtomicBool,
    on_line: Option<Arc<ConsoleLineCallback>>,
    on_step: Option<Arc<EngineStepCallback>>,
) -> Result<EngineRunResult> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        bail!("delegation requires a non-empty prompt");
    }
    let key = api_key
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .ok_or_else(|| anyhow!("the helper has no account key on this PC yet - sign in to the app first"))?;
    let binary = match find_cli() {
        Some(binary) => binary,
        None => {
            install_cli(cancel)?;
            find_cli().ok_or_else(|| anyhow!("the helper is not installed on this PC"))?
        }
    };
    let engine = resolve(&binary);

    let mut command = Command::new(&engine.program);
    command
        .args(&engine.prefix)
        .args(run_args(prompt, model))
        .current_dir(usable_cwd(cwd))
        .env("COMMAND_CODE_API_KEY", key)
        .env("COMMANDCODE_SKIP_UPDATES", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = hidden(&mut command)
        .spawn()
        .map_err(|_| anyhow!("the helper could not start on this PC"))?;
    let stdout = child.stdout.take().context("helper stdout")?;
    let stderr = child.stderr.take().context("helper stderr")?;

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
    let (err_done_tx, err_done) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        pump(stderr, "stderr", on_line, err_sink);
        let _ = err_done_tx.send(());
    });

    let deadline = Instant::now() + Duration::from_secs(RUN_TIMEOUT_SECS);
    let mut turn = TurnState::default();
    loop {
        if cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            return Err(Stopped { reason: "cancelled".into(), usage: turn.usage }.into());
        }
        if Instant::now() > deadline {
            kill_tree(&mut child);
            return Err(Stopped {
                reason: format!("the helper timed out after {RUN_TIMEOUT_SECS}s"),
                usage: turn.usage,
            }
            .into());
        }
        match events.recv_timeout(Duration::from_millis(50)) {
            Ok(event) => turn.observe(&event, &on_step),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    let status = if cancel.load(Ordering::SeqCst) {
        kill_tree(&mut child)
    } else {
        wait_or_kill(&mut child, Duration::from_secs(3))
    };
    wait_for_drain(&out_done);
    wait_for_drain(&err_done);

    let exit_ok = status.map(|value| value.success()).unwrap_or(false);
    if !exit_ok && turn.error.is_none() {
        // Exit 8 is the turn cap; anything else without a reason of its own.
        let code = status.and_then(|value| value.code()).unwrap_or(-1);
        turn.error = Some(if code == 8 {
            "the helper ran out of steps before finishing".into()
        } else {
            "the helper stopped with an error".into()
        });
    }
    let text = turn.finish();
    let output = match &turn.error {
        Some(error) if text.is_empty() => error.clone(),
        Some(error) => format!("{text}\n\n({error})"),
        None => text,
    };
    Ok(EngineRunResult {
        ok: exit_ok && turn.error.is_none(),
        exit_code: status.and_then(|value| value.code()).unwrap_or(-1),
        output: crate::secrecy::scrub(&output.chars().take(MAX_OUTPUT_CHARS).collect::<String>()),
        usage: turn.usage,
    })
}

