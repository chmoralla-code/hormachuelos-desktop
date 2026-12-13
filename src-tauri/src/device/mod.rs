//! Devices: Android emulators and iOS simulators, live in the side panel and
//! driven by the AI.
//!
//! The app does not talk to adb or simctl itself. It runs two open-source
//! helpers, installed with npm on first use at pinned versions:
//!
//! - Expo's `expo-device-hub` (MIT) lists and boots devices, streams each
//!   screen as H.264 over a WebSocket and takes taps, keys and text back. The
//!   Device tab talks to it directly on 127.0.0.1 with a token the app makes.
//! - Callstack's `agent-device` (MIT) is the AI's hands: accessibility
//!   snapshots with refs, presses, typing, app launches, screenshots.
//!
//! A remote device host (a Mac for iOS simulators, or a Linux box) runs the
//! same two helpers, set up and tunnelled over SSH (`ssh.rs`); from here on it
//! looks exactly like this PC, only on other loopback ports.

pub mod android_setup;
pub mod ssh;

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const HUB_PACKAGE: (&str, &str) = ("expo-device-hub", "0.26.1");
pub const AGENT_PACKAGE: (&str, &str) = ("agent-device", "0.21.41");
/// This PC, as a device host.
pub const LOCAL: &str = "local";
/// The app's webview origins the hub is told about. It takes only http(s)
/// origins; Mac and Linux's `tauri://localhost` already passes its own
/// loopback rule for the API and the stream. A debug build's page comes from
/// the dev server.
fn app_origins() -> Vec<&'static str> {
    let mut origins = vec!["http://tauri.localhost"];
    if cfg!(debug_assertions) {
        origins.push("http://localhost:5173");
    }
    origins
}
/// The agent-device commands the AI may run: ones that act on the one device
/// it was given. Left out: connection, daemon, proxy, session and provider
/// commands (they reach other devices, daemons or the network), batch and
/// replay (they run commands this list does not see), and the ones that write
/// files where they are told (screenshot, record, trace: device_screenshot
/// shows the screen instead).
const ALLOWED_AGENT_COMMANDS: [&str; 46] = [
    "alert", "app-switcher", "apps", "appstate", "audit", "back", "capabilities", "click", "clipboard", "close",
    "diff", "doctor", "events", "fill", "find", "focus", "fold", "gesture", "get", "hardware-button", "home",
    "hover", "install", "is", "keyboard", "logs", "longpress", "network", "open", "orientation", "perf", "press",
    "push", "react-native", "reinstall", "scroll", "settings", "snapshot", "swipe", "telephony", "trigger-app-event",
    "tv-remote", "type", "uninstall", "wait", "help",
];
/// Flags the AI may not pass: the app sets which device, session and daemon a
/// command goes to, and nothing may write a file somewhere of its choosing.
const REFUSED_AGENT_FLAGS: [&str; 14] = [
    "--platform", "--device", "--udid", "--serial", "--session", "--config", "--state-dir", "--daemon-base-url",
    "--daemon-auth-token", "--save-script", "--out", "--steps", "--steps-file", "--shutdown",
];
const AGENT_OUTPUT_CAP: usize = 24_000;

/// Started before the hub: every program it starts (adb, the emulator) opens
/// without a console window on Windows. Own code; the hub has no such switch.
const HIDE_WINDOWS_PRELOAD: &str = r#"import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
// Put windowsHide: true into the call's options, adding them if missing.
const patch = (args) => {
  let at = args.findIndex((arg, index) => index > 0 && arg && typeof arg === "object" && !Array.isArray(arg));
  if (at < 0) {
    at = Array.isArray(args[1]) ? 2 : 1;
    if (args[at] == null) args[at] = {};
    else args.splice(at, 0, {});
  }
  if (args[at].windowsHide === undefined) args[at] = { ...args[at], windowsHide: true };
  // A detached child has no console at all, so the console program it starts
  // (the emulator starts qemu) opens a window of its own. Attached, it gets
  // the hidden one.
  if (args[at].detached) args[at] = { ...args[at], detached: false };
  return args;
};
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  const original = cp[name];
  const wrapped = function (...args) {
    return original.apply(this, patch(args));
  };
  // exec and execFile promisify to { stdout, stderr }; keep that.
  const custom = original[promisify.custom];
  if (custom) {
    wrapped[promisify.custom] = function (...args) {
      return custom.apply(this, patch(args));
    };
  }
  cp[name] = wrapped;
}
syncBuiltinESMExports();
"#;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub id: String,
    pub label: String,
    /// "local" or "ssh".
    pub kind: String,
    pub ready: bool,
    pub error: Option<String>,
    pub platforms: Vec<String>,
    /// This PC lacks what Android needs (the SDK, a phone or Node.js), and the
    /// tab can set it up.
    pub can_setup: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub host_id: String,
    pub id: String,
    pub platform: String,
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub booted: bool,
    #[serde(default)]
    pub physical: bool,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceList {
    pub hosts: Vec<HostInfo>,
    pub devices: Vec<DeviceInfo>,
}

/// How the webview reaches one host's hub.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub hub_url: String,
    pub token: String,
}

/// A running host: where its helpers listen and the processes that keep them.
#[derive(Clone)]
pub struct Conn {
    pub hub_url: String,
    pub hub_token: String,
    /// `--state-dir <dir>` for this PC, `--config <file>` for a remote host.
    pub agent_args: Vec<String>,
}

pub(crate) struct Running {
    conn: Conn,
    children: Vec<Child>,
    /// Devices this app booted, powered off again when the app quits.
    booted: HashSet<(String, String, String)>,
    /// Loopback ports that must answer while the host is up (a remote host's
    /// tunnelled daemon); empty for this PC.
    probe: Vec<u16>,
}

fn running() -> &'static Mutex<HashMap<String, Running>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Running>>> = OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

/// Each host starts once at a time, so two quick calls do not start two hubs,
/// and a slow remote host never holds up this PC's.
fn start_lock(host_id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(host_id.to_string())
        .or_default()
        .clone()
}

/// A remote host that just failed to start is not tried again for this long:
/// the picker refreshes every few seconds, and each try re-runs its setup.
const REMOTE_RETRY_AFTER: Duration = Duration::from_secs(30);

fn failures() -> &'static Mutex<HashMap<String, (Instant, String)>> {
    static FAILED: OnceLock<Mutex<HashMap<String, (Instant, String)>>> = OnceLock::new();
    FAILED.get_or_init(Default::default)
}

pub fn device_dir() -> PathBuf {
    crate::control::data_dir().join("device")
}

