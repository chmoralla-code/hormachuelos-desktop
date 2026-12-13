
pub mod acp;
pub mod auth;
pub mod claude;
pub mod codex;
pub mod copies;
pub mod helper;
pub mod preview;
pub mod pi;
pub mod protocol;
pub mod providers;
pub mod servers;
pub mod usage;

use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use tauri::Emitter;

use crate::agent::AgentEvent;
use claude::{BridgeModel, Mapped, PermissionMode, Selection};
use protocol::{Launch, Probe, Protocol};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// One provider the user set up whose program was found on this PC.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeAgent {
    /// The provider instance's id ("claude", "claude-work").
    pub id: String,
    /// What drives it ("claude").
    pub driver: String,
    /// The name shown in the app ("Claude Code").
    pub name: String,
    #[serde(skip)]
    pub program: PathBuf,
    /// Leading arguments when the program is an npm shim run under node.
    #[serde(skip)]
    pub prefix: Vec<String>,
    /// The instance's own config folder variable, when it has one.
    #[serde(skip)]
    pub env: Vec<(String, String)>,
    /// The instance's launch arguments.
    #[serde(skip)]
    pub extra_args: Vec<String>,
    pub version: Option<String>,
}

/// The user's home folder (USERPROFILE on Windows, HOME elsewhere).
fn home_dir() -> Option<PathBuf> {
    let key = if cfg!(target_os = "windows") { "USERPROFILE" } else { "HOME" };
    std::env::var_os(key).filter(|value| !value.is_empty()).map(PathBuf::from)
}

/// The folders an agent is looked for in: PATH, then the usual install places
/// (the app may start with a shorter PATH than the user's terminal).
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    #[cfg(unix)]
    let path = unix_path().map(std::ffi::OsStr::to_os_string);
    #[cfg(not(unix))]
    let path = std::env::var_os("PATH");
    let mut dirs: Vec<PathBuf> = path.map(|path| std::env::split_paths(&path).collect()).unwrap_or_default();
    if let Some(home) = home_dir() {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".claude").join("local"));
        dirs.push(home.join(".grok").join("bin"));
        #[cfg(not(target_os = "windows"))]
        {
            dirs.push(home.join(".npm-global").join("bin"));
            dirs.push(PathBuf::from("/usr/local/bin"));
            dirs.push(PathBuf::from("/opt/homebrew/bin"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(&local).join("Programs"));
            dirs.push(PathBuf::from(&local).join("agy").join("bin"));
        }
    }
    dirs
}

/// The program an instance runs: its own binary path when set (a full path,
/// or a name looked up like the default), else the driver's program.
pub(crate) fn resolve(instance: &providers::ProviderInstance) -> Option<(PathBuf, Vec<String>)> {
    let exe = providers::driver(&instance.driver)?.program;
    let custom = instance.binary_path.trim();
    if custom.is_empty() {
        if exe.is_empty() {
            return None;
        }
        return find_in(&search_dirs(), exe);
    }
    let path = providers::expand_home(custom);
    if path.components().count() > 1 || path.is_absolute() {
        if !path.is_file() {
            return None;
        }
        let lower = path.to_string_lossy().to_ascii_lowercase();
        if lower.ends_with(".ps1") {
            return None;
        }
        if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            return resolve_shim(&path);
        }
        return Some((path, Vec::new()));
    }
    let lower = custom.to_ascii_lowercase();
    if lower.ends_with(".ps1") {
        return None;
    }
    let stem = [".exe", ".cmd", ".bat"]
        .iter()
        .find_map(|ext| lower.strip_suffix(ext).map(|prefix| &custom[..prefix.len()]))
        .unwrap_or(custom);
    find_in(&search_dirs(), stem)
}

/// Whether a driver's own program is on this PC (its default instance is
/// then offered on the Providers page).
pub(crate) fn find_default(driver: &providers::Driver) -> bool {
    !driver.program.is_empty() && find_in(&search_dirs(), driver.program).is_some()
}

pub(crate) fn agent_for_resolved(
    instance: &providers::ProviderInstance,
    program: PathBuf,
    prefix: Vec<String>,
    version: Option<String>,
) -> BridgeAgent {
    BridgeAgent {
        id: instance.id.clone(),
        driver: instance.driver.clone(),
        name: instance.name(),
        program,
        prefix,
        env: instance.env(),
        extra_args: instance.extra_args(),
        version,
    }
}

fn agent_for(instance: &providers::ProviderInstance, program: PathBuf, prefix: Vec<String>) -> BridgeAgent {
    let env = instance.env();
    let version = version_of(&program, &prefix, &env);
    BridgeAgent {
        id: instance.id.clone(),
        driver: instance.driver.clone(),
        name: instance.name(),
        program,
        prefix,
        env,
        extra_args: instance.extra_args(),
        version,
    }
}

/// Every enabled provider whose program was found, with its version when it
/// answers in time.
pub fn detect_agents() -> Vec<BridgeAgent> {
    providers::load()
        .into_iter()
        .filter(|instance| instance.enabled)
        .filter_map(|instance| {
            let (program, prefix) = resolve(&instance)?;
            Some(agent_for(&instance, program, prefix))
        })
        .collect()
}

/// Find `exe` in `dirs`. An npm `.cmd`/`.bat` shim is opened and resolved to
/// what it runs: Windows refuses to pass a prompt with quotes or new lines to a
/// batch file, so the real program (or node with the script) is started instead.
pub(crate) fn find_in(dirs: &[PathBuf], exe: &str) -> Option<(PathBuf, Vec<String>)> {
    let names: Vec<String> = if cfg!(target_os = "windows") {
        vec![format!("{exe}.exe"), format!("{exe}.cmd"), format!("{exe}.bat")]
    } else {
        vec![exe.to_string()]
    };
    for dir in dirs {
        for name in &names {
            let candidate = dir.join(name);
            if !candidate.is_file() {
                continue;
            }
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                if let Some(found) = resolve_shim(&candidate) {
                    return Some(found);
                }
                continue;
            }
            return Some((candidate, Vec::new()));
        }
    }
    None
}

fn resolve_node(dir: &Path) -> Option<PathBuf> {
    let local = dir.join("node.exe");
    if local.is_file() {
        return Some(local);
    }
    #[cfg(target_os = "windows")]
    {
        for search in search_dirs() {
            let cand = search.join("node.exe");
            if cand.is_file() {
                return Some(cand);
            }
        }
        let pf = PathBuf::from(r"C:\Program Files\nodejs\node.exe");
        if pf.is_file() {
            return Some(pf);
        }
        if cfg!(test) {
            return Some(PathBuf::from("node"));
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        for search in search_dirs() {
            let cand = search.join("node");
            if cand.is_file() {
                return Some(cand);
            }
        }
        Some(PathBuf::from("node"))
    }
}

fn is_node_script(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".js") || lower.ends_with(".mjs") || lower.ends_with(".cjs") {
        return true;
    }
    if let Ok(mut file) = std::fs::File::open(path) {
        let mut head = [0u8; 128];
        if let Ok(n) = file.read(&mut head) {
            let s = String::from_utf8_lossy(&head[..n]).to_ascii_lowercase();
            if s.starts_with("#!") && s.contains("node") {
                return true;
            }
        }
    }
    false
}

