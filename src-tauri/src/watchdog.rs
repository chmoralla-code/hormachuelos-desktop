
use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// Silence this long on a visible window means the page is stuck. Generous
/// enough that a busy page (a big chat opening on a slow PC) is never mistaken
/// for a stuck one, short enough that a real freeze does not leave a person
/// staring at a dead window for half a minute: a false alarm only reloads a
/// window whose run keeps going.
const STUCK_AFTER_MS: u64 = 15_000;
/// A reloaded page gets this long to beat again before the next step. Short:
/// a page stuck in a loop never lets a reload through (tested - only ending
/// its renderer brings it back), so waiting longer only adds to the freeze.
const RELOAD_GRACE_MS: u64 = 8_000;
/// A visible window whose page has not beaten once in this long never
/// finished starting: the blank window a client's Mac kept showing.
const NEVER_BEAT_MS: u64 = 30_000;
/// How often the watch looks.
const CHECK_EVERY: Duration = Duration::from_secs(2);
/// How long the main thread gets to answer the watch's knock.
const MAIN_THREAD_KNOCK: Duration = Duration::from_secs(5);
/// After an answered knock, how long beats queued behind the main thread get
/// to land before the page is judged stuck.
const BEAT_SETTLE: Duration = Duration::from_millis(500);
/// Recovery records kept on disk.
const LOG_KEEP: usize = 50;
/// How often the main-thread monitor knocks.
const MONITOR_EVERY: Duration = Duration::from_secs(1);
/// A knock answered later than this counts as the window being held up.
const HOST_STALL_MS: u64 = 2_000;
/// The monitor gives up on one knock after this long.
const HOST_KNOCK_LIMIT: Duration = Duration::from_secs(120);

/// Main-thread stalls since the page last asked: how many, and the worst, in ms.
static HOST_STALLS: AtomicU64 = AtomicU64::new(0);
static HOST_WORST_MS: AtomicU64 = AtomicU64::new(0);

/// What the main-thread monitor saw since the last call, then forgotten:
/// (stalls, worst stall in ms). The window's own thread - the one that takes
/// every click, scroll and Stop - was held up that long, which no page-side
/// measurement can see.
pub fn take_host_stalls() -> (u64, u64) {
    (
        HOST_STALLS.swap(0, Ordering::SeqCst),
        HOST_WORST_MS.swap(0, Ordering::SeqCst),
    )
}

/// A command that held the window's own thread this long is written down.
const SLOW_COMMAND_MS: u64 = 1_000;
/// A knock unanswered this long gets a snapshot, so the stack says what held it.
const STALL_SNAPSHOT_AFTER: Duration = Duration::from_secs(4);
/// At most one stall snapshot per this long: a few MB each.
const STALL_SNAPSHOT_EVERY_MS: u64 = 30 * 60_000;

/// The window's own thread, noted at start.
static MAIN_THREAD: std::sync::OnceLock<std::thread::ThreadId> = std::sync::OnceLock::new();
/// The command that thread is inside right now, and since when (ms).
static ON_MAIN: Mutex<Option<(String, u64)>> = Mutex::new(None);
/// The last command that held it for SLOW_COMMAND_MS or more: (name, ms it took, when it ended).
static LAST_SLOW: Mutex<Option<(String, u64, u64)>> = Mutex::new(None);
static LAST_STALL_SNAPSHOT: AtomicU64 = AtomicU64::new(0);

/// Held while a command runs on the window's own thread (`enter_command`).
pub struct InsideCommand(bool);

/// Every command comes in on the window's own thread, and one without `async`
/// also runs there: while it does, no click, scroll or repaint gets through,
/// which Windows shows as "Not Responding". Five weeks of stall records said
/// how long the thread was held and never by what; this names the command.
pub fn enter_command(name: &str) -> InsideCommand {
    if MAIN_THREAD.get() != Some(&std::thread::current().id()) {
        return InsideCommand(false);
    }
    *ON_MAIN.lock().unwrap() = Some((name.to_string(), now_ms()));
    InsideCommand(true)
}

impl Drop for InsideCommand {
    fn drop(&mut self) {
        if !self.0 {
            return;
        }
        let Some((name, since)) = ON_MAIN.lock().unwrap().take() else {
            return;
        };
        let now = now_ms();
        let took = now.saturating_sub(since);
        if took < SLOW_COMMAND_MS {
            return;
        }
        *LAST_SLOW.lock().unwrap() = Some((name.clone(), took, now));
        // Off this thread: it has been held long enough already.
        std::thread::spawn(move || log_recovery(&json!({ "at": now, "slowCommand": name, "ms": took })));
    }
}

