//! Signing a provider in and out from the Providers page, after T3 Code.
//!
//! A sign-in runs one of two ways:
//! - "terminal": the agent's own sign-in command (`claude auth login`,
//!   `codex login`, `copilot login`...) in a real terminal drawn on the page,
//!   so whatever it asks (a browser link, a code to paste, a menu) works as it
//!   would in the user's own terminal.
//! - "agent": an ACP agent signs itself in (`authenticate {methodId}`),
//!   usually by opening the browser; the page waits for its answer.
//!
//! Signing in or out ends the chats that share that sign-in first (same driver,
//! same config folder), as T3 Code does, so none keeps a stale account.

use super::providers::{self, Driver};
use super::BridgeAgent;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read, Write};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub(crate) fn blocks_in_app_auth(driver_id: &str) -> bool {
    matches!(
        driver_id,
        "claude"
            | "pi"
            | "antigravity"
            | "gemini"
            | "opencode"
            | "kilo"
            | "cline"
            | "commandcode"
            | "acp"
    )
}

/// One way to sign a provider in.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SignInMethod {
    pub id: String,
    pub name: String,
    pub description: String,
    /// "terminal" or "agent" (see the module comment).
    pub kind: String,
    /// What follows the program for a terminal method. Kept here, never taken
    /// from the page, so the page can only pick a method, not name a command.
    #[serde(skip)]
    pub args: Vec<String>,
}

fn terminal(id: &str, name: &str, description: &str, args: &[&str]) -> SignInMethod {
    SignInMethod {
        id: id.into(),
        name: name.into(),
        description: description.into(),
        kind: "terminal".into(),
        args: args.iter().map(|arg| arg.to_string()).collect(),
    }
}

/// Sign-in commands the agent's own CLI has (checked against each one's
/// `--help`), for agents that do not advertise them over their protocol.
///
/// Never Claude Code: Anthropic does not let other apps offer Claude.ai login
/// or pass its sign-in through them, so the user runs `claude auth login`
/// themselves (as T3 Code has them do). Never Pi: its account logins include
/// Claude and Google subscriptions, which those companies ban for in other
/// tools; Pi gets API keys through Environment variables instead.
pub fn own_methods(driver: &Driver) -> Vec<SignInMethod> {
    match driver.id {
        "codex" => vec![
            terminal("chatgpt", "ChatGPT account", "Sign in with ChatGPT in the browser.", &["login"]),
            terminal("device-code", "Device code", "Sign in on another device with a one-time code.", &["login", "--device-auth"]),
        ],
        "grok" => vec![terminal("grok-login", "Grok account", "Sign in to Grok in the browser.", &["login"])],
        "minimax" => vec![terminal("mcode-login", "MiniMax account", "Sign in to MiniMax Code.", &["login"])],
        "deepseek" => vec![terminal(
            "deepseek-key",
            "DeepSeek API key",
            "Paste your API key from platform.deepseek.com.",
            &["auth", "login", "deepseek"],
        )],
        _ => Vec::new(),
    }
}

pub(crate) fn own_sign_in_only(driver_id: &str) -> bool {
    driver_id == "deepseek"
}

/// The agent's own sign-out command, when it has one (none for Claude Code,
/// whose account stays in its own CLI; see `own_methods`).
pub(crate) fn own_sign_out(driver: &Driver) -> Option<&'static [&'static str]> {
    match driver.id {
        "codex" => Some(&["logout"]),
        "grok" => Some(&["logout"]),
        "minimax" => Some(&["logout"]),
        _ => None,
    }
}

