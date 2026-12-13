
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};

use super::claude::{BridgeModel, Mapped, PermissionMode, Selection};
use super::protocol::{path_inside_project, read_line_lossy, Launch, Outgoing, Probe, Protocol};
use super::providers::{AuthInfo, Driver};
use crate::agent::AgentEvent;

pub fn new_protocol(driver: &Driver, session_id: &str) -> Result<Box<dyn Protocol>, String> {
    Ok(Box::new(AcpProtocol::new(driver, session_id)))
}

/// What an answer the agent owes us is for.
enum Pending {
    Initialize,
    /// `session/new`, or `session/load` when `load`.
    Session { load: bool },
    /// A model, effort or mode request, kept to update what we know on success.
    Setting { step: Step, method: String, params: Value },
    Prompt,
}

/// One thing the session may need set before a prompt.
#[derive(Clone, Copy, PartialEq)]
enum Step {
    Model,
    Effort,
    Mode,
}

/// One chat's conversation with an ACP agent.
pub struct AcpProtocol {
    /// The chat's id, on every event.
    chat: String,
    name: &'static str,
    args: Vec<String>,
    /// The address of this app's own tools (side panel, Device tab), put in every session.
    mcp_url: Option<String>,
    next_id: u64,
    pending: HashMap<String, Pending>,
    cwd: PathBuf,
    resume: Option<String>,
    mode: PermissionMode,
    selection: Selection,
    opened_custom_model: bool,
    /// The id the chat waits on (`Outgoing::wait_for`), acked once the steps are done.
    ready: Option<String>,
    steps: Vec<Step>,
    /// A loaded session replays its history first: none of it reaches the chat.
    loading: bool,
    /// The `initialize` answer.
    init: Value,
    /// The agent's own session id.
    session: Option<String>,
    /// The session's `models`, `modes` and `configOptions`, kept current.
    models: Value,
    modes: Value,
    config: Vec<Value>,
    /// Each model's window size seen so far.
    windows: HashMap<String, u64>,
    /// The plan name an agent tells with its session (Antigravity's tier).
    label: Option<String>,
    /// The agent said it is not signed in.
    signed_out: bool,
    /// The turn's reply so far, for its summary.
    text: String,
    started: HashSet<String>,
    finished_tools: HashSet<String>,
    plans: u64,
}

fn text_of(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

fn id_text(id: &Value) -> String {
    id.as_str().map(str::to_string).unwrap_or_else(|| id.to_string())
}

/// A mode or option name boiled down for matching: Copilot's URL ids by their
/// `#fragment`, case, dashes and spaces ignored ("Accept edits" = "accept-edits").
fn norm(text: &str) -> String {
    let tail = text.rsplit('#').next().unwrap_or(text);
    tail.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
}

/// A select option's choices as (value, name, description), groups flattened.
fn choices(option: &Value) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for entry in option["options"].as_array().into_iter().flatten() {
        if entry["options"].is_array() {
            out.extend(choices(entry));
        } else if let Some(value) = entry["value"].as_str() {
            let name = entry["name"].as_str().unwrap_or(value);
            out.push((value.to_string(), name.to_string(), text_of(&entry["description"]).to_string()));
        }
    }
    out
}

fn find<'a>(config: &'a [Value], pick: impl Fn(&Value) -> bool) -> Option<&'a Value> {
    config.iter().find(|option| pick(option))
}

fn model_option(config: &[Value]) -> Option<&Value> {
    find(config, |option| option["id"] == "model" || option["category"] == "model")
}

fn effort_option(config: &[Value]) -> Option<&Value> {
    find(config, |option| option["category"] == "thought_level")
}

fn mode_option(config: &[Value]) -> Option<&Value> {
    find(config, |option| option["category"] == "mode" || option["id"] == "mode")
}