/// What held the window's thread during a stall that ended just now: the
/// command still running, or the slow one that finished inside it.
fn stall_command(late_ms: u64, now: u64) -> Option<String> {
    if let Some((name, _)) = ON_MAIN.lock().unwrap().as_ref() {
        return Some(name.clone());
    }
    let last = LAST_SLOW.lock().unwrap();
    let (name, _, ended) = last.as_ref()?;
    (now.saturating_sub(*ended) <= late_ms + 1_000).then(|| name.clone())
}

/// A snapshot of a stall still going, at most one per STALL_SNAPSHOT_EVERY_MS.
fn stall_snapshot() -> Option<String> {
    let now = now_ms();
    let last = LAST_STALL_SNAPSHOT.load(Ordering::SeqCst);
    if last != 0 && now.saturating_sub(last) < STALL_SNAPSHOT_EVERY_MS {
        return None;
    }
    LAST_STALL_SNAPSHOT.store(now, Ordering::SeqCst);
    #[cfg(windows)]
    return write_snapshot().ok();
    #[cfg(not(windows))]
    None
}

/// Knock on the main thread once a second and time the answer. A thread that
/// answers late is held up by something in the app (a command waiting on a
/// lock, a window call, a disk write): a stall is counted for the page to
/// report, and written to recoveries.log with what the page looked like.
fn start_monitor(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_tick = now_ms();
        loop {
            std::thread::sleep(MONITOR_EVERY);
            let now = now_ms();
            // This thread slept far longer than asked: the machine was asleep,
            // and a late answer says nothing about the app.
            let woke = now.saturating_sub(last_tick) > MONITOR_EVERY.as_millis() as u64 * 5;
            last_tick = now;
            if woke || !window_on_screen(&app) {
                continue;
            }
            let asked = std::time::Instant::now();
            let (tx, rx) = std::sync::mpsc::channel();
            if app.run_on_main_thread(move || { let _ = tx.send(()); }).is_err() {
                continue;
            }
            // Still unanswered: what the thread is inside is read now, while
            // it is there, and its stack goes into a snapshot.
            let mut held_by = None;
            let mut snapshot = None;
            if rx.recv_timeout(STALL_SNAPSHOT_AFTER).is_err() {
                held_by = ON_MAIN.lock().unwrap().as_ref().map(|(name, _)| name.clone());
                snapshot = stall_snapshot();
                if rx.recv_timeout(HOST_KNOCK_LIMIT).is_err() {
                    continue;
                }
            }
            let late_ms = asked.elapsed().as_millis() as u64;
            last_tick = now_ms();
            if late_ms < HOST_STALL_MS {
                continue;
            }
            HOST_STALLS.fetch_add(1, Ordering::SeqCst);
            HOST_WORST_MS.fetch_max(late_ms, Ordering::SeqCst);
            let (screen, stats) = {
                let slot = last().lock().unwrap();
                (slot.screen.clone(), slot.stats.clone())
            };
            log_recovery(&json!({
                "at": now_ms(),
                "version": app.package_info().version.to_string(),
                "hostStallMs": late_ms,
                "command": held_by.or_else(|| stall_command(late_ms, now_ms())),
                "snapshot": snapshot,
                "lastBeat": {
                    "heapMb": stats.heap_mb,
                    "nodes": stats.nodes,
                    "segments": stats.segments,
                    "running": stats.running,
                },
                "chatKb": chat_file_kb(screen.chat.as_deref()),
            }));
        }
    });
}

/// When the page last beat, in ms since the epoch. Zero: no beat yet, so a
/// page that is still starting is never mistaken for a stuck one.
static LAST_BEAT: AtomicU64 = AtomicU64::new(0);
/// Set once the watch has acted, until the fresh page beats again.
static RECOVERING: AtomicBool = AtomicBool::new(false);
static STARTED: AtomicBool = AtomicBool::new(false);

/// What the page says about itself with each beat.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PageStats {
    /// The page's JavaScript heap, in MB (0 when the engine does not say).
    pub heap_mb: u32,
    /// Elements in the page.
    pub nodes: u32,
    /// Segments (thoughts, steps, notes, pictures) in the chat on screen.
    pub segments: u32,
    /// The chat on screen is running.
    pub running: bool,
    /// Longest gap between two ticks of the page's own clock in the last beat
    /// window, in ms - how long the page was busy just before it beat.
    pub worst_gap_ms: u32,
}

