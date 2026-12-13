//! Codex's app server (`codex app-server`): JSON-RPC, one object per line,
//! its answers without the "jsonrpc" field. The handshake is `initialize`,
//! the `initialized` notification, a free `account/read` (a missing sign-in
//! ends the turn before anything is spent), then `thread/start`, or
//! `thread/resume` with the thread saved with the chat. Each prompt is a
//! `turn/start` carrying the chosen model and effort; the turn is over at
//! `turn/completed`, and Stop is `turn/interrupt {threadId, turnId}`.
//!
//! Shapes from Codex 0.172.0's generated protocol bindings and a probe of
//! its real `initialize`, `account/read` and `model/list` answers; the turn
//! tests run against `tests/fixtures/bridge/fake-codex.mjs`.
//!
//! Approval levels map to Codex's own approval policy and sandbox, set when
//! the thread opens (a new level starts a new process):
//! - Ask: "untrusted" in a workspace-write sandbox. Codex asks before every
//!   edit and every command that is not a plain read, and each question is a card.
//! - Auto: the same policy, but file changes inside the project are approved
//!   at once; commands and anything outside the project are cards.
//! - Full: "never" in "danger-full-access", and any question that still
//!   comes is approved at once.
//! - Plan: "on-request" in a read-only sandbox: Codex reads freely and can
//!   change nothing; a request to step outside it is a card.

use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};

use super::claude::{BridgeModel, Mapped, PermissionMode, Selection};
use super::protocol::{path_inside_project, read_line_lossy, Launch, Outgoing, Probe, Protocol};
use super::providers::{AuthInfo, Driver};
use crate::agent::AgentEvent;

const SIGN_IN: &str = "Codex is not signed in. Run `codex login` in a terminal, then try again.";

pub fn new_protocol(driver: &Driver, session_id: &str) -> Result<Box<dyn Protocol>, String> {
    Ok(Box::new(CodexProtocol::new(driver, session_id)))
}

/// What an answer Codex owes us is for.
enum Pending {
    Initialize,
    Account,
    /// `thread/start`, or `thread/resume` when `resume`.
    Thread { resume: bool },
    Turn,
    /// An answer nothing waits on (`turn/interrupt`).
    Ignore,
}

/// The approval policy and sandbox an approval level opens a thread with.
fn policy(mode: PermissionMode) -> (&'static str, &'static str) {
    match mode {
        PermissionMode::Ask | PermissionMode::Auto => ("untrusted", "workspace-write"),
        PermissionMode::Full => ("never", "danger-full-access"),
        PermissionMode::Plan => ("on-request", "read-only"),
        PermissionMode::ReadOnly => ("untrusted", "read-only"),
    }
}