/// What an npm shim (`<dir>\x.cmd`) runs: its last `"%dp0%\..."` path.
/// Anything but an `.exe` is a script (`bundle\gemini.js`, or `bin\kilo`
/// with no extension) and goes to node (the shim folder's own node.exe when
/// there is one).
fn resolve_shim(shim: &Path) -> Option<(PathBuf, Vec<String>)> {
    let dir = shim.parent()?;
    let text = std::fs::read_to_string(shim).ok()?;
    let target = text
        .split('"')
        .filter_map(|piece| {
            let lower = piece.to_ascii_lowercase();
            for prefix in ["%dp0%\\", "%~dp0\\", "%dp0%/", "%~dp0/"] {
                if lower.starts_with(prefix) {
                    return Some(&piece[prefix.len()..]);
                }
            }
            None
        })
        .filter(|path| !path.eq_ignore_ascii_case("node.exe") && !path.eq_ignore_ascii_case("node"))
        .last()?;
    let path = dir.join(target.replace(['\\', '/'], std::path::MAIN_SEPARATOR_STR));
    if !path.is_file() {
        return None;
    }
    let lower = target.to_ascii_lowercase();
    if lower.ends_with(".exe") {
        return Some((path, Vec::new()));
    }
    if lower.ends_with(".cmd") || lower.ends_with(".bat") || lower.ends_with(".ps1") {
        return None;
    }
    if !is_node_script(&path) {
        return None;
    }
    let node = resolve_node(dir)?;
    Some((node, vec![path.to_string_lossy().into_owned()]))
}

/// A Claude Code session this app was itself started from (its terminal):
/// left in, an agent would think it runs inside that session and report as it.
/// The same list T3 Code clears.
const HOST_SESSION_VARIABLES: &[&str] = &[
    "CLAUDECODE",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_HOST_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_DESKTOP_APP_VERSION",
    "CLAUDE_EFFORT",
    "CLAUDE_PID",
    "CLAUDE_AGENT_SDK_VERSION",
];

/// The PATH agents are looked for in and started with on macOS and Linux: the
/// user's terminal PATH, then Homebrew and the newest nvm Node. An app opened
/// from the Dock or a menu gets a bare PATH, where `claude`, `codex` or the
/// `node` an npm-installed agent runs on are missing.
#[cfg(unix)]
fn unix_path() -> Option<&'static std::ffi::OsStr> {
    static PATH: OnceLock<Option<std::ffi::OsString>> = OnceLock::new();
    PATH.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = crate::terminal::user_path()
            .map(|path| std::env::split_paths(&path).collect())
            .unwrap_or_default();
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
        dirs.extend(crate::terminal::newest_nvm_bin());
        // Relative entries ("." and the like) would run a program from the project.
        let mut seen = HashSet::new();
        dirs.retain(|dir| dir.is_absolute() && seen.insert(dir.clone()));
        std::env::join_paths(dirs).ok()
    })
    .as_deref()
}

pub(crate) fn command_for(program: &Path, prefix: &[String]) -> Command {
    let mut command = Command::new(program);
    command.args(prefix);
    // Before the instance's own variables, so one it sets still wins.
    #[cfg(unix)]
    if let Some(path) = unix_path() {
        command.env("PATH", path);
    }
    for name in HOST_SESSION_VARIABLES {
        command.env_remove(name);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own process group, so Stop can end everything it started.
        command.process_group(0);
    }
    command
}

/// `<program> --version`, given 3 seconds; None when it does not answer.
fn version_of(program: &Path, prefix: &[String], env: &[(String, String)]) -> Option<String> {
    let mut child = command_for(program, prefix)
        .arg("--version")
        .envs(env.iter().map(|(name, value)| (name, value)))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = send.send(text);
    });
    let text = receive.recv_timeout(Duration::from_secs(3)).ok();
    if text.is_none() {
        crate::tools::kill_tree(&mut child);
    } else {
        let _ = child.wait();
    }
    let line = text?.lines().next()?.trim().to_string();
    (!line.is_empty()).then_some(line)
}

// ── Sessions ─────────────────────────────────────────────────────────────────

/// What a chat's process was started with. A change (another folder, another
/// approval level) starts a new process that resumes the same conversation.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Policy {
    pub driver: String,
    pub program: PathBuf,
    pub prefix: Vec<String>,
    pub cwd: PathBuf,
    pub mode: PermissionMode,
    /// The provider's own config folder variable (never a key or address).
    pub env: Vec<(String, String)>,
    /// The provider's launch arguments.
    pub extra_args: Vec<String>,
}

enum TurnEnd {
    Done,
    Exited,
    /// The agent cannot go on; the message is the error card.
    Failed(String),
}

type Emit = Arc<dyn Fn(AgentEvent) + Send + Sync>;

/// Where a model's window size goes (the app's `"bridge-window"` event), so
/// the context meter can size models the app itself does not sell.
static WINDOW_SINK: OnceLock<Box<dyn Fn(&str, u64) + Send + Sync>> = OnceLock::new();

/// A chat's agent process, kept open between turns the way a terminal tab
/// stays open: the model, effort and speed change live, and Stop interrupts
/// the turn without ending the conversation.
#[derive(Clone)]
struct Session {
    policy: Policy,
    home_key: Option<String>,
    /// How this chat talks to its agent.
    proto: Arc<Mutex<Box<dyn Protocol>>>,
    selection: Arc<Mutex<Selection>>,
    child: Arc<Mutex<Option<Child>>>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    /// Permission requests waiting for an answer: request id -> the tool input.
    pending: Arc<Mutex<HashMap<String, Value>>>,
    /// Control requests the agent has answered.
    acks: Arc<(Mutex<HashSet<String>>, Condvar)>,
    /// Where the reader says the turn in progress ended.
    turn_end: Arc<Mutex<Option<Sender<TurnEnd>>>>,
    agent_session: Arc<Mutex<Option<String>>>,
    /// The last lines it wrote to stderr, for the error card if it fails.
    tail: Arc<Mutex<Vec<String>>>,
    busy: Arc<AtomicBool>,
    stopping: Arc<AtomicBool>,
}

impl Session {
    fn alive(&self) -> bool {
        self.child
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_mut()
            .is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }

    fn same(&self, other: &Session) -> bool {
        Arc::ptr_eq(&self.child, &other.child)
    }