/// The chat on screen, as the last beat named it.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnScreen {
    pub chat: Option<String>,
    pub project: Option<String>,
    /// Filled in only on a recovery: the chat's run was still going when the
    /// window was reloaded, so the fresh page should pick it back up.
    pub running: bool,
    /// Filled in only on a recovery: the whole app hung and restarted itself,
    /// rather than the page alone being reloaded.
    pub restarted: bool,
}

#[derive(Default)]
struct Last {
    screen: OnScreen,
    stats: PageStats,
}

fn last() -> &'static Mutex<Last> {
    static SLOT: std::sync::OnceLock<Mutex<Last>> = std::sync::OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(Last::default()))
}

/// What the fresh page should reopen after a recovery; taken once.
fn recovered() -> &'static Mutex<Option<OnScreen>> {
    static SLOT: std::sync::OnceLock<Mutex<Option<OnScreen>>> = std::sync::OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The page is alive, showing this chat.
pub fn beat(chat: Option<String>, project: Option<String>, stats: Option<PageStats>) {
    LAST_BEAT.store(now_ms(), Ordering::SeqCst);
    RECOVERING.store(false, Ordering::SeqCst);
    let mut slot = last().lock().unwrap();
    slot.screen = OnScreen { chat, project, ..OnScreen::default() };
    if let Some(stats) = stats {
        slot.stats = stats;
    }
}

/// Set just before the watchdog ends the Mac page's process itself.
#[cfg(target_os = "macos")]
static ENDED_ON_PURPOSE: AtomicBool = AtomicBool::new(false);

/// The Mac web engine behind the window crashed. Written down, and true while
/// a reload is still worth trying: an engine that dies on every start would
/// otherwise reload forever and push every other record out of the log.
#[cfg(target_os = "macos")]
pub fn web_content_crashed(app: &AppHandle) -> bool {
    static CRASHES: AtomicU64 = AtomicU64::new(0);
    // The watchdog ended it on purpose and has written that down already.
    if ENDED_ON_PURPOSE.swap(false, Ordering::SeqCst) {
        return true;
    }
    let crashes = CRASHES.fetch_add(1, Ordering::SeqCst) + 1;
    log_recovery(&json!({
        "at": now_ms(),
        "version": app.package_info().version.to_string(),
        "webContentCrashes": crashes,
    }));
    crate::startup_log(&format!("webview: the web content process ended ({crashes} so far)"));
    crashes <= 3
}

/// The chat a recovery reopened, for the fresh page. None normally.
pub fn take_recovered() -> Option<OnScreen> {
    recovered().lock().unwrap().take()
}

/// Whether the main window is where a person can see it.
fn window_on_screen(app: &AppHandle) -> bool {
    // Not get_webview_window: it finds nothing once the browser pane's view
    // shares the window, which left the watchdog blind exactly while the AI
    // worked in the pane. The window and its page view are looked up apart.
    let Some(window) = app.get_window("main") else {
        return false;
    };
    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
}

/// Knock on the main thread: true when it answers within [`MAIN_THREAD_KNOCK`].
/// A page that is silent while the main thread answers is stuck in its own
/// code; a main thread that does not answer means the whole window is held up
/// by something in the app, which the recovery record says.
fn main_thread_answers(app: &AppHandle) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    if app.run_on_main_thread(move || { let _ = tx.send(()); }).is_err() {
        return false;
    }
    rx.recv_timeout(MAIN_THREAD_KNOCK).is_ok()
}

fn log_path() -> std::path::PathBuf {
    crate::control::data_dir().join("recoveries.log")
}

/// Add one record to recoveries.log, keeping the newest [`LOG_KEEP`].
fn log_recovery(record: &Value) {
    let path = log_path();
    let mut lines: Vec<String> = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(str::to_string)
        .collect();
    lines.push(record.to_string());
    let start = lines.len().saturating_sub(LOG_KEEP);
    let _ = std::fs::create_dir_all(crate::control::data_dir());
    if let Ok(mut file) = std::fs::File::create(&path) {
        let _ = file.write_all((lines[start..].join("\n") + "\n").as_bytes());
    }
}

/// A run's first retry and what failed, for the next "why did it say busy".
pub fn note_reconnect(cause: &str, reason: &str) {
    let record = json!({ "at": now_ms(), "reconnect": cause, "reason": reason.chars().take(240).collect::<String>() });
    std::thread::spawn(move || log_recovery(&record));
}

