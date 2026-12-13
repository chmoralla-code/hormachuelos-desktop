
use crate::state::AppState;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use tauri::{AppHandle, Emitter};

/// More sessions than anyone types into at once; stops a runaway page from spawning hundreds.
const MAX_SESSIONS: usize = 6;
/// The largest keystroke batch the page may send in one call - a big paste, not a flood.
const MAX_WRITE_BYTES: usize = 64 * 1024;
/// Environment variables that make node load or trust code the CLI did not choose.
const BLOCKED_ENV: &[&str] = &[
    "NODE_OPTIONS",
    "NODE_PATH",
    "NODE_REPL_EXTERNAL_MODULE",
    "NODE_TLS_REJECT_UNAUTHORIZED",
];

struct Session {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

/// The open sessions. A panic elsewhere must not lock every terminal for good, so a
/// poisoned lock is taken over rather than unwrapped.
fn sessions() -> MutexGuard<'static, HashMap<u32, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<u32, Session>>> = OnceLock::new();
    SESSIONS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

static NEXT_ID: AtomicU32 = AtomicU32::new(1);

#[derive(Clone, Serialize)]
struct TermData {
    id: u32,
    data: String,
}

/// What a session runs. Only the CLI is offered: the page never names a program to run.
/// Node runs the CLI's script directly - no shell in between, so leaving the CLI never
/// drops the user into a shell.
fn shell_command(shell: &str, project: Option<&Path>) -> Result<CommandBuilder, String> {
    match shell {
        "horma" => {
            let node = node_exe(project).ok_or("Node.js is not installed. Get it from nodejs.org, then try again.")?;
            let script = cli_script(&node, project).ok_or(
                "The HORMACHUELOS CLI is not installed. Install it with: npm install -g hormachuelos",
            )?;
            let mut command = CommandBuilder::new(&node);
            command.arg(script);
            harden(&mut command);
            #[cfg(unix)]
            unix_env(&mut command, &node);
            Ok(command)
        }
        "devin" => {
            let devin = devin_exe(project).ok_or(DEVIN_MISSING)?;
            let mut command = CommandBuilder::new(&devin);
            harden(&mut command);
            #[cfg(unix)]
            unix_env(&mut command, &devin);
            Ok(command)
        }
        _ => Err(format!("unknown terminal: {shell}")),
    }
}

#[cfg(windows)]
const DEVIN_MISSING: &str =
    "Devin is not installed. Install it in PowerShell with: irm https://static.devin.ai/cli/setup.ps1 | iex - then sign in with: devin";
#[cfg(unix)]
const DEVIN_MISSING: &str =
    "Devin is not installed. Install it with: curl -fsSL https://cli.devin.ai/install.sh | bash - then sign in with: devin";

/// The Devin CLI by absolute path: where its installer puts it, then the user's
/// PATH. Never inside the open project, so a planted `devin` is never the one run.
fn devin_exe(project: Option<&Path>) -> Option<PathBuf> {
    let name = format!("devin{}", std::env::consts::EXE_SUFFIX);
    let mut dirs = Vec::new();
    if cfg!(windows) {
        dirs.extend(std::env::var_os("LOCALAPPDATA").map(|dir| Path::new(&dir).join("devin").join("cli").join("bin")));
    } else {
        dirs.extend(user_home().map(|home| home.join(".local").join("bin")));
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    dirs.extend(user_path().map(|path| std::env::split_paths(&path).collect::<Vec<_>>()).unwrap_or_default());
    dirs.into_iter()
        .filter(|dir| trusted_dir(dir, project))
        .map(|dir| dir.join(&name))
        .find(|candidate| candidate.is_file())
}

/// Whether a kind of session can start on this PC (the page shows Devin mode only then).
#[tauri::command]
pub fn term_available(state: tauri::State<Arc<AppState>>, shell: String) -> bool {
    let project = state.root().filter(|root| root.is_dir());
    shell_command(&shell, project.as_deref()).is_ok()
}

/// Where `npm install -g` puts the CLI's entry script: the published
/// `hormachuelos` package, or this repo's `cli/` folder (`hormachuelos-cli`).
/// Never inside the open project.
fn cli_script(node: &Path, project: Option<&Path>) -> Option<PathBuf> {
    global_modules(node)
        .into_iter()
        .flat_map(|modules| {
            [
                modules.join("hormachuelos").join("bin").join("hormachuelos.js"),
                modules.join("hormachuelos-cli").join("bin").join("hormachuelos.mjs"),
            ]
        })
        .filter(|script| project.map_or(true, |root| !script.starts_with(root)))
        .find(|script| script.is_file())
}

/// The folders `npm install -g` may have used, most likely first.
#[cfg(windows)]
fn global_modules(_node: &Path) -> Vec<PathBuf> {
    std::env::var_os("APPDATA")
        .map(|dir| Path::new(&dir).join("npm").join("node_modules"))
        .into_iter()
        .collect()
}

/// On macOS and Linux: beside the node that runs it (`<prefix>/bin/node` keeps
/// its packages in `<prefix>/lib/node_modules` - Homebrew, nvm, distro Node),
/// then npm's other usual prefixes.
#[cfg(unix)]
fn global_modules(node: &Path) -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let prefixes = [
        node.parent().and_then(Path::parent).map(Path::to_path_buf),
        std::env::var_os("NPM_CONFIG_PREFIX").map(PathBuf::from),
        home.as_ref().map(|home| home.join(".npm-global")),
        home.as_ref().map(|home| home.join(".local")),
        Some(PathBuf::from("/opt/homebrew")),
        Some(PathBuf::from("/usr/local")),
        Some(PathBuf::from("/usr")),
    ];
    prefixes.into_iter().flatten().map(|prefix| prefix.join("lib").join("node_modules")).collect()
}

/// node by absolute path - never a relative PATH entry and never inside the open
/// project, so a planted node is never the one that runs. Windows looks in Node's
/// own install folder first; macOS and Linux take the user's PATH first, then the
/// usual install places, since an app opened from the Dock or a menu often gets
/// a bare PATH (no Homebrew, no nvm).
fn node_exe(project: Option<&Path>) -> Option<PathBuf> {
    let name = format!("node{}", std::env::consts::EXE_SUFFIX);
    let path_dirs = user_path().map(|path| std::env::split_paths(&path).collect::<Vec<_>>()).unwrap_or_default();
    let mut dirs = Vec::new();
    if cfg!(windows) {
        dirs.extend(std::env::var_os("ProgramFiles").map(|dir| Path::new(&dir).join("nodejs")));
        dirs.extend(path_dirs);
    } else {
        dirs.extend(path_dirs);
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
        dirs.extend(newest_nvm_bin());
    }
    dirs.into_iter()
        .filter(|dir| trusted_dir(dir, project))
        .map(|dir| dir.join(&name))
        .find(|candidate| candidate.is_file())
}

/// The `bin` folder of the newest Node that nvm installed, if any.
pub(crate) fn newest_nvm_bin() -> Option<PathBuf> {
    let root = std::env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| Path::new(&home).join(".nvm")))?;
    std::fs::read_dir(root.join("versions").join("node"))
        .ok()?
        .flatten()
        .filter_map(|entry| Some((node_version(entry.file_name().to_str()?)?, entry.path())))
        .max_by_key(|(version, _)| *version)
        .map(|(_, dir)| dir.join("bin"))
}