/// The models an agent offers: its model option's choices (they pair with
/// its effort option), else its `availableModels` (Grok also lists them in
/// `initialize`). Efforts are a model's own `reasoningEfforts` when it lists
/// them, else the effort option's levels.
/// shortcut: the effort option is the current model's (Copilot shows one only
/// for models that think), so every model gets those levels; a level a model
/// lacks is refused by the agent and the turn runs at its default.
pub fn models_from(config: &[Value], models: &Value, init: &Value) -> Vec<BridgeModel> {
    let available: Vec<&Value> = models["availableModels"]
        .as_array()
        .or_else(|| init["_meta"]["modelState"]["availableModels"].as_array())
        .into_iter()
        .flatten()
        .collect();
    let shared: Vec<String> = effort_option(config)
        .map(choices)
        .unwrap_or_default()
        .into_iter()
        .map(|(value, _, _)| value)
        .filter(|value| value != "default")
        .collect();
    let listed = |id: &str| available.iter().find(|model| model["modelId"] == id).copied();
    let efforts = |id: &str| {
        listed(id)
            .and_then(|model| model["_meta"]["reasoningEfforts"].as_array())
            .map(|levels| levels.iter().filter_map(|level| level["value"].as_str().map(str::to_string)).collect())
            .unwrap_or_else(|| shared.clone())
    };
    if let Some(option) = model_option(config) {
        return choices(option)
            .into_iter()
            .map(|(value, label, description)| BridgeModel {
                description: if description.is_empty() {
                    listed(&value).map(|model| text_of(&model["description"]).to_string()).unwrap_or_default()
                } else {
                    description
                },
                efforts: efforts(&value),
                fast: false,
                label,
                value,
            })
            .collect();
    }
    available
        .iter()
        .filter_map(|model| {
            let value = model["modelId"].as_str()?.to_string();
            Some(BridgeModel {
                label: model["name"].as_str().unwrap_or(&value).to_string(),
                description: text_of(&model["description"]).to_string(),
                efforts: efforts(&value),
                fast: false,
                value,
            })
        })
        .collect()
}

/// A sign-in refusal: ACP's "auth required" code, or words that say so.
fn is_auth(error: &Value) -> bool {
    let message = text_of(&error["message"]).to_ascii_lowercase();
    error["code"].as_i64() == Some(-32000)
        || [
            "not authenticated",
            "unauthenticated",
            "authentication required",
            "authentication failed",
            "unauthorized",
            "login required",
            "sign in",
            "log in",
            "invalid api key",
            "401",
        ]
        .iter()
        .any(|word| message.contains(word))
}

/// The option to pick from a permission request, by the first kind offered.
fn option_of(options: &Value, kinds: &[&str]) -> Option<String> {
    let list = options.as_array()?;
    kinds.iter().find_map(|kind| {
        list.iter().find(|option| option["kind"] == *kind).and_then(|option| option["optionId"].as_str()).map(str::to_string)
    })
}

fn outcome(id: &Value, option: Option<String>) -> Value {
    let outcome = match option {
        Some(option) => json!({ "outcome": "selected", "optionId": option }),
        None => json!({ "outcome": "cancelled" }),
    };
    json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": outcome } })
}