    /// End the process and everything it started.
    fn end(&self) {
        self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take();
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(process) = guard.as_mut() {
            crate::tools::kill_tree(process);
        }
    }
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Drop a chat's session from the table, if it is still this one.
fn forget(session_id: &str, session: &Session) {
    let removed = {
        let mut table = sessions().lock().unwrap_or_else(|e| e.into_inner());
        if table.get(session_id).is_some_and(|current| current.same(session)) {
            table.remove(session_id);
            true
        } else {
            false
        }
    };
    if removed {
        preview::release(session_id);
        helper::clear_token(session_id);
    }
}

pub(crate) fn next_request_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("hm-{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

fn write_line(stdin: &Mutex<Option<ChildStdin>>, value: &Value) {
    if let Some(pipe) = stdin.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        let _ = writeln!(pipe, "{value}");
        let _ = pipe.flush();
    }
}

/// Plain words for a permission card: what the agent wants to do, and on what.
fn permission_card(tool: &str, input: &Value) -> (String, String) {
    let title = match tool {
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => "Edit a file".to_string(),
        "Bash" | "PowerShell" => "Run a command".to_string(),
        "WebFetch" | "WebSearch" => "Use the web".to_string(),
        other => format!("Use {other}"),
    };
    let target = ["file_path", "command", "url", "query", "path", "message"]
        .iter()
        .find_map(|key| input.get(key).and_then(Value::as_str))
        .unwrap_or("");
    let mut target: String = target.chars().take(120).collect();
    if target.chars().count() == 120 {
        target.push('…');
    }
    (title, target)
}

fn session_home_key(policy: &Policy) -> Option<String> {
    let driver = providers::driver(&policy.driver)?;
    if let Some(env_name) = driver.home_env {
        if let Some((_, val)) = policy.env.iter().find(|(k, v)| k.eq_ignore_ascii_case(env_name) && !v.trim().is_empty()) {
            return Some(providers::normalize_home_key(&providers::expand_home(val)));
        }
        if let Ok(val) = std::env::var(env_name) {
            if !val.trim().is_empty() {
                return Some(providers::normalize_home_key(&providers::expand_home(&val)));
            }
        }
    }
    if let Some(flag) = driver.home_flag {
        for pair in policy.extra_args.windows(2) {
            if pair[0] == flag && !pair[1].trim().is_empty() {
                return Some(providers::normalize_home_key(&providers::expand_home(&pair[1])));
            }
        }
        if let Some(val) = policy.extra_args.iter().find_map(|a| a.strip_prefix(&format!("{flag}="))) {
            if !val.trim().is_empty() {
                return Some(providers::normalize_home_key(&providers::expand_home(val)));
            }
        }
    }
    if !driver.home_default.is_empty() {
        return Some(providers::normalize_home_key(&providers::expand_home(driver.home_default)));
    }
    None
}

/// Start a chat's agent process and the threads that read it.
fn spawn_session(
    policy: Policy,
    selection: Selection,
    resume: Option<&str>,
    session_id: &str,
    emit: Emit,
    mut proto: Box<dyn Protocol>,
) -> std::io::Result<Session> {
    let read_only = policy.mode == PermissionMode::ReadOnly;
    let (before, after) = if read_only {
        (Vec::new(), Vec::new())
    } else {
        // The app's own tools (side panel, Device tab) ride in the agent's own MCP settings.
        helper::launch_args(&policy.driver, session_id)
    };
    // An ACP agent takes the same address in its session/new instead.
    if !read_only && providers::driver(&policy.driver).is_some_and(|driver| driver.protocol == "acp") {
        if let Some(url) = helper::mcp_url(session_id) {
            proto.mcp_server(&url);
        }
    }
    let mut args = before;
    let proto_args = proto.args(resume, policy.mode, &selection);
    if read_only {
        args.extend(proto_args);
    } else if policy.driver == "claude" {
        // User launch args come before Claude's enforced mode/settings flags.
        args.extend(policy.extra_args.iter().cloned());
        args.extend(proto_args);
        args.extend(after);
    } else {
        args.extend(proto_args);
        args.extend(after);
        args.extend(policy.extra_args.iter().cloned());
    }
    let home_key = session_home_key(&policy);
    let mut child = command_for(&policy.program, &policy.prefix)
        .args(&args)
        .envs(policy.env.iter().map(|(name, value)| (name, value)))
        .current_dir(&policy.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let session = Session {
        policy,
        home_key,
        proto: Arc::new(Mutex::new(proto)),
        selection: Arc::new(Mutex::new(selection)),
        stdin: Arc::new(Mutex::new(child.stdin.take())),
        child: Arc::new(Mutex::new(Some(child))),
        pending: Arc::default(),
        acks: Arc::default(),
        turn_end: Arc::default(),
        agent_session: Arc::new(Mutex::new(resume.map(str::to_string))),
        tail: Arc::default(),
        busy: Arc::default(),
        stopping: Arc::default(),
    };

    let tail = session.tail.clone();
    let stderr_thread = std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        while let Ok(Some(line)) = protocol::read_line_lossy(&mut reader, 256 * 1024) {
            let mut lines = tail.lock().unwrap_or_else(|e| e.into_inner());
            lines.push(line);
            if lines.len() > 40 {
                lines.remove(0);
            }
        }
    });

    let reader = session.clone();
    let session_id = session_id.to_string();
    std::thread::spawn(move || {
        let mut out_reader = BufReader::new(stdout);
        while let Ok(Some(line)) = protocol::read_line_lossy(&mut out_reader, 8 * 1024 * 1024) {
            let (items, agent_session) = {
                let mut proto = reader.proto.lock().unwrap_or_else(|e| e.into_inner());
                let items = proto.line(&line);
                (items, proto.agent_session())
            };
            *reader.agent_session.lock().unwrap_or_else(|e| e.into_inner()) = agent_session;
            // Between turns and after Stop, nothing reaches the chat.
            let live = reader.busy.load(Ordering::SeqCst) && !reader.stopping.load(Ordering::SeqCst);
            for item in items {
                match item {
                    Mapped::Event(event) => {
                        if live {
                            emit(event);
                        }
                    }
                    Mapped::Permission { request_id, tool, input } => {
                        if !live {
                            let reply = reader
                                .proto
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .permission_reply(&request_id, false, &input);
                            write_line(&reader.stdin, &reply);
                            continue;
                        }
                        let (title, target) = permission_card(&tool, &input);
                        reader
                            .pending
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(request_id.clone(), input);
                        emit(AgentEvent::Confirm {
                            session_id: session_id.clone(),
                            id: request_id,
                            tool,
                            title,
                            target,
                            remember: false,
                        });
                    }
                    Mapped::Initialized(_) => {}
                    Mapped::Window { model, window } => {
                        if let Some(sink) = WINDOW_SINK.get() {
                            sink(&model, window);
                        }
                    }
                    Mapped::Limits(params) => live_limits(&reader.policy, &params),
                    Mapped::Done => {
                        if let Some(done) = reader.turn_end.lock().unwrap_or_else(|e| e.into_inner()).take() {
                            let _ = done.send(TurnEnd::Done);
                        }
                    }
                    Mapped::Ack(id) => {
                        let (answered, signal) = &*reader.acks;
                        answered.lock().unwrap_or_else(|e| e.into_inner()).insert(id);
                        signal.notify_all();
                    }
                    Mapped::Reply(value) => write_line(&reader.stdin, &value),
                    Mapped::Fatal(message) => {
                        // Whoever waits on a handshake step stops waiting.
                        reader.acks.1.notify_all();
                        if let Some(done) = reader.turn_end.lock().unwrap_or_else(|e| e.into_inner()).take() {
                            let _ = done.send(TurnEnd::Failed(message));
                        }
                    }
                }
            }
        }
        // Close stdin and reap/stop child BEFORE joining stderr to avoid deadlocks.
        reader.stdin.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(mut process) = reader.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = process.wait();
        }
        let _ = stderr_thread.join();
        if let Some(done) = reader.turn_end.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = done.send(TurnEnd::Exited);
        }
    });
    Ok(session)
}

/// One turn: the chat, what runs it, and the prompt.
pub(crate) struct Turn<'a> {
    pub session_id: &'a str,
    pub policy: Policy,
    pub selection: Selection,
    /// The agent's session id saved with the chat, for a process started
    /// after the app restarted.
    pub resume: Option<String>,
    pub prompt: &'a str,
}

/// Run one turn and wait for it to end. The chat's process is reused when it
/// is still up and its folder and approval level match: a new model, effort
/// or speed goes to it as control requests first. Otherwise a new process
/// starts and resumes the conversation. Returns the agent's own session id.
pub(crate) fn run_turn(turn: Turn, emit: Emit) -> Result<Option<String>> {
    let res = run_turn_inner(&turn, None, &emit)?;
    match res {
        TurnOutcome::Done(id) => Ok(id),
        TurnOutcome::RetryFresh => {
            let retry = Turn { resume: None, ..turn };
            match run_turn_inner(&retry, Some(true), &emit)? {
                TurnOutcome::Done(id) => Ok(id),
                TurnOutcome::RetryFresh => Ok(None),
            }
        }
    }
}

enum TurnOutcome {
    Done(Option<String>),
    RetryFresh,
}

