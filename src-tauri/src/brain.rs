//! The brain: a knowledge graph of the project, built by graphify
//! (github.com/Graphify-Labs/graphify) and drawn as neurons by the brain view
//! (src/components/brain.ts).
//!
//! graphify is a Python tool, and most clients have no Python. So after an
//! update the app quietly gets its own: uv (a single program from Astral) is
//! downloaded and checked against its published SHA-256, and uv installs
//! graphify with a private Python into the app's folder. No admin rights, no
//! PATH changes, nothing outside `<app data>/brain`. It happens once; a later
//! version only reinstalls when it needs a newer graphify.
//!
//! Graphs are built code-only: graphify reads the code with tree-sitter, on
//! this PC, with no AI calls and no token cost. The output goes under the
//! app's folder too, never into the client's project, and a rebuild only
//! re-reads the files that changed.
//!
//! The AI reads the same graph through `knowledge_graph`, which hands its
//! question to graphify's own query, explain and path commands - so it can see
//! how the code connects before it greps file by file.

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};

/// The uv release that installs everything. Pinned, and checked against the
/// SHA-256 file the release publishes next to each archive.
const UV_VERSION: &str = "0.11.7";
/// graphify and its SQL grammar, pinned so every client draws the same graph.
const GRAPHIFY_SPEC: &str = "graphifyy[sql]==0.9.91";
const GRAPHIFY_VERSION: &str = "0.9.91";
const PYTHON_VERSION: &str = "3.12";
/// How long a pipe reader gets after its process has finished. A tool can
/// leave a helper behind that keeps the pipe open, so waiting on the reader
/// without a deadline would hang the build for good.
const PIPE_DRAIN_GRACE: Duration = Duration::from_millis(750);
/// How long after start the setup waits, so it never competes with startup.
const PREPARE_DELAY: Duration = Duration::from_secs(20);
/// A build that runs longer than this is stopped: the folder is too big to map.
const BUILD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// A lookup by the AI never holds a run up for long.
const QUERY_TIMEOUT: Duration = Duration::from_secs(60);
/// The view draws files, not every symbol; a folder with more files than this
/// shows its best-connected ones.
const MAX_VIEW_FILES: usize = 2_500;
const MAX_TOOL_OUTPUT: usize = 12_000;

static HOME: OnceLock<PathBuf> = OnceLock::new();
static STATUS: Mutex<Status> = Mutex::new(Status::Missing);
static PREPARING: Mutex<bool> = Mutex::new(false);
static BUILDS: OnceLock<Mutex<HashMap<String, Build>>> = OnceLock::new();
static PARSED: Mutex<Option<(PathBuf, SystemTime, Arc<Parsed>)>> = Mutex::new(None);
/// When each project's map was last started on its own, so a folder that will
/// not map (no code yet, too broad) is not tried again on every run.
static AUTO_MAPPED: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
/// How long before an automatic map that did not take is tried again.
const AUTO_MAP_RETRY: Duration = Duration::from_secs(10 * 60);

/// Whether the brain's tools are on this PC.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    Missing,
    Preparing { percent: u8, step: String },
    Ready,
    Failed { message: String },
}

/// One project's graph as the button and the view see it.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Build {
    pub project: String,
    /// "none", "building", "ready" or "failed".
    pub state: String,
    pub nodes: usize,
    pub edges: usize,
    pub files: usize,
    /// Milliseconds since 1970 when the graph on disk was written.
    pub built_at: Option<u64>,
    pub message: Option<String>,
    /// While building: how far the map has come, 0 to 100.
    pub percent: Option<u8>,
    /// While building: what it is doing, in a few plain words.
    pub step: Option<String>,
}

pub fn init(data_dir: &Path) {
    let home = data_dir.join("brain");
    let _ = HOME.set(home);
    if installed_version().as_deref() == Some(GRAPHIFY_VERSION) && graphify_exe().is_file() {
        *STATUS.lock().unwrap() = Status::Ready;
    }
}

fn home() -> PathBuf {
    HOME.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("hormachuelos-brain"))
}

fn builds() -> &'static Mutex<HashMap<String, Build>> {
    BUILDS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn status() -> Status {
    STATUS.lock().unwrap().clone()
}

fn set_status(app: Option<&AppHandle>, next: Status) {
    {
        let mut current = STATUS.lock().unwrap();
        *current = next.clone();
    }
    // Out of the lock: a listener that reaches back into a command must never
    // find this mutex held.
    if let Some(app) = app {
        let _ = app.emit("brain-status", next);
    }
}

fn graphify_exe() -> PathBuf {
    home().join("bin").join(if cfg!(windows) { "graphify.exe" } else { "graphify" })
}

fn uv_exe() -> PathBuf {
    home().join("uv").join(if cfg!(windows) { "uv.exe" } else { "uv" })
}

fn installed_version() -> Option<String> {
    let text = std::fs::read_to_string(home().join("ready.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value.get("graphify").and_then(Value::as_str).map(str::to_string)
}

/// Started once at launch: after an update (or on a fresh install) the tools
/// arrive in the background, a little after the window is up.
pub fn prepare_later(app: AppHandle) {
    if matches!(status(), Status::Ready) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(PREPARE_DELAY);
        prepare(&app);
    });
}

/// Get uv, Python and graphify, unless they are here or on their way. Also
/// what a click on the brain does when an earlier attempt failed.
pub fn prepare(app: &AppHandle) {
    if matches!(status(), Status::Ready) {
        return;
    }
    {
        let mut busy = PREPARING.lock().unwrap();
        if *busy {
            return;
        }
        *busy = true;
    }
    let outcome = install(Some(app));
    *PREPARING.lock().unwrap() = false;
    match outcome {
        Ok(()) => set_status(Some(app), Status::Ready),
        Err(error) => set_status(
            Some(app),
            Status::Failed {
                message: format!("{error:#}"),
            },
        ),
    }
}

