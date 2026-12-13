//! Pi in RPC mode (`pi --mode rpc`): Pi's own JSON lines, not JSON-RPC.
//! Commands go in as `{id, type, ...}`, each answered by `{id, type:
//! "response", command, success, data | error}`; the session streams events
//! `{type, ...}` with no id. A prompt's work is over at `agent_settled`.
//!
//! Shapes from Pi 1.6.0's own docs (docs/rpc.md, rpc-commands.md, json.md,
//! rpc-extension-ui.md) and a probe of its real `get_state` and
//! `get_available_models` answers; the turn tests run against
//! `tests/fixtures/bridge/fake-pi.mjs`.
//!
//! Pi has no approvals and no plan or permission modes, so every approval
//! level starts it the same way. The only questions it asks come from its
//! extensions (`extension_ui_request` confirm or select): they become
//! permission cards, answered yes at once under Full access.

use std::collections::HashMap;
use std::io::{BufReader, Read, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

use super::claude::{BridgeModel, Mapped, PermissionMode, Selection};
use super::protocol::{read_line_lossy, Launch, Outgoing, Probe, Protocol};
use super::providers::{AuthInfo, Driver};
use crate::agent::AgentEvent;

/// Every thinking level Pi knows, in its own order (`EXTENDED_THINKING_LEVELS`).
const LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

pub fn new_protocol(driver: &Driver, session_id: &str) -> Result<Box<dyn Protocol>, String> {
    Ok(Box::new(PiProtocol::new(driver, session_id)))
}

/// A model's value in the picker: "provider/modelId" (the id itself may hold
/// slashes, the provider never does).
fn model_value(model: &Value) -> Option<String> {
    Some(format!("{}/{}", model["provider"].as_str()?, model["id"].as_str()?))
}

/// The thinking levels a model takes, by Pi's own rule
/// (`getSupportedThinkingLevels`): none without reasoning; a level the model
/// maps to null is left out; xhigh and max only when the model maps them.
fn efforts_of(model: &Value) -> Vec<String> {
    if !model["reasoning"].as_bool().unwrap_or(false) {
        return Vec::new();
    }
    let map = &model["thinkingLevelMap"];
    LEVELS
        .iter()
        .filter(|level| match map.get(**level) {
            Some(Value::Null) => false,
            Some(_) => true,
            None => !matches!(**level, "xhigh" | "max"),
        })
        .map(|level| level.to_string())
        .collect()
}

/// The models in a `get_available_models` answer. The current model takes
/// the levels Pi itself reported for it.
fn models_from(models: &Value, current: Option<&str>, current_levels: &[String]) -> Vec<BridgeModel> {
    models
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let value = model_value(model)?;
            let mut efforts = efforts_of(model);
            if current == Some(value.as_str()) && !current_levels.is_empty() && model["reasoning"] == true {
                efforts = current_levels.to_vec();
            }
            Some(BridgeModel {
                label: model["name"].as_str().filter(|name| !name.is_empty()).unwrap_or(&value).to_string(),
                description: model["provider"].as_str().unwrap_or("").to_string(),
                efforts,
                fast: false,
                value,
            })
        })
        .collect()
}

/// A command line with a fresh id.
fn command(kind: &str, fields: Value) -> Value {
    let mut line = json!({ "id": super::next_request_id(), "type": kind });
    if let (Some(line), Value::Object(fields)) = (line.as_object_mut(), fields) {
        line.extend(fields);
    }
    line
}

/// The commands that move Pi from the model and level it runs to `to`. The
/// level follows the model (Pi fits it to the model it is set for), so it is
/// sent again after any model change. No effort chosen keeps Pi's own.
fn selection_commands(model: Option<&str>, level: Option<&str>, to: &Selection) -> Vec<Value> {
    let mut out = Vec::new();
    let target = to.model.as_deref().filter(|value| !value.is_empty());
    let switch = target.filter(|value| Some(*value) != model);
    // Values come from `probe` as "provider/modelId"; one without a provider cannot be set.
    if let Some((provider, id)) = switch.and_then(|value| value.split_once('/')) {
        out.push(command("set_model", json!({ "provider": provider, "modelId": id })));
    }
    if let Some(wanted) = to.effort_level() {
        if !out.is_empty() || Some(wanted) != level {
            out.push(command("set_thinking_level", json!({ "level": wanted })));
        }
    }
    out
}

fn id_text(value: &Value) -> String {
    value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string())
}