fn random_token() -> String {
    let mut bytes = [0u8; 24];
    let _ = getrandom::getrandom(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn free_port() -> Result<u16> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    Ok(listener.local_addr()?.port())
}

/// A program on PATH, else in the Node.js the Device tab's setup put in the
/// app's own folder.
fn tool(name: &str) -> Result<(PathBuf, Vec<String>)> {
    let mut dirs = crate::bridge::search_dirs();
    let own = android_setup::node_dir();
    dirs.push(own.join("bin"));
    dirs.push(own);
    crate::bridge::find_in(&dirs, name)
        .ok_or_else(|| anyhow!("{name} was not found. Install Node.js from nodejs.org, then try again."))
}

/// npm. Windows' npm.cmd finds its script through variables the shared shim
/// reader cannot follow, and the app's own Node.js is not on PATH for npm's
/// `#!/usr/bin/env node`: both run the npm that ships beside node.
fn npm() -> Result<(PathBuf, Vec<String>)> {
    let beside_node = || -> Option<(PathBuf, Vec<String>)> {
        let (node, _) = tool("node").ok()?;
        let dir = node.parent()?;
        [dir.join("node_modules"), dir.join("..").join("lib").join("node_modules")]
            .into_iter()
            .map(|modules| modules.join("npm").join("bin").join("npm-cli.js"))
            .find(|cli| cli.is_file())
            .map(|cli| (node.clone(), vec![cli.to_string_lossy().into_owned()]))
    };
    if tool("node").is_ok_and(|(node, _)| node.starts_with(android_setup::node_dir())) {
        if let Some(found) = beside_node() {
            return Ok(found);
        }
    }
    tool("npm").or_else(|missing| beside_node().ok_or(missing))
}

/// The Android SDK the emulator and adb come from, the way Android Studio and
/// the hub look for it.
pub fn find_android_sdk() -> Option<PathBuf> {
    android_sdk_in(
        |key| std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from),
        crate::bridge::find_in(&crate::bridge::search_dirs(), "adb").map(|(path, _)| path),
    )
}

fn android_sdk_in(env: impl Fn(&str) -> Option<PathBuf>, adb: Option<PathBuf>) -> Option<PathBuf> {
    let looks_like_sdk = |dir: &Path| dir.join("platform-tools").is_dir() || dir.join("emulator").is_dir();
    let mut candidates: Vec<PathBuf> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"].iter().filter_map(|k| env(k)).collect();
    if let Some(local) = env("LOCALAPPDATA") {
        candidates.push(local.join("Android").join("Sdk"));
    }
    if let Some(home) = env("HOME").or_else(|| env("USERPROFILE")) {
        candidates.push(home.join("Library").join("Android").join("sdk"));
        candidates.push(home.join("Android").join("Sdk"));
    }
    if let Some(sdk) = adb.as_deref().and_then(Path::parent).and_then(Path::parent) {
        candidates.push(sdk.to_path_buf());
    }
    candidates.into_iter().find(|dir| looks_like_sdk(dir))
}

/// Install `name@version` into its own folder once, and return the package's
/// root. The folder gets its own package.json first: without one npm walks up
/// and installs into whatever project it finds above.
pub fn ensure_package(name: &str, version: &str) -> Result<PathBuf> {
    let dir = device_dir().join("tools").join(name).join(version);
    let root = dir.join("node_modules").join(name);
    if installed_version(&root).as_deref() == Some(version) {
        return Ok(root);
    }
    std::fs::create_dir_all(&dir)?;
    let manifest = dir.join("package.json");
    if !manifest.is_file() {
        std::fs::write(&manifest, "{\"private\":true}\n")?;
    }
    let (npm, prefix) = npm()?;
    let output = crate::bridge::command_for(&npm, &prefix)
        .args(["install", &format!("{name}@{version}"), "--no-audit", "--no-fund", "--loglevel=error"])
        .current_dir(&dir)
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("Could not run npm to install {name}"))?;
    if !output.status.success() || installed_version(&root).as_deref() != Some(version) {
        let err = String::from_utf8_lossy(&output.stderr);
        bail!("Installing {name} {version} failed: {}", tail(&err, 600));
    }
    Ok(root)
}

fn installed_version(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join("package.json")).ok()?;
    let manifest: Value = serde_json::from_str(&text).ok()?;
    manifest["version"].as_str().map(str::to_string)
}

/// The script a package's `bin` names (`bin` is a path, or a map by command).
pub fn bin_entry(root: &Path, command: &str) -> Result<PathBuf> {
    let manifest: Value = serde_json::from_str(&std::fs::read_to_string(root.join("package.json"))?)?;
    let rel = match &manifest["bin"] {
        Value::String(path) => path.clone(),
        Value::Object(map) => map
            .get(command)
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("{command} is not in {}'s bin", root.display()))?
            .to_string(),
        _ => bail!("{} has no bin", root.display()),
    };
    Ok(root.join(rel))
}

fn tail(text: &str, max: usize) -> String {
    let text = text.trim();
    let start = text.char_indices().rev().nth(max).map(|(i, _)| i).unwrap_or(0);
    text[start..].to_string()
}

/// A hub from an earlier run that did not get to stop (a crash, a kill) still
/// holds its emulator; end it before starting a new one. Only a node process
/// is ended, never whatever reused the pid.
fn stop_stale_hub() {
    let file = device_dir().join("hub.json");
    let Some(pid) = std::fs::read_to_string(&file)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["pid"].as_u64())
    else {
        return;
    };
    let _ = std::fs::remove_file(&file);
    kill_if_node(pid as u32);
}

fn kill_if_node(pid: u32) {
    kill_if_named(pid, "node");
}

/// End process `pid` (and, on Windows, its children) only if it is still the
/// program we started: a stale pid may belong to something else by now.
fn kill_if_named(pid: u32, program: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let list = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .creation_flags(0x0800_0000)
            .output();
        if let Ok(out) = list {
            if String::from_utf8_lossy(&out.stdout).to_ascii_lowercase().contains(&format!("\"{program}.exe\"")) {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .creation_flags(0x0800_0000)
                    .output();
            }
        }
    }
    #[cfg(unix)]
    {
        let comm = Command::new("ps").args(["-p", &pid.to_string(), "-o", "comm="]).output();
        if let Ok(out) = comm {
            if String::from_utf8_lossy(&out.stdout).contains(program) {
                let _ = Command::new("kill").arg(pid.to_string()).output();
            }
        }
    }
}

/// The hub's command line, without node itself.
pub fn hub_args(cli: &Path, preload: Option<&Path>, port: u16, platform: Option<&str>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(preload) = preload {
        args.push("--import".into());
        args.push(url::Url::from_file_path(preload).map(|u| u.to_string()).unwrap_or_default());
    }
    args.push(cli.to_string_lossy().into_owned());
    for arg in ["--port", &port.to_string(), "--host", "127.0.0.1", "--require-token", "--hide-sidebar", "--hide-boot-device"] {
        args.push(arg.to_string());
    }
    for origin in app_origins() {
        // CORS for the Android view's own calls; frame-ancestor for the hub's
        // own page, which the Device tab shows for iOS simulators.
        for flag in ["--cors-origin", "--frame-ancestor"] {
            args.push(flag.into());
            args.push(origin.into());
        }
    }
    if let Some(platform) = platform {
        args.push("--platform".into());
        args.push(platform.into());
    }
    // scrcpy's video turns with the screen and its touch points follow it. The
    // default (the emulator's own frames) stays upright-for-portrait while
    // touches land on the turned screen, so a landscape app's right half could
    // not be tapped.
    args.push("--stream-source".into());
    args.push("scrcpy".into());
    args
}

/// The hub makes its own session token (whatever the environment says) and
/// prints it once, in its "Local:" link. Some(token) for that line.
pub fn printed_token(line: &str) -> Option<String> {
    let rest = line.split("?token=").nth(1)?;
    let token: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || "-._~".contains(*c)).collect();
    (!token.is_empty()).then_some(token)
}