/// The sign-in methods an ACP agent's `initialize` answer advertises, and
/// whether it can sign out (`agentCapabilities.auth.logout`).
pub fn acp_methods(driver: &Driver, init: &Value) -> (Vec<SignInMethod>, bool) {
    let methods = init["authMethods"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|method| {
            let id = method["id"].as_str()?.to_string();
            let name = method["name"].as_str().filter(|name| !name.is_empty() && *name != id).map(str::to_string).unwrap_or_else(|| readable(&id));
            let description = method["description"].as_str().unwrap_or_default().to_string();
            let strings = |value: &Value| -> Vec<String> {
                value.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
            };
            let meta = &method["_meta"]["terminal-auth"];
            let args = if meta.is_object() {
                Some(strings(&meta["args"]))
            } else if method["type"] == "terminal" {
                Some(strings(&method["args"]))
            } else {
                description.split('`').skip(1).step_by(2).find_map(|quoted| {
                    let mut words = quoted.split_whitespace();
                    (words.next()? == driver.program).then(|| words.map(str::to_string).collect())
                })
            };
            if method["type"] == "env_var" {
                return None; // Set in the Environment section; nothing to run.
            }
            Some(SignInMethod {
                kind: if args.is_some() { "terminal" } else { "agent" }.into(),
                args: args.unwrap_or_default(),
                id,
                name,
                description,
            })
        })
        .collect();
    let logout = &init["agentCapabilities"]["auth"]["logout"];
    (methods, logout.is_object() || logout == &Value::Bool(true))
}

/// A method id shown as a name when the agent gives none ("xai.api_key" -> "Xai api key").
fn readable(id: &str) -> String {
    let words = id.replace(['.', '_', '-'], " ");
    let mut chars = words.trim().chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// Every sign-in method for a driver: its own CLI's commands first (the
/// default, known to work), then what its protocol advertises that is not
/// already there. Never for `claude` or `pi`.
pub fn methods_for(driver: &Driver, advertised: Vec<SignInMethod>) -> Vec<SignInMethod> {
    if blocks_in_app_auth(driver.id) {
        return Vec::new();
    }
    let mut all = own_methods(driver);
    if own_sign_in_only(driver.id) {
        return all;
    }
    for method in advertised {
        let same = all.iter().any(|own| own.id == method.id || (method.kind == "terminal" && method.args == own.args));
        if !same {
            all.push(method);
        }
    }
    all
}

// ── Flows ───────────────────────────────────────────────────────────────────

/// A sign-in under way.
struct Flow {
    instance: String,
    /// The terminal's keyboard and screen size, for a terminal method.
    writer: Option<Arc<Mutex<Box<dyn Write + Send>>>>,
    master: Option<Box<dyn MasterPty + Send>>,
    killer: Option<Box<dyn ChildKiller + Send + Sync>>,
    /// The agent process, for an agent method.
    child: Option<Arc<Mutex<Option<Child>>>>,
}

fn flows() -> std::sync::MutexGuard<'static, HashMap<u32, Flow>> {
    static FLOWS: OnceLock<Mutex<HashMap<u32, Flow>>> = OnceLock::new();
    FLOWS.get_or_init(Default::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn cancelled() -> std::sync::MutexGuard<'static, HashSet<u32>> {
    static CANCELLED: OnceLock<Mutex<HashSet<u32>>> = OnceLock::new();
    CANCELLED.get_or_init(Default::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

static NEXT_FLOW: AtomicU32 = AtomicU32::new(1);

/// How a sign-in ended, for the page.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FlowEnd {
    flow: u32,
    instance: String,
    ok: bool,
    message: String,
}

#[derive(Clone, Serialize)]
struct FlowData {
    flow: u32,
    data: String,
}

/// What `bridge_sign_in` started.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowStart {
    pub flow: u32,
    pub kind: String,
}

/// Text without terminal colour and cursor codes, for an error message.
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for code in chars.by_ref() {
                    if code.is_ascii_alphabetic() || code == '~' {
                        break;
                    }
                }
            } else if chars.peek() == Some(&']') {
                chars.next();
                while let Some(code) = chars.next() {
                    if code == '\u{7}' {
                        break;
                    }
                    if code == '\u{1b}' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            } else {
                chars.next();
            }
        } else if c != '\r' {
            out.push(c);
        }
    }
    out
}

