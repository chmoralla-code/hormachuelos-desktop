//! Claude Code in `stream-json` mode: the arguments a chat's process starts
//! with, the control requests that change it between turns, and the reading
//! of its output lines into transcript events.
//!
//! Shapes checked against Claude Code 2.1.332 (fixtures in
//! `tests/fixtures/bridge/claude-*.jsonl`) and against what T3 Code sends.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::agent::AgentEvent;

/// How freely the agent may act, from the app's approval level and mode.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PermissionMode {
    /// Every edit and command asks first (the app's "Ask first").
    Ask,
    /// Works on its own, asks before risky steps ("Approve for me").
    Auto,
    /// Nothing asks ("Full access").
    Full,
    /// Reads and plans, changes nothing (the app's Plan mode).
    Plan,
    /// Internal read-only helper turn (`ask_agent`): locks down tools, hooks, and MCP.
    ReadOnly,
}

/// The model, effort and speed a chat runs with. `effort` is one of the
/// model's levels or "ultrathink" (sent as words in the prompt, not a flag).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Selection {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub fast: bool,
}

impl Selection {
    /// The level passed as `--effort` / `effortLevel`: none for ultrathink.
    pub fn effort_level(&self) -> Option<&str> {
        self.effort.as_deref().filter(|level| !level.is_empty() && *level != "ultrathink")
    }
}

/// The arguments a chat's long-lived Claude Code process starts with. The
/// mode is always passed: the user's own settings may default to skipping
/// every question.
pub fn claude_args(resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Vec<String> {
    claude_args_inner(resume, mode, selection, false)
}

fn claude_args_inner(resume: Option<&str>, mode: PermissionMode, selection: &Selection, api_key_mode: bool) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-prompt-tool",
        "stdio",
        "--permission-mode",
    ]
    .iter()
    .map(|arg| arg.to_string())
    .collect();
    args.push(
        match mode {
            PermissionMode::Ask => "default",
            PermissionMode::Auto if api_key_mode => "acceptEdits",
            PermissionMode::Auto => "auto",
            PermissionMode::Full => "bypassPermissions",
            PermissionMode::Plan | PermissionMode::ReadOnly => "plan",
        }
        .into(),
    );
    if mode == PermissionMode::Full {
        args.push("--allow-dangerously-skip-permissions".into());
    }
    if mode == PermissionMode::ReadOnly {
        args.push("--tools".into());
        args.push("Read,Glob,Grep".into());
        args.push("--strict-mcp-config".into());
        args.push("--mcp-config".into());
        args.push(r#"{"mcpServers":{}}"#.into());
        args.push("--settings".into());
        args.push(r#"{"fastMode":false,"disableAllHooks":true,"permissions":{"allow":[]}}"#.into());
        return args;
    }
    if let Some(model) = selection.model.as_deref().filter(|model| !model.is_empty()) {
        args.push("--model".into());
        args.push(model.to_string());
    }
    if let Some(level) = selection.effort_level() {
        args.push("--effort".into());
        args.push(level.to_string());
    }
    args.push("--settings".into());
    args.push(json!({ "fastMode": selection.fast }).to_string());
    if let Some(id) = resume.map(str::trim).filter(|id| !id.is_empty()) {
        args.push("--resume".into());
        args.push(id.to_string());
    }
    args
}

pub fn control_request(id: &str, request: Value) -> Value {
    json!({ "type": "control_request", "request_id": id, "request": request })
}

/// The control requests that move a live process from `from` to `to`
/// between turns: `set_model` when the model changes, then the flag settings.
pub fn selection_requests(from: &Selection, to: &Selection, next_id: &mut dyn FnMut() -> String) -> Vec<Value> {
    let mut out = Vec::new();
    if from.model != to.model {
        if let Some(model) = &to.model {
            out.push(control_request(&next_id(), json!({ "subtype": "set_model", "model": model })));
        }
    }
    if from.effort_level() != to.effort_level() || from.fast != to.fast {
        out.push(control_request(
            &next_id(),
            json!({
                "subtype": "apply_flag_settings",
                "settings": { "effortLevel": to.effort_level(), "fastMode": to.fast }
            }),
        ));
    }
    out
}

/// Whether going from one selection to another needs a fresh process: an
/// effort level cannot be taken away live (a level to ultrathink, or back),
/// and returning a chosen model to the provider's default requires a restart.
pub fn needs_restart(from: &Selection, to: &Selection) -> bool {
    from.effort_level().is_some() != to.effort_level().is_some()
        || (from.model.as_deref().is_some_and(|m| !m.is_empty()) && to.model.as_deref().unwrap_or("").is_empty())
}

/// The request that stops the turn in progress.
pub fn interrupt(id: &str) -> Value {
    control_request(id, json!({ "subtype": "interrupt" }))
}

/// The `stream-json` line that sends a prompt. Ultrathink rides as words at
/// the top of the prompt, as Claude Code reads it; a slash command never does.
pub fn user_message(prompt: &str, selection: &Selection) -> Value {
    let trimmed = prompt.trim();
    let slash = trimmed.len() > 1 && trimmed.starts_with('/') && !trimmed[1..].starts_with('/');
    let text = if selection.effort.as_deref() == Some("ultrathink") && !slash && !trimmed.starts_with("Ultrathink:") {
        format!("Ultrathink:\n{trimmed}")
    } else {
        prompt.to_string()
    };
    json!({ "type": "user", "message": { "role": "user", "content": text }, "parent_tool_use_id": null })
}

/// The reply to a `can_use_tool` request.
pub fn permission_reply(request_id: &str, allow: bool, input: &Value) -> Value {
    let updated = if input.is_null() { json!({}) } else { input.clone() };
    let response = if allow {
        json!({ "behavior": "allow", "updatedInput": updated })
    } else {
        json!({ "behavior": "deny", "message": "The user said no to this step." })
    };
    json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": response }
    })
}