/// "v20.11.1" as (20, 11, 1).
fn node_version(name: &str) -> Option<(u32, u32, u32)> {
    let mut parts = name.strip_prefix('v')?.split('.').map(|part| part.parse().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// The terminal a Unix CLI expects: the page draws with xterm.js, and node's own
/// folder and Homebrew's go first on PATH, so the CLI - and what it runs (npm,
/// npx, git) - find them even when the app was started with a bare PATH.
#[cfg(unix)]
fn unix_env(command: &mut CommandBuilder, node: &Path) {
    command.env("TERM", "xterm-256color");
    let mut dirs: Vec<PathBuf> = node.parent().map(Path::to_path_buf).into_iter().collect();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    if let Some(path) = user_path() {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Ok(path) = std::env::join_paths(dirs) {
        command.env("PATH", path);
    }
}

/// The PATH the user's terminal has. An app opened from the Dock or a menu gets a
/// bare PATH, missing what their shell profile adds (nvm, fnm, Volta, asdf, a
/// node in ~/.local), so ask their login shell once and fall back to our own.
pub(crate) fn user_path() -> Option<std::ffi::OsString> {
    static PATH: OnceLock<Option<std::ffi::OsString>> = OnceLock::new();
    PATH.get_or_init(|| {
        #[cfg(unix)]
        if let Some(path) = login_shell_path() {
            return Some(path);
        }
        std::env::var_os("PATH")
    })
    .clone()
}

/// `$SHELL -lic` prints PATH between markers, since profiles may print banners.
/// Gives up after 3 s so a profile that waits for input never hangs the terminal.
#[cfg(unix)]
fn login_shell_path() -> Option<std::ffi::OsString> {
    use std::os::unix::ffi::OsStringExt;
    let shell = std::env::var_os("SHELL").filter(|s| Path::new(s).is_absolute())?;
    let mut child = std::process::Command::new(shell)
        .args(["-l", "-i", "-c", "printf '\\n__HORMA_PATH__%s__HORMA_PATH__\\n' \"$PATH\""])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        let _ = tx.send(out);
    });
    let out = rx.recv_timeout(std::time::Duration::from_secs(3));
    let _ = child.kill();
    let _ = child.wait();
    let out = String::from_utf8(out.ok()?).ok()?;
    let path = out.split("__HORMA_PATH__").nth(1)?.trim();
    (!path.is_empty()).then(|| std::ffi::OsString::from_vec(path.as_bytes().to_vec()))
}

/// A PATH folder node may come from: absolute, and not inside the open project.
fn trusted_dir(dir: &Path, project: Option<&Path>) -> bool {
    dir.is_absolute() && project.map_or(true, |root| !dir.starts_with(root))
}

/// The user's home folder: where a session starts when no project is open.
fn user_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Strip what could make node run code the CLI did not choose.
fn harden(command: &mut CommandBuilder) {
    for name in BLOCKED_ENV {
        command.env_remove(name);
    }
}

/// A screen size the pseudo console can hold: never zero, never absurd.
fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.clamp(2, 300), cols: cols.clamp(10, 500), pixel_width: 0, pixel_height: 0 }
}