/// The newest `count` recovery records, newest last.
pub fn recent_recoveries(count: usize) -> Vec<Value> {
    let text = std::fs::read_to_string(log_path()).unwrap_or_default();
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..]
        .iter()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

/// Size of the chat file on disk, in KB, found by its id.
fn chat_file_kb(chat: Option<&str>) -> Option<u64> {
    let chat = chat?;
    let dir = crate::control::data_dir().join("threads");
    std::fs::read_dir(dir).ok()?.flatten().find_map(|entry| {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(&format!("__{chat}.json")) {
            entry.metadata().ok().map(|meta| meta.len() / 1024)
        } else {
            None
        }
    })
}

/// Start the watch. Safe to call more than once.
pub fn start(app: AppHandle, state: Arc<crate::state::AppState>) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    // The copy before this one hung and restarted itself: the fresh page
    // reopens its chat and says what happened.
    if let Some(screen) = take_restart_note_at(&restart_note_path(), now_ms()) {
        *recovered().lock().unwrap() = Some(screen);
    }
    let _ = MAIN_THREAD.set(std::thread::current().id());
    #[cfg(windows)]
    start_hang_watch(&app);
    start_monitor(app.clone());
    std::thread::spawn(move || {
        let mut acted_at: u64 = 0;
        let mut renderers_ended = false;
        let mut reloads_after_end: u32 = 0;
        // Silence only counts from when the window was last seen on screen
        // with the machine awake: a window brought back from the tray or a
        // minimise, or a PC waking from sleep, had its timers held on purpose,
        // and an old beat there says nothing about the page.
        let mut watching_since: u64 = 0;
        // On screen without a single beat since then; the reload it gets is once.
        let mut unbeaten_since: u64 = 0;
        let mut blank_reloaded = false;
        let mut last_tick = now_ms();
        loop {
            std::thread::sleep(CHECK_EVERY);
            let now = now_ms();
            // This thread slept far longer than asked: the machine was asleep.
            let woke = now.saturating_sub(last_tick) > CHECK_EVERY.as_millis() as u64 * 3;
            last_tick = now;
            let last_beat = LAST_BEAT.load(Ordering::SeqCst);
            if last_beat == 0 && !blank_reloaded {
                // The page died before its beats began, so the window stays
                // blank: one reload, and a record of it.
                if woke || !window_on_screen(&app) {
                    unbeaten_since = 0;
                } else if unbeaten_since == 0 {
                    unbeaten_since = now;
                } else if now.saturating_sub(unbeaten_since) >= NEVER_BEAT_MS {
                    blank_reloaded = true;
                    log_recovery(&json!({
                        "at": now,
                        "version": app.package_info().version.to_string(),
                        "neverBeatS": now.saturating_sub(unbeaten_since) / 1000,
                    }));
                    crate::startup_log("watchdog: the page never beat on a visible window - reloading it once");
                    reload(&app);
                }
            }
            if last_beat == 0 || !window_on_screen(&app) {
                watching_since = 0;
                continue;
            }
            if woke || watching_since == 0 {
                watching_since = now;
                continue;
            }
            let silent_ms = now.saturating_sub(last_beat.max(watching_since));
            if silent_ms < STUCK_AFTER_MS {
                continue;
            }
            if !RECOVERING.load(Ordering::SeqCst) {
                let main_ok = main_thread_answers(&app);
                // The knock can take seconds. Beats that were held up behind a
                // busy window thread land once it answers: the page was never
                // stuck, and reloading it would only throw away a working page.
                if main_ok {
                    std::thread::sleep(BEAT_SETTLE);
                }
                if LAST_BEAT.load(Ordering::SeqCst) > last_beat {
                    continue;
                }
                let (screen, stats) = {
                    let slot = last().lock().unwrap();
                    (slot.screen.clone(), slot.stats.clone())
                };
                let running = screen
                    .chat
                    .as_deref()
                    .is_some_and(|chat| state.is_running(chat));
                log_recovery(&json!({
                    "at": now,
                    "version": app.package_info().version.to_string(),
                    "silentS": silent_ms / 1000,
                    "mainThreadAnswered": main_ok,
                    "runStillGoing": running,
                    "anyRun": state.any_running(),
                    "lastBeat": {
                        "heapMb": stats.heap_mb,
                        "nodes": stats.nodes,
                        "segments": stats.segments,
                        "worstGapMs": stats.worst_gap_ms,
                        "running": stats.running,
                    },
                    "chatKb": chat_file_kb(screen.chat.as_deref()),
                }));
                crate::startup_log(&format!(
                    "watchdog: no beat for {}s on a visible window (main thread {}) - reloading it, the run keeps going",
                    silent_ms / 1000,
                    if main_ok { "answers" } else { "does not answer" }
                ));
                *recovered().lock().unwrap() = Some(OnScreen { running, ..screen });
                RECOVERING.store(true, Ordering::SeqCst);
                renderers_ended = false;
                acted_at = now;
                reload(&app);
                continue;
            }
            // Recovering, and the fresh page has not beaten yet.
            if now.saturating_sub(acted_at) < RELOAD_GRACE_MS {
                continue;
            }
            if !renderers_ended {
                crate::startup_log("watchdog: the reload did not get through - ending the page's renderers");
                end_renderers(&app);
                renderers_ended = true;
                reloads_after_end = 0;
            } else {
                reloads_after_end += 1;
                // Fresh renderers and two more reloads, and still no beat: the
                // page's whole web engine is gone, not just its renderer (seen
                // 30 Nov 2026 after a tray close: the window stayed white for
                // good). A reload cannot start a new engine; a fresh copy can.
                #[cfg(windows)]
                if reloads_after_end == 2 {
                    restart_app(
                        &app.package_info().version.to_string(),
                        ("deadPage", json!(true)),
                        "the page never came back",
                        false,
                    );
                }
                crate::startup_log("watchdog: still no beat - reloading again");
            }
            acted_at = now;
            reload(&app);
        }
    });
}