pub fn prepare_in_background(app: AppHandle) {
    std::thread::spawn(move || prepare(&app));
}

fn install(app: Option<&AppHandle>) -> Result<()> {
    let home = home();
    std::fs::create_dir_all(&home).context("could not create the brain folder")?;
    let step = |percent: u8, step: &str| {
        set_status(
            app,
            Status::Preparing {
                percent,
                step: step.into(),
            },
        )
    };

    step(5, "Downloading uv");
    if !uv_exe().is_file() {
        download_uv(&home)?;
    }

    step(30, "Installing Python and graphify");
    let mut command = Command::new(uv_exe());
    command
        .args(["tool", "install", "--force", "--python", PYTHON_VERSION, GRAPHIFY_SPEC])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    uv_env(&mut command, &home);
    hide_window(&mut command);
    let output = run_with_timeout(command, Duration::from_secs(20 * 60))?;
    if !output.status_ok || !graphify_exe().is_file() {
        bail!("installing graphify failed: {}", last_lines(&output.text, 6));
    }

    step(90, "Cleaning up");
    // Everything was copied out of the cache (UV_LINK_MODE=copy), so the
    // downloads it still holds are only taking room - and so is uv itself,
    // which comes back only if a later version needs a newer graphify.
    let _ = std::fs::remove_dir_all(home.join("cache"));
    let _ = std::fs::remove_dir_all(home.join("uv"));
    std::fs::write(
        home.join("ready.json"),
        json!({ "graphify": GRAPHIFY_VERSION, "uv": UV_VERSION, "python": PYTHON_VERSION }).to_string(),
    )
    .context("could not record the brain setup")?;
    Ok(())
}

/// Where everything uv touches lives: inside the brain folder, never the
/// client's own Python, PATH or uv settings.
fn uv_env(command: &mut Command, home: &Path) {
    command
        .env("UV_TOOL_DIR", home.join("tools"))
        .env("UV_TOOL_BIN_DIR", home.join("bin"))
        .env("UV_PYTHON_INSTALL_DIR", home.join("python"))
        .env("UV_PYTHON_BIN_DIR", home.join("python-bin"))
        .env("UV_CACHE_DIR", home.join("cache"))
        .env("UV_PYTHON_PREFERENCE", "only-managed")
        .env("UV_LINK_MODE", "copy")
        .env("UV_NO_CONFIG", "1")
        .env("UV_NO_MODIFY_PATH", "1")
        .env_remove("VIRTUAL_ENV")
        .env_remove("PYTHONHOME")
        .env_remove("PYTHONPATH");
}

fn uv_target() -> Result<(&'static str, bool)> {
    // (archive name, is zip)
    Ok(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => ("uv-x86_64-pc-windows-msvc.zip", true),
        ("windows", "aarch64") => ("uv-aarch64-pc-windows-msvc.zip", true),
        ("macos", "aarch64") => ("uv-aarch64-apple-darwin.tar.gz", false),
        ("macos", "x86_64") => ("uv-x86_64-apple-darwin.tar.gz", false),
        ("linux", "x86_64") => ("uv-x86_64-unknown-linux-gnu.tar.gz", false),
        ("linux", "aarch64") => ("uv-aarch64-unknown-linux-gnu.tar.gz", false),
        (os, arch) => bail!("the brain is not available on {os} {arch}"),
    })
}

fn download_uv(home: &Path) -> Result<()> {
    let (archive, zip) = uv_target()?;
    let base = format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/{archive}");
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10 * 60))
        .user_agent("HORMACHUELOS")
        .build()?;
    let bytes = client
        .get(&base)
        .send()
        .and_then(|response| response.error_for_status())
        .context("could not download uv")?
        .bytes()
        .context("could not download uv")?;
    let expected = client
        .get(format!("{base}.sha256"))
        .send()
        .and_then(|response| response.error_for_status())
        .context("could not download uv's checksum")?
        .text()?;
    let expected = expected.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    let actual = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if expected.len() != 64 || expected != actual {
        bail!("uv's download did not match its checksum");
    }

    let unpack = home.join("uv-unpack");
    let _ = std::fs::remove_dir_all(&unpack);
    std::fs::create_dir_all(&unpack)?;
    let saved = unpack.join(archive);
    std::fs::write(&saved, &bytes)?;
    // Windows 10 and 11 ship bsdtar, which opens zips too. Named by its full
    // path so a Git tar earlier on PATH (which cannot) is never picked up.
    let tar = if cfg!(windows) {
        std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("System32").join("tar.exe"))
            .unwrap_or_else(|| PathBuf::from("tar"))
    } else {
        PathBuf::from("/usr/bin/tar")
    };
    let mut command = Command::new(tar);
    command
        .arg(if zip { "-xf" } else { "-xzf" })
        .arg(&saved)
        .arg("-C")
        .arg(&unpack)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    let status = command.status().context("could not unpack uv")?;
    if !status.success() {
        bail!("could not unpack uv");
    }
    let name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let found = walkdir::WalkDir::new(&unpack)
        .into_iter()
        .filter_map(|entry| entry.ok())
        .find(|entry| entry.file_type().is_file() && entry.file_name() == name)
        .map(|entry| entry.into_path())
        .ok_or_else(|| anyhow!("uv was not in its download"))?;
    let target = uv_exe();
    std::fs::create_dir_all(target.parent().unwrap())?;
    std::fs::copy(&found, &target).context("could not place uv")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755))?;
    }
    let _ = std::fs::remove_dir_all(&unpack);
    Ok(())
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