/// One model Claude Code offers on this PC (from its `initialize` answer).
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeModel {
    pub value: String,
    pub label: String,
    pub description: String,
    pub efforts: Vec<String>,
    pub fast: bool,
}

/// The models in an `initialize` answer, each with its effort levels plus
/// ultrathink when it takes effort at all.
pub fn models_from_initialize(response: &Value) -> Vec<BridgeModel> {
    response["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let value = model["value"].as_str()?.to_string();
            let mut efforts: Vec<String> = model["supportedEffortLevels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|level| level.as_str().map(str::to_string))
                .collect();
            if model["supportsEffort"].as_bool().unwrap_or(true) && !efforts.is_empty() {
                efforts.push("ultrathink".into());
            } else {
                efforts.clear();
            }
            Some(BridgeModel {
                label: model["displayName"].as_str().unwrap_or(&value).to_string(),
                description: model["description"].as_str().unwrap_or("").to_string(),
                efforts,
                fast: model["supportsFastMode"].as_bool().unwrap_or(false),
                value,
            })
        })
        .collect()
}

/// The prompt's size in the model's window, from a `result` line: the last
/// model call's input (fresh and cached) plus its output.
fn context_of(result: &Value) -> Option<(u64, u64)> {
    let usage = &result["usage"];
    let last = usage["iterations"]
        .as_array()
        .and_then(|calls| calls.iter().rev().find(|call| call["type"] == "message"))
        .unwrap_or(usage);
    let number = |key: &str| last[key].as_u64().unwrap_or(0);
    let output = number("output_tokens");
    let total =
        number("input_tokens") + number("cache_creation_input_tokens") + number("cache_read_input_tokens") + output;
    (total > 0).then_some((total, output))
}