fn reload(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(page) = handle.get_webview("main") {
            let _ = page.reload();
        }
    });
}

/// End this app's WebView2 renderer processes - the stuck page lives in one of
/// them. The browser process and the app itself stay up; a reload then starts
/// the page in a fresh renderer.
#[cfg(windows)]
fn end_renderers(_app: &AppHandle) {
    let exe = std::env::current_exe()
        .ok()
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().to_string()))
        .unwrap_or_else(|| "hormachuelos.exe".to_string());
    let script = format!(
        "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | \
         Where-Object {{ $_.CommandLine -like '*--type=renderer*' -and $_.CommandLine -like '*--webview-exe-name={exe}*' }} | \
         ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
    );
    let mut command = std::process::Command::new("powershell");
    command.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = command.status();
}

/// End the main window's WebKit web process - the stuck page runs there, apart
/// from the app's own thread, which still answers. The view stays; the reload
/// that follows starts the page in a fresh process.
#[cfg(target_os = "linux")]
fn end_renderers(app: &AppHandle) {
    use webkit2gtk::WebViewExt;
    if let Some(page) = app.get_webview("main") {
        let _ = page.with_webview(|platform| platform.inner().terminate_web_process());
    }
}

/// End the main window's web content process. WKWebView has no public call
/// for this; its own testing call does it and is looked up first, so a macOS
/// without it leaves the reloads to try alone. Tauri reloads a WKWebView whose
/// content process ended, and the watchdog's reload follows.
#[cfg(target_os = "macos")]
fn end_renderers(app: &AppHandle) {
    use objc2::runtime::NSObjectProtocol;
    use objc2_web_kit::WKWebView;
    if let Some(page) = app.get_webview("main") {
        let _ = page.with_webview(|platform| {
            // SAFETY: on macOS the platform webview is the window's WKWebView,
            // and with_webview runs this on the main thread.
            let view = unsafe { &*(platform.inner() as *const WKWebView) };
            let kill = objc2::sel!(_killWebContentProcessAndResetState);
            if view.respondsToSelector(kill) {
                ENDED_ON_PURPOSE.store(true, Ordering::SeqCst);
                let _: () = unsafe { objc2::msg_send![view, _killWebContentProcessAndResetState] };
            }
        });
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn end_renderers(_app: &AppHandle) {}

// ── a window whose own thread hangs ──────────────────────────────────────────
//
// Everything above recovers a stuck page while the app's main thread still
// answers. A client's window once went "Not Responding" for good: the main
// thread itself was blocked, so the reload above (which goes through that
// thread) never got through, and only Task Manager ended it. So this watch
// sends the window an empty message straight from its own thread, which never
// waits on the main thread's queue of work: a window that does not take it
// within HANG_KNOCK_MS, or that Windows already counts as "Not Responding",
// is hung.
//
//   1. hung for HUNG_SNAPSHOT_AFTER_MS: a snapshot of the app (a minidump) is
//      written to the data folder, so the next report shows exactly where the
//      thread was stuck instead of leaving it to a guess.
//   2. hung for HUNG_RESTART_AFTER_MS: the app starts a fresh copy of itself
//      and ends this one. The fresh copy reopens the chat that was on screen.
//
// A modal dialog (a file picker) keeps taking messages, so it never counts.

/// Hung this long: write a snapshot.
const HUNG_SNAPSHOT_AFTER_MS: u64 = 15_000;
/// Hung this long: restart. Long enough that a slow moment never costs a run,
/// short enough that nobody reaches for Task Manager first.
const HUNG_RESTART_AFTER_MS: u64 = 60_000;
/// How often the hang watch looks.
const HANG_CHECK_EVERY: Duration = Duration::from_secs(2);
/// How long the window gets to take the watch's empty message - the same five
/// seconds after which Windows itself calls a window "Not Responding".
#[cfg(windows)]
const HANG_KNOCK_MS: u32 = 5_000;
/// Snapshots kept on disk; each is a few MB.
const SNAPSHOTS_KEEP: usize = 3;
/// A restart note older than this belongs to some other start, not this one.
const RESTART_NOTE_FRESH_MS: u64 = 5 * 60_000;
/// Restarts this close together mean the hang comes back with the app.
const RESTART_WINDOW_MS: u64 = 10 * 60_000;
/// How long the restart waits for the programs this copy started to end.
const CHILDREN_STOP_LIMIT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HangStep {
    Nothing,
    Snapshot,
    Restart,
}

/// Counts how long the window has been hung, look by look.
struct HangWatch {
    hung_since: Option<u64>,
    snapshot_taken: bool,
    restart_asked: bool,
    last_tick: u64,
}

impl HangWatch {
    fn new(now: u64) -> Self {
        HangWatch { hung_since: None, snapshot_taken: false, restart_asked: false, last_tick: now }
    }

    /// One look at `now` (ms): is the window hung? Says what to do, each step
    /// once per hang. A window that answers again starts the count over, and so
    /// does a machine waking from sleep, whose window may look hung for a moment.
    fn observe(&mut self, now: u64, hung: bool) -> HangStep {
        let woke = now.saturating_sub(self.last_tick) > HANG_CHECK_EVERY.as_millis() as u64 * 5;
        if !hung {
            *self = HangWatch::new(now);
            return HangStep::Nothing;
        }
        self.last_tick = now;
        if woke || self.hung_since.is_none() {
            *self = HangWatch { hung_since: Some(now), ..HangWatch::new(now) };
        }
        let hung_ms = now.saturating_sub(self.hung_since.unwrap_or(now));
        if hung_ms >= HUNG_RESTART_AFTER_MS && !self.restart_asked {
            self.restart_asked = true;
            return HangStep::Restart;
        }
        if hung_ms >= HUNG_SNAPSHOT_AFTER_MS && !self.snapshot_taken {
            self.snapshot_taken = true;
            return HangStep::Snapshot;
        }
        HangStep::Nothing
    }
}

/// Of the files in the data folder, the snapshots past the newest `keep`.
fn snapshots_to_drop(names: Vec<String>, keep: usize) -> Vec<String> {
    let mut snapshots: Vec<(u64, String)> = names
        .into_iter()
        .filter_map(|name| {
            let at = name.strip_prefix("hang-")?.strip_suffix(".dmp")?.parse().ok()?;
            Some((at, name))
        })
        .collect();
    snapshots.sort_by(|a, b| b.0.cmp(&a.0));
    snapshots.into_iter().skip(keep).map(|(_, name)| name).collect()
}

/// What a hung copy leaves for the copy that replaces it.
#[derive(Serialize, Deserialize)]
struct RestartNote {
    at: u64,
    chat: Option<String>,
    project: Option<String>,
}

fn restart_note_path() -> std::path::PathBuf {
    crate::control::data_dir().join("hang-restart.json")
}

fn write_restart_note_at(path: &std::path::Path, screen: &OnScreen, at: u64) {
    let note = RestartNote { at, chat: screen.chat.clone(), project: screen.project.clone() };
    if let Ok(text) = serde_json::to_string(&note) {
        let _ = std::fs::write(path, text);
    }
}

/// What a hang that lasts asks for, given when the app last restarted itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RestartPlan {
    /// Restart and reopen the chat that was on screen.
    Reopen,
    /// It already restarted lately: restart, but without that chat, in case
    /// the chat itself is what hangs.
    Fresh,
    /// It restarted twice lately and hung again: restarting is not helping.
    Stay,
}

fn restart_plan(restarts: &[u64], now: u64) -> RestartPlan {
    match restarts.iter().filter(|&&at| now.saturating_sub(at) < RESTART_WINDOW_MS).count() {
        0 => RestartPlan::Reopen,
        1 => RestartPlan::Fresh,
        _ => RestartPlan::Stay,
    }
}

fn restarts_path() -> std::path::PathBuf {
    crate::control::data_dir().join("hang-restarts.json")
}

fn read_restarts_at(path: &std::path::Path) -> Vec<u64> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Remember a restart at `now`, keeping only the ones still inside the window.
fn record_restart_at(path: &std::path::Path, now: u64) {
    let mut restarts: Vec<u64> = read_restarts_at(path)
        .into_iter()
        .filter(|&at| now.saturating_sub(at) < RESTART_WINDOW_MS)
        .collect();
    restarts.push(now);
    if let Ok(text) = serde_json::to_string(&restarts) {
        let _ = std::fs::write(path, text);
    }
}

#[cfg(windows)]
/// End the dev servers, terminals and connectors this copy started, as a
/// normal exit would. On its own thread and waited for only so long: a lock
/// the hung thread holds must not hold up the restart.
fn stop_children() {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        crate::jobs::stop_all();
        crate::terminal::close_all();
        crate::expo::stop();
        crate::mcp::stop_all();
        let _ = tx.send(());
    });
    if rx.recv_timeout(CHILDREN_STOP_LIMIT).is_err() {
        crate::startup_log("watchdog: the programs this copy started did not all end in time");
    }
}