struct Finished {
    status_ok: bool,
    code: Option<i32>,
    text: String,
}

/// Read one pipe line by line and hand each line over `tx` the moment it
/// arrives, tagged with whether it came from stderr.
fn read_pipe<R: std::io::Read + Send + 'static>(pipe: R, is_err: bool, tx: mpsc::Sender<(bool, String)>) {
    std::thread::spawn(move || {
        let mut reader = std::io::BufReader::new(pipe);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match std::io::BufRead::read_until(&mut reader, b'\n', &mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&bytes).trim_end_matches(['\n', '\r']).to_string();
                    if tx.send((is_err, line)).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

/// Run to the end with stdout and stderr together, or stop it at `limit`.
fn run_with_timeout(command: Command, limit: Duration) -> Result<Finished> {
    run_watched(command, limit, &mut |_: Option<&str>| {})
}

/// `run_with_timeout`, with `watch` shown each output line as it arrives
/// (`Some`) and a tick about ten times a second (`None`), so a caller can
/// report progress while the tool works.
fn run_watched(mut command: Command, limit: Duration, watch: &mut dyn FnMut(Option<&str>)) -> Result<Finished> {
    fn keep(item: (bool, String), out: &mut Vec<String>, err: &mut Vec<String>, watch: &mut dyn FnMut(Option<&str>)) {
        watch(Some(&item.1));
        if item.0 {
            err.push(item.1);
        } else {
            out.push(item.1);
        }
    }
    let mut child = command.spawn().context("could not start the brain's tools")?;
    let (tx, rx) = mpsc::channel::<(bool, String)>();
    if let Some(out) = child.stdout.take() {
        read_pipe(out, false, tx.clone());
    }
    if let Some(err) = child.stderr.take() {
        read_pipe(err, true, tx.clone());
    }
    drop(tx);
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let started = Instant::now();
    let mut stopped = false;
    let mut status = None;
    loop {
        while let Ok(item) = rx.try_recv() {
            keep(item, &mut out, &mut err, watch);
        }
        watch(None);
        if let Some(done) = child.try_wait()? {
            status = Some(done);
            break;
        }
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            stopped = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    // Whatever the pipes still hold, but never longer than the grace: this
    // thread must always come back and report how the run went.
    let deadline = Instant::now() + PIPE_DRAIN_GRACE;
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(item) => keep(item, &mut out, &mut err, watch),
            Err(_) => break,
        }
    }
    let text = [out.join("\n"), err.join("\n")]
        .into_iter()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if stopped {
        bail!("it took too long and was stopped");
    }
    let status = status.expect("the process either finished or was stopped");
    Ok(Finished {
        status_ok: status.success(),
        code: status.code(),
        text,
    })
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join(" | ")
}

// ── graphs ──────────────────────────────────────────────────────────────────

/// The folder a project's graph lives in, named by a hash of its path.
fn graph_dir(project: &Path) -> PathBuf {
    let key = crate::project_prefs::key(project);
    let digest = Sha256::digest(key.as_bytes());
    let name: String = digest.iter().take(8).map(|byte| format!("{byte:02x}")).collect();
    home().join("graphs").join(name)
}

pub fn graph_file(project: &Path) -> PathBuf {
    graph_dir(project).join("graphify-out").join("graph.json")
}

pub fn has_graph(project: &Path) -> bool {
    matches!(status(), Status::Ready) && graph_file(project).is_file()
}

fn millis(time: SystemTime) -> Option<u64> {
    time.duration_since(SystemTime::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

/// How the project's graph stands right now.
pub fn graph_status(project: &Path) -> Build {
    let key = crate::project_prefs::key(project);
    if let Some(build) = builds().lock().unwrap().get(&key) {
        if build.state == "building" {
            return build.clone();
        }
    }
    let file = graph_file(project);
    let mut build = Build {
        project: project.to_string_lossy().into_owned(),
        state: "none".into(),
        ..Default::default()
    };
    if let Ok(meta) = std::fs::read_to_string(graph_dir(project).join("meta.json")) {
        if let Ok(value) = serde_json::from_str::<Value>(&meta) {
            build.nodes = value.get("nodes").and_then(Value::as_u64).unwrap_or(0) as usize;
            build.edges = value.get("edges").and_then(Value::as_u64).unwrap_or(0) as usize;
            build.files = value.get("files").and_then(Value::as_u64).unwrap_or(0) as usize;
        }
    }
    if let Ok(modified) = std::fs::metadata(&file).and_then(|meta| meta.modified()) {
        build.state = "ready".into();
        build.built_at = millis(modified);
    }
    if let Some(failed) = builds().lock().unwrap().get(&key) {
        if failed.state == "failed" && build.state == "none" {
            return failed.clone();
        }
    }
    build
}

/// A folder too broad to map: a drive root or the whole user folder.
fn too_broad(project: &Path) -> bool {
    if project.parent().is_none() {
        return true;
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    match home {
        Some(home) => crate::project_prefs::key(project) == crate::project_prefs::key(Path::new(&home)),
        None => false,
    }
}

/// Build or refresh the project's graph in the background. A build already
/// running for it is left alone; graphify only re-reads what changed.
pub fn build_in_background(app: AppHandle, project: PathBuf) -> Result<()> {
    if !matches!(status(), Status::Ready) {
        bail!("the brain is still getting ready");
    }
    if !project.is_dir() {
        bail!("that folder does not exist");
    }
    if too_broad(&project) {
        bail!("that folder is too big to map - open a project folder instead");
    }
    let key = crate::project_prefs::key(&project);
    // Read before taking the lock: graph_status takes it too, and the lock is
    // not re-entrant - holding it here hung every later brain call.
    let mut building = graph_status(&project);
    building.state = "building".into();
    building.message = None;
    building.percent = Some(0);
    building.step = Some("Starting".into());
    {
        let mut all = builds().lock().unwrap();
        if all.get(&key).map(|build| build.state == "building").unwrap_or(false) {
            return Ok(());
        }
        all.insert(key.clone(), building.clone());
    }
    let _ = app.emit("brain-graph", building);
    std::thread::spawn(move || {
        let mut report = |percent: u8, step: &str| report_progress(&app, &key, percent, step);
        let outcome = build(&project, &mut report);
        let mut done = match outcome {
            Ok(()) => graph_status_after_build(&project),
            Err(error) => Build {
                project: project.to_string_lossy().into_owned(),
                state: "failed".into(),
                message: Some(format!("{error:#}")),
                ..Default::default()
            },
        };
        if done.state == "failed" {
            // An older graph still on disk keeps answering.
            if graph_file(&project).is_file() {
                let message = done.message.take();
                done = graph_status_after_build(&project);
                done.message = message;
            }
        }
        builds().lock().unwrap().insert(key, done.clone());
        let _ = app.emit("brain-graph", done);
    });
    Ok(())
}

/// A map's progress, onto its entry and out to the window.
fn report_progress(app: &AppHandle, key: &str, percent: u8, step: &str) {
    let snapshot = {
        let mut all = builds().lock().unwrap();
        match all.get_mut(key) {
            Some(entry) if entry.state == "building" => {
                entry.percent = Some(percent);
                entry.step = Some(step.to_string());
                Some(entry.clone())
            }
            _ => None,
        }
    };
    // Out of the lock, like every emit here: a listener that reaches back into
    // a brain command must never find it held.
    if let Some(entry) = snapshot {
        let _ = app.emit("brain-graph", entry);
    }
}

/// A run started in a project with no map: map it now, in the background, so
/// the AI has the knowledge graph from the next run on without anyone opening
/// the brain first. Quiet when the brain's tools are not here yet or the folder
/// cannot be mapped, and tried at most once every ten minutes per project.
pub fn map_in_background(app: &AppHandle, project: &Path) {
    if !matches!(status(), Status::Ready) || graph_file(project).is_file() {
        return;
    }
    let key = crate::project_prefs::key(project);
    {
        let mut tried = AUTO_MAPPED.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap();
        if tried.get(&key).is_some_and(|at| at.elapsed() < AUTO_MAP_RETRY) {
            return;
        }
        tried.insert(key, Instant::now());
    }
    // Refused for a folder too broad to map or one that is gone: nothing to say.
    let _ = build_in_background(app.clone(), project.to_path_buf());
}

fn graph_status_after_build(project: &Path) -> Build {
    let key = crate::project_prefs::key(project);
    builds().lock().unwrap().remove(&key);
    graph_status(project)
}

fn build(project: &Path, report: &mut dyn FnMut(u8, &str)) -> Result<()> {
    let dir = graph_dir(project);
    std::fs::create_dir_all(&dir)?;
    // How long the stages of this project's last map took, for the pace of
    // the stages graphify is quiet through.
    let last = std::fs::read_to_string(dir.join("meta.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| Stages::from_meta(&value));
    let mut command = graphify_command();
    command
        .arg("extract")
        .arg(project)
        .arg("--code-only")
        .arg("--out")
        .arg(&dir)
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut meter = Meter::new(Instant::now(), last);
    let mut shown: Option<(u8, String)> = None;
    let output = run_watched(command, BUILD_TIMEOUT, &mut |line| {
        let now = Instant::now();
        if let Some(mark) = line.and_then(mark_of) {
            meter.mark(mark, now);
        }
        let next = (meter.percent(now), meter.step());
        if shown.as_ref() != Some(&next) {
            report(next.0, &next.1);
            shown = Some(next);
        }
    })?;
    let stages = meter.stages(Instant::now());
    let file = graph_file(project);
    if !output.status_ok || !file.is_file() {
        if output.text.contains("found 0 code") {
            bail!("there is no code in this folder to map yet");
        }
        bail!("graphify could not map this folder: {}", last_lines(&output.text, 3));
    }
    report(100, "Done");
    // The counts for the button's card, read once here instead of on every look.
    let parsed = parsed(project)?;
    let files = parsed.nodes.iter().filter_map(|node| node.file).collect::<std::collections::HashSet<_>>().len();
    let mut meta = json!({ "project": project.to_string_lossy(), "nodes": parsed.nodes.len(), "edges": parsed.edges.len(), "files": files });
    if let Some(stages) = stages {
        meta["stages"] = stages.to_json();
    }
    let _ = std::fs::write(dir.join("meta.json"), meta.to_string());
    Ok(())
}

// ── how far a map has come ──────────────────────────────────────────────────

/// How long each stage of one map took: kept in meta.json, so the next map of
/// the same project knows how long its quiet stages last.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Stages {
    scan_ms: u64,
    read_ms: u64,
    link_ms: u64,
}

impl Stages {
    fn from_meta(meta: &Value) -> Option<Stages> {
        let stages = meta.get("stages")?;
        let ms = |name: &str| stages.get(name).and_then(Value::as_u64);
        Some(Stages {
            scan_ms: ms("scan_ms")?,
            read_ms: ms("read_ms")?,
            link_ms: ms("link_ms")?,
        })
    }

    fn to_json(self) -> Value {
        json!({ "scan_ms": self.scan_ms, "read_ms": self.read_ms, "link_ms": self.link_ms })
    }
}

/// One thing graphify says while it maps.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Mark {
    /// The scan is over: the project holds `total` code files, and `changed`
    /// of them are read again (`None` on a first map: all of them).
    Found { total: usize, changed: Option<usize> },
    /// Reading begins on this many files.
    Reading(usize),
    /// So many files read, of so many.
    Read(usize, usize),
    /// The map is written.
    Wrote,
}

/// The number written just before `word` ("528 code" for " code").
fn number_before(text: &str, word: &str) -> Option<usize> {
    let head = &text[..text.find(word)?];
    let digits = head.len() - head.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    head[head.len() - digits..].parse().ok()
}

/// The first whole number in `text`.
fn first_number(text: &str) -> Option<usize> {
    let start = text.find(|c: char| c.is_ascii_digit())?;
    let rest = &text[start..];
    let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    rest[..end].parse().ok()
}

/// What one line of graphify's output says about its progress, if anything.
/// It prints "found 528 code" (or "15 code ... changed; 534 unchanged" on a
/// re-map) when the scan ends, "AST extraction on 528 code files" when reading
/// starts, "AST extraction: 100/528" every hundred files, and "wrote
/// .../graph.json" at the end.
fn mark_of(line: &str) -> Option<Mark> {
    const READ: &str = "AST extraction: ";
    if let Some(at) = line.find(READ) {
        let (done, rest) = line[at + READ.len()..].split_once('/')?;
        return Some(Mark::Read(done.trim().parse().ok()?, first_number(rest)?));
    }
    if let Some(at) = line.find("AST extraction on ") {
        return Some(Mark::Reading(first_number(&line[at..])?));
    }
    if line.contains("[graphify extract] found ") {
        return Some(Mark::Found {
            total: number_before(line, " code")?,
            changed: None,
        });
    }
    if line.contains(" changed; ") && line.contains(" unchanged") {
        let changed = number_before(line, " code")?;
        return Some(Mark::Found {
            total: changed + number_before(line, " unchanged")?,
            changed: Some(changed),
        });
    }
    if line.contains("[graphify extract] wrote ") && line.contains("graph.json") {
        return Some(Mark::Wrote);
    }
    None
}

/// Time against expectation, as the share of a stage done: steady up to 90%
/// at the expected time, then ever slower towards an end it never reaches -
/// a stage that runs long slows the bar down instead of parking it.
fn ease(ratio: f64) -> f64 {
    if ratio <= 1.0 {
        0.9 * ratio.max(0.0)
    } else {
        0.9 + 0.1 * (1.0 - (1.0 - ratio).exp())
    }
}

fn ms_since(from: Instant, to: Instant) -> u64 {
    to.saturating_duration_since(from).as_millis() as u64
}

/// How far a map has come. Scanning and linking print nothing while they run,
/// so those advance by time against the same stage of this project's last map
/// (or an estimate from its size on a first map); reading files moves with
/// graphify's own count. It never goes backwards and stays under 100 until the
/// map is written.
struct Meter {
    started: Instant,
    last: Option<Stages>,
    /// When the scan ended, the code files found, and how many are read again.
    found: Option<(Instant, usize, Option<usize>)>,
    read: Option<(usize, usize)>,
    read_done: Option<Instant>,
    wrote: Option<Instant>,
    shown: u8,
}

impl Meter {
    fn new(started: Instant, last: Option<Stages>) -> Meter {
        Meter {
            started,
            last,
            found: None,
            read: None,
            read_done: None,
            wrote: None,
            shown: 0,
        }
    }

    fn mark(&mut self, mark: Mark, now: Instant) {
        match mark {
            Mark::Found { total, changed } => {
                if self.found.is_none() {
                    self.found = Some((now, total, changed));
                    // Nothing changed since the last map: nothing to read.
                    if changed == Some(0) {
                        self.read_done.get_or_insert(now);
                    }
                }
            }
            Mark::Reading(count) => {
                self.found.get_or_insert((now, count, None));
                // Under a hundred files graphify prints no count, and reading
                // that few takes a moment: linking starts here.
                if count < 100 {
                    self.read_done.get_or_insert(now);
                }
            }
            Mark::Read(done, total) => {
                self.found.get_or_insert((now, total, None));
                self.read = Some((done, total));
                if done >= total {
                    self.read_done.get_or_insert(now);
                }
            }
            Mark::Wrote => {
                self.found.get_or_insert((now, 0, None));
                self.read_done.get_or_insert(now);
                self.wrote.get_or_insert(now);
            }
        }
    }

    /// The expected length of each stage in milliseconds: the last map's, or
    /// an estimate from the project's size (measured on this repo and two
    /// others: about 25 ms a file to read, 32 ms a file to link on a first map
    /// and 18 ms on a re-map).
    fn expected(&self) -> (f64, f64, f64) {
        let files = self.found.map(|(_, total, _)| total as f64);
        let to_read = self.found.map(|(_, total, changed)| changed.unwrap_or(total) as f64);
        let first_map = self.found.map_or(true, |(_, _, changed)| changed.is_none());
        let scan = self.last.map_or(3_000.0, |last| last.scan_ms as f64);
        let read = self
            .last
            .map(|last| last.read_ms as f64)
            .or(to_read.map(|count| count * 25.0))
            .unwrap_or(8_000.0);
        let link = self
            .last
            .map(|last| last.link_ms as f64)
            .or(files.map(|count| count * if first_map { 32.0 } else { 18.0 }))
            .unwrap_or(15_000.0);
        (scan.max(500.0), read.max(500.0), link.max(2_000.0))
    }

    fn percent(&mut self, now: Instant) -> u8 {
        let raw = if self.wrote.is_some() {
            99.0
        } else {
            // Each stage gets the share of the bar its time takes, never under 4%.
            let (scan, read, link) = self.expected();
            let total = scan + read + link;
            let shares = [scan, read, link].map(|ms| (ms / total).max(0.04));
            let sum: f64 = shares.iter().sum();
            let [scan_band, read_band, link_band] = shares.map(|share| 99.0 * share / sum);
            match (self.found, self.read_done) {
                (None, _) => scan_band * ease(ms_since(self.started, now) as f64 / scan),
                (Some((found_at, _, _)), None) => {
                    let part = match self.read {
                        Some((done, total)) if total > 0 => done as f64 / total as f64,
                        _ => ease(ms_since(found_at, now) as f64 / read),
                    };
                    scan_band + read_band * part.min(1.0)
                }
                (Some(_), Some(read_done)) => {
                    scan_band + read_band + link_band * ease(ms_since(read_done, now) as f64 / link)
                }
            }
        };
        self.shown = self.shown.max((raw.floor() as u8).min(99));
        self.shown
    }

    /// What the map is doing now, in a few plain words.
    fn step(&self) -> String {
        if self.wrote.is_some() {
            return "Almost done".into();
        }
        match (self.found, self.read_done, self.read) {
            (None, _, _) => "Finding your code".into(),
            (Some(_), None, Some((done, total))) => format!("Reading files - {done} of {total}"),
            (Some(_), None, None) => "Reading files".into(),
            (Some(_), Some(_), _) => "Linking the map".into(),
        }
    }

    /// How long each stage took, for the next map of this project. Nothing
    /// when graphify never said the scan was done.
    fn stages(&self, now: Instant) -> Option<Stages> {
        let (found_at, _, _) = self.found?;
        let read_done = self.read_done.unwrap_or(found_at);
        Some(Stages {
            scan_ms: ms_since(self.started, found_at),
            read_ms: ms_since(found_at, read_done),
            link_ms: ms_since(read_done, self.wrote.unwrap_or(now)),
        })
    }
}

fn graphify_command() -> Command {
    let mut command = Command::new(graphify_exe());
    command
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("GRAPHIFY_QUERY_LOG_DISABLE", "1")
        // Without this, graphify holds its output back when it is not printing
        // to a terminal: a whole re-map's lines arrived at once, at the end,
        // and the map's progress could not move until it was over.
        .env("PYTHONUNBUFFERED", "1")
        .env_remove("VIRTUAL_ENV")
        .env_remove("PYTHONHOME")
        .env_remove("PYTHONPATH");
    hide_window(&mut command);
    command
}

// ── the view ────────────────────────────────────────────────────────────────

struct Node {
    label: String,
    file: Option<usize>,
    community: i64,
    line: String,
}

struct Parsed {
    files: Vec<String>,
    nodes: Vec<Node>,
    /// (from node, to node, relation)
    edges: Vec<(usize, usize, String)>,
}

/// graph.json, read once and kept while the file stays the same.
fn parsed(project: &Path) -> Result<Arc<Parsed>> {
    let file = graph_file(project);
    let modified = std::fs::metadata(&file)
        .and_then(|meta| meta.modified())
        .map_err(|_| anyhow!("this project has no knowledge graph yet"))?;
    if let Some((path, time, parsed)) = PARSED.lock().unwrap().as_ref() {
        if *path == file && *time == modified {
            return Ok(parsed.clone());
        }
    }
    let text = std::fs::read_to_string(&file).context("could not read the graph")?;
    let value: Value = serde_json::from_str(&text).context("the graph file is damaged")?;
    let mut files: Vec<String> = Vec::new();
    let mut file_index: HashMap<String, usize> = HashMap::new();
    let mut nodes = Vec::new();
    let mut ids: HashMap<String, usize> = HashMap::new();
    for node in value.get("nodes").and_then(Value::as_array).into_iter().flatten() {
        let Some(id) = node.get("id").and_then(Value::as_str) else { continue };
        let source = node.get("source_file").and_then(Value::as_str).unwrap_or("").replace('\\', "/");
        let external = node.get("external").and_then(Value::as_bool).unwrap_or(false);
        let file = if source.is_empty() || external {
            None
        } else {
            Some(*file_index.entry(source.clone()).or_insert_with(|| {
                files.push(source.clone());
                files.len() - 1
            }))
        };
        ids.insert(id.to_string(), nodes.len());
        nodes.push(Node {
            label: node.get("label").and_then(Value::as_str).unwrap_or(id).to_string(),
            file,
            community: node.get("community").and_then(Value::as_i64).unwrap_or(-1),
            line: node.get("source_location").and_then(Value::as_str).unwrap_or("").to_string(),
        });
    }
    let links = value.get("links").or_else(|| value.get("edges"));
    let mut edges = Vec::new();
    for edge in links.and_then(Value::as_array).into_iter().flatten() {
        let from = edge.get("source").and_then(Value::as_str).and_then(|id| ids.get(id));
        let to = edge.get("target").and_then(Value::as_str).and_then(|id| ids.get(id));
        if let (Some(&from), Some(&to)) = (from, to) {
            let relation = edge.get("relation").and_then(Value::as_str).unwrap_or("").to_string();
            edges.push((from, to, relation));
        }
    }
    let parsed = Arc::new(Parsed { files, nodes, edges });
    *PARSED.lock().unwrap() = Some((file, modified, parsed.clone()));
    Ok(parsed)
}

/// The graph folded to files: each file is a neuron, sized by what it holds,
/// coloured by the cluster most of its code belongs to, linked to the files
/// its code calls, imports or references.
pub fn view(project: &Path) -> Result<Value> {
    let parsed = parsed(project)?;
    let count = parsed.files.len();
    let mut symbols = vec![0usize; count];
    let mut votes: Vec<HashMap<i64, usize>> = vec![HashMap::new(); count];
    for node in &parsed.nodes {
        if let Some(file) = node.file {
            symbols[file] += 1;
            *votes[file].entry(node.community).or_default() += 1;
        }
    }
    let mut pairs: HashMap<(usize, usize), u32> = HashMap::new();
    for (from, to, relation) in &parsed.edges {
        if relation == "contains" {
            continue;
        }
        let (Some(a), Some(b)) = (parsed.nodes[*from].file, parsed.nodes[*to].file) else { continue };
        if a == b {
            continue;
        }
        *pairs.entry((a.min(b), a.max(b))).or_default() += 1;
    }
    let mut degree = vec![0u32; count];
    for (&(a, b), &weight) in &pairs {
        degree[a] += weight;
        degree[b] += weight;
    }
    // Clusters renumbered by size, so the biggest always gets the first colour.
    let community: Vec<i64> = votes
        .iter()
        .map(|vote| vote.iter().max_by_key(|(id, n)| (**n, -**id)).map(|(id, _)| *id).unwrap_or(-1))
        .collect();
    let mut sizes: HashMap<i64, usize> = HashMap::new();
    for id in &community {
        *sizes.entry(*id).or_default() += 1;
    }
    let mut order: Vec<(i64, usize)> = sizes.into_iter().collect();
    order.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let rank: HashMap<i64, usize> = order.iter().enumerate().map(|(i, (id, _))| (*id, i)).collect();

    let mut keep: Vec<usize> = (0..count)
        .filter(|&i| symbols[i] > 0 && !generated(&parsed.files[i]))
        .collect();
    let trimmed = keep.len() > MAX_VIEW_FILES;
    if trimmed {
        keep.sort_by(|&a, &b| degree[b].cmp(&degree[a]).then(symbols[b].cmp(&symbols[a])));
        keep.truncate(MAX_VIEW_FILES);
    }
    let position: HashMap<usize, usize> = keep.iter().enumerate().map(|(i, &file)| (file, i)).collect();
    let nodes: Vec<Value> = keep
        .iter()
        .map(|&file| {
            let path = &parsed.files[file];
            let name = path.rsplit('/').next().unwrap_or(path);
            json!({
                "path": path,
                "name": name,
                "symbols": symbols[file],
                "degree": degree[file],
                "group": rank.get(&community[file]).copied().unwrap_or(0),
            })
        })
        .collect();
    let mut links: Vec<Value> = pairs
        .iter()
        .filter_map(|(&(a, b), &weight)| {
            Some(json!([position.get(&a)?, position.get(&b)?, weight]))
        })
        .collect();
    links.sort_by(|x, y| y[2].as_u64().cmp(&x[2].as_u64()));
    links.truncate(MAX_VIEW_FILES * 6);
    Ok(json!({
        "nodes": nodes,
        "links": links,
        "groups": order.len(),
        "totalFiles": count,
        "totalNodes": parsed.nodes.len(),
        "totalEdges": parsed.edges.len(),
        "trimmed": trimmed,
    }))
}

/// Build output and minified bundles: real code, but not the project's own,
/// and a single bundle would crowd out the files the client wrote.
fn generated(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let parts: Vec<&str> = lower.split('/').collect();
    let name = parts.last().copied().unwrap_or("");
    if name.contains(".min.") || name.ends_with(".bundle.js") || name.ends_with(".chunk.js") {
        return true;
    }
    let folders = &parts[..parts.len().saturating_sub(1)];
    if folders.iter().any(|dir| {
        matches!(*dir, "node_modules" | "vendor" | "dist" | "build" | "out" | ".next" | ".nuxt" | ".output" | "target" | "coverage")
    }) {
        return true;
    }
    // Bundler output in an assets folder ends in an 8-character content hash
    // after a dash: "mermaid.core-DYfmIFJo.js", "quadrant-D-_OIFoz.js".
    // Read with its own case, since the hash is what has the capitals.
    if folders.last().map(|dir| *dir == "assets" || *dir == "static" || *dir == "chunks").unwrap_or(false) {
        let original = path.rsplit('/').next().unwrap_or(path);
        let stem: Vec<char> = original.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(original).chars().collect();
        if stem.len() > 9 && stem[stem.len() - 9] == '-' {
            let hash = &stem[stem.len() - 8..];
            let hashlike = hash.iter().all(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                && hash.iter().any(|c| c.is_ascii_digit() || c.is_ascii_uppercase());
            if hashlike {
                return true;
            }
        }
    }
    false
}

/// One neuron up close: what the file defines, and which files it reaches and
/// is reached from.
pub fn file_detail(project: &Path, path: &str) -> Result<Value> {
    let parsed = parsed(project)?;
    let wanted = path.replace('\\', "/");
    let file = parsed
        .files
        .iter()
        .position(|candidate| *candidate == wanted)
        .ok_or_else(|| anyhow!("that file is not in the graph"))?;
    let mut defines: Vec<Value> = parsed
        .nodes
        .iter()
        .filter(|node| node.file == Some(file) && !node.line.is_empty() && node.line != "L1")
        .map(|node| json!({ "name": node.label, "line": node.line }))
        .collect();
    defines.truncate(80);
    let mut uses: HashMap<usize, u32> = HashMap::new();
    let mut used_by: HashMap<usize, u32> = HashMap::new();
    for (from, to, relation) in &parsed.edges {
        if relation == "contains" {
            continue;
        }
        let (Some(a), Some(b)) = (parsed.nodes[*from].file, parsed.nodes[*to].file) else { continue };
        if a == b {
            continue;
        }
        if a == file {
            *uses.entry(b).or_default() += 1;
        } else if b == file {
            *used_by.entry(a).or_default() += 1;
        }
    }
    let list = |map: HashMap<usize, u32>| {
        let mut items: Vec<(usize, u32)> = map.into_iter().collect();
        items.sort_by(|a, b| b.1.cmp(&a.1));
        items
            .into_iter()
            .take(30)
            .map(|(other, weight)| json!({ "path": parsed.files[other], "links": weight }))
            .collect::<Vec<_>>()
    };
    Ok(json!({ "path": wanted, "defines": defines, "uses": list(uses), "usedBy": list(used_by) }))
}

// ── the AI's tool ───────────────────────────────────────────────────────────

pub fn schema() -> Value {
    json!({ "type": "function", "function": {
        "name": "knowledge_graph",
        "description": "Look up this project's knowledge graph (built by graphify from the code: functions, classes, files and how they call, import and reference each other). Use it BEFORE grepping when you need to understand how parts of the code connect: where a feature lives, what calls a function, what a change would affect, or how two pieces are linked. It answers in a second with exact files and line numbers. The graph is rebuilt after each run, so code changed during this run may not be in it yet - read the file to confirm before editing.",
        "parameters": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["query", "explain", "path", "affected", "hubs"],
                    "description": "query: find the code related to a question or topic. explain: one function, class or file and everything connected to it. path: how two things are connected. affected: what depends on a thing (what a change could break). hubs: the most connected parts of the project, a quick map."
                },
                "text": { "type": "string", "description": "query: the question in plain words. explain/affected: the name of a function, class or file. path: the first name." },
                "to": { "type": "string", "description": "path only: the second name" }
            },
            "required": ["action"]
        }
    }})
}

pub fn run_tool(root: &Path, args: &Value) -> Result<Value> {
    if !matches!(status(), Status::Ready) {
        bail!("the knowledge graph is not set up on this PC yet; use grep and read_file instead");
    }
    let graph = graph_file(root);
    if !graph.is_file() {
        bail!("this project has no knowledge graph yet (the user builds it with the brain button under the chat box); use grep and read_file instead");
    }
    let action = args.get("action").and_then(Value::as_str).unwrap_or("query").trim();
    let text = args.get("text").and_then(Value::as_str).unwrap_or("").trim();
    let to = args.get("to").and_then(Value::as_str).unwrap_or("").trim();
    let mut command = graphify_command();
    match action {
        "query" => {
            if text.is_empty() {
                bail!("query needs text: the question to look up");
            }
            command.args(["query", text, "--budget", "2500"]);
        }
        "explain" => {
            if text.is_empty() {
                bail!("explain needs text: the name to explain");
            }
            command.args(["explain", text]);
        }
        "path" => {
            if text.is_empty() || to.is_empty() {
                bail!("path needs text and to: the two names to connect");
            }
            command.args(["path", text, to, "--undirected"]);
        }
        "affected" => {
            if text.is_empty() {
                bail!("affected needs text: the name whose dependents to list");
            }
            command.args(["affected", text]);
        }
        "hubs" => {
            command.args(["god-nodes", "--top", "15"]);
        }
        other => bail!("unknown action {other}: use query, explain, path, affected or hubs"),
    }
    command
        .arg("--graph")
        .arg(&graph)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let output = run_with_timeout(command, QUERY_TIMEOUT)?;
    let mut answer = output.text.trim().to_string();
    if answer.len() > MAX_TOOL_OUTPUT {
        let mut cut = MAX_TOOL_OUTPUT;
        while !answer.is_char_boundary(cut) {
            cut -= 1;
        }
        answer.truncate(cut);
        answer.push_str("\n[cut short]");
    }
    let built = std::fs::metadata(&graph)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .map(|age| age.as_secs() / 60);
    // graphify answers 3 when a name matches several things (listed) and 4
    // when nothing matches: both are answers, not failures.
    let found = match output.code {
        Some(4) => false,
        _ => output.status_ok || output.code == Some(3),
    };
    if !found && answer.is_empty() {
        answer = "Nothing in the graph matches that.".into();
    }
    Ok(json!({
        "ok": true,
        "action": action,
        "text": text,
        "to": to,
        "found": found,
        "graphAgeMinutes": built,
        "answer": answer,
    }))
}

/// The step's one-line summary in the chat.
pub fn summary(output: Option<&Value>) -> String {
    let field = |name: &str| output.and_then(|o| o.get(name)).and_then(Value::as_str).unwrap_or("");
    let action = field("action");
    let text = field("text");
    let found = output.and_then(|o| o.get("found")).and_then(Value::as_bool).unwrap_or(true);
    let what = match action {
        "explain" => format!("explained {text}"),
        "path" => format!("traced {text} → {}", field("to")),
        "affected" => format!("found what depends on {text}"),
        "hubs" => "mapped the project's hubs".into(),
        _ => format!("looked up {text}"),
    };
    if found {
        format!("knowledge graph: {what}")
    } else {
        format!("knowledge graph: nothing on {text}")
    }
}