/// What a tool step showed: its text content, the files it changed, or its raw output.
fn tool_detail(update: &Value) -> String {
    let mut parts = Vec::new();
    for item in update["content"].as_array().into_iter().flatten() {
        match item["type"].as_str() {
            Some("content") => parts.push(text_of(&item["content"]["text"]).to_string()),
            Some("diff") => parts.push(format!("Changed {}", text_of(&item["path"]))),
            _ => {}
        }
    }
    let joined = parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n");
    if !joined.is_empty() {
        return joined;
    }
    match &update["rawOutput"] {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

impl AcpProtocol {
    pub fn new(driver: &Driver, session_id: &str) -> Self {
        Self {
            chat: session_id.to_string(),
            name: driver.name,
            args: driver.args.iter().map(|arg| arg.to_string()).collect(),
            mcp_url: None,
            next_id: 0,
            pending: HashMap::new(),
            cwd: PathBuf::new(),
            resume: None,
            mode: PermissionMode::Ask,
            selection: Selection::default(),
            opened_custom_model: false,
            ready: None,
            steps: Vec::new(),
            loading: false,
            init: Value::Null,
            session: None,
            models: Value::Null,
            modes: Value::Null,
            config: Vec::new(),
            windows: HashMap::new(),
            label: None,
            signed_out: false,
            text: String::new(),
            started: HashSet::new(),
            finished_tools: HashSet::new(),
            plans: 0,
        }
    }

    /// The MCP servers a session opens with: this app's own tools, when the agent
    /// says it reaches HTTP ones (`mcpCapabilities`). The others get none.
    fn mcp_servers(&self) -> Value {
        let http = self.init["agentCapabilities"]["mcpCapabilities"]["http"] == true;
        match &self.mcp_url {
            Some(url) if http => json!([{ "type": "http", "name": super::helper::SERVER, "url": url, "headers": [] }]),
            _ => json!([]),
        }
    }

    /// The models this agent offers, from what its handshake said.
    pub fn models(&self) -> Vec<BridgeModel> {
        let mut models = models_from(&self.config, &self.models, &self.init);
        if self.name == "DeepSeek" {
            for model in &mut models {
                if let Some(rest) = model.label.strip_prefix("deepseek/") {
                    model.label = rest.to_string();
                }
            }
        }
        models
    }

    fn request(&mut self, method: &str, params: Value, pending: Pending) -> Value {
        self.next_id += 1;
        self.pending.insert(self.next_id.to_string(), pending);
        json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params })
    }

    fn current_model(&self) -> String {
        model_option(&self.config)
            .map(|option| text_of(&option["currentValue"]))
            .unwrap_or_else(|| text_of(&self.models["currentModelId"]))
            .to_string()
    }

    fn sign_in_message(&self) -> String {
        if self.name == "DeepSeek" {
            return "DeepSeek is not signed in. Use Sign in under Providers to add your DeepSeek API key, then try again.".into();
        }
        let methods = self.init["authMethods"].as_array().cloned().unwrap_or_default();
        let quoted = methods.iter().find_map(|method| text_of(&method["description"]).split('`').nth(1).map(str::to_string));
        let terminal = methods.iter().find_map(|method| {
            let auth = &method["_meta"]["terminal-auth"];
            // Split on both slashes: an agent reports its own OS's path form.
            let name = auth["command"].as_str()?.rsplit(['/', '\\']).next()?;
            let program = Path::new(name).file_stem()?.to_string_lossy().into_owned();
            let args: Vec<&str> = auth["args"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            Some(std::iter::once(program.as_str()).chain(args).collect::<Vec<_>>().join(" "))
        });
        match quoted.filter(|command| !command.trim().is_empty()).or(terminal) {
            Some(command) => format!("{} is not signed in. Run `{command}` in a terminal, then try again.", self.name),
            None => format!("{} is not signed in. Open it once in a terminal and sign in, then try again.", self.name),
        }
    }

    /// The handshake failed: the turn ends with `message`, and whoever waits
    /// on the session stops waiting.
    fn fatal(&mut self, message: String) -> Vec<Mapped> {
        let mut out = vec![Mapped::Fatal(message)];
        out.extend(self.ready.take().map(Mapped::Ack));
        out
    }

    /// The mode the app's approval level asks for, as one the agent offers:
    /// its plan, auto-edit or yolo mode, or back to its default.
    fn mode_request(&self, session: &str) -> Option<(&'static str, Value)> {
        let wanted: &[&str] = match self.mode {
            PermissionMode::Ask => &["default", "agent", "build"],
            PermissionMode::Auto => &["autoedit", "acceptedits"],
            PermissionMode::Full => &["yolo", "bypasspermissions", "fullaccess"],
            PermissionMode::Plan | PermissionMode::ReadOnly => &["plan"],
        };
        let pick = |list: &[(String, String)], target: &[&str]| {
            target.iter().find_map(|want| {
                list.iter().find(|(id, name)| norm(id) == *want || norm(name) == *want).map(|(id, _)| id.clone())
            })
        };
        let pick_mode = |list: &[(String, String)], current: &str| -> Option<String> {
            if let Some(id) = pick(list, wanted) {
                return (current != id).then_some(id);
            }
            if matches!(self.mode, PermissionMode::Plan | PermissionMode::ReadOnly)
                && ["autoedit", "acceptedits", "yolo", "bypasspermissions", "fullaccess"]
                    .contains(&norm(current).as_str())
            {
                return pick(list, &["default", "agent", "build"]);
            }
            None
        };
        if let Some(listed) = self.modes["availableModes"].as_array().filter(|list| !list.is_empty()) {
            let list: Vec<(String, String)> = listed
                .iter()
                .filter_map(|mode| Some((mode["id"].as_str()?.to_string(), text_of(&mode["name"]).to_string())))
                .collect();
            let id = pick_mode(&list, text_of(&self.modes["currentModeId"]))?;
            return Some(("session/set_mode", json!({ "sessionId": session, "modeId": id })));
        }
        let option = mode_option(&self.config)?;
        let list: Vec<(String, String)> = choices(option).into_iter().map(|(value, name, _)| (value, name)).collect();
        let id = pick_mode(&list, text_of(&option["currentValue"]))?;
        Some(("session/set_config_option", json!({ "sessionId": session, "configId": option["id"], "value": id })))
    }

    /// The request one step needs, or None when the session already has it.
    fn step_request(&self, step: Step) -> Option<(&'static str, Value)> {
        let session = self.session.as_deref()?;
        match step {
            Step::Model => {
                let want = self.selection.model.as_deref().filter(|model| !model.is_empty())?;
                if self.current_model() == want {
                    return None;
                }
                if let Some(option) = model_option(&self.config) {
                    return Some((
                        "session/set_config_option",
                        json!({ "sessionId": session, "configId": option["id"], "value": want }),
                    ));
                }
                self.models["availableModels"]
                    .is_array()
                    .then(|| ("session/set_model", json!({ "sessionId": session, "modelId": want })))
            }
            Step::Effort => {
                let option = effort_option(&self.config)?;
                if let Some(want) = self.selection.effort_level() {
                    if option["currentValue"] == want {
                        return None;
                    }
                    Some(("session/set_config_option", json!({ "sessionId": session, "configId": option["id"], "value": want })))
                } else {
                    let default_val = choices(option)
                        .into_iter()
                        .find(|(v, n, _)| norm(v) == "default" || norm(n) == "default")
                        .map(|(v, _, _)| v)?;
                    if option["currentValue"] == default_val {
                        return None;
                    }
                    Some(("session/set_config_option", json!({ "sessionId": session, "configId": option["id"], "value": default_val })))
                }
            }
            Step::Mode => self.mode_request(session),
        }
    }

    /// Send the next step's request, one at a time (a new model can bring
    /// its own effort option); ack the wait once none is left.
    fn advance(&mut self) -> Vec<Mapped> {
        while !self.steps.is_empty() {
            let step = self.steps.remove(0);
            if let Some((method, params)) = self.step_request(step) {
                let line = self.request(method, params.clone(), Pending::Setting { step, method: method.into(), params });
                return vec![Mapped::Reply(line)];
            }
        }
        self.ready.take().map(Mapped::Ack).into_iter().collect()
    }

    /// Keep what a setting request changed, when the agent took it.
    fn took(&mut self, method: &str, params: &Value, result: &Value) {
        match method {
            "session/set_model" => self.models["currentModelId"] = params["modelId"].clone(),
            "session/set_mode" => self.modes["currentModeId"] = params["modeId"].clone(),
            _ => {
                if let Some(config) = result["configOptions"].as_array() {
                    self.config = config.clone();
                } else if let Some(option) = self.config.iter_mut().find(|option| option["id"] == params["configId"]) {
                    option["currentValue"] = params["value"].clone();
                }
            }
        }
    }

    /// Keep a session answer's models, modes and options, and the window sizes it tells.
    fn read_session(&mut self, result: &Value) {
        if result["models"].is_object() {
            self.models = result["models"].clone();
        }
        if result["modes"].is_object() {
            self.modes = result["modes"].clone();
        }
        if let Some(config) = result["configOptions"].as_array() {
            self.config = config.clone();
        }
        if let Some(tier) = result["_meta"]["antigravity"]["tier"]["name"].as_str() {
            self.label = Some(tier.to_string());
        }
        let listed = [&self.models["availableModels"], &self.init["_meta"]["modelState"]["availableModels"]];
        for model in listed.into_iter().filter_map(Value::as_array).flatten() {
            if let (Some(id), Some(window)) = (model["modelId"].as_str(), model["_meta"]["totalContextTokens"].as_u64()) {
                self.windows.insert(id.to_string(), window);
            }
        }
    }

    fn response(&mut self, message: &Value) -> Vec<Mapped> {
        let Some(pending) = self.pending.remove(&id_text(&message["id"])) else {
            return Vec::new();
        };
        let error = message.get("error").filter(|error| !error.is_null());
        let result = &message["result"];
        match pending {
            Pending::Initialize => {
                if let Some(error) = error {
                    return self.fatal(format!("{} could not start: {}", self.name, text_of(&error["message"])));
                }
                self.init = result.clone();
                let resume = self.resume.clone().filter(|_| result["agentCapabilities"]["loadSession"] == true);
                let servers = self.mcp_servers();
                let params = |session: Option<&str>| {
                    let mut params = json!({ "cwd": self.cwd, "mcpServers": servers });
                    if let Some(session) = session {
                        params["sessionId"] = json!(session);
                    }
                    params
                };
                let line = match resume {
                    Some(id) => {
                        self.loading = true;
                        self.request("session/load", params(Some(&id)), Pending::Session { load: true })
                    }
                    None => self.request("session/new", params(None), Pending::Session { load: false }),
                };
                vec![Mapped::Reply(line)]
            }
            Pending::Session { load } => {
                self.loading = false;
                if let Some(error) = error {
                    if is_auth(error) {
                        self.signed_out = true;
                        let message = self.sign_in_message();
                        return self.fatal(message);
                    }
                    if load {
                        // The saved conversation is gone: go on in a new one.
                        self.resume = None;
                        let params = json!({ "cwd": self.cwd, "mcpServers": self.mcp_servers() });
                        return vec![Mapped::Reply(self.request("session/new", params, Pending::Session { load: false }))];
                    }
                    return self.fatal(format!("{} could not open a session: {}", self.name, text_of(&error["message"])));
                }
                let session_id = if load {
                    self.resume.clone()
                } else {
                    result["sessionId"].as_str().filter(|id| !id.is_empty()).map(str::to_string)
                };
                let Some(session_id) = session_id else {
                    return self.fatal(format!("{} did not return a session id.", self.name));
                };
                self.session = Some(session_id);
                self.read_session(result);
                self.steps = vec![Step::Model, Step::Effort, Step::Mode];
                self.advance()
            }
            Pending::Setting { step, method, params } => {
                if let Some(error) = error {
                    if step == Step::Mode && matches!(self.mode, PermissionMode::Ask | PermissionMode::Plan | PermissionMode::ReadOnly) {
                        self.steps.clear();
                        return self.fatal(format!(
                            "{} could not set the approval mode: {}",
                            self.name,
                            text_of(&error["message"])
                        ));
                    }
                } else {
                    self.took(&method, &params, result);
                }
                self.advance()
            }
            Pending::Prompt => self.end_turn(error, result),
        }
    }

    /// The prompt's answer: the turn is over.
    fn end_turn(&mut self, error: Option<&Value>, result: &Value) -> Vec<Mapped> {
        let session_id = self.chat.clone();
        let mut out = Vec::new();
        let usage = &result["usage"];
        let count = |key: &str| usage[key].as_u64().unwrap_or(0);
        let (input, cache, output) = (count("inputTokens"), count("cachedReadTokens"), count("outputTokens"));
        if input + cache + output > 0 {
            out.push(Mapped::Event(AgentEvent::CallUsage { session_id: session_id.clone(), input, cache, output, tps: None }));
        }
        let summary = std::mem::take(&mut self.text);
        self.started.clear();
        self.finished_tools.clear();
        let stop = text_of(&result["stopReason"]);
        let event = match error {
            Some(error) if is_auth(error) => {
                AgentEvent::Error { session_id, message: self.sign_in_message(), code: "bridge_sign_in".into() }
            }
            Some(error) => {
                let text = text_of(&error["message"]);
                let message = if text.trim().is_empty() {
                    format!("{} stopped with an error.", self.name)
                } else {
                    text.to_string()
                };
                AgentEvent::Error { session_id, message, code: "bridge_failed".into() }
            }
            None if stop == "refusal" => AgentEvent::Error {
                session_id,
                message: format!("{} refused to answer this request.", self.name),
                code: "bridge_failed".into(),
            },
            None => AgentEvent::Completed {
                session_id,
                summary,
                partial: matches!(stop, "max_tokens" | "max_turn_requests" | "cancelled"),
            },
        };
        out.push(Mapped::Event(event));
        out.push(Mapped::Done);
        out
    }

    /// Whether a permission request only edits files inside the project
    /// (approved on its own under "Approve for me").
    fn edits_in_project(&self, call: &Value) -> bool {
        let locations = call["locations"].as_array().cloned().unwrap_or_default();
        call["kind"] == "edit"
            && !locations.is_empty()
            && locations
                .iter()
                .all(|location| location["path"].as_str().is_some_and(|p| path_inside_project(&self.cwd, p)))
    }

    /// A request from the agent. Only permission is a client method this
    /// chat answers; any other (files, terminals) is refused at once, so the
    /// agent never waits on it.
    fn agent_request(&mut self, method: &str, message: &Value) -> Vec<Mapped> {
        let id = &message["id"];
        if method != "session/request_permission" {
            return vec![Mapped::Reply(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("{method} is not offered by this app") }
            }))];
        }
        let params = &message["params"];
        let call = &params["toolCall"];
        let options = &params["options"];
        if self.mode == PermissionMode::ReadOnly {
            return vec![Mapped::Reply(outcome(id, None))];
        }
        if self.mode == PermissionMode::Plan
            && matches!(call["kind"].as_str(), Some("edit" | "delete" | "move" | "execute"))
        {
            return vec![Mapped::Reply(outcome(id, option_of(options, &["reject_once", "reject_always"])))];
        }
        if self.mode == PermissionMode::Full {
            return vec![Mapped::Reply(outcome(id, option_of(options, &["allow_always", "allow_once"])))];
        }
        if self.mode == PermissionMode::Auto && self.edits_in_project(call) {
            return vec![Mapped::Reply(outcome(id, option_of(options, &["allow_once"])))];
        }
        // The card reads its words from the tool's kind and its file or command.
        let tool = match call["kind"].as_str() {
            Some("edit" | "delete" | "move") => "Edit".to_string(),
            Some("execute") => "Bash".to_string(),
            Some("fetch") => "WebFetch".to_string(),
            _ => call["title"].as_str().filter(|title| !title.is_empty()).unwrap_or("a tool").to_string(),
        };
        let mut input = call["rawInput"].as_object().cloned().unwrap_or_default();
        if !input.contains_key("path") {
            if let Some(path) = call["locations"][0]["path"].as_str() {
                input.insert("path".into(), json!(path));
            }
        }
        if !input.contains_key("command") && call["kind"] == "execute" {
            input.insert("command".into(), call["title"].clone());
        }
        input.insert("acp_rpc_id".into(), id.clone());
        input.insert("acp_options".into(), options.clone());
        vec![Mapped::Permission { request_id: format!("{}:{}", self.chat, id_text(id)), tool, input: Value::Object(input) }]
    }

    fn tool_result(&self, id: &str, update: &Value) -> Mapped {
        let detail = tool_detail(update);
        let first = detail.lines().find(|line| !line.trim().is_empty()).unwrap_or("").trim();
        Mapped::Event(AgentEvent::ToolResult {
            session_id: self.chat.clone(),
            id: id.to_string(),
            ok: update["status"] == "completed",
            summary: first.chars().take(120).collect(),
            detail: (!detail.is_empty()).then_some(detail),
            depth: 0,
            parent_id: None,
            read_local: None,
        })
    }

    fn tool_call(&mut self, id: &str, update: &Value) -> Mapped {
        self.started.insert(id.to_string());
        let name = [&update["title"], &update["kind"]]
            .into_iter()
            .filter_map(Value::as_str)
            .find(|name| !name.is_empty())
            .unwrap_or("tool");
        Mapped::Event(AgentEvent::ToolCall {
            session_id: self.chat.clone(),
            id: id.to_string(),
            name: name.to_string(),
            arguments: update.get("rawInput").filter(|input| !input.is_null()).cloned().unwrap_or_else(|| json!({})),
            depth: 0,
            parent_id: None,
        })
    }

    /// A context reading, led by the model's window size when it is known.
    fn context(&self, tokens: u64) -> Vec<Mapped> {
        let model = self.current_model();
        let mut out = Vec::new();
        if let Some(&window) = self.windows.get(&model) {
            out.push(Mapped::Window { model: model.clone(), window });
        }
        out.push(Mapped::Event(AgentEvent::ContextTokens {
            session_id: self.chat.clone(),
            model,
            tokens,
            system: 0,
            tools: 0,
            messages: tokens,
            output: 0,
        }));
        out
    }

    fn update(&mut self, params: &Value) -> Vec<Mapped> {
        let other = self.session.as_deref().is_some_and(|session| params["sessionId"] != session);
        if self.loading || other {
            return Vec::new();
        }
        let update = &params["update"];
        let session_id = self.chat.clone();
        let chunk = text_of(&update["content"]["text"]).to_string();
        match update["sessionUpdate"].as_str().unwrap_or("") {
            "agent_message_chunk" if !chunk.is_empty() => {
                self.text.push_str(&chunk);
                vec![Mapped::Event(AgentEvent::AssistantChunk { session_id, text: chunk, parent_id: None })]
            }
            "agent_thought_chunk" if !chunk.is_empty() => {
                vec![Mapped::Event(AgentEvent::ReasoningChunk { session_id, text: chunk, parent_id: None })]
            }
            "tool_call" => {
                let id = text_of(&update["toolCallId"]).to_string();
                let mut out = vec![self.tool_call(&id, update)];
                if matches!(update["status"].as_str(), Some("completed" | "failed"))
                    && self.finished_tools.insert(id.clone())
                {
                    out.push(self.tool_result(&id, update));
                }
                out
            }
            "tool_call_update" => {
                let id = text_of(&update["toolCallId"]).to_string();
                let mut out = Vec::new();
                if !self.started.contains(&id) {
                    out.push(self.tool_call(&id, update));
                }
                if matches!(update["status"].as_str(), Some("completed" | "failed"))
                    && self.finished_tools.insert(id.clone())
                {
                    out.push(self.tool_result(&id, update));
                }
                out
            }
            // The checklist the app draws for its own `update_plan` steps.
            "plan" => {
                self.plans += 1;
                let items: Vec<Value> = update["entries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|entry| json!({ "text": entry["content"], "status": entry["status"] }))
                    .collect();
                vec![Mapped::Event(AgentEvent::ToolCall {
                    session_id,
                    id: format!("acp-plan-{}", self.plans),
                    name: "update_plan".into(),
                    arguments: json!({ "items": items }),
                    depth: 0,
                    parent_id: None,
                })]
            }
            "usage_update" => {
                if let Some(size) = update["size"].as_u64().filter(|size| *size > 0) {
                    self.windows.insert(self.current_model(), size);
                }
                update["used"].as_u64().map(|used| self.context(used)).unwrap_or_default()
            }
            "current_mode_update" => {
                self.modes["currentModeId"] = update["currentModeId"].clone();
                Vec::new()
            }
            "config_option_update" => {
                if let Some(config) = update["configOptions"].as_array() {
                    self.config = config.clone();
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }
}

impl Protocol for AcpProtocol {
    fn args(&self, _resume: Option<&str>, _mode: PermissionMode, _selection: &Selection) -> Vec<String> {
        self.args.clone()
    }

    fn mcp_server(&mut self, url: &str) {
        self.mcp_url = Some(url.to_string());
    }

    fn start(&mut self, cwd: &Path, resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Outgoing {
        self.cwd = cwd.to_path_buf();
        self.resume = resume.map(str::trim).filter(|id| !id.is_empty()).map(str::to_string);
        self.mode = mode;
        self.selection = selection.clone();
        self.opened_custom_model = selection.model.as_deref().is_some_and(|m| !m.is_empty());
        let ready = format!("acp-ready-{}", super::next_request_id());
        self.ready = Some(ready.clone());
        let params = json!({
            "protocolVersion": 1,
            "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
            "clientInfo": { "name": "HORMACHUELOS", "version": env!("CARGO_PKG_VERSION") }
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
            (Some("session/update"), false) => self.update(&message["params"]),
            (None, true) => self.response(&message),
            _ => Vec::new(),
        }
    }

    fn change(&mut self, _from: &Selection, to: &Selection) -> Outgoing {
        self.selection = to.clone();
        let key = format!("acp-change-{}", super::next_request_id());
        self.ready = Some(key.clone());
        self.steps = vec![Step::Model, Step::Effort];
        match self.advance().into_iter().next() {
            Some(Mapped::Reply(line)) => Outgoing { lines: vec![line], wait_for: vec![key] },
            _ => Outgoing::default(),
        }
    }

    fn needs_restart(&self, from: &Selection, to: &Selection) -> bool {
        (self.opened_custom_model || from.model.as_deref().is_some_and(|m| !m.is_empty()))
            && to.model.as_deref().unwrap_or("").is_empty()
    }

    fn turn(&mut self, prompt: &str, _selection: &Selection) -> Vec<Value> {
        let Some(session) = self.session.clone() else {
            return Vec::new();
        };
        self.text.clear();
        self.started.clear();
        self.finished_tools.clear();
        self.steps.clear();
        let params = json!({ "sessionId": session, "prompt": [{ "type": "text", "text": prompt }] });
        vec![self.request("session/prompt", params, Pending::Prompt)]
    }

    fn interrupt(&mut self) -> Vec<Value> {
        self.session
            .as_ref()
            .map(|session| json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": session } }))
            .into_iter()
            .collect()
    }

    fn permission_reply(&mut self, _request_id: &str, allow: bool, input: &Value) -> Value {
        let kinds: &[&str] = if allow { &["allow_once", "allow_always"] } else { &["reject_once", "reject_always"] };
        outcome(&input["acp_rpc_id"], option_of(&input["acp_options"], kinds))
    }

    fn agent_session(&self) -> Option<String> {
        self.session.clone()
    }
}

/// Start the agent, open a session (free: no prompt is sent), read its models
/// and sign-in, then close that session and end the agent.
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
        .context("start the coding agent")?;
    let stdout = child.stdout.take().context("agent stdout")?;
    let mut stdin = child.stdin.take().context("agent stdin")?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(line)) = read_line_lossy(&mut reader, 8 * 1024 * 1024) {
            if send.send(line).is_err() {
                return;
            }
        }
    });
    let mut write = |value: &Value| {
        let _ = writeln!(stdin, "{value}");
        let _ = stdin.flush();
    };
    let mut proto = AcpProtocol::new(driver, "probe");
    let outgoing = proto.start(launch.cwd, None, PermissionMode::Ask, &Selection::default());
    outgoing.lines.iter().for_each(&mut write);
    let ready = outgoing.wait_for.first().cloned().unwrap_or_default();
    let deadline = Instant::now() + Duration::from_secs(30);
    let outcome: Result<Option<String>> = 'read: loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let line = match receive.recv_timeout(left) {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => break Err(anyhow!("{} did not answer in time.", driver.name)),
            Err(mpsc::RecvTimeoutError::Disconnected) => break Err(anyhow!("{} stopped before it answered.", driver.name)),
        };
        for item in proto.line(&line) {
            match item {
                Mapped::Reply(value) => write(&value),
                Mapped::Permission { request_id, input, .. } => {
                    write(&proto.permission_reply(&request_id, false, &input));
                }
                Mapped::Ack(id) if id == ready => break 'read Ok(None),
                Mapped::Fatal(message) => break 'read Ok(Some(message)),
                _ => {}
            }
        }
    };
    // The probe's session is not kept, where the agent can close or delete it.
    let caps = &proto.init["agentCapabilities"]["sessionCapabilities"];
    let close = ["close", "delete"]
        .into_iter()
        .find(|method| caps[*method].is_object() || caps[*method] == true);
    if let (Ok(None), Some(session), Some(method)) = (&outcome, proto.session.clone(), close) {
        write(&json!({ "jsonrpc": "2.0", "id": "probe-close", "method": format!("session/{method}"), "params": { "sessionId": session } }));
        let until = Instant::now() + Duration::from_secs(3);
        while let Ok(line) = receive.recv_timeout(until.saturating_duration_since(Instant::now())) {
            if line.contains("\"probe-close\"") {
                break;
            }
        }
    }
    drop(write);
    crate::tools::kill_tree(&mut child);
    let version = proto.init["agentInfo"]["version"].as_str().map(str::to_string);
    let auth = match outcome? {
        None => AuthInfo { status: "authenticated".into(), label: proto.label.clone() },
        Some(_) if proto.signed_out => AuthInfo { status: "unauthenticated".into(), label: None },
        Some(message) => return Err(anyhow!(message)),
    };
    let auth = if driver.id == "deepseek" && auth.status == "authenticated" { deepseek_auth(launch) } else { auth };
    let (sign_in, can_sign_out) = super::auth::acp_methods(driver, &proto.init);
    let signed_in = auth.status == "authenticated";
    let usage = (launch.include_usage
        && driver.id == "antigravity"
        && signed_in
        && super::usage::antigravity_usage_supported(version.as_deref()))
    .then(|| super::usage::antigravity_limits(antigravity_usage(launch).as_ref(), super::now_ms() as i64));
    Ok(Probe { models: proto.models(), auth, email: None, version, sign_in, can_sign_out, usage })
}