/// The answer to an extension dialog: a confirm says yes or no; a select
/// takes its first option on yes; anything else is dismissed.
fn dialog_reply(input: &Value, allow: bool) -> Value {
    let id = &input["id"];
    match (input["method"].as_str(), allow) {
        (Some("confirm"), _) => json!({ "type": "extension_ui_response", "id": id, "confirmed": allow }),
        (Some("select"), true) if input["options"][0].is_string() => {
            json!({ "type": "extension_ui_response", "id": id, "value": input["options"][0] })
        }
        _ => json!({ "type": "extension_ui_response", "id": id, "cancelled": true }),
    }
}

/// The words in a message's or tool result's content.
fn text_of(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|block| block["type"] == "text")
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A missing sign-in or key, in the ways Pi's providers report one.
fn is_sign_in(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ["api key", "/login", "not logged in", "unauthorized", "authentication"].iter().any(|word| lower.contains(word))
}

/// Reads Pi's session events into transcript events, turn after turn.
pub struct PiMapper {
    session_id: String,
    /// Extension dialogs are answered yes at once under Full access.
    mode: PermissionMode,
    /// The model running, as "provider/modelId", for the context meter.
    model: String,
    /// Each model's window size seen so far, sent again with every context
    /// reading (the page forgets it when it reloads).
    windows: HashMap<String, u64>,
    /// Whether the assistant message streaming in sent its words as deltas.
    streamed: bool,
    /// The last words the agent said this turn, for the closing card.
    last_text: String,
    /// Why the turn failed, while its latest model call stands failed.
    failure: Option<String>,
}

impl PiMapper {
    pub fn new(session_id: &str) -> Self {
        Self {
            session_id: session_id.to_string(),
            mode: PermissionMode::Ask,
            model: String::new(),
            windows: HashMap::new(),
            streamed: false,
            last_text: String::new(),
            failure: None,
        }
    }

    /// A model object from Pi (`get_state`, `set_model`): the one running now.
    fn learn_model(&mut self, model: &Value) -> Vec<Mapped> {
        let Some(value) = model_value(model) else { return Vec::new() };
        self.model = value.clone();
        match model["contextWindow"].as_u64().filter(|window| *window > 0) {
            Some(window) => {
                self.windows.insert(value.clone(), window);
                vec![Mapped::Window { model: value, window }]
            }
            None => Vec::new(),
        }
    }

    /// A context reading, led by the model's window size when it is known.
    fn context_items(&self, tokens: u64, output: u64) -> Vec<Mapped> {
        let mut items = Vec::new();
        if let Some(&window) = self.windows.get(&self.model) {
            items.push(Mapped::Window { model: self.model.clone(), window });
        }
        items.push(Mapped::Event(AgentEvent::ContextTokens {
            session_id: self.session_id.clone(),
            model: self.model.clone(),
            tokens,
            system: 0,
            tools: 0,
            messages: tokens.saturating_sub(output),
            output,
        }));
        items
    }

    fn begin(&mut self) {
        self.streamed = false;
        self.last_text.clear();
        self.failure = None;
    }

    /// The turn is over: its closing card, then the end.
    fn finish(&mut self, aborted: bool) -> Vec<Mapped> {
        let session_id = self.session_id.clone();
        let event = match self.failure.take() {
            Some(message) if is_sign_in(&message) => AgentEvent::Error {
                session_id,
                message: "Pi has no sign-in for this model's company. Open pi in a terminal, type /login, then try again."
                    .into(),
                code: "bridge_sign_in".into(),
            },
            Some(message) => AgentEvent::Error { session_id, message, code: "bridge_failed".into() },
            None => AgentEvent::Completed { session_id, summary: std::mem::take(&mut self.last_text), partial: aborted },
        };
        vec![Mapped::Event(event), Mapped::Done]
    }