fn run_turn_inner(turn: &Turn, force_fresh: Option<bool>, emit: &Emit) -> Result<TurnOutcome> {
    let session_id = turn.session_id;
    let resume_arg = if force_fresh == Some(true) { None } else { turn.resume.clone() };
    let (session, fresh, old_to_end) = {
        let mut table = sessions().lock().unwrap_or_else(|e| e.into_inner());
        if table.get(session_id).is_some_and(|session| session.busy.load(Ordering::SeqCst)) {
            bail!("This chat is already running. Wait for it to finish, or press Stop.");
        }
        let reusable = if force_fresh == Some(true) {
            None
        } else {
            table
                .get(session_id)
                .filter(|session| {
                    session.alive()
                        && session.policy == turn.policy
                        && !session
                            .proto
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .needs_restart(&session.selection.lock().unwrap_or_else(|e| e.into_inner()), &turn.selection)
                })
                .cloned()
        };
        match reusable {
            Some(session) => {
                session.busy.store(true, Ordering::SeqCst);
                session.stopping.store(false, Ordering::SeqCst);
                (Some(session), false, None)
            }
            None => {
                let old = table.remove(session_id);
                (None, true, old)
            }
        }
    };

    let session = match session {
        Some(session) => session,
        None => {
            // Another agent took the chat over: the old one's session id means nothing to it.
            let resume = if force_fresh == Some(true) {
                None
            } else {
                old_to_end
                    .as_ref()
                    .filter(|session| {
                        let (was, now) = (&session.policy, &turn.policy);
                        was.driver == now.driver && was.program == now.program && was.prefix == now.prefix && was.env == now.env
                    })
                    .and_then(|session| session.agent_session.lock().unwrap_or_else(|e| e.into_inner()).clone())
                    .or(resume_arg)
            };
            if let Some(old) = old_to_end {
                old.end();
            }
            let proto = providers::driver(&turn.policy.driver)
                .ok_or_else(|| format!("{} is not a provider Bridge knows.", turn.policy.driver))
                .and_then(|driver| protocol::for_policy(driver, &turn.policy, session_id));
            let proto = match proto {
                Ok(proto) => proto,
                Err(message) => {
                    emit(AgentEvent::Error {
                        session_id: session_id.to_string(),
                        message: message.clone(),
                        code: "bridge_missing".into(),
                    });
                    return Err(anyhow!(message));
                }
            };
            let spawned = spawn_session(
                turn.policy.clone(),
                turn.selection.clone(),
                resume.as_deref(),
                session_id,
                emit.clone(),
                proto,
            );
            let session = match spawned {
                Ok(session) => session,
                Err(error) => {
                    let message = format!(
                        "The coding agent could not be started ({error}). Check it is installed, then try again."
                    );
                    emit(AgentEvent::Error {
                        session_id: session_id.to_string(),
                        message: message.clone(),
                        code: "bridge_missing".into(),
                    });
                    return Err(anyhow!(message));
                }
            };
            session.busy.store(true, Ordering::SeqCst);
            session.stopping.store(false, Ordering::SeqCst);
            sessions()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(session_id.to_string(), session.clone());
            session
        }
    };

    let (done, ended) = mpsc::channel();
    *session.turn_end.lock().unwrap_or_else(|e| e.into_inner()) = Some(done);

    // A new process does its handshake first (it can take a while: an ACP
    // agent opens or loads its session); a running one takes a new model or
    // effort. Either way the prompt waits for the agent's answers.
    let had_resume = session.agent_session.lock().unwrap_or_else(|e| e.into_inner()).is_some();
    let outgoing = {
        let mut proto = session.proto.lock().unwrap_or_else(|e| e.into_inner());
        if fresh {
            let resume = session.agent_session.lock().unwrap_or_else(|e| e.into_inner()).clone();
            proto.start(&session.policy.cwd, resume.as_deref(), session.policy.mode, &turn.selection)
        } else {
            proto.change(&session.selection.lock().unwrap_or_else(|e| e.into_inner()), &turn.selection)
        }
    };
    for line in &outgoing.lines {
        write_line(&session.stdin, line);
    }
    let patience = Duration::from_secs(if fresh { 90 } else { 5 });
    let all_acked = if outgoing.wait_for.is_empty() {
        true
    } else {
        let (answered, signal) = &*session.acks;
        let deadline = Instant::now() + patience;
        let mut seen = answered.lock().unwrap_or_else(|e| e.into_inner());
        while !outgoing.wait_for.iter().all(|id| seen.contains(id))
            && session.alive()
            && !session.stopping.load(Ordering::SeqCst)
        {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            seen = signal
                .wait_timeout(seen, left.min(Duration::from_millis(250)))
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        outgoing.wait_for.iter().all(|id| seen.contains(id))
    };
    if all_acked && !session.stopping.load(Ordering::SeqCst) {
        *session.selection.lock().unwrap_or_else(|e| e.into_inner()) = turn.selection.clone();
    }

    // Check stop/early-failure/handshake-timeout BEFORE dispatching turn().
    let early = ended.try_recv().ok();
    let mut dispatched_turn = false;
    let end = if let Some(end) = early {
        end
    } else if session.stopping.load(Ordering::SeqCst) {
        TurnEnd::Done
    } else if !all_acked {
        TurnEnd::Failed("The coding agent did not finish starting in time.".into())
    } else {
        let lines = session.proto.lock().unwrap_or_else(|e| e.into_inner()).turn(turn.prompt, &turn.selection);
        if lines.is_empty() {
            TurnEnd::Failed("The coding agent could not open a session for this turn.".into())
        } else {
            dispatched_turn = true;
            for line in &lines {
                write_line(&session.stdin, line);
            }
            ended.recv().unwrap_or(TurnEnd::Exited)
        }
    };
    session.busy.store(false, Ordering::SeqCst);

    // Clear stale resume and retry once if a resumed process exited during startup before prompt.
    if fresh && had_resume && force_fresh != Some(true) {
        let cleared_session = session.agent_session.lock().unwrap_or_else(|e| e.into_inner()).is_none();
        let tail_lower = session.tail.lock().unwrap_or_else(|e| e.into_inner()).join("\n").to_ascii_lowercase();
        // A process that died after taking the prompt may have done work (and
        // spent the account's quota): it is never sent again by itself.
        let expired_resume = (matches!(&end, TurnEnd::Exited) && !dispatched_turn)
            || cleared_session
            || tail_lower.contains("no conversation found")
            || tail_lower.contains("session not found");
        if expired_resume && !session.stopping.load(Ordering::SeqCst) {
            forget(session_id, &session);
            session.end();
            return Ok(TurnOutcome::RetryFresh);
        }
    }

    let exited = matches!(end, TurnEnd::Exited);
    if exited {
        forget(session_id, &session);
    }
    if session.stopping.load(Ordering::SeqCst) {
        if !dispatched_turn && !all_acked {
            forget(session_id, &session);
            session.end();
        }
        emit(AgentEvent::Cancelled { session_id: session_id.to_string(), iteration: 0 });
    } else if let TurnEnd::Failed(message) = end {
        // A process that failed its handshake is not kept for the next turn.
        forget(session_id, &session);
        session.end();
        emit(AgentEvent::Error { session_id: session_id.to_string(), message, code: "bridge_failed".into() });
    } else if exited {
        let detail = session.tail.lock().unwrap_or_else(|e| e.into_inner()).join("\n");
        let message = if detail.trim().is_empty() {
            "The coding agent stopped without an answer.".to_string()
        } else {
            format!("The coding agent stopped without an answer:\n{detail}")
        };
        emit(AgentEvent::Error { session_id: session_id.to_string(), message, code: "bridge_failed".into() });
    }
    let agent_session = session.agent_session.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Ok(TurnOutcome::Done(agent_session))
}

/// Answer a permission request an agent is waiting on, in whichever chat it
/// is (request ids are unique). False when no chat is waiting on that id.
pub fn answer(request_id: &str, allow: bool) -> bool {
    let found = {
        let table = sessions().lock().unwrap_or_else(|e| e.into_inner());
        table.values().find_map(|session| {
            session
                .pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(request_id)
                .map(|input| (session.clone(), input))
        })
    };
    let Some((session, input)) = found else {
        return false;
    };
    let reply = session
        .proto
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .permission_reply(request_id, allow, &input);
    write_line(&session.stdin, &reply);
    true
}

/// Stop a chat's turn (an empty id: every Bridge turn). Waiting requests are
/// refused, then the agent is asked to stop; the process stays for the next
/// turn. One that does not stop within 3 seconds is ended, and the next turn
/// starts a new one that resumes the conversation.
pub fn stop(session_id: &str) {
    if session_id.is_empty() {
        let all: Vec<String> = sessions().lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect();
        for id in all {
            stop(&id);
        }
        return;
    }
    // A chat's helper turns stop with it.
    let helpers: Vec<String> = {
        let mark = format!("{session_id}{}", helper::ASK_MARK);
        sessions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .filter(|id| id.starts_with(&mark))
            .cloned()
            .collect()
    };
    for id in helpers {
        stop(&id);
    }
    let Some(session) = sessions().lock().unwrap_or_else(|e| e.into_inner()).get(session_id).cloned() else {
        return;
    };
    if !session.busy.load(Ordering::SeqCst) {
        return;
    }
    session.stopping.store(true, Ordering::SeqCst);
    session.acks.1.notify_all();
    let waiting: Vec<(String, Value)> = session.pending.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
    for (request_id, input) in waiting {
        let reply = session
            .proto
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .permission_reply(&request_id, false, &input);
        write_line(&session.stdin, &reply);
    }
    let lines = session.proto.lock().unwrap_or_else(|e| e.into_inner()).interrupt();
    for line in &lines {
        write_line(&session.stdin, line);
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while session.busy.load(Ordering::SeqCst) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    if session.busy.load(Ordering::SeqCst) {
        forget(session_id, &session);
        session.end();
    }
}

/// End a chat's process (the chat was deleted or archived).
pub fn close(session_id: &str) {
    stop(session_id);
    let session = sessions().lock().unwrap_or_else(|e| e.into_inner()).remove(session_id);
    preview::release(session_id);
    helper::clear_token(session_id);
    if let Some(session) = session {
        session.end();
    }
}

/// Whether a chat has a Bridge turn in flight.
pub fn active(session_id: &str) -> bool {
    sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(session_id)
        .is_some_and(|session| session.busy.load(Ordering::SeqCst))
}

/// Ask Claude Code which models it offers and whose account it runs on (its
/// `initialize` answer, which costs nothing), and optionally its plan limits.
pub(crate) fn claude_probe(launch: &Launch) -> Result<Probe> {
    let (models, account, usage) = probe(launch.program, launch.prefix, launch.cwd, launch.env, launch.include_usage)?;
    let config = launch.env.iter().find(|(name, _)| name == "CLAUDE_CONFIG_DIR").map(|(_, dir)| PathBuf::from(dir));
    let auth = providers::claude_auth(&account, providers::custom_endpoint(launch.env, config.as_deref()));
    let email = account["email"].as_str().filter(|email| !email.is_empty()).map(str::to_string);
    let usage = launch.include_usage.then(|| usage::claude_limits(usage.as_ref(), now_ms() as i64));
    Ok(Probe { models, auth, email, usage, ..Probe::default() })
}

/// Ask the agent which models it offers and whose account it runs on (its
/// `initialize` answer), and optionally its plan limits (`get_usage`).
/// Never probes `get_usage` unless `include_usage` is true.
pub(crate) fn probe(
    program: &Path,
    prefix: &[String],
    cwd: &Path,
    env: &[(String, String)],
    include_usage: bool,
) -> Result<(Vec<BridgeModel>, Value, Option<Value>)> {
    let mut child = command_for(program, prefix)
        .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .envs(env.iter().map(|(name, value)| (name, value)))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("start the coding agent")?;
    let stdout = child.stdout.take().context("agent stdout")?;
    let mut stdin = child.stdin.take().context("agent stdin")?;
    // Every control answer, by the id of the request it answers.
    let (send, receive) = mpsc::channel::<(String, Value)>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(line)) = protocol::read_line_lossy(&mut reader, 8 * 1024 * 1024) {
            let Ok(message) = serde_json::from_str::<Value>(line.trim()) else { continue };
            if message["type"] != "control_response" {
                continue;
            }
            let response = &message["response"];
            let id = response["request_id"].as_str().unwrap_or("").to_string();
            let failed = response["subtype"] == "error";
            let inner = if failed { Value::Null } else { response.get("response").unwrap_or(response).clone() };
            if send.send((id, inner)).is_err() {
                return;
            }
        }
    });
    let mut ask = |subtype: &str, wait: Duration| -> Option<Value> {
        let id = next_request_id();
        let mut body = serde_json::json!({ "subtype": subtype });
        if subtype == "get_usage" {
            body["skip_behaviors"] = Value::Bool(true);
        }
        let _ = writeln!(stdin, "{}", claude::control_request(&id, body));
        let _ = stdin.flush();
        let deadline = Instant::now() + wait;
        loop {
            let (answered, value) = receive.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?;
            if answered == id {
                return Some(value);
            }
        }
    };
    let answer = ask("initialize", Duration::from_secs(20));
    let usage = if include_usage {
        answer
            .as_ref()
            .and_then(|_| ask("get_usage", Duration::from_secs(10)))
            .filter(|value| !value.is_null())
    } else {
        None
    };
    drop(ask);
    drop(stdin);
    crate::tools::kill_tree(&mut child);
    let answer = answer
        .filter(|answer| answer.get("models").is_some())
        .ok_or_else(|| anyhow!("The coding agent did not answer in time."))?;
    Ok((claude::models_from_initialize(&answer), answer.get("account").cloned().unwrap_or(Value::Null), usage))
}