fn deepseek_auth(launch: &Launch) -> AuthInfo {
    let set = |value: &str| !value.trim().is_empty();
    let key_in_env = launch.env.iter().any(|(name, value)| name.eq_ignore_ascii_case("DEEPSEEK_API_KEY") && set(value))
        || std::env::var("DEEPSEEK_API_KEY").is_ok_and(|value| set(&value));
    let connected = if key_in_env { Some(true) } else { opencode_auth_list(launch).map(|list| deepseek_connected(&list)) };
    match connected {
        Some(true) => AuthInfo { status: "authenticated".into(), label: Some("DeepSeek API key".into()) },
        Some(false) => AuthInfo { status: "unauthenticated".into(), label: None },
        None => AuthInfo::default(),
    }
}

fn deepseek_connected(list: &Value) -> bool {
    list.as_array()
        .into_iter()
        .flatten()
        .any(|item| item["id"] == "deepseek" && item["connections"].as_array().is_some_and(|found| !found.is_empty()))
}

fn opencode_auth_list(launch: &Launch) -> Option<Value> {
    let mut child = super::command_for(launch.program, launch.prefix)
        .args(["auth", "list", "--format", "json"])
        .envs(launch.env.iter().map(|(name, value)| (name, value)))
        .current_dir(launch.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = send.send(super::read_capped_string(stdout, 512 * 1024));
    });
    let text = receive.recv_timeout(Duration::from_secs(20)).ok();
    crate::tools::kill_tree(&mut child);
    serde_json::from_str(text?.trim()).ok()
}