    /// One session event (anything but a response or `agent_settled`).
    fn event(&mut self, message: &Value) -> Vec<Mapped> {
        let session_id = self.session_id.clone();
        let mut out = Vec::new();
        match message["type"].as_str() {
            Some("message_start") if message["message"]["role"] == "assistant" => self.streamed = false,
            Some("message_update") => {
                let update = &message["assistantMessageEvent"];
                let text = update["delta"].as_str().unwrap_or("").to_string();
                if text.is_empty() {
                    return out;
                }
                match update["type"].as_str() {
                    Some("text_delta") => {
                        self.streamed = true;
                        out.push(Mapped::Event(AgentEvent::AssistantChunk { session_id, text, parent_id: None }));
                    }
                    Some("thinking_delta") => {
                        out.push(Mapped::Event(AgentEvent::ReasoningChunk { session_id, text, parent_id: None }));
                    }
                    _ => {}
                }
            }
            Some("message_end") if message["message"]["role"] == "assistant" => {
                let reply = &message["message"];
                let text = text_of(&reply["content"]);
                // Words not seen live (a provider that does not stream): the whole block now.
                if !self.streamed && !text.is_empty() {
                    out.push(Mapped::Event(AgentEvent::AssistantChunk {
                        session_id: session_id.clone(),
                        text: text.clone(),
                        parent_id: None,
                    }));
                }
                if !text.is_empty() {
                    self.last_text = text;
                }
                if let (Some(provider), Some(model)) = (reply["provider"].as_str(), reply["model"].as_str()) {
                    self.model = format!("{provider}/{model}");
                }
                let usage = &reply["usage"];
                let count = |key: &str| usage[key].as_u64().unwrap_or(0);
                let (input, cached, written, output) =
                    (count("input"), count("cacheRead"), count("cacheWrite"), count("output"));
                let tokens = input + cached + written + output;
                if tokens > 0 {
                    out.extend(self.context_items(tokens, output));
                    out.push(Mapped::Event(AgentEvent::CallUsage {
                        session_id,
                        input: input + written,
                        cache: cached,
                        output,
                        tps: None,
                    }));
                }
                self.failure = (reply["stopReason"] == "error").then(|| {
                    reply["errorMessage"]
                        .as_str()
                        .filter(|text| !text.trim().is_empty())
                        .unwrap_or("Pi's model call failed.")
                        .to_string()
                });
            }
            Some("tool_execution_start") => out.push(Mapped::Event(AgentEvent::ToolCall {
                session_id,
                id: message["toolCallId"].as_str().unwrap_or("").to_string(),
                name: message["toolName"].as_str().unwrap_or("tool").to_string(),
                arguments: message.get("args").cloned().unwrap_or(Value::Null),
                depth: 0,
                parent_id: None,
            })),
            // `tool_execution_update` carries partial output; the transcript
            // draws a tool's result once, at `tool_execution_end`.
            Some("tool_execution_end") => {
                let result = &message["result"];
                let detail = text_of(result.get("content").unwrap_or(result));
                let first = detail.lines().find(|line| !line.trim().is_empty()).unwrap_or("").trim();
                out.push(Mapped::Event(AgentEvent::ToolResult {
                    session_id,
                    id: message["toolCallId"].as_str().unwrap_or("").to_string(),
                    ok: !message["isError"].as_bool().unwrap_or(false),
                    summary: first.chars().take(120).collect(),
                    detail: (!detail.is_empty()).then_some(detail),
                    depth: 0,
                    parent_id: None,
                    read_local: None,
                }));
            }
            Some("auto_retry_start") => out.push(Mapped::Event(AgentEvent::Reconnecting {
                session_id,
                attempt: message["attempt"].as_u64().unwrap_or(1) as u32,
                wait_ms: message["delayMs"].as_u64().unwrap_or(0),
                reason: message["errorMessage"].as_str().unwrap_or("").to_string(),
                cause: "agent",
            })),
            Some("auto_retry_end") if message["success"] == false => {
                if let Some(error) = message["finalError"].as_str().filter(|text| !text.trim().is_empty()) {
                    self.failure = Some(error.to_string());
                }
            }
            Some("compaction_start") => out.push(Mapped::Event(AgentEvent::Notice {
                session_id,
                text: "Compacting the conversation...".into(),
            })),
            Some("compaction_end") => {
                let result = &message["result"];
                if result.is_object() {
                    out.push(Mapped::Event(AgentEvent::Compacted {
                        session_id,
                        dropped: 0,
                        summary: result["summary"].as_str().unwrap_or("").to_string(),
                        input_tokens: result["tokensBefore"].as_u64().unwrap_or(0),
                        output_tokens: result["estimatedTokensAfter"].as_u64().unwrap_or(0),
                    }));
                } else if let Some(error) = message["errorMessage"].as_str() {
                    out.push(Mapped::Event(AgentEvent::Notice {
                        session_id,
                        text: format!("Pi could not compact the conversation: {error}"),
                    }));
                }
            }
            Some("extension_ui_request") => out.extend(self.dialog(message)),
            _ => {}
        }
        out
    }