/// Copy the hub's output into hub.log, keeping its token out of the file,
/// and hand the token over once it is printed.
fn pipe_hub_output(output: impl std::io::Read + Send + 'static, log: std::sync::Arc<Mutex<std::fs::File>>, token: std::sync::Arc<OnceLock<String>>) {
    use std::io::{BufRead, Write};
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(output).lines().map_while(std::result::Result::ok) {
            let mut line = line;
            if let Some(found) = printed_token(&line) {
                let _ = token.set(found);
            }
            if let Some(known) = token.get() {
                line = line.replace(known.as_str(), "<token>");
            }
            let _ = writeln!(log.lock().unwrap_or_else(|e| e.into_inner()), "{line}");
        }
    });
}

async fn wait_ready(hub_url: &str, token: &OnceLock<String>, child: &mut Child, log: &Path) -> Result<String> {
    let client = reqwest::Client::new();
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let text = std::fs::read_to_string(log).unwrap_or_default();
            bail!("The device hub stopped ({status}): {}", tail(&text, 600));
        }
        let ready = client
            .get(format!("{hub_url}/readyz"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        if let (true, Some(token)) = (ready, token.get()) {
            return Ok(token.clone());
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            bail!("The device hub did not start in time.");
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

async fn start_local() -> Result<Running> {
    let (hub_root, agent_root) = tauri::async_runtime::spawn_blocking(|| -> Result<(PathBuf, PathBuf)> {
        Ok((ensure_package(HUB_PACKAGE.0, HUB_PACKAGE.1)?, ensure_package(AGENT_PACKAGE.0, AGENT_PACKAGE.1)?))
    })
    .await??;
    drop(agent_root);
    stop_stale_hub();
    let dir = device_dir();
    std::fs::create_dir_all(&dir)?;
    let preload = dir.join("hide-windows.mjs");
    std::fs::write(&preload, HIDE_WINDOWS_PRELOAD)?;
    let (node, node_prefix) = tool("node")?;
    let port = free_port()?;
    let platform = if cfg!(target_os = "macos") { None } else { Some("android") };
    let args = hub_args(
        &bin_entry(&hub_root, HUB_PACKAGE.0)?,
        cfg!(windows).then_some(preload.as_path()),
        port,
        platform,
    );
    let log = dir.join("hub.log");
    let out = std::fs::File::create(&log)?;
    let mut command = crate::bridge::command_for(&node, &node_prefix);
    command
        .args(&args)
        .env_remove("EXPO_DEVICE_HUB_SESSION_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(sdk) = find_android_sdk() {
        command.env("ANDROID_HOME", &sdk).env("ANDROID_SDK_ROOT", &sdk);
    }
    let mut child = command.spawn().context("Could not start the device hub")?;
    let printed = std::sync::Arc::new(OnceLock::new());
    let out = std::sync::Arc::new(Mutex::new(out));
    if let Some(stdout) = child.stdout.take() {
        pipe_hub_output(stdout, out.clone(), printed.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        pipe_hub_output(stderr, out, printed.clone());
    }
    let _ = std::fs::write(dir.join("hub.json"), json!({ "pid": child.id(), "port": port }).to_string());
    let hub_url = format!("http://127.0.0.1:{port}");
    let token = wait_ready(&hub_url, &printed, &mut child, &log).await?;
    let state = dir.join("agent-device");
    std::fs::create_dir_all(&state)?;
    Ok(Running {
        conn: Conn {
            hub_url,
            hub_token: token,
            agent_args: vec!["--state-dir".into(), state.to_string_lossy().into_owned()],
        },
        children: vec![child],
        booted: HashSet::new(),
        probe: Vec::new(),
    })
}

fn alive(run: &mut Running) -> bool {
    run.children.iter_mut().all(|child| matches!(child.try_wait(), Ok(None)))
        && run.probe.iter().all(|port| {
            std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], *port)), Duration::from_millis(300)).is_ok()
        })
}