/// One thing read from an output line.
#[derive(Debug)]
pub enum Mapped {
    Event(AgentEvent),
    /// The agent waits for a yes or no before using `tool`.
    Permission { request_id: String, tool: String, input: Value },
    /// The `initialize` answer.
    Initialized(Value),
    /// How many tokens a model's window holds (from a `result` line).
    Window { model: String, window: u64 },
    /// Plan limits the agent sent by itself during a run (Codex's
    /// `account/rateLimits/updated` params).
    Limits(Value),
    /// The turn's result line: the turn is over.
    Done,
    /// The agent answered the request with this id (a control request, a
    /// handshake step).
    Ack(String),
    /// A line to write back at once (an answer the chat has no say in).
    Reply(Value),
    /// The turn cannot go on (the handshake failed, the agent is not signed
    /// in): it ends with this message as its error card.
    Fatal(String),
}

/// Claude Code's stream-json, as a Bridge `Protocol`.
pub struct ClaudeProtocol {
    mapper: ClaudeMapper,
    api_key_mode: bool,
}

impl ClaudeProtocol {
    pub fn new(session_id: &str) -> Self {
        Self { mapper: ClaudeMapper::new(session_id), api_key_mode: false }
    }

    pub fn new_for_env(session_id: &str, env: &[(String, String)]) -> Self {
        let has_key = |name: &str| {
            env.iter().any(|(k, v)| k.eq_ignore_ascii_case(name) && !v.trim().is_empty())
                || std::env::var(name).is_ok_and(|v| !v.trim().is_empty())
        };
        let config = env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("CLAUDE_CONFIG_DIR"))
            .map(|(_, v)| std::path::PathBuf::from(v))
            .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(std::path::PathBuf::from));
        let api_key_mode = has_key("ANTHROPIC_API_KEY")
            || has_key("CLAUDE_CODE_USE_BEDROCK")
            || has_key("CLAUDE_CODE_USE_VERTEX")
            || has_key("CLAUDE_CODE_USE_FOUNDRY")
            || super::providers::custom_endpoint(env, config.as_deref());
        Self { mapper: ClaudeMapper::new(session_id), api_key_mode }
    }

    fn next_id(&self) -> String {
        format!("{}-{}", self.mapper.session_id, super::next_request_id())
    }
}

/// The request id a `control_response` line answers.
fn ack_of(line: &str) -> Option<String> {
    if !line.contains("\"control_response\"") {
        return None;
    }
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    (value["type"] == "control_response").then(|| value["response"]["request_id"].as_str().map(str::to_string))?
}

impl super::protocol::Protocol for ClaudeProtocol {
    fn args(&self, resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Vec<String> {
        claude_args_inner(resume, mode, selection, self.api_key_mode)
    }

    fn start(
        &mut self,
        _cwd: &std::path::Path,
        resume: Option<&str>,
        mode: PermissionMode,
        _selection: &Selection,
    ) -> super::protocol::Outgoing {
        self.mapper.read_only = mode == PermissionMode::ReadOnly;
        self.mapper.resumed = resume.is_some_and(|id| !id.trim().is_empty());
        super::protocol::Outgoing::default()
    }

    fn line(&mut self, line: &str) -> Vec<Mapped> {
        let mut items: Vec<Mapped> = ack_of(line).map(Mapped::Ack).into_iter().collect();
        items.extend(self.mapper.line(line));
        items
    }

    fn change(&mut self, from: &Selection, to: &Selection) -> super::protocol::Outgoing {
        let mut next = || self.next_id();
        let lines = selection_requests(from, to, &mut next);
        let wait_for = lines.iter().filter_map(|line| line["request_id"].as_str().map(str::to_string)).collect();
        super::protocol::Outgoing { lines, wait_for }
    }

    fn needs_restart(&self, from: &Selection, to: &Selection) -> bool {
        needs_restart(from, to)
    }

    fn turn(&mut self, prompt: &str, selection: &Selection) -> Vec<Value> {
        vec![user_message(prompt, selection)]
    }

    fn interrupt(&mut self) -> Vec<Value> {
        vec![interrupt(&self.next_id())]
    }

    fn permission_reply(&mut self, request_id: &str, allow: bool, input: &Value) -> Value {
        permission_reply(request_id, allow, input)
    }

    fn agent_session(&self) -> Option<String> {
        self.mapper.agent_session.clone()
    }
}

/// Reads a chat's output lines, turn after turn.
pub struct ClaudeMapper {
    session_id: String,
    /// Claude Code's own session id, from its `init` line.
    pub agent_session: Option<String>,
    /// Messages whose text already arrived as live deltas.
    streamed: HashSet<String>,
    currents: HashMap<Option<String>, String>,
    /// The model the process runs, for the context meter.
    model: String,
    /// A compaction card waiting for its place: after the reply it ends
    /// (a bare `/compact`), or before whatever the agent says next.
    pending_compact: Option<AgentEvent>,
    /// Each model's window size seen so far, sent again with every context
    /// reading (the page forgets it when it reloads).
    windows: HashMap<String, u64>,
    read_only: bool,
    resumed: bool,
    saw_init: bool,
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A sign-in problem, in any of the ways Claude Code reports one.
fn is_sign_in(text: &str, message: &Value) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("not logged in")
        || lower.contains("/login")
        || lower.contains("invalid api key")
        || message.get("api_error_status").and_then(Value::as_u64) == Some(401)
}

impl ClaudeMapper {
    pub fn new(session_id: &str) -> Self {
        Self {
            session_id: session_id.to_string(),
            agent_session: None,
            streamed: HashSet::new(),
            currents: HashMap::new(),
            model: String::new(),
            pending_compact: None,
            windows: Default::default(),
            read_only: false,
            resumed: false,
            saw_init: false,
        }
    }