/// The last `count` non-empty lines of what a command printed.
fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<String> = plain(text).lines().map(str::trim).filter(|line| !line.is_empty()).map(str::to_string).collect();
    lines[lines.len().saturating_sub(count)..].join("\n")
}

/// End the chats that use this sign-in (same driver, same resolved config folder).
fn stop_sharing(driver: &Driver, instance: &providers::ProviderInstance) {
    let target_home = providers::effective_home_key(driver, instance);
    super::close_matching_sessions(|session| {
        session.policy.driver == driver.id && session.home_key == target_home
    });
}

fn finish(app: &AppHandle, flow: u32, instance: &str, ok: bool, message: String) {
    let message = if cancelled().remove(&flow) { "Sign-in cancelled.".to_string() } else { message };
    let ok = ok && message != "Sign-in cancelled.";
    super::checks().lock().unwrap_or_else(|e| e.into_inner()).remove(instance);
    let _ = app.emit("bridge-auth-end", FlowEnd { flow, instance: instance.to_string(), ok, message });
}

fn cancel_instance_flows(instance: &str) {
    let matching: Vec<u32> = flows()
        .iter()
        .filter(|(_, f)| f.instance == instance)
        .map(|(&id, _)| id)
        .collect();
    for id in matching {
        bridge_auth_cancel(id);
    }
}

fn home_flag_args(driver: &Driver, instance: &providers::ProviderInstance) -> Vec<String> {
    let mut out = Vec::new();
    let home = instance.home_path.trim();
    if let (Some(flag), false) = (driver.home_flag, home.is_empty()) {
        out.push(flag.to_string());
        out.push(providers::expand_home(home).to_string_lossy().into_owned());
    }
    out
}

/// Run a terminal sign-in method on a pseudo terminal whose screen streams to
/// the page (`bridge-auth-data`); it ends when the command exits.
fn start_terminal(
    app: AppHandle,
    driver: &Driver,
    prov: &providers::ProviderInstance,
    instance: String,
    agent: &BridgeAgent,
    args: &[String],
    cols: u16,
    rows: u16,
) -> Result<u32, String> {
    let size = PtySize { rows: rows.clamp(4, 200), cols: cols.clamp(20, 400), pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(|error| error.to_string())?;
    let mut command = CommandBuilder::new(&agent.program);
    command.args(&agent.prefix);
    command.args(&home_flag_args(driver, prov));
    command.args(args);
    for name in super::HOST_SESSION_VARIABLES {
        command.env_remove(name);
    }
    for (name, value) in &agent.env {
        command.env(name, value);
    }
    if let Some(home) = super::home_dir() {
        command.cwd(home);
    }
    let mut child = pair.slave.spawn_command(command).map_err(|error| format!("Could not start the sign-in: {error}"))?;
    drop(pair.slave);
    let mut reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(error) => {
            let mut killer = child.clone_killer();
            let _ = killer.kill();
            let _ = child.wait();
            return Err(error.to_string());
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(error) => {
            let mut killer = child.clone_killer();
            let _ = killer.kill();
            let _ = child.wait();
            return Err(error.to_string());
        }
    };
    let flow = NEXT_FLOW.fetch_add(1, Ordering::Relaxed);
    flows().insert(
        flow,
        Flow {
            instance: instance.clone(),
            writer: Some(Arc::new(Mutex::new(writer))),
            master: Some(pair.master),
            killer: Some(child.clone_killer()),
            child: None,
        },
    );

    let printed = Arc::new(Mutex::new(String::new()));
    let tail = printed.clone();
    let screen = app.clone();
    let read = std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending = Vec::new();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            pending.extend_from_slice(&buf[..n]);
            // Keep a character cut between two reads for the next one.
            let valid = match std::str::from_utf8(&pending) {
                Ok(_) => pending.len(),
                Err(error) if error.error_len().is_none() => error.valid_up_to(),
                Err(_) => pending.len(),
            };
            let rest = pending.split_off(valid);
            let data = String::from_utf8_lossy(&pending).into_owned();
            pending = rest;
            let mut kept = tail.lock().unwrap_or_else(|e| e.into_inner());
            kept.push_str(&data);
            if kept.len() > 16_384 {
                let mut cut = kept.len() - 16_384;
                while !kept.is_char_boundary(cut) {
                    cut += 1;
                }
                kept.drain(..cut);
            }
            drop(kept);
            let _ = screen.emit("bridge-auth-data", FlowData { flow, data });
        }
    });
    std::thread::spawn(move || {
        let ok = child.wait().map(|status| status.success()).unwrap_or(false);
        // Closing the terminal ends the reader (a Windows pseudo console only
        // reports its end once it is closed).
        std::thread::sleep(Duration::from_millis(200));
        drop(flows().remove(&flow));
        let _ = read.join();
        let message = if ok {
            "Signed in.".to_string()
        } else {
            let tail = last_lines(&printed.lock().unwrap_or_else(|e| e.into_inner()), 5);
            if tail.is_empty() {
                "The sign-in command did not finish successfully.".into()
            } else {
                format!("The sign-in command did not finish successfully.\n{tail}")
            }
        };
        finish(&app, flow, &instance, ok, message);
    });
    Ok(flow)
}