/// Stop a helper we started: politely first on Mac and Linux, so the hub can
/// end its own scrcpy and adb helpers; Windows ends the whole tree.
fn stop_child(child: &mut Child) {
    #[cfg(windows)]
    kill_if_node(child.id());
    #[cfg(unix)]
    {
        let _ = Command::new("kill").args(["-TERM", &child.id().to_string()]).output();
        let until = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < until && matches!(child.try_wait(), Ok(None)) {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The host's helpers, started on first use and again if they died.
pub async fn conn(host_id: &str) -> Result<Conn> {
    if let Some(conn) = live_conn(host_id) {
        return Ok(conn);
    }
    let lock = start_lock(host_id);
    let _guard = lock.lock().await;
    if let Some(conn) = live_conn(host_id) {
        return Ok(conn);
    }
    let run = if host_id == LOCAL {
        start_local().await?
    } else {
        if let Some((at, why)) = failures().lock().unwrap_or_else(|e| e.into_inner()).get(host_id) {
            if at.elapsed() < REMOTE_RETRY_AFTER {
                bail!("{why}");
            }
        }
        let host = ssh::host(host_id).ok_or_else(|| anyhow!("No device host named {host_id}."))?;
        match ssh::start(&host).await {
            Ok(run) => {
                failures().lock().unwrap_or_else(|e| e.into_inner()).remove(host_id);
                run
            }
            Err(err) => {
                failures().lock().unwrap_or_else(|e| e.into_inner()).insert(host_id.to_string(), (Instant::now(), err.to_string()));
                return Err(err);
            }
        }
    };
    let conn = run.conn.clone();
    running().lock().unwrap_or_else(|e| e.into_inner()).insert(host_id.to_string(), run);
    Ok(conn)
}

fn live_conn(host_id: &str) -> Option<Conn> {
    let mut map = running().lock().unwrap_or_else(|e| e.into_inner());
    let run = map.get_mut(host_id)?;
    if alive(run) {
        return Some(run.conn.clone());
    }
    for child in &mut run.children {
        stop_child(child);
    }
    map.remove(host_id);
    None
}

/// Drop a host's running helpers (its tunnel, for a remote one).
pub fn forget(host_id: &str) {
    failures().lock().unwrap_or_else(|e| e.into_inner()).remove(host_id);
    if let Some(mut run) = running().lock().unwrap_or_else(|e| e.into_inner()).remove(host_id) {
        for child in &mut run.children {
            stop_child(child);
        }
    }
}

/// Stop every host's helpers, after powering off the devices this app booted.
pub fn stop_all() {
    let mut map = running().lock().unwrap_or_else(|e| e.into_inner());
    let client = reqwest::blocking::Client::new();
    for (_, mut run) in map.drain() {
        for (platform, id, name) in &run.booted {
            let _ = client
                .post(format!("{}/api/devices/shutdown", run.conn.hub_url))
                .bearer_auth(&run.conn.hub_token)
                .json(&json!({ "platform": platform, "id": id, "name": name }))
                .timeout(Duration::from_secs(8))
                .send();
        }
        for child in &mut run.children {
            stop_child(child);
        }
    }
    let _ = std::fs::remove_file(device_dir().join("hub.json"));
}

fn hosts_info() -> Vec<(String, String, String, Vec<String>)> {
    let local_platforms = if cfg!(target_os = "macos") { vec!["android", "ios"] } else { vec!["android"] };
    let mut hosts = vec![(
        LOCAL.to_string(),
        "This computer".to_string(),
        "local".to_string(),
        local_platforms.into_iter().map(String::from).collect(),
    )];
    for host in ssh::hosts() {
        hosts.push((host.id.clone(), host.label.clone(), "ssh".into(), host.platforms.clone()));
    }
    hosts
}

pub async fn hub_json(conn: &Conn, method: reqwest::Method, path: &str, body: Option<Value>, timeout: Duration) -> Result<Value> {
    let mut request = reqwest::Client::new()
        .request(method, format!("{}{path}", conn.hub_url))
        .bearer_auth(&conn.hub_token)
        .timeout(timeout);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await?;
    let status = response.status();
    let value: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() || value["ok"] == Value::Bool(false) {
        let why = value["error"].as_str().unwrap_or(status.canonical_reason().unwrap_or("error"));
        bail!("{why}");
    }
    Ok(value)
}

pub fn parse_devices(host_id: &str, value: &Value) -> Vec<DeviceInfo> {
    let mut devices = Vec::new();
    for key in ["emulators", "simulators"] {
        for item in value[key].as_array().into_iter().flatten() {
            let Ok(mut device) = serde_json::from_value::<DeviceInfo>(json!({
                "hostId": host_id,
                "id": item["id"],
                "platform": item["platform"].as_str().unwrap_or(if key == "emulators" { "android" } else { "ios" }),
                "name": item["name"],
                "version": item["version"].as_str().unwrap_or(""),
                "booted": item["booted"].as_bool().unwrap_or(false),
                "physical": item["physical"].as_bool().unwrap_or(false),
                "model": item["model"],
            })) else {
                continue;
            };
            if item["supported"] == Value::Bool(false) {
                continue;
            }
            device.host_id = host_id.to_string();
            devices.push(device);
        }
    }
    devices
}

pub async fn list(host_filter: Option<&str>) -> DeviceList {
    // Every host at once: an unreachable remote host must not hold up the rest.
    let checks = hosts_info()
        .into_iter()
        .filter(|(id, ..)| host_filter.is_none_or(|f| f == id))
        .map(|(id, label, kind, platforms)| async move {
            let mut info = HostInfo { id: id.clone(), label, kind, ready: false, error: None, platforms, can_setup: false };
            let mut devices = Vec::new();
            if id == LOCAL && tool("node").is_err() {
                info.can_setup = true;
                info.error = Some("This computer needs Node.js and an Android emulator for the Device tab.".into());
                return (info, devices);
            }
            if id == LOCAL && !cfg!(target_os = "macos") && find_android_sdk().is_none() {
                info.can_setup = true;
                info.error = Some("No Android emulator on this computer yet.".into());
                return (info, devices);
            }
            match conn(&id).await {
                Ok(conn) => match hub_devices(&conn, id == LOCAL).await {
                    Ok(value) => {
                        info.ready = true;
                        devices = parse_devices(&id, &value);
                        info.can_setup = id == LOCAL && !devices.iter().any(|d| d.platform == "android" && !d.physical);
                    }
                    Err(err) => info.error = Some(err.to_string()),
                },
                Err(err) => info.error = Some(err.to_string()),
            }
            (info, devices)
        });
    let mut out = DeviceList { hosts: Vec::new(), devices: Vec::new() };
    for (info, devices) in futures_util::future::join_all(checks).await {
        out.hosts.push(info);
        out.devices.extend(devices);
    }
    out
}

pub async fn find_device(host_id: &str, device_id: &str) -> Result<DeviceInfo> {
    let listed = list(Some(host_id)).await;
    if let Some(error) = listed.hosts.first().and_then(|h| h.error.clone()) {
        bail!(error);
    }
    listed
        .devices
        .into_iter()
        .find(|d| d.id == device_id || d.name == device_id)
        .ok_or_else(|| anyhow!("No device {device_id} on {host_id}. Call device_list to see what is there."))
}

fn find_adb() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };
    if let Some(sdk) = find_android_sdk() {
        let path = sdk.join("platform-tools").join(exe);
        if path.is_file() {
            return Some(path);
        }
    }
    crate::bridge::find_in(&crate::bridge::search_dirs(), "adb").map(|(path, _)| path)
}

async fn adb_output(adb: &Path, args: &[&str]) -> Option<std::process::Output> {
    adb_output_within(adb, args, Duration::from_secs(5)).await
}

/// adb's answer, or None when it takes longer than `limit`. A frozen phone
/// leaves `adb shell` waiting forever, so the program is ended, not left behind.
async fn adb_output_within(adb: &Path, args: &[&str], limit: Duration) -> Option<std::process::Output> {
    let mut command = tokio::process::Command::new(adb);
    command.args(args).stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    tokio::time::timeout(limit, command.output())
        .await
        .ok()
        .and_then(std::result::Result::ok)
}

/// What an emulator's own control port says. The emulator's main loop greets
/// every connection at once, so a process that was suspended or deadlocked
/// stays silent, while a busy guest does not (the host side keeps answering).
/// `adb` cannot tell: it still lists a frozen phone as "device" while every
/// `adb shell` to it waits forever, and so does the device hub, whose adb
/// calls have no time limit.
#[derive(Debug, PartialEq)]
enum Console {
    Answers,
    Silent,
    Gone,
}

/// The console port of an emulator serial (`emulator-5554` is 5554).
fn console_port(serial: &str) -> Option<u16> {
    serial.strip_prefix("emulator-")?.parse().ok()
}

async fn console_state(port: u16) -> Console {
    use tokio::io::AsyncReadExt;
    // Windows reports a closed loopback port only after about two seconds of
    // retries, so the connect gets longer than the greeting does.
    let connect = tokio::time::timeout(Duration::from_secs(4), tokio::net::TcpStream::connect(("127.0.0.1", port))).await;
    let mut stream = match connect {
        Err(_) => return Console::Silent,
        Ok(Err(_)) => return Console::Gone,
        Ok(Ok(stream)) => stream,
    };
    let mut greeting = [0u8; 16];
    match tokio::time::timeout(Duration::from_secs(2), stream.read(&mut greeting)).await {
        Err(_) => Console::Silent,
        Ok(Ok(n)) if n > 0 => Console::Answers,
        Ok(_) => Console::Gone,
    }
}

/// Silent twice, 1.5 s apart: a phone that no longer answers, not a slow moment.
async fn emulator_frozen(serial: &str) -> bool {
    let Some(port) = console_port(serial) else { return false };
    if console_state(port).await != Console::Silent {
        return false;
    }
    tokio::time::sleep(Duration::from_millis(1500)).await;
    console_state(port).await == Console::Silent
}

/// The emulators in `adb devices` output, by serial.
fn emulator_serials(listing: &str) -> Vec<String> {
    listing
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|serial| console_port(serial).is_some())
        .map(str::to_string)
        .collect()
}

/// The process listening on `port`, from `netstat -ano` output.
#[cfg(any(windows, test))]
fn listener_pid(netstat: &str, port: u16) -> Option<u32> {
    let suffix = format!(":{port}");
    netstat.lines().find_map(|line| {
        let cols: Vec<&str> = line.split_whitespace().collect();
        let listening = cols.len() >= 5 && cols[3].eq_ignore_ascii_case("LISTENING") && cols[1].ends_with(&suffix);
        if listening { cols[4].parse().ok() } else { None }
    })
}