/// How a provider stands, for the Providers page.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub instance: providers::ProviderInstance,
    pub name: String,
    pub installed: bool,
    pub version: Option<String>,
    /// The program that runs, for the page to show.
    pub program: Option<String>,
    /// "ready", "warning", "error" or "disabled".
    pub status: String,
    pub auth: providers::AuthInfo,
    /// The signed-in account's email, when the agent tells it.
    pub email: Option<String>,
    pub message: Option<String>,
    pub models: usize,
    /// The newest version published, when it is newer than this one.
    pub latest: Option<String>,
    /// What updates it (`claude update`, `npm install -g ...`), for the page to show.
    pub update_command: Option<String>,
    /// The ways the page can sign it in (Sign in, Change account).
    pub sign_in: Vec<auth::SignInMethod>,
    /// Whether the page can sign it out.
    pub can_sign_out: bool,
    /// The PC it runs on, for the Environment row.
    pub device: String,
    /// When it was checked, in ms since 1970.
    pub checked_at: u64,
    /// Its plan's limits, read from the agent itself at the check.
    pub usage_limits: Option<usage::UsageLimits>,
}

/// The first `x.y.z` in a version line ("codex-cli 0.172.0" -> "0.172.0").
pub(crate) fn semver_in(text: &str) -> Option<String> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .map(|word| word.trim_matches('.'))
        .find(|word| word.split('.').count() >= 3 && word.split('.').all(|part| !part.is_empty()))
        .map(str::to_string)
}

#[derive(Debug, Eq, PartialEq)]
enum PreId<'a> {
    Num(u64),
    Text(&'a str),
}

fn parse_semver(text: &str) -> ([u64; 3], Option<&str>) {
    let trimmed = text.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match trimmed.split_once('-') {
        Some((c, p)) => (c.split('+').next().unwrap_or(c), Some(p.split('+').next().unwrap_or(p))),
        None => (trimmed.split('+').next().unwrap_or(trimmed), None),
    };
    let mut nums = [0u64; 3];
    for (idx, part) in core.split('.').take(3).enumerate() {
        nums[idx] = part.parse::<u64>().unwrap_or(0);
    }
    (nums, pre.filter(|p| !p.is_empty()))
}

fn cmp_pre(a: Option<&str>, b: Option<&str>) -> std::cmp::Ordering {
    match (a, b) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(pa), Some(pb)) => {
            let mut ia = pa.split('.');
            let mut ib = pb.split('.');
            loop {
                match (ia.next(), ib.next()) {
                    (None, None) => return std::cmp::Ordering::Equal,
                    (None, Some(_)) => return std::cmp::Ordering::Less,
                    (Some(_), None) => return std::cmp::Ordering::Greater,
                    (Some(sa), Some(sb)) => {
                        let ka = sa.parse::<u64>().map(PreId::Num).unwrap_or(PreId::Text(sa));
                        let kb = sb.parse::<u64>().map(PreId::Num).unwrap_or(PreId::Text(sb));
                        let ord = match (ka, kb) {
                            (PreId::Num(x), PreId::Num(y)) => x.cmp(&y),
                            (PreId::Num(_), PreId::Text(_)) => std::cmp::Ordering::Less,
                            (PreId::Text(_), PreId::Num(_)) => std::cmp::Ordering::Greater,
                            (PreId::Text(x), PreId::Text(y)) => x.cmp(y),
                        };
                        if ord != std::cmp::Ordering::Equal {
                            return ord;
                        }
                    }
                }
            }
        }
    }
}