/// Ask an ACP agent one thing after `initialize` (`authenticate`, `logout`),
/// on a process of its own that ends with the answer. `slot` holds the
/// process so a cancel can end it.
fn acp_call(
    driver: &Driver,
    agent: &BridgeAgent,
    method: &str,
    params: Value,
    limit: Duration,
    flow_id: Option<u32>,
    slot: &Arc<Mutex<Option<Child>>>,
) -> Result<Value, String> {
    if flow_id.is_some_and(|id| cancelled().contains(&id)) {
        return Err("Cancelled.".into());
    }
    let mut child = super::command_for(&agent.program, &agent.prefix)
        .args(driver.args)
        .args(&agent.extra_args)
        .envs(agent.env.iter().map(|(name, value)| (name, value)))
        .current_dir(super::home_dir().unwrap_or_else(|| ".".into()))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not start {}: {error}", driver.name))?;
    let stdout = child.stdout.take().ok_or("no output")?;
    let mut stdin = child.stdin.take().ok_or("no input")?;
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
    if flow_id.is_some_and(|id| cancelled().contains(&id)) {
        if let Some(mut c) = slot.lock().unwrap_or_else(|e| e.into_inner()).take() {
            crate::tools::kill_tree(&mut c);
        }
        return Err("Cancelled.".into());
    }
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(line)) = super::protocol::read_line_lossy(&mut reader, 4 * 1024 * 1024) {
            if send.send(line).is_err() {
                return;
            }
        }
    });
    let mut write = |value: Value| {
        let _ = writeln!(stdin, "{value}");
        let _ = stdin.flush();
    };
    write(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": 1,
        "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
        "clientInfo": { "name": "hormachuelos", "version": env!("CARGO_PKG_VERSION") }
    } }));
    let format_err = |err: &Value| -> String {
        err["message"]
            .as_str()
            .or_else(|| err.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| err.to_string())
    };
    let deadline = Instant::now() + limit;
    let outcome = loop {
        let line = match receive.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => break Err(format!("{} did not answer in time.", driver.name)),
            Err(mpsc::RecvTimeoutError::Disconnected) => break Err(format!("{} stopped before it answered.", driver.name)),
        };
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        if message["method"].is_string() && !message["id"].is_null() {
            // A request back (a permission, a file read): nothing here can answer it.
            write(json!({ "jsonrpc": "2.0", "id": message["id"], "error": { "code": -32601, "message": "Not supported" } }));
            continue;
        }
        if message["id"] == 1 {
            if let Some(err) = message.get("error").filter(|e| !e.is_null()) {
                break Err(format_err(err));
            }
            write(json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params }));
        } else if message["id"] == 2 {
            break match message.get("error").filter(|e| !e.is_null()) {
                Some(err) => Err(format_err(err)),
                None => Ok(message["result"].clone()),
            };
        }
    };
    drop(write);
    if let Some(mut child) = slot.lock().unwrap_or_else(|e| e.into_inner()).take() {
        crate::tools::kill_tree(&mut child);
    }
    outcome
}