/// Split off the longest valid UTF-8 prefix, keeping a character cut between two reads for the next one.
fn take_utf8(pending: &mut Vec<u8>) -> String {
    let valid = match std::str::from_utf8(pending) {
        Ok(_) => pending.len(),
        // An invalid byte in the middle is not a cut character: pass it on as U+FFFD.
        Err(error) if error.error_len().is_some() => pending.len(),
        Err(error) => error.valid_up_to(),
    };
    let rest = pending.split_off(valid);
    let text = String::from_utf8_lossy(pending).into_owned();
    *pending = rest;
    text
}

/// The largest chat that can be handed to the CLI; a longer one keeps its newest part.
const MAX_HANDOFF_BYTES: usize = 512 * 1024;

/// The tail of `text` that fits `max` bytes, cut on a character boundary.
fn newest_part(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// Save a chat for the CLI to pick up, under the session folder's own
/// `.hormachuelos\handoff`, and return the prompt that points the CLI at it.
/// The page supplies only the chat text: the file name and the prompt are made here.
fn write_handoff(dir: &Path, chat: &str) -> Result<String, String> {
    let folder = dir.join(".hormachuelos").join("handoff");
    std::fs::create_dir_all(&folder).map_err(|e| format!("could not save the chat for the CLI: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let name = format!("chat-{stamp}.md");
    let body = newest_part(chat, MAX_HANDOFF_BYTES);
    std::fs::write(folder.join(&name), body).map_err(|e| format!("could not save the chat for the CLI: {e}"))?;
    Ok(format!(
        "Continue the task from my HORMACHUELOS chat. The conversation so far is saved in \
         .hormachuelos/handoff/{name} - read it first, then carry on where it left off."
    ))
}

#[tauri::command]
pub fn term_open(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    shell: String,
    cols: u16,
    rows: u16,
    handoff: Option<String>,
) -> Result<u32, String> {
    if sessions().len() >= MAX_SESSIONS {
        return Err(format!("At most {MAX_SESSIONS} CLI sessions can be open. Close one first."));
    }
    let project = state.root().filter(|root| root.is_dir());
    let mut command = shell_command(&shell, project.as_deref())?;
    let dir = project.or_else(user_home);
    if let Some(chat) = handoff.filter(|chat| !chat.trim().is_empty()) {
        let folder = dir.as_deref().ok_or("no folder to hand the chat over in")?;
        // Devin takes its first prompt after `--`; the HORMACHUELOS CLI after `--prompt`.
        command.arg(if shell == "devin" { "--" } else { "--prompt" });
        command.arg(write_handoff(folder, &chat)?);
    }
    if let Some(dir) = dir {
        command.cwd(dir);
    }

    let pair = native_pty_system().openpty(pty_size(cols, rows)).map_err(|e| e.to_string())?;
    let child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    sessions().insert(id, Session { writer, master: pair.master, child });

    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let data = take_utf8(&mut pending);
                    if !data.is_empty() {
                        let _ = app.emit("term-data", TermData { id, data });
                    }
                }
            }
        }
        // The CLI ended on its own: make sure nothing it started outlives it.
        let ended = sessions().remove(&id);
        if let Some(session) = ended {
            end(session);
        }
        let _ = app.emit("term-exit", id);
    });
    Ok(id)
}