/// Whether version `a` is older than `b` (semver-aware numeric + prerelease order).
pub(crate) fn older(a: &str, b: &str) -> bool {
    let (ca, pa) = parse_semver(a);
    let (cb, pb) = parse_semver(b);
    ca.cmp(&cb).then_with(|| cmp_pre(pa, pb)) == std::cmp::Ordering::Less
}

/// The newest version of an npm package, asked of the npm registry (no
/// sign-in, nothing about the user sent), remembered for an hour.
fn latest_on_npm(package: &str) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Option<String>)>>> = OnceLock::new();
    static FETCH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    static CLIENT: OnceLock<Option<reqwest::blocking::Client>> = OnceLock::new();

    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, found)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(package) {
        let fresh = if found.is_some() { 3600 } else { 60 };
        if at.elapsed() < Duration::from_secs(fresh) {
            return found.clone();
        }
    }
    let _fetch = FETCH_LOCK.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, found)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(package) {
        let fresh = if found.is_some() { 3600 } else { 60 };
        if at.elapsed() < Duration::from_secs(fresh) {
            return found.clone();
        }
    }
    let client = CLIENT
        .get_or_init(|| reqwest::blocking::Client::builder().timeout(Duration::from_secs(8)).build().ok())
        .as_ref()?;
    let url = format!("https://registry.npmjs.org/{}/latest", package.replace('/', "%2f"));
    let found = client
        .get(url)
        .send()
        .ok()
        .filter(|response| response.status().is_success())
        .and_then(|response| response.json::<Value>().ok())
        .and_then(|body| body["version"].as_str().map(str::to_string));
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(package.to_string(), (Instant::now(), found.clone()));
    found
}

/// The command that updates a provider: its own updater, else npm.
fn update_command(driver: &providers::Driver, program: &str) -> Option<(Vec<String>, String)> {
    if !driver.update.is_empty() {
        let args: Vec<String> = driver.update.iter().map(|arg| arg.to_string()).collect();
        let shown = format!("{} {}", driver.program, args.join(" "));
        let _ = program;
        return Some((args, shown));
    }
    let package = driver.npm?;
    Some((Vec::new(), format!("npm install -g {package}@latest")))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or(0)
}

/// Check one provider: is its program there, which version, is it signed in,
/// which models. A disabled one is only looked for, not started. Usage checks
/// only run when `include_usage` is true (never on routine startup/model loads).
pub(crate) fn check_instance(instance: &providers::ProviderInstance, include_usage: bool) -> (ProviderStatus, Vec<BridgeModel>) {
    let mut status = ProviderStatus {
        instance: instance.clone(),
        name: instance.name(),
        installed: false,
        version: None,
        program: None,
        status: "error".into(),
        auth: providers::AuthInfo::default(),
        email: None,
        message: None,
        models: 0,
        latest: None,
        update_command: None,
        sign_in: Vec::new(),
        can_sign_out: false,
        device: std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "This PC".into()),
        checked_at: now_ms(),
        usage_limits: None,
    };
    let mut instance_shown = instance.clone();
    providers::shown_secrets(&mut instance_shown);
    status.instance = instance_shown;
    let Some(driver) = providers::driver(&instance.driver) else {
        status.message = Some(format!("{} is not a provider Bridge knows.", instance.driver));
        return (status, Vec::new());
    };
    let Some((program, prefix)) = resolve(instance) else {
        status.message = Some(if instance.binary_path.trim().is_empty() {
            format!("{} was not found on this PC. Install it, then check again.", status.name)
        } else {
            "Nothing runs at that binary path. Check the path, then check again.".into()
        });
        return (status, Vec::new());
    };
    let agent = agent_for(instance, program, prefix);
    status.installed = true;
    status.version = agent.version.as_deref().and_then(semver_in).or(agent.version.clone());
    status.program = Some(prefix_or_program(&agent));
    let shown_program = status.program.clone().unwrap_or_default();
    status.update_command = update_command(driver, &shown_program).map(|(_, shown)| shown);
    if let (Some(package), Some(current)) = (driver.npm, status.version.clone()) {
        status.latest = latest_on_npm(package).filter(|latest| older(&current, latest));
    }
    if !instance.enabled {
        status.status = "disabled".into();
        return (status, Vec::new());
    }
    let launch = Launch {
        program: &agent.program,
        prefix: &agent.prefix,
        cwd: &folder_or_home(""),
        env: &agent.env,
        extra_args: &agent.extra_args,
        include_usage,
    };
    let blocked_auth = auth::blocks_in_app_auth(driver.id);
    status.sign_in = auth::methods_for(driver, Vec::new());
    status.can_sign_out = !blocked_auth && auth::own_sign_out(driver).is_some();
    match protocol::probe(driver, &launch) {
        Ok(found) => {
            status.sign_in = auth::methods_for(driver, found.sign_in);
            status.can_sign_out =
                !blocked_auth && !auth::own_sign_in_only(driver.id) && (status.can_sign_out || found.can_sign_out);
            let models = found.models;
            status.auth = found.auth;
            status.email = found.email;
            status.usage_limits = found.usage.filter(|_| status.auth.status != "unauthenticated");
            if status.version.is_none() {
                status.version = found.version;
            }
            status.models = models.len();
            if status.auth.status == "unauthenticated" {
                status.status = "error".into();
                status.message = Some(if driver.id == "claude" {
                    // Anthropic's sign-in finishes in its own CLI, never in this app.
                    format!("{} is not signed in. Run `claude auth login` in a terminal on this PC, then check again.", status.name)
                } else if matches!(driver.id, "antigravity" | "gemini") {
                    format!("{} is not signed in. Open {} once and sign in with Google, then check again.", status.name, status.name)
                } else if status.sign_in.is_empty() {
                    format!("{} is not signed in. Open it once in a terminal and sign in, then check again.", status.name)
                } else {
                    format!("{} is not signed in. Use Sign in below.", status.name)
                });
            } else {
                status.status = if status.auth.status == "authenticated" { "ready" } else { "warning" }.into();
            }
            (status, models)
        }
        Err(error) => {
            status.status = "warning".into();
            status.message = Some(format!("{error:#}"));
            (status, Vec::new())
        }
    }
}

fn prefix_or_program(agent: &BridgeAgent) -> String {
    agent.prefix.first().cloned().unwrap_or_else(|| agent.program.to_string_lossy().into_owned())
}

const MANUAL_REFRESH_COOLDOWN_MS: u64 = 60_000;
const USAGE_CACHE_TTL_MS: u64 = 5 * 60_000;
const USAGE_FAIL_BACKOFF_MS: u64 = 10 * 60_000;

#[derive(Clone, Copy, Default)]
struct ProbeTiming {
    last_probe_ms: u64,
    last_usage_ok_ms: Option<u64>,
    last_usage_fail_ms: Option<u64>,
}

/// The last check of each provider, with its models.
fn checks() -> &'static Mutex<HashMap<String, (ProviderStatus, Vec<BridgeModel>)>> {
    static CHECKS: OnceLock<Mutex<HashMap<String, (ProviderStatus, Vec<BridgeModel>)>>> = OnceLock::new();
    CHECKS.get_or_init(Default::default)
}

fn probe_timings() -> &'static Mutex<HashMap<String, ProbeTiming>> {
    static TIMINGS: OnceLock<Mutex<HashMap<String, ProbeTiming>>> = OnceLock::new();
    TIMINGS.get_or_init(Default::default)
}

fn instance_probe_lock(id: &str) -> std::sync::Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, std::sync::Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(Default::default);
    map.lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(id.to_string())
        .or_insert_with(|| std::sync::Arc::new(Mutex::new(())))
        .clone()
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn redacted_for_compare(instance: &providers::ProviderInstance) -> providers::ProviderInstance {
    let mut normalized = instance.clone();
    for var in &mut normalized.environment {
        if var.sensitive {
            var.value.clear();
        }
    }
    normalized
}