    /// An extension's request. Confirm and select are the agent waiting on a
    /// yes or no; input and editor ask for typing the chat cannot give, so
    /// they are dismissed; a notification becomes a note. Status, widget and
    /// title updates are for Pi's own screen.
    fn dialog(&mut self, request: &Value) -> Vec<Mapped> {
        let id_val = &request["id"];
        let id = id_text(id_val);
        if id.is_empty() || id_val.is_null() {
            return Vec::new();
        }
        match request["method"].as_str() {
            Some(method @ ("confirm" | "select")) => {
                let title = request["title"].as_str().filter(|title| !title.trim().is_empty());
                let raw_msg = request["message"].as_str().filter(|m| !m.trim().is_empty()).map(str::to_string);
                let message = match (method, raw_msg, request["options"][0].as_str()) {
                    ("select", Some(msg), Some(first)) => Some(format!("{msg} (picks: {first})")),
                    ("select", None, Some(first)) => Some(format!("Picks: {first}")),
                    (_, msg, _) => msg,
                };
                let input = json!({
                    "id": id_val,
                    "method": method,
                    "title": title,
                    "message": message,
                    "options": request["options"],
                });
                if self.mode == PermissionMode::ReadOnly {
                    return vec![Mapped::Reply(dialog_reply(&input, false))];
                }
                if self.mode == PermissionMode::Full && method == "confirm" {
                    return vec![Mapped::Reply(dialog_reply(&input, true))];
                }
                vec![Mapped::Permission {
                    request_id: format!("{}:{id}", self.session_id),
                    tool: title.unwrap_or("a Pi extension").to_string(),
                    input,
                }]
            }
            Some("input" | "editor") => vec![Mapped::Reply(dialog_reply(&json!({ "id": id_val }), false))],
            Some("notify") => request["message"]
                .as_str()
                .filter(|text| !text.trim().is_empty())
                .map(|text| Mapped::Event(AgentEvent::Notice { session_id: self.session_id.clone(), text: text.into() }))
                .into_iter()
                .collect(),
            _ => Vec::new(),
        }
    }
}

/// Pi's RPC mode, as a Bridge `Protocol`.
pub struct PiProtocol {
    /// The driver's arguments that start RPC mode.
    launch: Vec<String>,
    mapper: PiMapper,
    /// Pi's session file (its id when it has none), for `--session` after a
    /// restart: a path opens the same conversation whatever the folder.
    agent_session: Option<String>,
    /// The selection `start` applies once `get_state` answers.
    pending: Option<Selection>,
    opened_custom_model: bool,
    opened_custom_effort: bool,
    /// Commands still to send, each after the previous one's answer (Pi
    /// handles commands at once, and a level must follow its model).
    chain: Vec<Value>,
    /// The command whose answer sends the next in `chain`.
    waiting: Option<String>,
    /// The id the chat waits on, acked when the chain is done.
    ready: Option<String>,
    /// The `prompt` command not answered yet.
    prompt: Option<String>,
    /// A prompt's turn is running (until `agent_settled`).
    turn: bool,
    /// True after `abort` ends a turn before its delayed `agent_settled` arrives.
    stale_settled: bool,
    awaiting_start: bool,
    /// The `abort` sent during this turn.
    abort: Option<String>,
}

impl PiProtocol {
    pub fn new(driver: &Driver, session_id: &str) -> Self {
        Self {
            launch: driver.args.iter().map(|arg| arg.to_string()).collect(),
            mapper: PiMapper::new(session_id),
            agent_session: None,
            pending: None,
            opened_custom_model: false,
            opened_custom_effort: false,
            chain: Vec::new(),
            waiting: None,
            ready: None,
            prompt: None,
            turn: false,
            stale_settled: false,
            awaiting_start: false,
            abort: None,
        }
    }

    /// Send `commands` one after another; the chat waits for the last answer.
    fn chain(&mut self, mut commands: Vec<Value>) -> Outgoing {
        if commands.is_empty() {
            return Outgoing::default();
        }
        let first = commands.remove(0);
        let id = first["id"].as_str().unwrap_or("").to_string();
        self.chain = commands;
        self.waiting = Some(id.clone());
        self.ready = Some(id.clone());
        Outgoing { lines: vec![first], wait_for: vec![id] }
    }