    /// A context reading, led by the model's window size when it is known.
    fn context_items(&self, tokens: u64, output: u64) -> Vec<Mapped> {
        let mut items = Vec::new();
        if let Some(&window) = self.windows.get(&self.model) {
            items.push(Mapped::Window { model: self.model.clone(), window });
        }
        items.push(Mapped::Event(self.context_event(tokens, output)));
        items
    }

    fn context_event(&self, tokens: u64, output: u64) -> AgentEvent {
        AgentEvent::ContextTokens {
            session_id: self.session_id.clone(),
            model: self.model.clone(),
            tokens,
            system: 0,
            tools: 0,
            messages: tokens.saturating_sub(output),
            output,
        }
    }

    pub fn line(&mut self, line: &str) -> Vec<Mapped> {
        let mut out = self.read_line(line);
        let says_more = out.iter().any(|item| {
            matches!(
                item,
                Mapped::Permission { .. }
                    | Mapped::Event(
                        AgentEvent::AssistantChunk { .. }
                            | AgentEvent::ReasoningChunk { .. }
                            | AgentEvent::ToolCall { .. }
                            | AgentEvent::ToolResult { .. }
                    )
            )
        });
        let ends_turn = out.iter().any(|item| matches!(item, Mapped::Done));
        if says_more && !ends_turn {
            if let Some(card) = self.pending_compact.take() {
                out.insert(0, Mapped::Event(card));
            }
        }
        out
    }