/// An agent method: the agent signs itself in (often in the browser), given 5 minutes.
fn start_agent(app: AppHandle, instance: String, driver: &'static Driver, agent: BridgeAgent, method: String) -> u32 {
    let flow = NEXT_FLOW.fetch_add(1, Ordering::Relaxed);
    let slot = Arc::new(Mutex::new(None));
    flows().insert(
        flow,
        Flow {
            instance: instance.clone(),
            writer: None,
            master: None,
            killer: None,
            child: Some(slot.clone()),
        },
    );
    std::thread::spawn(move || {
        let outcome = acp_call(
            driver,
            &agent,
            "authenticate",
            json!({ "methodId": method }),
            Duration::from_secs(300),
            Some(flow),
            &slot,
        );
        flows().remove(&flow);
        match outcome {
            Ok(_) => finish(&app, flow, &instance, true, "Signed in.".into()),
            Err(error) => finish(&app, flow, &instance, false, format!("{} sign-in failed: {error}", driver.name)),
        }
    });
    flow
}

// ── Commands ────────────────────────────────────────────────────────────────

/// Start signing a provider in with `method` (its first method when None).
#[tauri::command]
pub async fn bridge_sign_in(app: AppHandle, instance: String, method: Option<String>, cols: u16, rows: u16) -> Result<FlowStart, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let prov = providers::load()
            .into_iter()
            .find(|item| item.id == instance)
            .ok_or_else(|| format!("{instance} is not set up in Providers."))?;
        if blocks_in_app_auth(&prov.driver) {
            return Err("This provider signs in in its own terminal, never inside HORMACHUELOS.".into());
        }
        let agent = super::resolve_agent(&instance)?;
        let driver = providers::driver(&agent.driver).ok_or("Unknown provider.")?;
        let known = super::checks()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&instance)
            .filter(|(status, _)| status.instance.driver == agent.driver)
            .map(|(status, _)| status.sign_in.clone());
        let methods = known.filter(|list| !list.is_empty()).unwrap_or_else(|| own_methods(driver));
        let chosen = match &method {
            Some(id) => methods.iter().find(|candidate| &candidate.id == id),
            None => methods.first(),
        }
        .cloned()
        .ok_or("This provider has no sign-in Bridge can start. Follow its docs to sign in.")?;
        cancel_instance_flows(&instance);
        stop_sharing(driver, &prov);
        if chosen.kind == "terminal" {
            let flow = start_terminal(app, driver, &prov, instance, &agent, &chosen.args, cols, rows)?;
            Ok(FlowStart { flow, kind: "terminal".into() })
        } else {
            let flow = start_agent(app, instance, driver, agent, chosen.id);
            Ok(FlowStart { flow, kind: "agent".into() })
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Keys typed into a sign-in terminal (writes outside global `FLOWS` lock).
#[tauri::command]
pub async fn bridge_auth_input(flow: u32, data: String) -> Result<(), String> {
    if data.len() > 64 * 1024 {
        return Err("That paste is too large.".into());
    }
    let writer = flows()
        .get(&flow)
        .and_then(|flow| flow.writer.clone())
        .ok_or("The sign-in terminal is no longer available.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut pipe = writer.lock().unwrap_or_else(|e| e.into_inner());
        pipe.write_all(data.as_bytes())
            .and_then(|_| pipe.flush())
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn bridge_auth_resize(flow: u32, cols: u16, rows: u16) -> Result<(), String> {
    let table = flows();
    let master = table.get(&flow).and_then(|flow| flow.master.as_ref()).ok_or("The sign-in terminal is no longer available.")?;
    let size = PtySize { rows: rows.clamp(4, 200), cols: cols.clamp(20, 400), pixel_width: 0, pixel_height: 0 };
    master.resize(size).map_err(|error| error.to_string())
}

/// Stop a sign-in; it ends with "Sign-in cancelled.".
#[tauri::command]
pub fn bridge_auth_cancel(flow: u32) {
    cancelled().insert(flow);
    let (killer, child) = {
        let mut table = flows();
        if let Some(entry) = table.get_mut(&flow) {
            let k = entry.killer.take();
            let c = entry
                .child
                .as_ref()
                .and_then(|slot| slot.lock().unwrap_or_else(|e| e.into_inner()).take());
            (k, c)
        } else {
            (None, None)
        }
    };
    if let Some(mut killer) = killer {
        let _ = killer.kill();
    }
    if let Some(mut child) = child {
        crate::tools::kill_tree(&mut child);
    }
}

/// Sign a provider out: its own sign-out command, or ACP `logout`.
#[tauri::command]
pub async fn bridge_sign_out(instance: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let prov = providers::load()
            .into_iter()
            .find(|item| item.id == instance)
            .ok_or_else(|| format!("{instance} is not set up in Providers."))?;
        if blocks_in_app_auth(&prov.driver) {
            return Err("This provider signs out in its own terminal, never inside HORMACHUELOS.".into());
        }
        let agent = super::resolve_agent(&instance)?;
        let driver = providers::driver(&agent.driver).ok_or("Unknown provider.")?;
        let can_acp = super::checks()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&instance)
            .filter(|(status, _)| status.instance.driver == agent.driver)
            .is_some_and(|(status, _)| status.can_sign_out);
        let own = own_sign_out(driver);
        if own.is_none() && (!can_acp || own_sign_in_only(driver.id)) {
            return Err(format!("{} cannot sign out from Bridge. Sign out in its own app or terminal.", driver.name));
        }
        cancel_instance_flows(&instance);
        stop_sharing(driver, &prov);
        let outcome = if let Some(args) = own {
            run_hidden(driver, &prov, &agent, args, Duration::from_secs(60))
        } else {
            let slot = Arc::new(Mutex::new(None));
            acp_call(driver, &agent, "logout", json!({}), Duration::from_secs(90), None, &slot).map(|_| String::new())
        };
        super::checks().lock().unwrap_or_else(|e| e.into_inner()).remove(&instance);
        outcome.map(|_| "Signed out.".to_string()).map_err(|error| format!("{} sign-out failed: {error}", driver.name))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `<program> <args>` with no window, given `limit`; what it printed last.
fn run_hidden(
    driver: &Driver,
    prov: &providers::ProviderInstance,
    agent: &BridgeAgent,
    args: &[&str],
    limit: Duration,
) -> Result<String, String> {
    let mut child = super::command_for(&agent.program, &agent.prefix)
        .args(&home_flag_args(driver, prov))
        .args(args)
        .envs(agent.env.iter().map(|(name, value)| (name, value)))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let stdout = child.stdout.take().ok_or("no output")?;
    let stderr = child.stderr.take().ok_or("no output")?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let t_out = std::thread::spawn(move || super::read_capped_string(stdout, 128 * 1024));
        let t_err = std::thread::spawn(move || super::read_capped_string(stderr, 128 * 1024));
        let out = t_out.join().unwrap_or_default();
        let err = t_err.join().unwrap_or_default();
        let _ = send.send(format!("{out}\n{err}"));
    });
    let Ok(text) = receive.recv_timeout(limit) else {
        crate::tools::kill_tree(&mut child);
        return Err("it took too long and was stopped.".into());
    };
    let ok = child.wait().map(|status| status.success()).unwrap_or(false);
    let tail = last_lines(&text, 4);
    if ok {
        Ok(tail)
    } else {
        Err(if tail.is_empty() { "it did not finish.".into() } else { tail })
    }
}