    fn response(&mut self, response: &Value) -> Vec<Mapped> {
        let id = response["id"].as_str().unwrap_or("").to_string();
        let ok = response["success"].as_bool().unwrap_or(false);
        let error = response["error"].as_str().unwrap_or("no reason given").to_string();
        let command = response["command"].as_str().unwrap_or("");
        let data = &response["data"];
        let mut out = Vec::new();
        if ok && command == "get_state" {
            let session = data["sessionFile"].as_str().or(data["sessionId"].as_str()).filter(|value| !value.is_empty());
            if let Some(session) = session {
                self.agent_session = Some(session.to_string());
            }
            out.extend(self.mapper.learn_model(&data["model"]));
        }
        if ok && command == "set_model" {
            out.extend(self.mapper.learn_model(data));
        }

        if self.prompt.as_deref() == Some(id.as_str()) {
            self.prompt = None;
            if !ok {
                self.turn = false;
                self.awaiting_start = false;
                out.push(Mapped::Event(AgentEvent::Error {
                    session_id: self.mapper.session_id.clone(),
                    message: format!("Pi did not take the message: {error}"),
                    code: "bridge_failed".into(),
                }));
                out.push(Mapped::Done);
            } else if data["disposition"] == "handled" {
                // A command Pi ran by itself: no run follows.
                self.turn = false;
                self.awaiting_start = false;
                out.extend(self.mapper.finish(false));
            }
        } else if self.abort.as_deref() == Some(id.as_str()) {
            // Pi answers an abort once it is idle; guard against late agent_settled.
            self.abort = None;
            if self.turn {
                self.turn = false;
                self.awaiting_start = false;
                self.stale_settled = true;
                out.push(Mapped::Done);
            }
        } else if self.waiting.as_deref() == Some(id.as_str()) {
            self.waiting = None;
            if !ok && command != "set_thinking_level" {
                self.chain.clear();
                let ready = self.ready.take();
                let message = if command == "set_model" {
                    format!("Pi could not switch to that model ({error}). Pick another model, then try again.")
                } else {
                    format!("Pi did not start properly ({error}). Run `pi` once in a terminal to check it, then try again.")
                };
                out.push(Mapped::Fatal(message));
                out.extend(ready.map(Mapped::Ack));
                return out;
            }
            if command == "get_state" {
                if let Some(selection) = self.pending.take() {
                    let model = model_value(&data["model"]);
                    self.chain = selection_commands(model.as_deref(), data["thinkingLevel"].as_str(), &selection);
                }
            }
            if self.chain.is_empty() {
                out.extend(self.ready.take().map(Mapped::Ack));
            } else {
                let next = self.chain.remove(0);
                self.waiting = next["id"].as_str().map(str::to_string);
                out.push(Mapped::Reply(next));
            }
        }
        out
    }
}

impl Protocol for PiProtocol {
    fn args(&self, resume: Option<&str>, mode: PermissionMode, _selection: &Selection) -> Vec<String> {
        let mut args = self.launch.clone();
        if matches!(mode, PermissionMode::Plan | PermissionMode::ReadOnly) {
            args.push("--tools".into());
            args.push("read,grep,find,ls".into());
        }
        if mode == PermissionMode::ReadOnly {
            args.push("--no-mcp".into());
        }
        if let Some(session) = resume.map(str::trim).filter(|session| !session.is_empty()) {
            args.push("--session".into());
            args.push(session.to_string());
        }
        args
    }

    fn start(&mut self, _cwd: &Path, _resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Outgoing {
        self.mapper.mode = mode;
        self.pending = Some(selection.clone());
        self.opened_custom_model = selection.model.as_deref().is_some_and(|m| !m.is_empty());
        self.opened_custom_effort = selection.effort_level().is_some();
        self.chain(vec![command("get_state", json!({}))])
    }

    fn line(&mut self, line: &str) -> Vec<Mapped> {
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
            return Vec::new();
        };
        match message["type"].as_str() {
            Some("response") => self.response(&message),
            Some("agent_start") => {
                self.awaiting_start = false;
                self.stale_settled = false;
                Vec::new()
            }
            Some("agent_settled") if self.turn => {
                if self.awaiting_start && self.stale_settled {
                    self.stale_settled = false;
                    return Vec::new();
                }
                self.turn = false;
                self.awaiting_start = false;
                self.mapper.finish(message["aborted"].as_bool().unwrap_or(false))
            }
            // A run an extension started outside the chat's turn.
            Some("agent_settled") => {
                self.stale_settled = false;
                Vec::new()
            }
            _ => self.mapper.event(&message),
        }
    }