fn supports_usage_limits(driver: &str) -> bool {
    matches!(driver, "claude" | "codex" | "antigravity")
}

/// Returns `(use_cached_hit, run_usage_probe)` for a matching cached check entry.
fn cache_probe_decision_flags(
    can_read_usage: bool,
    has_usage: bool,
    timing: ProbeTiming,
    now_ms: u64,
    refresh: bool,
    include_usage: bool,
) -> (bool, bool) {
    let recently_probed = now_ms.saturating_sub(timing.last_probe_ms) < MANUAL_REFRESH_COOLDOWN_MS;
    let usage_fresh = timing
        .last_usage_ok_ms
        .is_some_and(|ts| now_ms.saturating_sub(ts) < USAGE_CACHE_TTL_MS);
    let usage_recently_checked = timing
        .last_usage_ok_ms
        .is_some_and(|ts| now_ms.saturating_sub(ts) < MANUAL_REFRESH_COOLDOWN_MS);
    let usage_in_backoff = timing
        .last_usage_fail_ms
        .is_some_and(|ts| now_ms.saturating_sub(ts) < USAGE_FAIL_BACKOFF_MS);

    if !include_usage || !can_read_usage {
        if !refresh || recently_probed {
            return (true, false);
        }
        return (false, false);
    }

    if usage_in_backoff {
        return (true, false);
    }
    if !refresh {
        if has_usage && usage_fresh {
            return (true, false);
        }
        return (false, true);
    }
    if usage_recently_checked {
        return (true, false);
    }
    (false, true)
}

fn checked(
    instance: &providers::ProviderInstance,
    refresh: bool,
    include_usage: bool,
) -> (ProviderStatus, Vec<BridgeModel>) {
    let instance_lock = instance_probe_lock(&instance.id);
    let _guard = instance_lock.lock().unwrap_or_else(|e| e.into_inner());

    let cached = checks()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&instance.id)
        .filter(|hit| redacted_for_compare(&hit.0.instance) == redacted_for_compare(instance))
        .cloned();

    let prev_timing = if cached.is_some() {
        probe_timings()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&instance.id)
            .copied()
            .unwrap_or_default()
    } else {
        ProbeTiming::default()
    };

    let now_ms = now_unix_ms();
    let want_usage = if let Some(ref hit) = cached {
        let can_read_usage = supports_usage_limits(&hit.0.instance.driver)
            && hit.0.instance.enabled
            && hit.0.auth.status != "unauthenticated"
            && (hit.0.status == "ready"
                || (hit.0.status == "warning" && hit.0.version.is_some()));
        let (use_cache, run_usage) = cache_probe_decision_flags(
            can_read_usage,
            hit.0.usage_limits.is_some(),
            prev_timing,
            now_ms,
            refresh,
            include_usage,
        );
        if use_cache {
            return hit.clone();
        }
        run_usage
    } else {
        include_usage
    };

    let mut fresh = check_instance(instance, want_usage);
    let finished_ms = now_unix_ms();
    let mut next_timing = ProbeTiming {
        last_probe_ms: finished_ms,
        ..prev_timing
    };

    let fresh_usable = supports_usage_limits(&instance.driver)
        && instance.enabled
        && fresh.0.auth.status != "unauthenticated"
        && (fresh.0.status == "ready"
            || (fresh.0.status == "warning" && fresh.0.version.is_some()));

    if !fresh_usable {
        next_timing.last_usage_ok_ms = None;
        next_timing.last_usage_fail_ms = None;
    } else if want_usage {
        if fresh.0.usage_limits.is_some() {
            next_timing.last_usage_ok_ms = Some(finished_ms);
            next_timing.last_usage_fail_ms = None;
        } else {
            next_timing.last_usage_fail_ms = Some(finished_ms);
        }
    } else if let Some(prev_usage) = cached.as_ref().and_then(|hit| hit.0.usage_limits.clone()) {
        fresh.0.usage_limits = Some(prev_usage);
    }

    checks()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(instance.id.clone(), fresh.clone());
    probe_timings()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(instance.id.clone(), next_timing);
    fresh
}


fn mode_of(mode: &str) -> PermissionMode {
    match mode {
        "full" => PermissionMode::Full,
        "auto" => PermissionMode::Auto,
        "plan" => PermissionMode::Plan,
        _ => PermissionMode::Ask,
    }
}

/// Resolve an enabled provider instance without spawning `--version`.
fn resolve_agent(agent: &str) -> Result<BridgeAgent, String> {
    let instance = providers::load()
        .into_iter()
        .find(|instance| instance.id == agent)
        .ok_or_else(|| format!("{agent} is not set up in Providers."))?;
    if !instance.enabled {
        return Err(format!("{} is turned off in Providers.", instance.name()));
    }
    let (program, prefix) = resolve(&instance).ok_or_else(|| format!("{} is not installed on this PC.", instance.name()))?;
    Ok(agent_for_resolved(&instance, program, prefix, None))
}

fn folder_or_home(cwd: &str) -> PathBuf {
    let folder = PathBuf::from(cwd.trim());
    if !cwd.trim().is_empty() && folder.is_dir() {
        folder
    } else {
        home_dir().unwrap_or_else(|| PathBuf::from("."))
    }
}

fn close_matching_sessions(pred: impl Fn(&Session) -> bool) {
    let targets: Vec<String> = {
        sessions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(_, s)| pred(s))
            .map(|(id, _)| id.clone())
            .collect()
    };
    for id in targets {
        close(&id);
    }
}

fn read_capped_string(mut reader: impl Read, max_bytes: usize) -> String {
    let mut out = Vec::new();
    let mut buf = [0u8; 4096];
    while let Ok(n) = reader.read(&mut buf) {
        if n == 0 {
            break;
        }
        let room = max_bytes.saturating_sub(out.len());
        if room > 0 {
            out.extend_from_slice(&buf[..n.min(room)]);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ── Commands ─────────────────────────────────────────────────────────────────

/// The local web servers Bridge chats' agents started, for the side panel.
#[tauri::command]
pub async fn bridge_local_servers() -> Result<Vec<servers::LocalServer>, String> {
    tauri::async_runtime::spawn_blocking(servers::scan).await.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn bridge_agents() -> Result<Vec<BridgeAgent>, String> {
    tauri::async_runtime::spawn_blocking(detect_agents).await.map_err(|error| error.to_string())
}

/// The models a provider offers, asked once per app run (again with `refresh`).
/// Never runs usage limit sub-probes.
#[tauri::command]
pub async fn bridge_models(agent: String, refresh: Option<bool>) -> Result<Vec<BridgeModel>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let instance = providers::load()
            .into_iter()
            .find(|instance| instance.id == agent)
            .ok_or_else(|| format!("{agent} is not set up in Providers."))?;
        let (status, models) = checked(&instance, refresh.unwrap_or(false), false);
        if models.is_empty() {
            if let Some(message) = status.message {
                return Err(message);
            }
        }
        Ok(models)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Every provider set up, checked (again with `refresh`), in saved order.
/// Live usage limits are only queried when `include_usage` is true.
#[tauri::command]
pub async fn bridge_providers(refresh: Option<bool>, include_usage: Option<bool>) -> Result<Vec<ProviderStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let refresh = refresh.unwrap_or(false);
        let include_usage = include_usage.unwrap_or(false);
        let list = providers::load();
        let handles: Vec<_> = list
            .into_iter()
            .map(|instance| std::thread::spawn(move || checked(&instance, refresh, include_usage).0))
            .collect();
        handles.into_iter().filter_map(|handle| handle.join().ok()).collect()
    })
    .await
    .map_err(|error| error.to_string())
}

/// One provider's plan limits, checked again (after a Bridge reply, or the
/// Usage window's timer). The usual cooldowns hold: within a minute of the
/// last check, or after Codex sent its own numbers, the saved ones come back.
#[tauri::command]
pub async fn bridge_provider_limits(agent: String) -> Result<ProviderStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let instance = providers::load()
            .into_iter()
            .find(|instance| instance.id == agent)
            .ok_or_else(|| format!("{agent} is not set up in Providers."))?;
        Ok(checked(&instance, true, true).0)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Limits Codex sent by itself during a run: merged into that provider's
/// latest check and shown in the Usage window at once, with no extra request.
/// Only the account's main limit; a model's own limit (another `limitId`) is skipped.
fn live_limits(policy: &Policy, params: &Value) {
    let snapshot = &params["rateLimits"];
    if policy.driver != "codex" || !snapshot.is_object() || snapshot["limitId"].as_str().is_some_and(|id| id != "codex") {
        return;
    }
    // The providers this chat runs as. Their variables come from the keyring,
    // so they are compared with the table unlocked.
    let candidates: Vec<(String, providers::ProviderInstance)> = checks()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(_, (status, _))| status.instance.driver == policy.driver && status.usage_limits.is_some())
        .map(|(id, (status, _))| (id.clone(), status.instance.clone()))
        .collect();
    let ids: Vec<String> =
        candidates.into_iter().filter(|(_, instance)| instance.env() == policy.env).map(|(id, _)| id).collect();
    if ids.is_empty() {
        return;
    }
    let now = now_unix_ms();
    let mut updated = Vec::new();
    {
        let mut table = checks().lock().unwrap_or_else(|e| e.into_inner());
        for id in &ids {
            // Only on top of a full read: a sparse update alone cannot say which window it is.
            let Some((status, _)) = table.get_mut(id) else { continue };
            let Some(old) = status.usage_limits.as_ref() else { continue };
            let limits = usage::codex_update(Some(old), params, now as i64);
            if limits.windows.is_empty() {
                continue;
            }
            status.usage_limits = Some(limits.clone());
            updated.push((id.clone(), limits));
        }
    }
    let mut timings = probe_timings().lock().unwrap_or_else(|e| e.into_inner());
    for (id, limits) in &updated {
        let timing = timings.entry(id.clone()).or_default();
        timing.last_usage_ok_ms = Some(now);
        timing.last_usage_fail_ms = None;
        if let Some(app) = preview::APP.get() {
            let _ = app.emit("bridge-usage-live", serde_json::json!({ "agent": id, "limits": limits }));
        }
    }
}