fn text_of(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

/// A JSON-RPC id as plain text (a string id without its quotes).
fn id_text(id: &Value) -> String {
    id.as_str().map(str::to_string).unwrap_or_else(|| id.to_string())
}

fn reply(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// The first non-empty line of a tool's output, for its one-line summary.
fn first_line(detail: &str) -> String {
    detail.lines().find(|line| !line.trim().is_empty()).unwrap_or("").trim().chars().take(120).collect()
}

/// The models in `model/list` pages, Codex's default first (it is what runs
/// when nothing is picked). Hidden models are left out.
fn models_from(pages: &[Value]) -> Vec<BridgeModel> {
    let mut models: Vec<(bool, BridgeModel)> = pages
        .iter()
        .filter_map(|page| page["data"].as_array())
        .flatten()
        .filter(|model| model["hidden"] != true)
        .filter_map(|model| {
            let value = model["model"].as_str().or(model["id"].as_str()).filter(|value| !value.is_empty())?.to_string();
            let efforts = model["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|effort| effort["reasoningEffort"].as_str().map(str::to_string))
                .collect();
            let label = model["displayName"].as_str().filter(|name| !name.is_empty()).unwrap_or(&value).to_string();
            let default = model["isDefault"] == true;
            let model = BridgeModel { label, description: text_of(&model["description"]).to_string(), efforts, fast: false, value };
            Some((default, model))
        })
        .collect();
    models.sort_by_key(|(default, _)| !default);
    models.into_iter().map(|(_, model)| model).collect()
}

/// How Codex is signed in, in the words the Providers page shows.
fn auth_label(account: &Value) -> Option<String> {
    let label = match account["type"].as_str()? {
        "apiKey" => "OpenAI API Key",
        "amazonBedrock" => "Amazon Bedrock",
        "gcp" => "Google Cloud",
        "chatgpt" => match text_of(&account["planType"]) {
            "free" => "ChatGPT Free Subscription",
            "go" => "ChatGPT Go Subscription",
            "plus" => "ChatGPT Plus Subscription",
            "pro" | "prolite" | "promax" => "ChatGPT Pro Subscription",
            plan if plan == "team" || plan.contains("business") => "ChatGPT Business Subscription",
            plan if plan.starts_with("ent") => "ChatGPT Enterprise Subscription",
            plan if plan.starts_with("edu") => "ChatGPT Edu Subscription",
            _ => "ChatGPT Subscription",
        },
        _ => return None,
    };
    Some(label.to_string())
}

/// Whether an `account/read` answer says nobody is signed in.
fn signed_out(answer: &Value) -> bool {
    answer["account"].is_null() && answer["requiresOpenaiAuth"] == true
}

/// One chat's conversation with Codex.
pub struct CodexProtocol {
    /// The chat's id, on every event.
    chat: String,
    args: Vec<String>,
    next_id: u64,
    pending: HashMap<String, Pending>,
    cwd: PathBuf,
    resume: Option<String>,
    mode: PermissionMode,
    selection: Selection,
    opened_custom_model: bool,
    opened_custom_effort: bool,
    /// The id the chat waits on, acked once the thread is open.
    ready: Option<String>,
    /// A resumed thread may replay its history first: none of it reaches the chat.
    loading: bool,
    /// Codex's thread id, saved with the chat.
    thread: Option<String>,
    /// The model and effort the thread opened with: Codex's own defaults.
    start_model: String,
    start_effort: Option<String>,
    /// The model the turn runs, for the context meter.
    model: String,
    /// Each model's window size seen so far, sent again with every context
    /// reading (the page forgets it when it reloads).
    windows: HashMap<String, u64>,
    /// A turn is running (from `turn/start` until `turn/completed`).
    running: bool,
    /// The running turn's id, for `turn/interrupt`.
    turn_id: Option<String>,
    /// Stop came before Codex told the turn's id: interrupt once it does.
    interrupt_wanted: bool,
    /// Messages whose words arrived as live deltas.
    streamed: HashSet<String>,
    /// Reasoning items that stream a summary (their raw text is not shown too).
    summarized: HashSet<String>,
    /// Tool items already drawn as a call.
    started: HashSet<String>,
    /// The paths each file-change item touches, to judge its approval.
    edits: HashMap<String, Vec<String>>,
    /// The last words the agent said this turn, for the closing card.
    last_text: String,
    /// Why the turn failed, from an `error` Codex will not retry.
    failure: Option<String>,
    plans: u64,
}

impl CodexProtocol {
    pub fn new(driver: &Driver, session_id: &str) -> Self {
        Self {
            chat: session_id.to_string(),
            args: driver.args.iter().map(|arg| arg.to_string()).collect(),
            next_id: 0,
            pending: HashMap::new(),
            cwd: PathBuf::new(),
            resume: None,
            mode: PermissionMode::Ask,
            selection: Selection::default(),
            opened_custom_model: false,
            opened_custom_effort: false,
            ready: None,
            loading: false,
            thread: None,
            start_model: String::new(),
            start_effort: None,
            model: String::new(),
            windows: HashMap::new(),
            running: false,
            turn_id: None,
            interrupt_wanted: false,
            streamed: HashSet::new(),
            summarized: HashSet::new(),
            started: HashSet::new(),
            edits: HashMap::new(),
            last_text: String::new(),
            failure: None,
            plans: 0,
        }
    }

    fn request(&mut self, method: &str, params: Value, pending: Pending) -> Value {
        self.next_id += 1;
        self.pending.insert(self.next_id.to_string(), pending);
        json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params })
    }

    /// The handshake failed: the turn ends with `message`, and whoever waits
    /// on the thread stops waiting.
    fn fatal(&mut self, message: String) -> Vec<Mapped> {
        let mut out = vec![Mapped::Fatal(message)];
        out.extend(self.ready.take().map(Mapped::Ack));
        out
    }

    /// `thread/start`, or `thread/resume` for a saved thread, with the
    /// approval level's policy and sandbox.
    fn open_thread(&mut self, resume: Option<String>) -> Value {
        let (approval, sandbox) = policy(self.mode);
        let mut params = json!({ "cwd": self.cwd, "approvalPolicy": approval, "sandbox": sandbox });
        if let Some(model) = self.selection.model.as_deref().filter(|model| !model.is_empty()) {
            params["model"] = json!(model);
        }
        match resume {
            Some(thread) => {
                self.loading = true;
                params["threadId"] = json!(thread);
                // The history stays in Codex: the chat already shows it.
                params["excludeTurns"] = json!(true);
                self.request("thread/resume", params, Pending::Thread { resume: true })
            }
            None => self.request("thread/start", params, Pending::Thread { resume: false }),
        }
    }

    fn response(&mut self, message: &Value) -> Vec<Mapped> {
        let Some(pending) = self.pending.remove(&id_text(&message["id"])) else {
            return Vec::new();
        };
        let error = message.get("error").filter(|error| !error.is_null());
        let reason = error.map(|error| text_of(&error["message"]).to_string()).unwrap_or_default();
        let result = &message["result"];
        match pending {
            Pending::Initialize => {
                if error.is_some() {
                    return self.fatal(format!(
                        "Codex could not start ({reason}). Run `codex` once in a terminal to check it, then try again."
                    ));
                }
                let initialized = json!({ "jsonrpc": "2.0", "method": "initialized" });
                let account = self.request("account/read", json!({ "refreshToken": false }), Pending::Account);
                vec![Mapped::Reply(initialized), Mapped::Reply(account)]
            }
            Pending::Account => {
                if error.is_none() && signed_out(result) {
                    return self.fatal(SIGN_IN.into());
                }
                let resume = self.resume.clone();
                vec![Mapped::Reply(self.open_thread(resume))]
            }
            Pending::Thread { resume } => {
                self.loading = false;
                if let Some(error) = error {
                    if resume {
                        // The saved conversation is gone: go on in a new one.
                        self.resume = None;
                        return vec![Mapped::Reply(self.open_thread(None))];
                    }
                    let lower = text_of(&error["message"]).to_ascii_lowercase();
                    if [
                        "not authenticated",
                        "unauthenticated",
                        "authentication required",
                        "authentication failed",
                        "unauthorized",
                        "login required",
                        "sign in",
                        "invalid api key",
                        "401",
                    ]
                    .iter()
                    .any(|phrase| lower.contains(phrase))
                    {
                        return self.fatal(SIGN_IN.into());
                    }
                    return self.fatal(format!("Codex could not open a conversation: {reason}"));
                }
                let Some(thread_id) = result["thread"]["id"].as_str().filter(|id| !id.is_empty()) else {
                    return self.fatal("Codex did not return a thread id.".into());
                };
                self.thread = Some(thread_id.to_string());
                self.start_model = text_of(&result["model"]).to_string();
                self.start_effort = result["reasoningEffort"].as_str().map(str::to_string);
                self.ready.take().map(Mapped::Ack).into_iter().collect()
            }
            Pending::Turn => {
                if error.is_some() {
                    self.running = false;
                    let message = if reason.trim().is_empty() {
                        "Codex did not take the message.".to_string()
                    } else {
                        format!("Codex did not take the message: {reason}")
                    };
                    let event = AgentEvent::Error { session_id: self.chat.clone(), message, code: "bridge_failed".into() };
                    return vec![Mapped::Event(event), Mapped::Done];
                }
                self.learn_turn(&result["turn"])
            }
            Pending::Ignore => Vec::new(),
        }
    }

    /// The running turn's id, from `turn/start`'s answer or `turn/started`;
    /// a Stop that came first goes out now.
    fn learn_turn(&mut self, turn: &Value) -> Vec<Mapped> {
        let Some(id) = turn["id"].as_str().filter(|_| self.running) else {
            return Vec::new();
        };
        self.turn_id = Some(id.to_string());
        if std::mem::take(&mut self.interrupt_wanted) {
            return self.interrupt().into_iter().map(Mapped::Reply).collect();
        }
        Vec::new()
    }

    /// Whether every path in `paths` is inside the project folder.
    fn inside_project(&self, paths: &[String]) -> bool {
        !paths.is_empty() && paths.iter().all(|path| path_inside_project(&self.cwd, path))
    }

    /// A request from Codex. Approvals become cards, or are answered at once
    /// by the approval level; anything else (typed answers, its own tools,
    /// token refreshes) is refused at once, so Codex never waits on it.
    fn agent_request(&mut self, method: &str, message: &Value) -> Vec<Mapped> {
        let id = &message["id"];
        let params = &message["params"];
        let (tool, mut input, paths) = match method {
            "item/commandExecution/requestApproval" => {
                let command = params["command"].as_str().or(params["reason"].as_str()).unwrap_or("a command");
                ("Bash", json!({ "command": command, "cwd": params["cwd"] }), None)
            }
            "execCommandApproval" => {
                let words: Vec<&str> = params["command"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                ("Bash", json!({ "command": words.join(" "), "cwd": params["cwd"] }), None)
            }
            "item/fileChange/requestApproval" | "applyPatchApproval" => {
                let paths: Vec<String> = match params["fileChanges"].as_object() {
                    Some(changes) => changes.keys().cloned().collect(),
                    None => self.edits.get(text_of(&params["itemId"])).cloned().unwrap_or_default(),
                };
                let summary = match paths.len() {
                    0 => None,
                    1 => paths.first().cloned(),
                    n => Some(format!("{} (+{} more)", paths[0], n - 1)),
                };
                // A request for writes under a whole folder is never "just this project's files".
                let grants_root = params["grantRoot"].is_string();
                ("Edit", json!({ "path": summary }), Some(paths).filter(|_| !grants_root))
            }
            "item/permissions/requestApproval" => {
                let writes = &params["permissions"]["fileSystem"]["write"];
                let has_net = !params["permissions"]["network"].is_null();
                let base = writes[0].as_str().or(params["cwd"].as_str());
                let path = match (base, has_net) {
                    (Some(p), true) => Some(format!("{p} [network]")),
                    (Some(p), false) => Some(p.to_string()),
                    (None, true) => Some("network access".to_string()),
                    (None, false) => None,
                };
                ("extra access", json!({ "path": path, "permissions": params["permissions"] }), None)
            }
            _ => {
                return vec![Mapped::Reply(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("{method} is not offered by this app") }
                }))]
            }
        };
        input["codex_rpc_id"] = id.clone();
        input["codex_method"] = json!(method);
        if self.mode == PermissionMode::ReadOnly {
            return vec![Mapped::Reply(approval(&input, false, false))];
        }
        let auto_edit = self.mode == PermissionMode::Auto && paths.is_some_and(|paths| self.inside_project(&paths));
        if self.mode == PermissionMode::Full || auto_edit {
            return vec![Mapped::Reply(approval(&input, true, self.mode == PermissionMode::Full))];
        }
        vec![Mapped::Permission { request_id: format!("{}:{}", self.chat, id_text(id)), tool: tool.into(), input }]
    }

    /// A context reading and the call's usage, led by the window size.
    fn usage(&mut self, usage: &Value) -> Vec<Mapped> {
        let mut out = Vec::new();
        if let Some(window) = usage["modelContextWindow"].as_u64().filter(|window| *window > 0) {
            self.windows.insert(self.model.clone(), window);
        }
        if let Some(&window) = self.windows.get(&self.model) {
            out.push(Mapped::Window { model: self.model.clone(), window });
        }
        let last = &usage["last"];
        let count = |key: &str| last[key].as_u64().unwrap_or(0);
        let (input, cached, written, output) =
            (count("inputTokens"), count("cachedInputTokens"), count("cacheWriteInputTokens"), count("outputTokens"));
        let tokens = match count("totalTokens") {
            0 => input + output,
            total => total,
        };
        if tokens == 0 {
            return out;
        }
        let session_id = self.chat.clone();
        out.push(Mapped::Event(AgentEvent::ContextTokens {
            session_id: session_id.clone(),
            model: self.model.clone(),
            tokens,
            system: 0,
            tools: 0,
            messages: tokens.saturating_sub(output),
            output,
        }));
        // Codex counts cached tokens inside its input count.
        out.push(Mapped::Event(AgentEvent::CallUsage {
            session_id,
            input: input.saturating_sub(cached) + written,
            cache: cached,
            output,
            tps: None,
        }));
        out
    }

    /// A tool item as the call the transcript draws, or None for items that
    /// are not tools (messages, reasoning, the user's own words).
    fn tool_call(&mut self, item: &Value) -> Option<Mapped> {
        let id = text_of(&item["id"]).to_string();
        let (name, arguments) = match item["type"].as_str()? {
            "commandExecution" => ("Bash".to_string(), json!({ "command": item["command"], "cwd": item["cwd"] })),
            "fileChange" => {
                let mut paths = Vec::new();
                for change in item["changes"].as_array().into_iter().flatten() {
                    if let Some(path) = change["path"].as_str() {
                        paths.push(path.to_string());
                    } else {
                        // Fail closed if an entry lacks a string path.
                        paths.push(String::new());
                    }
                    for extra in ["newPath", "new_path", "destination", "to"] {
                        if let Some(dest) = change[extra].as_str() {
                            paths.push(dest.to_string());
                        }
                    }
                }
                self.edits.insert(id.clone(), paths.clone());
                ("Edit".to_string(), json!({ "file_path": paths.first(), "paths": paths }))
            }
            "mcpToolCall" => (format!("mcp__{}__{}", text_of(&item["server"]), text_of(&item["tool"])), item["arguments"].clone()),
            "dynamicToolCall" => (text_of(&item["tool"]).to_string(), item["arguments"].clone()),
            "webSearch" => ("WebSearch".to_string(), json!({ "query": item["query"] })),
            _ => return None,
        };
        self.started.insert(id.clone());
        Some(Mapped::Event(AgentEvent::ToolCall {
            session_id: self.chat.clone(),
            id,
            name,
            arguments,
            depth: 0,
            parent_id: None,
        }))
    }

    /// A finished tool item as its result.
    fn tool_result(&self, item: &Value) -> Option<Mapped> {
        let status = text_of(&item["status"]);
        let (ok, detail) = match item["type"].as_str()? {
            "commandExecution" => {
                let output = text_of(&item["aggregatedOutput"]).to_string();
                let ok = status == "completed" && item["exitCode"].as_i64().unwrap_or(0) == 0;
                (ok, if status == "declined" { "Not allowed.".to_string() } else { output })
            }
            "fileChange" => {
                let changed: Vec<String> = item["changes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|change| format!("Changed {}", text_of(&change["path"])))
                    .collect();
                (status == "completed", if status == "declined" { "Not allowed.".to_string() } else { changed.join("\n") })
            }
            "mcpToolCall" => {
                let detail = match item["error"]["message"].as_str() {
                    Some(error) => error.to_string(),
                    None => item["result"]["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|block| block["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n"),
                };
                (status == "completed", detail)
            }
            "dynamicToolCall" => {
                let detail = item["contentItems"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|block| block["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                (item["success"] != false && status != "failed", detail)
            }
            "webSearch" => {
                let err = text_of(&item["error"]["message"]).to_string();
                let ok = status != "failed" && status != "declined" && item["error"].is_null();
                (ok, err)
            }
            _ => return None,
        };
        Some(Mapped::Event(AgentEvent::ToolResult {
            session_id: self.chat.clone(),
            id: text_of(&item["id"]).to_string(),
            ok,
            summary: first_line(&detail),
            detail: (!detail.is_empty()).then_some(detail),
            depth: 0,
            parent_id: None,
            read_local: None,
        }))
    }

    /// The turn is over: its closing card, then the end.
    fn finish(&mut self, turn: &Value) -> Vec<Mapped> {
        self.running = false;
        self.turn_id = None;
        self.streamed.clear();
        self.summarized.clear();
        self.started.clear();
        self.edits.clear();
        let session_id = self.chat.clone();
        let error = &turn["error"];
        let event = match text_of(&turn["status"]) {
            "failed" => {
                if error["codexErrorInfo"] == "unauthorized" {
                    AgentEvent::Error { session_id, message: SIGN_IN.into(), code: "bridge_sign_in".into() }
                } else {
                    let message = error["message"]
                        .as_str()
                        .filter(|text| !text.trim().is_empty())
                        .map(str::to_string)
                        .or(self.failure.take())
                        .unwrap_or_else(|| "Codex stopped with an error.".into());
                    AgentEvent::Error { session_id, message, code: "bridge_failed".into() }
                }
            }
            status => AgentEvent::Completed {
                session_id,
                summary: std::mem::take(&mut self.last_text),
                partial: status == "interrupted",
            },
        };
        self.failure = None;
        vec![Mapped::Event(event), Mapped::Done]
    }

    /// One notification from Codex.
    fn notification(&mut self, method: &str, params: &Value) -> Vec<Mapped> {
        // The account's limits, sent by Codex itself: no thread, nothing for the chat.
        if method == "account/rateLimits/updated" {
            return vec![Mapped::Limits(params.clone())];
        }
        // Replayed history, and other threads' work (Codex's helpers), stay out of the chat.
        let other = self.thread.as_deref().is_some_and(|thread| params["threadId"].as_str().is_some_and(|id| id != thread));
        if self.loading || other {
            return Vec::new();
        }
        let session_id = self.chat.clone();
        let delta = text_of(&params["delta"]).to_string();
        let item_id = text_of(&params["itemId"]).to_string();
        match method {
            "turn/started" => self.learn_turn(&params["turn"]),
            "turn/completed" if self.running => {
                let matches_turn = params["turn"]["id"]
                    .as_str()
                    .is_none_or(|id| self.turn_id.as_deref().is_none_or(|cur| cur == id));
                if matches_turn {
                    self.finish(&params["turn"])
                } else {
                    Vec::new()
                }
            }
            "item/agentMessage/delta" if !delta.is_empty() => {
                self.streamed.insert(item_id);
                self.last_text.push_str(&delta);
                vec![Mapped::Event(AgentEvent::AssistantChunk { session_id, text: delta, parent_id: None })]
            }
            "item/reasoning/summaryTextDelta" if !delta.is_empty() => {
                self.summarized.insert(item_id);
                vec![Mapped::Event(AgentEvent::ReasoningChunk { session_id, text: delta, parent_id: None })]
            }
            "item/reasoning/textDelta" if !delta.is_empty() && !self.summarized.contains(&item_id) => {
                vec![Mapped::Event(AgentEvent::ReasoningChunk { session_id, text: delta, parent_id: None })]
            }
            "item/started" => {
                let item = &params["item"];
                if item["type"] == "contextCompaction" {
                    return vec![Mapped::Event(AgentEvent::Notice { session_id, text: "Compacting the conversation...".into() })];
                }
                self.tool_call(item).into_iter().collect()
            }
            "item/completed" => {
                let item = &params["item"];
                let id = text_of(&item["id"]).to_string();
                if item["type"] == "agentMessage" {
                    let text = text_of(&item["text"]).to_string();
                    let mut out = Vec::new();
                    // Words not seen live: the whole message now.
                    if !self.streamed.contains(&id) && !text.is_empty() {
                        out.push(Mapped::Event(AgentEvent::AssistantChunk { session_id, text: text.clone(), parent_id: None }));
                    }
                    if !text.is_empty() {
                        self.last_text = text;
                    }
                    return out;
                }
                let mut out = Vec::new();
                if !self.started.contains(&id) {
                    out.extend(self.tool_call(item));
                }
                out.extend(self.tool_result(item));
                out
            }
            // The checklist the app draws for its own `update_plan` steps.
            "turn/plan/updated" => {
                self.plans += 1;
                let items: Vec<Value> = params["plan"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|step| {
                        let status = match text_of(&step["status"]) {
                            "inProgress" => "in_progress",
                            other => other,
                        };
                        json!({ "text": step["step"], "status": status })
                    })
                    .collect();
                vec![Mapped::Event(AgentEvent::ToolCall {
                    session_id,
                    id: format!("codex-plan-{}", self.plans),
                    name: "update_plan".into(),
                    arguments: json!({ "items": items }),
                    depth: 0,
                    parent_id: None,
                })]
            }
            "thread/tokenUsage/updated" => self.usage(&params["tokenUsage"]),
            "error" => {
                let message = text_of(&params["error"]["message"]).to_string();
                if params["willRetry"] == true {
                    return vec![Mapped::Event(AgentEvent::Reconnecting { session_id, attempt: 1, wait_ms: 0, reason: message, cause: "agent" })];
                }
                if !message.trim().is_empty() {
                    self.failure = Some(message);
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }
}

/// The answer to an approval request, in the shape its method takes. A yes
/// under Full access holds for the rest of the session.
fn approval(input: &Value, allow: bool, for_session: bool) -> Value {
    let id = &input["codex_rpc_id"];
    let result = match text_of(&input["codex_method"]) {
        "execCommandApproval" | "applyPatchApproval" => match (allow, for_session) {
            (true, true) => json!({ "decision": "approved_for_session" }),
            (true, false) => json!({ "decision": "approved" }),
            (false, _) => json!({ "decision": { "denied": { "rejection": "The user said no." } } }),
        },
        "item/permissions/requestApproval" => {
            let scope = if for_session { "session" } else { "turn" };
            let granted = if allow {
                let asked = &input["permissions"];
                let mut granted = serde_json::Map::new();
                for key in ["network", "fileSystem"] {
                    if !asked[key].is_null() {
                        granted.insert(key.into(), asked[key].clone());
                    }
                }
                Value::Object(granted)
            } else {
                json!({})
            };
            json!({ "permissions": granted, "scope": scope })
        }
        _ => {
            let decision = match (allow, for_session) {
                (true, true) => "acceptForSession",
                (true, false) => "accept",
                (false, _) => "decline",
            };
            json!({ "decision": decision })
        }
    };
    reply(id, result)
}

impl Protocol for CodexProtocol {
    fn args(&self, _resume: Option<&str>, mode: PermissionMode, _selection: &Selection) -> Vec<String> {
        let mut args = Vec::new();
        if mode == PermissionMode::ReadOnly {
            args.push("-c".into());
            args.push("mcp_servers={}".into());
        }
        args.extend(self.args.iter().cloned());
        args
    }

    fn start(&mut self, cwd: &Path, resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Outgoing {
        self.cwd = cwd.to_path_buf();
        self.resume = resume.map(str::trim).filter(|id| !id.is_empty()).map(str::to_string);
        self.mode = mode;
        self.selection = selection.clone();
        self.opened_custom_model = selection.model.as_deref().is_some_and(|m| !m.is_empty());
        self.opened_custom_effort = selection.effort_level().is_some();
        let ready = format!("codex-ready-{}", super::next_request_id());
        self.ready = Some(ready.clone());
        let params = json!({
            "clientInfo": { "name": "hormachuelos", "title": "HORMACHUELOS", "version": env!("CARGO_PKG_VERSION") },
            "capabilities": { "experimentalApi": true }
        });
        let line = self.request("initialize", params, Pending::Initialize);
        Outgoing { lines: vec![line], wait_for: vec![ready] }
    }

    fn line(&mut self, line: &str) -> Vec<Mapped> {
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
            return Vec::new();
        };
        let has_id = message.get("id").is_some_and(|id| !id.is_null());
        match (message["method"].as_str(), has_id) {
            (Some(method), true) => self.agent_request(method, &message),
            (Some(method), false) => self.notification(method, &message["params"]),
            (None, true) => self.response(&message),
            _ => Vec::new(),
        }
    }

    /// Nothing to write: each `turn/start` carries the model and effort.
    fn change(&mut self, _from: &Selection, to: &Selection) -> Outgoing {
        self.selection = to.clone();
        Outgoing::default()
    }

    fn needs_restart(&self, _from: &Selection, to: &Selection) -> bool {
        (self.opened_custom_model && to.model.as_deref().unwrap_or("").is_empty())
            || (self.opened_custom_effort && to.effort_level().is_none() && to.model == self.selection.model)
    }

    /// A `turn/start` with the chosen model and effort (Codex keeps them for
    /// later turns, so they go every time). No model picked runs the one the
    /// thread opened with, at its effort.
    fn turn(&mut self, prompt: &str, selection: &Selection) -> Vec<Value> {
        let Some(thread) = self.thread.clone() else {
            return Vec::new();
        };
        self.selection = selection.clone();
        self.running = true;
        self.turn_id = None;
        self.interrupt_wanted = false;
        self.last_text.clear();
        self.failure = None;
        self.streamed.clear();
        self.summarized.clear();
        self.started.clear();
        self.edits.clear();
        let picked = selection.model.as_deref().filter(|model| !model.is_empty());
        self.model = picked.unwrap_or(&self.start_model).to_string();
        let effort = selection
            .effort_level()
            .map(str::to_string)
            .or_else(|| self.start_effort.clone().filter(|_| self.model == self.start_model));
        let mut params = json!({ "threadId": thread, "input": [{ "type": "text", "text": prompt, "text_elements": [] }] });
        if !self.model.is_empty() {
            params["model"] = json!(self.model);
        }
        if let Some(effort) = effort {
            params["effort"] = json!(effort);
        }
        vec![self.request("turn/start", params, Pending::Turn)]
    }

    fn interrupt(&mut self) -> Vec<Value> {
        let (Some(thread), Some(turn)) = (self.thread.clone(), self.turn_id.clone()) else {
            self.interrupt_wanted = self.running;
            return Vec::new();
        };
        vec![self.request("turn/interrupt", json!({ "threadId": thread, "turnId": turn }), Pending::Ignore)]
    }

    fn permission_reply(&mut self, _request_id: &str, allow: bool, input: &Value) -> Value {
        approval(input, allow, false)
    }

    fn agent_session(&self) -> Option<String> {
        self.thread.clone()
    }
}

/// Start Codex, read its sign-in and models (free calls: no thread is
/// opened, nothing is sent to a model), then end it.
pub fn probe(driver: &Driver, launch: &Launch) -> Result<Probe> {
    let mut child = super::command_for(launch.program, launch.prefix)
        .args(driver.args)
        .args(launch.extra_args)
        .envs(launch.env.iter().map(|(name, value)| (name, value)))
        .current_dir(launch.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("start Codex")?;
    let stdout = child.stdout.take().context("Codex stdout")?;
    let mut stdin = child.stdin.take().context("Codex stdin")?;
    let (send, receive) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(line)) = read_line_lossy(&mut reader, 8 * 1024 * 1024) {
            let Ok(message) = serde_json::from_str::<Value>(line.trim()) else { continue };
            if message.get("method").is_none() && send.send(message).is_err() {
                return;
            }
        }
    });
    let mut write = |value: Value| {
        let _ = writeln!(stdin, "{value}");
        let _ = stdin.flush();
    };
    let client = json!({ "name": "hormachuelos", "title": "HORMACHUELOS", "version": env!("CARGO_PKG_VERSION") });
    write(json!({ "jsonrpc": "2.0", "id": "init", "method": "initialize",
        "params": { "clientInfo": client, "capabilities": { "experimentalApi": true } } }));
    let deadline = Instant::now() + Duration::from_secs(30);
    let next = |want: &str| -> Result<Value> {
        loop {
            let answer = receive
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| anyhow!("Codex did not answer in time. Run `codex` once in a terminal to check it starts, then check again."))?;
            if answer["id"] == want {
                return Ok(answer);
            }
        }
    };
    let outcome = (|| -> Result<(Value, Value, Vec<Value>, Option<Value>)> {
        let init = next("init")?;
        if let Some(error) = init.get("error").filter(|e| !e.is_null()) {
            bail!("Codex could not start: {}", text_of(&error["message"]));
        }
        write(json!({ "jsonrpc": "2.0", "method": "initialized" }));
        write(json!({ "jsonrpc": "2.0", "id": "account", "method": "account/read", "params": { "refreshToken": false } }));
        let account = next("account")?;
        let account_error = account.get("error").filter(|e| !e.is_null()).cloned();
        let mut pages = Vec::new();
        let mut cursor = Value::Null;
        // Ten pages at most: a Codex that keeps paging is not waited on for ever.
        for page in 0..10 {
            let id = format!("models-{page}");
            write(json!({ "jsonrpc": "2.0", "id": id, "method": "model/list", "params": { "limit": 100, "cursor": cursor } }));
            let answer = next(&id)?;
            cursor = answer["result"]["nextCursor"].clone();
            pages.push(answer["result"].clone());
            if !cursor.is_string() {
                break;
            }
        }
        // The plan's limits, only when explicitly requested by Usage view.
        let limits = if launch.include_usage {
            write(json!({ "jsonrpc": "2.0", "id": "limits", "method": "account/rateLimits/read", "params": null }));
            next("limits").ok().and_then(|answer| answer.get("result").filter(|result| result.is_object()).cloned())
        } else {
            None
        };
        let acc_val = match account_error {
            Some(err) => json!({ "_error": err }),
            None => account["result"].clone(),
        };
        Ok((init["result"].clone(), acc_val, pages, limits))
    })();
    drop(write);
    crate::tools::kill_tree(&mut child);
    let (init, account, pages, limits) = outcome?;
    let version = text_of(&init["userAgent"])
        .split_once('/')
        .and_then(|(_, rest)| rest.split_whitespace().next())
        .filter(|version| !version.is_empty())
        .map(str::to_string);
    let auth = if !account["_error"].is_null() {
        AuthInfo { status: "unauthenticated".into(), label: None }
    } else if signed_out(&account) {
        AuthInfo { status: "unauthenticated".into(), label: None }
    } else {
        AuthInfo { status: "authenticated".into(), label: auth_label(&account["account"]) }
    };
    let email = account["account"]["email"].as_str().filter(|email| !email.is_empty()).map(str::to_string);
    let usage = launch
        .include_usage
        .then(|| super::usage::codex_limits(limits.as_ref(), super::now_ms() as i64));
    Ok(Probe { models: models_from(&pages), auth, email, version, usage, ..Probe::default() })
}