    fn change(&mut self, from: &Selection, to: &Selection) -> Outgoing {
        let model = from.model.as_deref().filter(|value| !value.is_empty());
        let commands = selection_commands(model, from.effort_level(), to);
        self.chain(commands)
    }

    fn needs_restart(&self, from: &Selection, to: &Selection) -> bool {
        let cleared_model = (self.opened_custom_model || from.model.as_deref().is_some_and(|m| !m.is_empty()))
            && to.model.as_deref().unwrap_or("").is_empty();
        let cleared_effort = (self.opened_custom_effort || from.effort_level().is_some())
            && to.effort_level().is_none()
            && to.model == from.model;
        cleared_model || cleared_effort
    }

    fn turn(&mut self, prompt: &str, _selection: &Selection) -> Vec<Value> {
        self.mapper.begin();
        self.turn = true;
        self.awaiting_start = true;
        self.abort = None;
        let line = command("prompt", json!({ "message": prompt }));
        self.prompt = line["id"].as_str().map(str::to_string);
        vec![line]
    }

    fn interrupt(&mut self) -> Vec<Value> {
        let line = command("abort", json!({}));
        self.abort = line["id"].as_str().map(str::to_string);
        vec![line]
    }

    fn permission_reply(&mut self, _request_id: &str, allow: bool, input: &Value) -> Value {
        dialog_reply(input, allow)
    }

    fn agent_session(&self) -> Option<String> {
        self.agent_session.clone()
    }
}

/// Ask Pi which models it offers and their thinking levels (free reads, no
/// session saved), then end it. Pi signs in per company, so a Pi that starts
/// with a model counts as signed in; one with no model at all is not.
pub fn probe(driver: &Driver, launch: &Launch) -> Result<Probe> {
    let mut child = super::command_for(launch.program, launch.prefix)
        .args(driver.args)
        .arg("--no-session")
        .args(launch.extra_args)
        .envs(launch.env.iter().map(|(name, value)| (name, value)))
        .current_dir(launch.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("start Pi")?;
    let stdout = child.stdout.take().context("Pi stdout")?;
    let mut stderr = child.stderr.take().context("Pi stderr")?;
    let mut stdin = child.stdin.take().context("Pi stdin")?;
    let (send, receive) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(line)) = read_line_lossy(&mut reader, 8 * 1024 * 1024) {
            let Ok(message) = serde_json::from_str::<Value>(line.trim()) else { continue };
            if message["type"] == "response" && send.send(message).is_err() {
                return;
            }
        }
    });
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });
    for (id, kind) in [("state", "get_state"), ("models", "get_available_models"), ("levels", "get_available_thinking_levels")] {
        let _ = writeln!(stdin, "{}", json!({ "id": id, "type": kind }));
    }
    let _ = stdin.flush();
    // Pi refreshes its model catalog at start (up to 15 s) before it answers.
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut answers: HashMap<String, Value> = HashMap::new();
    while answers.len() < 3 {
        let Ok(answer) = receive.recv_timeout(deadline.saturating_duration_since(Instant::now())) else { break };
        if let Some(id) = answer["id"].as_str() {
            answers.insert(id.to_string(), answer);
        }
    }
    drop(stdin);
    crate::tools::kill_tree(&mut child);
    let errors = errors.join().unwrap_or_default();

    let answered = |id: &str| answers.get(id).filter(|answer| answer["success"] == true).map(|answer| &answer["data"]);
    let Some(state) = answered("state") else {
        if errors.contains("No models available") {
            return Ok(Probe { auth: AuthInfo { status: "unauthenticated".into(), label: None }, ..Probe::default() });
        }
        bail!("Pi did not answer in time. Run `pi` once in a terminal to check it starts, then check again.");
    };
    let current = model_value(&state["model"]);
    let levels: Vec<String> = answered("levels")
        .and_then(|data| data["levels"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|level| level.as_str().map(str::to_string))
        .collect();
    let models = answered("models").map(|data| models_from(&data["models"], current.as_deref(), &levels)).unwrap_or_default();
    let auth = if current.is_none() && models.is_empty() {
        AuthInfo { status: "unauthenticated".into(), label: None }
    } else {
        AuthInfo { status: "authenticated".into(), label: Some("pi".into()) }
    };
    Ok(Probe { models, auth, ..Probe::default() })
}