/// Only forward `--app-data-dir <dir>` to `agy -p "/usage"`, never ACP-only
/// launch flags that break prompt mode.
fn usage_home_args(extra: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < extra.len() {
        if extra[i] == "--app-data-dir" {
            out.push("--app-data-dir".into());
            if let Some(dir) = extra.get(i + 1) {
                out.push(dir.clone());
            }
            break;
        }
        if let Some(rest) = extra[i].strip_prefix("--app-data-dir=") {
            out.push("--app-data-dir".into());
            out.push(rest.to_string());
            break;
        }
        i += 1;
    }
    out
}

/// Antigravity's own read-only `/usage` command: `agy -p "/usage" --output-format
/// json` answers from Antigravity itself, with no agent turn, no quota spent and
/// no conversation left behind. Only asked of a version that supports it
/// (`usage::antigravity_usage_supported`).
fn antigravity_usage(launch: &Launch) -> Option<Value> {
    let mut child = super::command_for(launch.program, launch.prefix)
        .args(usage_home_args(launch.extra_args))
        .args(["-p", "/usage", "--output-format", "json"])
        .envs(launch.env.iter().map(|(name, value)| (name, value)))
        .current_dir(launch.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = send.send(text);
    });
    let text = receive.recv_timeout(Duration::from_secs(20)).ok();
    crate::tools::kill_tree(&mut child);
    let raw = text?;
    let trimmed = raw.trim();
    serde_json::from_str(trimmed).ok().or_else(|| {
        trimmed
            .lines()
            .rev()
            .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
    })
}