    fn read_line(&mut self, line: &str) -> Vec<Mapped> {
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
            return Vec::new();
        };
        let session_id = self.session_id.clone();
        let parent = message.get("parent_tool_use_id").and_then(Value::as_str).map(str::to_string);
        let depth = u32::from(parent.is_some());
        let mut out = Vec::new();
        match message.get("type").and_then(Value::as_str) {
            Some("system") => match message.get("subtype").and_then(Value::as_str) {
                Some("init") => {
                    self.saw_init = true;
                    if let Some(id) = message.get("session_id").and_then(Value::as_str) {
                        self.agent_session = Some(id.to_string());
                    }
                    if let Some(model) = message.get("model").and_then(Value::as_str) {
                        self.model = model.to_string();
                    }
                }
                Some("status") if message["status"] == "compacting" => {
                    out.push(Mapped::Event(AgentEvent::Notice {
                        session_id,
                        text: "Compacting the conversation...".into(),
                    }));
                }
                Some("compact_boundary") => {
                    let meta = &message["compact_metadata"];
                    let before = meta["pre_tokens"].as_u64().unwrap_or(0);
                    let after = meta["post_tokens"].as_u64().unwrap_or(0);
                    self.pending_compact = Some(AgentEvent::Compacted {
                        session_id,
                        dropped: 0,
                        summary: String::new(),
                        input_tokens: before,
                        output_tokens: after,
                    });
                    if after > 0 {
                        out.extend(self.context_items(after, 0));
                    }
                }
                _ => {}
            },
            Some("stream_event") => {
                let event = &message["event"];
                match event.get("type").and_then(Value::as_str) {
                    Some("message_start") => {
                        if let Some(id) = event["message"]["id"].as_str() {
                            self.currents.insert(parent.clone(), id.to_string());
                        } else {
                            self.currents.remove(&parent);
                        }
                        if parent.is_none() {
                            if let Some(model) = event["message"]["model"].as_str() {
                                self.model = model.to_string();
                            }
                        }
                    }
                    Some("content_block_delta") => {
                        let delta = &event["delta"];
                        match delta.get("type").and_then(Value::as_str) {
                            Some("text_delta") => {
                                let text = delta["text"].as_str().unwrap_or("");
                                if !text.is_empty() {
                                    if let Some(id) = self.currents.get(&parent) {
                                        self.streamed.insert(id.clone());
                                    }
                                    out.push(Mapped::Event(AgentEvent::AssistantChunk {
                                        session_id,
                                        text: text.to_string(),
                                        parent_id: parent,
                                    }));
                                }
                            }
                            Some("thinking_delta") => {
                                let text = delta["thinking"].as_str().unwrap_or("");
                                if !text.is_empty() {
                                    out.push(Mapped::Event(AgentEvent::ReasoningChunk {
                                        session_id,
                                        text: text.to_string(),
                                        parent_id: parent,
                                    }));
                                }
                            }
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            Some("assistant") => {
                let id = message["message"]["id"].as_str().unwrap_or("").to_string();
                let streamed = self.streamed.contains(&id);
                for block in message["message"]["content"].as_array().into_iter().flatten() {
                    match block.get("type").and_then(Value::as_str) {
                        Some("tool_use") => out.push(Mapped::Event(AgentEvent::ToolCall {
                            session_id: session_id.clone(),
                            id: block["id"].as_str().unwrap_or("").to_string(),
                            name: block["name"].as_str().unwrap_or("tool").to_string(),
                            arguments: block.get("input").cloned().unwrap_or(Value::Null),
                            depth,
                            parent_id: parent.clone(),
                        })),
                        // Text not seen live (no partial messages): the whole block now.
                        Some("text") if !streamed => {
                            let text = block["text"].as_str().unwrap_or("");
                            if !text.is_empty() {
                                out.push(Mapped::Event(AgentEvent::AssistantChunk {
                                    session_id: session_id.clone(),
                                    text: text.to_string(),
                                    parent_id: parent.clone(),
                                }));
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("user") => {
                for block in message["message"]["content"].as_array().into_iter().flatten() {
                    if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                        continue;
                    }
                    let detail = text_of(&block["content"]);
                    let first = detail.lines().find(|line| !line.trim().is_empty()).unwrap_or("").trim();
                    let summary: String = first.chars().take(120).collect();
                    out.push(Mapped::Event(AgentEvent::ToolResult {
                        session_id: session_id.clone(),
                        id: block["tool_use_id"].as_str().unwrap_or("").to_string(),
                        ok: !block["is_error"].as_bool().unwrap_or(false),
                        summary,
                        detail: (!detail.is_empty()).then_some(detail),
                        depth,
                        parent_id: parent.clone(),
                        read_local: None,
                    }));
                }
            }
            Some("control_request") => {
                let request = &message["request"];
                let req_id = message["request_id"].as_str().unwrap_or("").to_string();
                if request.get("subtype").and_then(Value::as_str) == Some("can_use_tool") {
                    let input = request.get("input").cloned().unwrap_or(Value::Null);
                    if self.read_only {
                        out.push(Mapped::Reply(permission_reply(&req_id, false, &input)));
                    } else {
                        out.push(Mapped::Permission {
                            request_id: req_id,
                            tool: request["tool_name"].as_str().unwrap_or("tool").to_string(),
                            input,
                        });
                    }
                } else if !req_id.is_empty() {
                    out.push(Mapped::Reply(json!({
                        "type": "control_response",
                        "response": { "subtype": "error", "request_id": req_id, "error": "Unsupported control request" }
                    })));
                }
            }
            Some("control_response") => {
                let response = &message["response"];
                if response["subtype"] == "error" {
                    let err = response["error"]
                        .as_str()
                        .or_else(|| response["error"]["message"].as_str())
                        .unwrap_or("Setting request rejected");
                    out.push(Mapped::Event(AgentEvent::Notice {
                        session_id,
                        text: format!("Claude Code could not apply setting: {err}"),
                    }));
                } else {
                    let inner = response.get("response").unwrap_or(response);
                    if inner.get("models").is_some() {
                        out.push(Mapped::Initialized(inner.clone()));
                    }
                }
            }
            Some("result") => {
                if let Some(id) = message.get("session_id").and_then(Value::as_str) {
                    self.agent_session.get_or_insert_with(|| id.to_string());
                }
                if !self.model.is_empty() {
                    if let Some(usage) = message["modelUsage"].as_object() {
                        let entry = usage
                            .get(&self.model)
                            .or_else(|| (usage.len() == 1).then(|| usage.values().next()).flatten());
                        if let Some(window) = entry.and_then(|entry| entry["contextWindow"].as_u64()) {
                            self.windows.insert(self.model.clone(), window);
                        }
                    }
                }
                if let Some((tokens, output)) = context_of(&message) {
                    out.extend(self.context_items(tokens, output));
                }
                // The whole turn's tokens, for the chat's running total.
                let usage = &message["usage"];
                let count = |key: &str| usage[key].as_u64().unwrap_or(0);
                let (fresh, cache, output) = (
                    count("input_tokens") + count("cache_creation_input_tokens"),
                    count("cache_read_input_tokens"),
                    count("output_tokens"),
                );
                if fresh + cache + output > 0 {
                    out.push(Mapped::Event(AgentEvent::CallUsage {
                        session_id: session_id.clone(),
                        input: fresh,
                        cache,
                        output,
                        tps: None,
                    }));
                }
                // The turn's streamed text is done; the next turn's messages are new.
                self.streamed.clear();
                self.currents.clear();
                let mut text = message["result"].as_str().unwrap_or("").to_string();
                if text.trim().is_empty() {
                    if let Some(errors) = message["errors"].as_array() {
                        let joined: Vec<&str> = errors.iter().filter_map(Value::as_str).collect();
                        if !joined.is_empty() {
                            text = joined.join("; ");
                        }
                    }
                }
                let subtype = message["subtype"].as_str().unwrap_or("");
                let failed = message["is_error"].as_bool().unwrap_or(false);
                if failed && self.resumed && !self.saw_init && text.to_ascii_lowercase().contains("no conversation found") {
                    self.agent_session = None;
                }
                if failed && is_sign_in(&text, &message) {
                    out.push(Mapped::Event(AgentEvent::Error {
                        session_id,
                        message:
                            "Claude Code is not signed in. Open Claude Code once in a terminal, sign in, then try again."
                                .into(),
                        code: "bridge_sign_in".into(),
                    }));
                } else if failed || (subtype != "success" && !subtype.starts_with("error_max")) {
                    let message = if text.trim().is_empty() {
                        format!("Claude Code stopped with an error ({subtype}).")
                    } else {
                        text
                    };
                    out.push(Mapped::Event(AgentEvent::Error { session_id, message, code: "bridge_failed".into() }));
                } else {
                    out.push(Mapped::Event(AgentEvent::Completed {
                        session_id,
                        summary: text,
                        partial: subtype.starts_with("error_max"),
                    }));
                }
                // A bare /compact: its card lands under the reply it ends.
                if let Some(card) = self.pending_compact.take() {
                    out.push(Mapped::Event(card));
                }
                out.push(Mapped::Done);
            }
            _ => {}
        }
        out
    }
}