#[tauri::command]
pub fn term_write(id: u32, data: String) -> Result<(), String> {
    if data.len() > MAX_WRITE_BYTES {
        return Err("That paste is too large for the CLI.".into());
    }
    let mut map = sessions();
    let session = map.get_mut(&id).ok_or("terminal closed")?;
    session.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    session.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let map = sessions();
    let session = map.get(&id).ok_or("terminal closed")?;
    session.master.resize(pty_size(cols, rows)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_close(id: u32) {
    // Taken out of the map first, so the slow tree kill never holds the lock.
    let closed = sessions().remove(&id);
    if let Some(session) = closed {
        end(session);
    }
}

/// How long one `hormachuelos session ...` call may take before it is given up.
const CLI_CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Run the CLI once, hidden, in `dir`, and return what it printed. Same rules as a
/// session: node and the script by full path, hardened environment, no shell.
fn run_cli(dir: &Path, args: &[&str]) -> Result<String, String> {
    let node = node_exe(Some(dir)).ok_or("Node.js is not installed.")?;
    let script = cli_script(&node, Some(dir)).ok_or("The HORMACHUELOS CLI is not installed.")?;
    let mut command = std::process::Command::new(node);
    command
        .arg(script)
        .args(args)
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    for name in BLOCKED_ENV {
        command.env_remove(name);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|e| format!("could not start the CLI: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("no CLI output")?;
    // Read on a thread, so a CLI that hangs is stopped at the deadline instead of hanging the app.
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let deadline = std::time::Instant::now() + CLI_CALL_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The CLI took too long to answer.".into());
            }
        }
    }
    reader.join().map_err(|_| "could not read the CLI's output".to_string())
}

/// The first JSON value in CLI output that may carry a log line before it.
fn first_json(text: &str) -> Option<serde_json::Value> {
    let start = text.find(|c| c == '[' || c == '{')?;
    serde_json::from_str(&text[start..]).ok()
}

fn session_markdown(export: &serde_json::Value) -> String {
    let title = export
        .pointer("/info/title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("CLI session");
    let mut turns = Vec::new();
    for message in export.get("messages").and_then(serde_json::Value::as_array).into_iter().flatten() {
        let role = message
            .pointer("/info/role")
            .or_else(|| message.get("role"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let text: Vec<&str> = message
            .get("parts")
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter(|part| part.get("type").and_then(serde_json::Value::as_str) == Some("text"))
            .filter(|part| !part.get("synthetic").and_then(serde_json::Value::as_bool).unwrap_or(false))
            .filter_map(|part| part.get("text").and_then(serde_json::Value::as_str))
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .collect();
        if text.is_empty() {
            continue;
        }
        let who = match role {
            "user" => "You",
            "assistant" => "HORMACHUELOS CLI",
            _ => continue,
        };
        turns.push(format!("## {who}\n\n{}", text.join("\n\n")));
    }
    if turns.is_empty() {
        return String::new();
    }
    format!("# {title}\n\nHanded over from the HORMACHUELOS CLI.\n\n{}\n", turns.join("\n\n"))
}

/// CLI -> Chat: the newest CLI session in the open project, as Markdown for the chat.
#[tauri::command]
pub async fn term_cli_transcript(state: tauri::State<'_, Arc<AppState>>) -> Result<String, String> {
    let dir = state
        .root()
        .filter(|root| root.is_dir())
        .or_else(user_home)
        .ok_or("no folder to read CLI sessions from")?;
    tauri::async_runtime::spawn_blocking(move || {
        let list = first_json(&run_cli(&dir, &["session", "list", "--format", "json", "-n", "1"])?)
            .ok_or("The CLI did not list its sessions.")?;
        let id = list
            .pointer("/0/id")
            .and_then(serde_json::Value::as_str)
            .ok_or("No CLI session here yet - chat in the CLI first.")?
            .to_string();
        // An id is the CLI's own; still, only plain ids go back to it as an argument.
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            return Err("The CLI gave an unexpected session id.".to_string());
        }
        let export = first_json(&run_cli(&dir, &["session", "export", &id])?)
            .ok_or("The CLI could not export the session.")?;
        let markdown = session_markdown(&export);
        if markdown.is_empty() {
            return Err("That CLI session has no conversation yet.".to_string());
        }
        Ok(newest_part(&markdown, MAX_HANDOFF_BYTES).to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The page just loaded: any session still open belongs to a page that is gone
/// (a reload), so nobody can see or type into it. End them all, so orphans never
/// pile up against MAX_SESSIONS or keep CLIs running unseen.
#[tauri::command]
pub fn term_reset() {
    close_all();
}

/// End every session, so none outlives the app.
pub fn close_all() {
    let all: Vec<Session> = sessions().drain().map(|(_, session)| session).collect();
    for session in all {
        end(session);
    }
}

/// End a session's whole process tree: the CLI and anything it started (a dev
/// server, a build). `Child::kill` alone would end only node itself.
fn end(mut session: Session) {
    #[cfg(windows)]
    if let Some(pid) = session.child.process_id() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // By full path, like node.exe: a taskkill.exe planted elsewhere is never run.
        let taskkill = std::env::var_os("SystemRoot")
            .map(|root| Path::new(&root).join(r"System32\taskkill.exe"))
            .filter(|path| path.is_file());
        if let Some(taskkill) = taskkill {
            let _ = std::process::Command::new(taskkill)
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    }
    // The pty made the CLI a session leader (setsid), so its pid is also its process
    // group: killing the group ends everything it started that stayed in it.
    #[cfg(unix)]
    if let Some(pid) = session.child.process_id() {
        crate::tools::kill_group(pid);
    }
    let _ = session.child.kill();
}