fn find_listener_pid(port: u16) -> Option<u32> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("netstat").args(["-ano", "-p", "tcp"]).creation_flags(0x0800_0000).output().ok()?;
        listener_pid(&String::from_utf8_lossy(&out.stdout), port)
    }
    #[cfg(unix)]
    {
        let out = Command::new("lsof").args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-t"]).output().ok()?;
        String::from_utf8_lossy(&out.stdout).lines().next()?.trim().parse().ok()
    }
}

fn process_name(pid: u32) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .creation_flags(0x0800_0000)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        Some(text.lines().next()?.split(',').next()?.trim().trim_matches('"').to_string())
    }
    #[cfg(unix)]
    {
        let out = Command::new("ps").args(["-p", &pid.to_string(), "-o", "comm="]).output().ok()?;
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }
}

/// End a phone that stopped answering. Its console port belongs to the
/// emulator process, which is found there and ended with its helpers; only a
/// process named like an emulator is ever touched.
async fn force_stop_emulator(serial: &str) -> Result<()> {
    let port = console_port(serial).ok_or_else(|| anyhow!("{serial} is not an emulator."))?;
    let serial = serial.to_string();
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let pid = find_listener_pid(port).ok_or_else(|| {
            anyhow!("{serial} stopped answering and its process could not be found. End the \"qemu-system\" process yourself.")
        })?;
        let name = process_name(pid).unwrap_or_default();
        if !name.to_ascii_lowercase().contains("qemu-system") {
            bail!("Port {port} belongs to {name}, not to an emulator, so it was left alone.");
        }
        #[cfg(windows)]
        let ended = {
            use std::os::windows::process::CommandExt;
            Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).creation_flags(0x0800_0000).output()
        };
        #[cfg(unix)]
        let ended = Command::new("kill").args(["-9", &pid.to_string()]).output();
        if !ended.map(|out| out.status.success()).unwrap_or(false) {
            bail!("{serial} stopped answering, and this app is not allowed to end it (it was started as administrator). End the \"qemu-system\" process yourself.");
        }
        let until = Instant::now() + Duration::from_secs(8);
        while Instant::now() < until {
            if find_listener_pid(port).is_none() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        bail!("{serial} did not stop.")
    })
    .await??;
    Ok(())
}

static FROZEN_CHECK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// End every local emulator that stopped answering. Ok(true) when one was ended.
async fn stop_frozen_emulators() -> Result<bool> {
    let _one_at_a_time = FROZEN_CHECK.lock().await;
    let Some(adb) = find_adb() else { return Ok(false) };
    let Some(out) = adb_output(&adb, &["devices"]).await else { return Ok(false) };
    let mut ended = false;
    for serial in emulator_serials(&String::from_utf8_lossy(&out.stdout)) {
        if emulator_frozen(&serial).await {
            eprintln!("[device] {serial} stopped answering; ending it so it can start again");
            force_stop_emulator(&serial).await?;
            ended = true;
        }
    }
    Ok(ended)
}

/// The hub's device list. Its adb calls have no time limit, so one frozen
/// phone leaves this answer hanging for good; when it is slow, look for such
/// a phone, end it, and ask again.
async fn hub_devices(conn: &Conn, local: bool) -> Result<Value> {
    let ask = || hub_json(conn, reqwest::Method::GET, "/api/devices", None, Duration::from_secs(30));
    if !local {
        return ask().await;
    }
    let first = ask();
    tokio::pin!(first);
    tokio::select! {
        reply = &mut first => reply,
        _ = tokio::time::sleep(Duration::from_secs(4)) => match stop_frozen_emulators().await {
            Ok(true) => ask().await,
            Ok(false) => first.await,
            Err(err) => Err(err),
        },
    }
}

/// Wait for Android's display and encoder services (`sys.boot_completed = 1`)
/// before streaming its screen; opening scrcpy mid-boot fails mid-header and
/// locks the hub into a cooldown.
async fn wait_android_booted(serial: &str, name: &str) -> Result<()> {
    let Some(adb) = find_adb() else {
        tokio::time::sleep(Duration::from_millis(2000)).await;
        return Ok(());
    };
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut missing = 0u8;
    loop {
        if let Some(out) = adb_output(&adb, &["-s", serial, "shell", "getprop", "sys.boot_completed"]).await {
            if String::from_utf8_lossy(&out.stdout).trim() == "1" {
                tokio::time::sleep(Duration::from_millis(1500)).await;
                return Ok(());
            }
            let err = String::from_utf8_lossy(&out.stderr);
            if err.contains("not found") || err.contains("offline") {
                missing += 1;
                if missing >= 5 {
                    bail!("{name} stopped before it finished starting.");
                }
            } else {
                missing = 0;
            }
        } else if emulator_frozen(serial).await {
            let _ = force_stop_emulator(serial).await;
            bail!("{name} stopped answering, so it was ended. Open it again to start it fresh.");
        }
        if Instant::now() > deadline {
            bail!("{name} did not finish starting.");
        }
        tokio::time::sleep(Duration::from_millis(750)).await;
    }
}

pub async fn boot(device: &DeviceInfo) -> Result<DeviceInfo> {
    if device.booted {
        if device.platform == "android" && device.host_id == LOCAL {
            wait_android_booted(&device.id, &device.name).await?;
        }
        return Ok(device.clone());
    }
    let conn = conn(&device.host_id).await?;
    let body = json!({ "platform": device.platform, "id": device.id, "name": device.name });
    hub_json(&conn, reqwest::Method::POST, "/api/devices/boot", Some(body), Duration::from_secs(200)).await?;
    if let Some(run) = running().lock().unwrap_or_else(|e| e.into_inner()).get_mut(&device.host_id) {
        run.booted.insert((device.platform.clone(), device.id.clone(), device.name.clone()));
    }
    // The emulator's serial (emulator-5554) replaces the AVD name once it runs.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let listed = list(Some(&device.host_id)).await;
        if let Some(found) = listed.devices.into_iter().find(|d| d.booted && (d.name == device.name || d.id == device.id)) {
            if found.platform == "android" && found.host_id == LOCAL {
                wait_android_booted(&found.id, &found.name).await?;
            }
            return Ok(found);
        }
        if Instant::now() > deadline {
            bail!("{} did not finish starting.", device.name);
        }
        tokio::time::sleep(Duration::from_millis(800)).await;
    }
}

pub async fn shutdown(device: &DeviceInfo) -> Result<()> {
    if device.platform == "android" && device.host_id == LOCAL {
        if let Some(port) = console_port(&device.id) {
            match console_state(port).await {
                Console::Gone => return Ok(()),
                Console::Silent if emulator_frozen(&device.id).await => return force_stop_emulator(&device.id).await,
                _ => {}
            }
        }
    }
    let conn = conn(&device.host_id).await?;
    let body = json!({ "platform": device.platform, "id": device.id, "name": device.name });
    hub_json(&conn, reqwest::Method::POST, "/api/devices/shutdown", Some(body), Duration::from_secs(60)).await?;
    if let Some(run) = running().lock().unwrap_or_else(|e| e.into_inner()).get_mut(&device.host_id) {
        run.booted.retain(|(_, id, name)| id != &device.id && name != &device.name);
    }
    Ok(())
}