/// The chat the hung copy had on screen, read once. The restart ended any run
/// that was going, so the page is told it is not running.
fn take_restart_note_at(path: &std::path::Path, now: u64) -> Option<OnScreen> {
    let text = std::fs::read_to_string(path).ok()?;
    let _ = std::fs::remove_file(path);
    let note: RestartNote = serde_json::from_str(&text).ok()?;
    if now.saturating_sub(note.at) > RESTART_NOTE_FRESH_MS {
        return None;
    }
    Some(OnScreen { chat: note.chat, project: note.project, running: false, restarted: true })
}

#[cfg(windows)]
#[link(name = "dbghelp", kind = "raw-dylib")]
extern "system" {
    fn MiniDumpWriteDump(
        process: *mut std::ffi::c_void,
        process_id: u32,
        file: *mut std::ffi::c_void,
        dump_type: u32,
        exception: *const std::ffi::c_void,
        user_stream: *const std::ffi::c_void,
        callback: *const std::ffi::c_void,
    ) -> i32;
}

/// Write a snapshot of this process to the data folder and keep the newest
/// few. Written from its own thread and waited for only so long: a snapshot
/// that cannot finish must not hold up the restart.
#[cfg(windows)]
fn write_snapshot() -> Result<String, String> {
    use std::os::windows::io::AsRawHandle;
    // Handles, thread details, and the memory the stacks point at: enough to
    // read every thread's stack, a few MB rather than the whole app.
    const DUMP_TYPE: u32 = 0x4 | 0x20 | 0x40 | 0x800 | 0x1000;
    const WRITE_LIMIT: Duration = Duration::from_secs(20);

    let dir = crate::control::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let name = format!("hang-{}.dmp", now_ms());
    let path = dir.join(&name);
    let file = std::fs::File::create(&path).map_err(|error| error.to_string())?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let process = unsafe { windows::Win32::System::Threading::GetCurrentProcess() };
        let written = unsafe {
            MiniDumpWriteDump(
                process.0,
                std::process::id(),
                file.as_raw_handle(),
                DUMP_TYPE,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
            )
        } != 0;
        drop(file);
        let _ = tx.send(written);
    });
    let outcome = match rx.recv_timeout(WRITE_LIMIT) {
        Ok(true) => Ok(name),
        Ok(false) => {
            let _ = std::fs::remove_file(&path);
            Err("the snapshot could not be written".to_string())
        }
        Err(_) => Err("the snapshot took too long".to_string()),
    };
    // Kept to the newest few whatever happened, so cut-short ones never pile up.
    let names = std::fs::read_dir(&dir)
        .map(|entries| entries.flatten().map(|entry| entry.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    for old in snapshots_to_drop(names, SNAPSHOTS_KEEP) {
        let _ = std::fs::remove_file(dir.join(old));
    }
    outcome
}

/// Watch the main window for hangs. Called from setup, on the main thread:
/// the window's handle is read once here, because asking the window for it
/// later goes through the very thread that hangs.
#[cfg(windows)]
fn start_hang_watch(app: &AppHandle) {
    let Some(handle) = app.get_window("main").and_then(|window| window.hwnd().ok()) else {
        crate::startup_log("watchdog: the main window has no handle yet - the hang watch is off");
        return;
    };
    let handle = handle.0 as isize;
    let version = app.package_info().version.to_string();
    std::thread::spawn(move || {
        use windows::Win32::Foundation::{GetLastError, ERROR_TIMEOUT, HWND, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            IsWindowVisible, SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_NULL,
        };

        let window = HWND(handle as *mut std::ffi::c_void);
        let mut watch = HangWatch::new(now_ms());
        loop {
            std::thread::sleep(HANG_CHECK_EVERY);
            let answered = unsafe {
                SendMessageTimeoutW(window, WM_NULL, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, HANG_KNOCK_MS, None)
            };
            // Only a timeout counts: a window that is gone is not a hung one.
            let hung = answered.0 == 0 && unsafe { GetLastError() } == ERROR_TIMEOUT;
            match watch.observe(now_ms(), hung) {
                HangStep::Nothing => {}
                HangStep::Snapshot => {
                    let snapshot = write_snapshot();
                    log_recovery(&json!({
                        "at": now_ms(),
                        "version": version,
                        "hungS": HUNG_SNAPSHOT_AFTER_MS / 1000,
                        "snapshot": snapshot.as_ref().ok(),
                        "snapshotFailed": snapshot.as_ref().err(),
                    }));
                    crate::startup_log(&match &snapshot {
                        Ok(name) => format!("watchdog: the window is hung - snapshot written to {name}"),
                        Err(error) => format!("watchdog: the window is hung - no snapshot ({error})"),
                    });
                    // Writing it took time this thread did not sleep through;
                    // that is not the machine waking from sleep.
                    watch.last_tick = now_ms();
                }
                HangStep::Restart => {
                    // Hidden in the tray: the fresh copy stays there too.
                    let tray = !unsafe { IsWindowVisible(window) }.as_bool();
                    restart_app(&version, ("hungS", json!(HUNG_RESTART_AFTER_MS / 1000)), "the window stayed hung", tray);
                }
            }
        }
    });
}

/// Start a fresh copy of the app that reopens the chat on screen, and end this
/// one. `cause` is added to the recovery record, `why` to the log lines.
/// Returns only when no restart happened: two lately already, or the fresh
/// copy did not start.
#[cfg(windows)]
fn restart_app(version: &str, cause: (&str, Value), why: &str, tray: bool) {
    use windows::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
    let mut screen = last().lock().map(|slot| slot.screen.clone()).unwrap_or_default();
    let restarts = restarts_path();
    let plan = restart_plan(&read_restarts_at(&restarts), now_ms());
    let mut record = json!({
        "at": now_ms(),
        "version": version,
        "restart": plan != RestartPlan::Stay,
        "reopen": plan == RestartPlan::Reopen,
        "chatKb": chat_file_kb(screen.chat.as_deref()),
    });
    record[cause.0] = cause.1;
    log_recovery(&record);
    if plan == RestartPlan::Stay {
        crate::startup_log(&format!("watchdog: {why} again after two restarts - no more restarts"));
        return;
    }
    if plan == RestartPlan::Fresh {
        screen.chat = None;
    }
    record_restart_at(&restarts, now_ms());
    let note = restart_note_path();
    write_restart_note_at(&note, &screen, now_ms());
    match crate::control::restart_after_hang(tray) {
        Ok(()) => {
            crate::startup_log(&format!("watchdog: {why} - a fresh copy is starting, this one ends"));
            // The fresh copy waits for this one to end, so its dev servers and
            // connectors go first.
            stop_children();
            // Not a normal exit: that goes through the main thread, which may
            // be the one that hangs.
            unsafe {
                let _ = TerminateProcess(GetCurrentProcess(), 1);
            }
        }
        Err(error) => {
            let _ = std::fs::remove_file(&note);
            crate::startup_log(&format!("watchdog: {why} but no fresh copy started ({error})"));
        }
    }
}