/// Save the providers. A chat whose provider changed starts a new agent
/// process on its next turn (its folder, program or arguments differ).
#[tauri::command]
pub async fn bridge_save_providers(list: Vec<providers::ProviderInstance>) -> Result<Vec<providers::ProviderInstance>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let saved = providers::save(&list).map_err(|error| error.to_string())?;
        checks().lock().unwrap_or_else(|e| e.into_inner()).clear();
        probe_timings().lock().unwrap_or_else(|e| e.into_inner()).clear();
        let active_drivers: HashSet<(String, String)> = saved
            .iter()
            .filter(|item| item.enabled)
            .map(|item| (item.driver.clone(), item.env().iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("\n")))
            .collect();
        let enabled_drivers: HashSet<String> = saved
            .iter()
            .filter(|item| item.enabled)
            .map(|item| item.driver.clone())
            .collect();
        close_matching_sessions(|session| {
            !enabled_drivers.contains(&session.policy.driver)
                && !active_drivers.contains(&(
                    session.policy.driver.clone(),
                    session.policy.env.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("\n"),
                ))
        });
        Ok(saved)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Every driver a provider can be added for, with what the page needs to
/// know about it (its program, config folder, how it updates).
#[tauri::command]
pub fn bridge_drivers() -> Vec<providers::Driver> {
    providers::DRIVERS.to_vec()
}

#[tauri::command]
pub async fn bridge_update(agent: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let found = resolve_agent(&agent)?;
        let driver = providers::driver(&found.driver).ok_or("Unknown provider.")?;
        let (args, shown) = update_command(driver, "").ok_or("This provider has no updater Bridge can run.")?;
        static UPDATE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
        let lock = {
            let mut map = UPDATE_LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
            map.entry(shown.clone()).or_default().clone()
        };
        let _update_guard = lock.lock().unwrap_or_else(|e| e.into_inner());

        if cfg!(target_os = "windows") {
            let target_driver = found.driver.clone();
            close_matching_sessions(|session| session.policy.driver == target_driver);
        }

        let mut command = if args.is_empty() {
            let mut npm = command_for(Path::new(if cfg!(windows) { "npm.cmd" } else { "npm" }), &[]);
            npm.args(["install", "-g", &format!("{}@latest", driver.npm.unwrap_or_default())]);
            npm
        } else {
            let mut own = command_for(&found.program, &found.prefix);
            own.args(&args);
            own.envs(found.env.iter().map(|(name, value)| (name, value)));
            own
        };
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let stdout = child.stdout.take().ok_or("no output")?;
        let stderr = child.stderr.take().ok_or("no output")?;
        let (done_tx, done_rx) = mpsc::channel();
        std::thread::spawn(move || {
            let t_out = std::thread::spawn(move || read_capped_string(stdout, 256 * 1024));
            let t_err = std::thread::spawn(move || read_capped_string(stderr, 256 * 1024));
            let out = t_out.join().unwrap_or_default();
            let err = t_err.join().unwrap_or_default();
            let _ = done_tx.send(format!("{out}\n{err}"));
        });
        let text = match done_rx.recv_timeout(Duration::from_secs(300)) {
            Ok(text) => text,
            Err(_) => {
                crate::tools::kill_tree(&mut child);
                return Err("The update took longer than 5 minutes and was stopped.".into());
            }
        };
        let ok = child.wait().map(|status| status.success()).unwrap_or(false);
        checks()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|_, (status, _)| status.instance.driver != found.driver);
        let last: Vec<&str> = text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
        let tail = last[last.len().saturating_sub(4)..].join("\n");
        if ok { Ok(tail) } else { Err(if tail.is_empty() { "The update did not finish.".into() } else { tail }) }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn bridge_run(
    app: tauri::AppHandle,
    session_id: String,
    agent: String,
    prompt: String,
    cwd: String,
    resume: Option<String>,
    mode: String,
    model: Option<String>,
    effort: Option<String>,
    fast: Option<bool>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed_cwd = cwd.trim();
        let resolved_cwd = if trimmed_cwd.is_empty() {
            home_dir().unwrap_or_else(|| PathBuf::from("."))
        } else {
            let path = PathBuf::from(trimmed_cwd);
            if !path.is_dir() {
                return Err(format!("The folder \"{trimmed_cwd}\" does not exist or is no longer accessible."));
            }
            path
        };
        let found = resolve_agent(&agent)?;
        let policy = Policy {
            driver: found.driver,
            program: found.program,
            prefix: found.prefix,
            cwd: resolved_cwd,
            mode: mode_of(&mode),
            env: found.env,
            extra_args: found.extra_args,
        };
        let selection = Selection {
            model: model.filter(|model| !model.trim().is_empty()),
            effort: effort.filter(|effort| !effort.trim().is_empty()),
            fast: fast.unwrap_or(false),
        };
        let window_app = app.clone();
        let _ = WINDOW_SINK.set(Box::new(move |model, window| {
            let _ = window_app.emit("bridge-window", serde_json::json!({ "model": model, "window": window }));
        }));
        let _ = preview::APP.set(app.clone());
        let emit: Emit = Arc::new(move |event: AgentEvent| {
            let _ = app.emit("agent-event", &event);
        });
        let turn = Turn { session_id: &session_id, policy, selection, resume, prompt: &prompt };
        run_turn(turn, emit).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn bridge_active(session_id: String) -> bool {
    active(&session_id)
}

#[tauri::command]
pub async fn bridge_stop(session_id: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || stop(session_id.as_deref().unwrap_or("")))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn bridge_close(session_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || close(&session_id)).await.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn bridge_answer(request_id: String, allow: bool) -> Result<bool, String> {
    Ok(answer(&request_id, allow))
}