/// A PNG of the device's screen, scaled so its long side is at most `max`.
pub async fn screenshot_png(device: &DeviceInfo, max: u32) -> Result<Vec<u8>> {
    if device.platform == "ios" {
        // The simulator's picture comes from agent-device, which has its own
        // capture there; the hub's iOS side has no plain screenshot route.
        let file = std::env::temp_dir().join(format!("hm-device-{}.png", random_token()));
        let args = vec!["screenshot".to_string(), file.to_string_lossy().into_owned()];
        run_agent(device, &session_name("panel", &device.host_id, &device.id), &args).await?;
        let bytes = std::fs::read(&file).context("agent-device made no screenshot")?;
        let _ = std::fs::remove_file(&file);
        return tauri::async_runtime::spawn_blocking(move || shrink_png(&bytes, max)).await?;
    }
    let conn = conn(&device.host_id).await?;
    let path = format!("/vendor/serve-emu/api/screenshot?device={}", device.id);
    let response = reqwest::Client::new()
        .post(format!("{}{path}", conn.hub_url))
        .bearer_auth(&conn.hub_token)
        .timeout(Duration::from_secs(30))
        .send()
        .await?;
    if !response.status().is_success() {
        bail!("The screenshot failed ({}).", response.status());
    }
    let bytes = response.bytes().await?.to_vec();
    tauri::async_runtime::spawn_blocking(move || shrink_png(&bytes, max)).await?
}

fn shrink_png(bytes: &[u8], max: u32) -> Result<Vec<u8>> {
    let picture = image::load_from_memory(bytes)?;
    if picture.width().max(picture.height()) <= max {
        return Ok(bytes.to_vec());
    }
    let small = picture.resize(max, max, image::imageops::FilterType::Triangle);
    let mut out = std::io::Cursor::new(Vec::new());
    small.write_to(&mut out, image::ImageFormat::Png)?;
    Ok(out.into_inner())
}

/// The agent-device session a chat drives a device with: stable per chat and
/// device, so two chats never share one.
pub fn session_name(chat_id: &str, host_id: &str, device_id: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(format!("{chat_id}|{host_id}|{device_id}").as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("hm-{}", &hex[..24])
}

/// `args` plus the flags that pin it to one device and session, unless the
/// caller already gave them. Refuses the commands that would reconnect or stop
/// the shared helper.
pub fn bound_agent_args(args: &[String], device: &DeviceInfo, session: &str, host_args: &[String]) -> Result<Vec<String>> {
    let first = args.first().map(|a| a.trim().to_ascii_lowercase()).unwrap_or_default();
    if first.is_empty() || first.starts_with('-') {
        bail!("Give an agent-device command first, for example [\"snapshot\", \"-i\"].");
    }
    if !ALLOWED_AGENT_COMMANDS.contains(&first.as_str()) {
        bail!("`{first}` is not allowed here; the app manages the device, its session and the files it writes.");
    }
    for arg in args {
        let name = arg.trim().split('=').next().unwrap_or("").to_ascii_lowercase();
        if REFUSED_AGENT_FLAGS.contains(&name.as_str()) {
            bail!("`{name}` is set by the app; leave it out.");
        }
    }
    // help takes no device flags (agent-device refuses them there).
    if first == "help" {
        return Ok(args.to_vec());
    }
    let mut out: Vec<String> = args.to_vec();
    let id_flag = if device.platform == "ios" { "--udid" } else { "--serial" };
    for (flag, value) in [("--platform", device.platform.as_str()), (id_flag, device.id.as_str()), ("--session", session)] {
        out.push(flag.into());
        out.push(value.into());
    }
    out.extend(host_args.iter().cloned());
    Ok(out)
}

/// Run one agent-device command against a device and return what it printed.
/// A device another of this app's chats still holds is taken over once.
pub async fn run_agent(device: &DeviceInfo, session: &str, args: &[String]) -> Result<String> {
    let conn = conn(&device.host_id).await?;
    let full = bound_agent_args(args, device, session, &conn.agent_args)?;
    match agent_command(&full).await {
        Err(error) if error.to_string().contains("already in use by") && release_others(device, session).await > 0 => {
            agent_command(&full).await
        }
        other => other,
    }
}

/// Close the sessions this app's other chats left on `device`. agent-device
/// lets one session hold a device; a chat that never called device_close
/// would otherwise keep every later chat off it. Only `hm-` sessions (this
/// app's own) are closed. Returns how many were.
pub async fn release_others(device: &DeviceInfo, session: &str) -> usize {
    let Ok(conn) = conn(&device.host_id).await else { return 0 };
    let mut list = vec!["session".to_string(), "list".to_string()];
    list.extend(conn.agent_args.iter().cloned());
    let Ok(text) = agent_command(&list).await else { return 0 };
    let mut closed = 0;
    for name in sessions_holding(&text, &device.id, session) {
        let mut close = vec!["close".to_string(), "--session".to_string(), name];
        close.extend(conn.agent_args.iter().cloned());
        if agent_command(&close).await.is_ok() {
            closed += 1;
        }
    }
    closed
}

/// The `hm-` sessions other than `mine` that `session list` shows on `device_id`.
fn sessions_holding(listing: &str, device_id: &str, mine: &str) -> Vec<String> {
    let json = listing.find('{').and_then(|at| serde_json::from_str::<Value>(&listing[at..]).ok());
    json.as_ref()
        .and_then(|v| v["sessions"].as_array())
        .into_iter()
        .flatten()
        .filter(|s| s["id"] == device_id)
        .filter_map(|s| s["name"].as_str())
        .filter(|name| name.starts_with("hm-") && *name != mine)
        .map(str::to_string)
        .collect()
}

/// Run agent-device with exactly `full` (already bound to a device and session).
async fn agent_command(full: &[String]) -> Result<String> {
    let root = ensure_package(AGENT_PACKAGE.0, AGENT_PACKAGE.1)?;
    let entry = bin_entry(&root, AGENT_PACKAGE.0)?;
    let (node, prefix) = tool("node")?;
    let mut command = tokio::process::Command::from(crate::bridge::command_for(&node, &prefix));
    command.arg(entry).args(full).stdin(Stdio::null()).kill_on_drop(true);
    for key in ["AGENT_DEVICE_DAEMON_BASE_URL", "AGENT_DEVICE_DAEMON_AUTH_TOKEN", "AGENT_DEVICE_CONFIG", "AGENT_DEVICE_SESSION"] {
        command.env_remove(key);
    }
    if let Some(sdk) = find_android_sdk() {
        command.env("ANDROID_HOME", &sdk).env("ANDROID_SDK_ROOT", &sdk);
    }
    let output = tokio::time::timeout(Duration::from_secs(180), command.output())
        .await
        .map_err(|_| anyhow!("agent-device took longer than 3 minutes and was stopped."))??;
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    let err = String::from_utf8_lossy(&output.stderr);
    if !err.trim().is_empty() {
        text.push_str("\n");
        text.push_str(err.trim());
    }
    if text.len() > AGENT_OUTPUT_CAP {
        let cut = text.char_indices().nth(AGENT_OUTPUT_CAP).map(|(i, _)| i).unwrap_or(text.len());
        text.truncate(cut);
        text.push_str("\n... (cut)");
    }
    if !output.status.success() {
        bail!("{}", if text.trim().is_empty() { format!("agent-device failed ({})", output.status) } else { text });
    }
    Ok(text)
}

/// What `device_open` tells the AI: the device, and how to drive it.
pub fn quick_start(device: &DeviceInfo) -> String {
    format!(
        "The user is watching {name} ({platform} {version}) in the Device tab of the side panel.\n\
         Drive it with device_do: pass one agent-device command as an args array. The device, platform and session are added for you.\n\
         Start with [\"open\", \"<app id>\", \"--foreground\"] (unknown id: [\"apps\"] first), then use the @refs it prints:\n\
         [\"press\", \"@e3\", \"--settle\"]  [\"fill\", \"@e5\", \"text\", \"--settle\"]  [\"scroll\", \"down\", \"--settle\"]  [\"back\", \"--settle\"]\n\
         [\"snapshot\", \"-i\"] lists the screen again; [\"alert\", \"accept\"]; [\"settings\", \"appearance\", \"dark\"]; [\"install\", \"<app>\", \"<path to .apk or .app>\"].\n\
         [\"help\", \"workflow\"] has the full guide. device_screenshot shows the screen as a picture.",
        name = device.name,
        platform = if device.platform == "ios" { "iOS" } else { "Android" },
        version = device.version.trim_start_matches("Android ").trim_start_matches("iOS "),
    )
}

// ---------------------------------------------------------------------------
// The AI's device tools: the app's own runs (tools.rs) and Bridge agents
// (bridge/helper.rs) share these.

static AI_ALLOWED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Kept in step with Settings > "Let the AI use devices" on every settings save.
pub fn set_ai_allowed(on: bool) {
    AI_ALLOWED.store(on, std::sync::atomic::Ordering::Relaxed);
}

pub fn ai_allowed() -> bool {
    AI_ALLOWED.load(std::sync::atomic::Ordering::Relaxed)
}

pub const AI_OFF: &str =
    "Devices are off for the AI. Tell the user they can turn on Settings > Devices > \"Let the AI use devices\", then ask again.";

pub const TOOL_NAMES: [&str; 5] = ["device_list", "device_open", "device_screenshot", "device_do", "device_close"];

/// The device tools' definitions, OpenAI function shape.
pub fn tool_schemas() -> Vec<Value> {
    let id_props = json!({
        "hostId": { "type": "string", "description": "Host id from device_list (\"local\" is this computer)" },
        "deviceId": { "type": "string", "description": "Device id from device_list, e.g. emulator-5554 or a simulator UDID" }
    });
    let with = |extra: Value| {
        let mut props = id_props.clone();
        if let (Some(map), Some(more)) = (props.as_object_mut(), extra.as_object()) {
            map.extend(more.clone());
        }
        props
    };
    vec![
        json!({ "type": "function", "function": { "name": "device_list", "description": "Devices: list the Android emulators and iOS simulators the user can run (on this computer and any device hosts), whether each is running, and what each host can run. Call before device_open when you do not know a device id.", "parameters": { "type": "object", "properties": {}, "required": [] } } }),
        json!({ "type": "function", "function": { "name": "device_open", "description": "Devices: open an emulator or simulator in the Device tab of the side panel, where the user watches it; starts it first if it is off (about a minute). Returns how to drive it with device_do. Use it when the user asked to run, test or show something on a phone or emulator. Never start an emulator with a shell command instead: it would open in its own window outside the app.", "parameters": { "type": "object", "properties": with(json!({ "platform": { "type": "string", "enum": ["android", "ios"], "description": "With no deviceId: pick the first device of this platform" } })), "required": [] } } }),
        json!({ "type": "function", "function": { "name": "device_screenshot", "description": "Devices: a picture of the device's screen, to look at.", "parameters": { "type": "object", "properties": id_props, "required": ["deviceId"] } } }),
        json!({ "type": "function", "function": { "name": "device_do", "description": "Devices: run one agent-device command on an open device and return its output. Pass the command as an args array, e.g. [\"open\", \"com.android.settings\", \"--foreground\"], [\"snapshot\", \"-i\"], [\"press\", \"@e3\", \"--settle\"], [\"fill\", \"@e5\", \"hello\", \"--settle\"], [\"scroll\", \"down\", \"--settle\"], [\"back\", \"--settle\"], [\"install\", \"<app>\", \"<path to .apk/.app>\"], [\"help\", \"workflow\"]. The device, platform and your session are added for you.", "parameters": { "type": "object", "properties": with(json!({ "args": { "type": "array", "items": { "type": "string" }, "description": "One agent-device command and its arguments" } })), "required": ["deviceId", "args"] } } }),
        json!({ "type": "function", "function": { "name": "device_close", "description": "Devices: end your session on a device; this also closes the app your session opened. shutdown true also powers the device off; leave it running unless the user asked.", "parameters": { "type": "object", "properties": with(json!({ "shutdown": { "type": "boolean" } })), "required": ["deviceId"] } } }),
    ]
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// Run one device tool for a chat. `emit_open` shows the device in the
/// Device tab; `picture_dir` is where device_screenshot leaves its PNG.
pub async fn run_tool(
    name: &str,
    args: &Value,
    chat_id: &str,
    picture_dir: &Path,
    emit_open: impl Fn(&DeviceInfo),
) -> Result<Value> {
    if !ai_allowed() {
        bail!(AI_OFF);
    }
    if name == "device_list" {
        return Ok(serde_json::to_value(list(None).await)?);
    }
    let host_id = arg(args, "hostId").unwrap_or(LOCAL).to_string();
    let device = match arg(args, "deviceId") {
        Some(id) => find_device(&host_id, id).await?,
        None if name == "device_open" => {
            let platform = arg(args, "platform");
            let listed = list(Some(&host_id)).await;
            if let Some(error) = listed.hosts.first().and_then(|h| h.error.clone()) {
                bail!(error);
            }
            let mut candidates: Vec<DeviceInfo> =
                listed.devices.into_iter().filter(|d| platform.is_none_or(|p| d.platform == p)).collect();
            candidates.sort_by_key(|d| !d.booted);
            candidates.into_iter().next().ok_or_else(|| anyhow!("There is no device to open. Ask the user to create one in Android Studio's Device Manager (or Xcode for iOS)."))?
        }
        None => bail!("deviceId is required; call device_list."),
    };
    let session = session_name(chat_id, &device.host_id, &device.id);
    match name {
        "device_open" => {
            let device = boot(&device).await?;
            release_others(&device, &session).await;
            emit_open(&device);
            Ok(json!({ "ok": true, "hostId": device.host_id, "deviceId": device.id, "name": device.name, "how": quick_start(&device) }))
        }
        "device_screenshot" => {
            let png = screenshot_png(&device, 1600).await?;
            std::fs::create_dir_all(picture_dir)?;
            let path = picture_dir.join(format!("device-{}.png", &random_token()[..12]));
            std::fs::write(&path, png)?;
            Ok(json!({
                "ok": true,
                "path": path.to_string_lossy(),
                "attachNote": format!("This is {}'s screen right now. Look at the picture itself to judge it.", device.name),
            }))
        }
        "device_do" => {
            let list: Vec<String> = args
                .get("args")
                .and_then(Value::as_array)
                .map(|items| items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let output = run_agent(&device, &session, &list).await?;
            Ok(json!({ "ok": true, "output": output }))
        }
        "device_close" => {
            let _ = run_agent(&device, &session, &["close".to_string()]).await;
            if args.get("shutdown").and_then(Value::as_bool) == Some(true) {
                shutdown(&device).await?;
            }
            Ok(json!({ "ok": true }))
        }
        other => bail!("unknown device tool: {other}"),
    }
}

/// The device tools for a Bridge agent's MCP list (empty while the setting is off).
pub(crate) fn mcp_tools() -> Vec<Value> {
    if !ai_allowed() {
        return Vec::new();
    }
    tool_schemas()
        .into_iter()
        .map(|tool| {
            let f = &tool["function"];
            json!({ "name": f["name"], "description": f["description"], "inputSchema": f["parameters"] })
        })
        .collect()
}

/// Run a device tool for a Bridge chat, as MCP content. None when `name` is not one.
pub(crate) fn mcp_call(chat: &str, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
    use base64::Engine as _;
    use tauri::Emitter;
    if !TOOL_NAMES.contains(&name) {
        return None;
    }
    let pictures = device_dir().join("bridge-shots");
    let result = tauri::async_runtime::block_on(run_tool(name, args, chat, &pictures, |device| {
        if let Some(app) = crate::bridge::preview::APP.get() {
            let _ = app.emit("device-open", json!({ "hostId": device.host_id, "deviceId": device.id, "session": chat }));
        }
    }));
    Some(match result {
        Err(error) => Err(error.to_string()),
        Ok(value) => match value.get("path").and_then(Value::as_str) {
            // A picture goes back inline; the file was only a hand-off.
            Some(path) => {
                let bytes = std::fs::read(path);
                let _ = std::fs::remove_file(path);
                bytes.map_err(|e| e.to_string()).map(|bytes| {
                    vec![
                        json!({ "type": "text", "text": value["attachNote"].as_str().unwrap_or("The device screen.") }),
                        json!({ "type": "image", "data": base64::engine::general_purpose::STANDARD.encode(bytes), "mimeType": "image/png" }),
                    ]
                })
            }
            None => Ok(vec![json!({ "type": "text", "text": value.to_string() })]),
        },
    })
}

// ---------------------------------------------------------------------------
// Tauri commands for the Device tab.

#[tauri::command]
pub async fn device_list(host_id: Option<String>) -> Result<DeviceList, String> {
    Ok(list(host_id.as_deref()).await)
}

/// Download the Android emulator (and Node.js, if missing) and make a phone,
/// in the background. The person agreed to Google's SDK license in the tab.
#[tauri::command]
pub fn device_android_setup() {
    android_setup::start();
}

#[tauri::command]
pub fn device_android_setup_status() -> android_setup::SetupStatus {
    android_setup::status()
}

#[tauri::command]
pub async fn device_android_speedup() -> Result<(), String> {
    tokio::task::spawn_blocking(android_setup::enable_speedup)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn device_connection(host_id: String) -> Result<Connection, String> {
    let conn = conn(&host_id).await.map_err(|e| e.to_string())?;
    Ok(Connection { hub_url: conn.hub_url, token: conn.hub_token })
}

#[tauri::command]
pub async fn device_boot(host_id: String, device_id: String) -> Result<DeviceInfo, String> {
    let device = find_device(&host_id, &device_id).await.map_err(|e| e.to_string())?;
    boot(&device).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn device_shutdown(host_id: String, device_id: String) -> Result<(), String> {
    let device = find_device(&host_id, &device_id).await.map_err(|e| e.to_string())?;
    shutdown(&device).await.map_err(|e| e.to_string())
}

/// Save the device's screen as a PNG in Downloads; returns the file's path.
#[tauri::command]
pub async fn device_save_screenshot(
    app: tauri::AppHandle,
    host_id: String,
    device_id: String,
    name: String,
) -> Result<String, String> {
    use tauri::Manager;
    let dir = app.path().download_dir().map_err(|_| "This computer has no Downloads folder.".to_string())?;
    let device = find_device(&host_id, &device_id).await.map_err(|e| e.to_string())?;
    let png = screenshot_png(&device, 8192).await.map_err(|e| e.to_string())?;
    // `save_into` cleans the name and never writes over a file.
    let path = crate::phone_extras::save_into(&dir, &name, &png).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// A Device tab screen recording, sent as the raw request body with its name
/// in `X-File-Name` (URI-encoded), saved into Downloads.
#[tauri::command]
pub async fn device_save_recording(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    use tauri::Manager;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No video was sent.".into());
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| url::form_urlencoded::parse(format!("n={value}").as_bytes()).next().map(|(_, name)| name.into_owned()))
        .ok_or("The video has no name.")?;
    if !(name.ends_with(".mp4") || name.ends_with(".webm")) {
        return Err("Only .mp4 and .webm videos are saved.".into());
    }
    let dir = app.path().download_dir().map_err(|_| "This computer has no Downloads folder.".to_string())?;
    let bytes = bytes.clone();
    let path = tauri::async_runtime::spawn_blocking(move || crate::phone_extras::save_into(&dir, &name, &bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// One agent-device command for the Device tab's own buttons (Open a link).
#[tauri::command]
pub async fn device_agent(host_id: String, device_id: String, args: Vec<String>) -> Result<String, String> {
    let device = find_device(&host_id, &device_id).await.map_err(|e| e.to_string())?;
    let session = session_name("panel", &device.host_id, &device.id);
    run_agent(&device, &session, &args).await.map_err(|e| e.to_string())
}

/// The 3D view's phone models: Expo's (MIT), fetched with @expo/hub-client on
/// first use rather than shipped, since they would push the Linux download
/// over its size limit.
pub const MODELS_PACKAGE: (&str, &str) = ("@expo/hub-client", "1.14.2");
const MODEL_FILES: [&str; 2] = ["pixel-9-pro.glb", "iphone-18-pro.glb"];

#[tauri::command]
pub async fn device_model(file: String) -> Result<tauri::ipc::Response, String> {
    if !MODEL_FILES.contains(&file.as_str()) {
        return Err("Unknown model.".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>> {
        let root = ensure_package(MODELS_PACKAGE.0, MODELS_PACKAGE.1)?;
        Ok(std::fs::read(root.join("models").join(&file))?)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// An iOS simulator in its own window. The hub's page only lets http(s)
/// pages frame it, and on Mac and Linux the app's page is `tauri://`, so the
/// Device tab cannot show it inline there. The window gets no app commands
/// (capabilities name only the main window).
#[tauri::command]
pub async fn device_open_window(app: tauri::AppHandle, host_id: String, device_id: String, name: String) -> Result<(), String> {
    use tauri::Manager;
    let conn = conn(&host_id).await.map_err(|e| e.to_string())?;
    let mut url = url::Url::parse(&format!("{}/", conn.hub_url)).map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("token", &conn.hub_token).append_pair("device", &device_id);
    let label = format!("device-{}", &session_name("window", &host_id, &device_id)[3..15]);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.set_focus();
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External(url))
        .title(format!("{name} - Device"))
        .inner_size(430.0, 900.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

