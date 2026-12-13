// The tool schema in `tools.rs` is one nested `json!` literal; its deepest
// entry (the ask dialog) needs more headroom than the default macro limit.
#![recursion_limit = "256"]

mod agent;
mod approval;
mod attachments;
mod brain;
mod browser;
mod chat_files;
mod chat_guard;
mod check;
mod checkpoint;
mod chrome;
mod config;
mod control;
mod desktop;
mod device;
mod documents;
mod drop_paths;
mod fileserver;
mod folders;
mod inputwatch;
mod jobs;
mod lanlink;
mod lease;
mod link_guard;
mod link_preview;
mod title_bar;
mod llm;
mod memory;
mod cmdcode;
mod pane;
#[cfg(not(target_os = "windows"))]
mod pane_webkit;
mod page_reader;
mod path_links;
mod phone_control;
mod phone_extras;
mod pi;
mod plan;
mod project_prefs;
mod research;
mod screen;
mod secrecy;
mod expo;
mod mcp;
mod mcp_oauth;
mod mods;
mod motion_kit;
mod skills;
mod state;
mod templates;
mod threads;
mod battle;
mod bridge;
mod terminal;
mod tools;
mod uia;
mod usage;
mod video;
mod watchdog;
mod update_quit;
mod vision;
mod webview_shot;
#[cfg(not(target_os = "windows"))]
mod webview_js;
mod websearch;
mod media;
mod speech;
mod office_export;
mod word_doc;
mod workspace;

use agent::TaskProfile;
use serde::Deserialize;
use serde_json::Value;
use state::AppState;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

/// Bring the main window back from the tray: the tray's Open action, and a
/// second launch of the shortcut while the app is already running.
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        // A window hidden in the tray keeps its place while the desk changes
        // under it: one left on a monitor unplugged since comes back where no
        // screen is, and "the app will not open". Bring it onto one first.
        if !on_a_screen(&window) {
            let _ = window.center();
        }
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// True when some of the window's title bar lies on a connected monitor.
/// Unknown answers count as on screen, so a failed read never moves a window.
fn on_a_screen(window: &tauri::Window) -> bool {
    let (Ok(at), Ok(size), Ok(monitors)) = (window.outer_position(), window.outer_size(), window.available_monitors())
    else {
        return true;
    };
    if monitors.is_empty() {
        return true;
    }
    // The strip a person grabs to move the window: its top 40 pixels.
    let (left, top, right, bottom) = (at.x, at.y, at.x + size.width as i32, at.y + 40);
    monitors.iter().any(|monitor| {
        let (m, s) = (monitor.position(), monitor.size());
        left < m.x + s.width as i32 && m.x < right && top < m.y + s.height as i32 && m.y < bottom
    })
}

/// The running copy's watch over its own life, once a second:
///
/// - a launch that could not speak to it leaves a note, and the window must
///   come up for it - or stay down, when that launch was a quiet one;
/// - a binary that is no longer the one this process started from means an
///   update landed: the wheel goes to the copy on disk and this copy leaves,
///   so the app comes back on the new version by itself.
fn spawn_lifecycle_watch(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let replaced = control::exe_changed_on_disk();
        if replaced {
            // The line that tells "the update never landed" apart from "it
            // landed and nobody noticed".
            startup_log("watch: the binary on disk is no longer the one running");
        }
        if replaced && control::claim_restart() {
            // The installer may still be writing the file: give it a moment,
            // then start the newcomer from the finished copy. The extra tries
            // cover an install that took longer than that.
            for attempt in 0..5 {
                let wait = if attempt == 0 { 2000 } else { 3000 };
                std::thread::sleep(std::time::Duration::from_millis(wait));
                match control::restart_into_new_copy(false) {
                    Ok(()) => {
                        app.exit(0);
                        return;
                    }
                    Err(error) => startup_log(&format!(
                        "update restart: attempt {} failed ({error})",
                        attempt + 1
                    )),
                }
            }
        }
        if let Some(quiet) = control::take_show_request() {
            if !quiet {
                show_main_window(&app);
            }
        }
    });
}

/// True when this launch must stay quiet in the tray until the user asks for
/// the window. The frontend asks so its own "reveal when ready" step cannot
/// undo a quiet start.
///
/// Which copy is talking matters. The task's copy always carries `--tray` - it
/// is written into the task itself - so its arguments say nothing about how
/// *this* start began: the hand-off note that started it does. A shortcut start
/// leaves a note saying "show", a sign-in start leaves no note at all. Every
/// other copy (Start with Windows, a plain double-click) is judged by its own
/// `--tray`.
///
/// The one exception is the copy an update brought back: the update card left
/// a note saying so, and that copy opens its window, because the user asked
/// for the update and the app had to close to install it.
#[tauri::command]
fn started_in_tray() -> bool {
    if control::update_restart_shows_window() {
        return false;
    }
    if std::env::args().any(|arg| arg == control::HANDOFF_ARG) {
        return control::started_by_logon_task();
    }
    std::env::args().any(|arg| arg == control::TRAY_ARG)
}

/// The update card says the installer is about to run: leave the note that
/// lets the copy coming back open its window. Best-effort - an update must
/// never be blocked because a note could not be written.
#[tauri::command]
fn update_starting() -> CmdResult<()> {
    control::note_update_starting().map_err(err)
}

/// The update is downloaded and about to install: close every other copy of
/// the app first (Full Control can keep one running as administrator, which
/// the installer may not close), so the program file can be replaced.
/// Returns how many are still running.
#[tauri::command(async)]
fn prepare_update_install() -> usize {
    update_quit::close_other_copies()
}

/// Whether this copy can replace itself with a downloaded update. On Linux
/// only the AppImage can: the updater swaps the file `APPIMAGE` points at. A
/// copy installed from the .deb has no such file, so the install step fails
/// after a full download - and the card used to offer "try again" forever.
/// Such a copy is pointed at the new .deb instead.
#[tauri::command]
fn update_self_install() -> bool {
    if cfg!(target_os = "linux") {
        return std::env::var_os("APPIMAGE").is_some_and(|path| !path.is_empty());
    }
    !mac_temporary_place()
}

/// A Mac copy opened from the download window (a read-only disk image) or
/// from where it was downloaded (macOS runs a throwaway copy of it there, "App
/// Translocation") lives in a place a restart takes away: the app vanishes,
/// it cannot replace itself with an update, and its permissions and "open at
/// login" point at nothing. The page asks the user to move it to Applications.
#[tauri::command]
fn mac_temporary_place() -> bool {
    #[cfg(target_os = "macos")]
    {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        let text = exe.to_string_lossy();
        return text.contains("/AppTranslocation/")
            || (text.starts_with("/Volumes/") && read_only_volume(&exe));
    }
    #[allow(unreachable_code)]
    false
}

/// Whether `path` is on a volume mounted read-only (a disk image is; a
/// writable external drive someone installed to is not).
#[cfg(target_os = "macos")]
fn read_only_volume(path: &std::path::Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    unsafe { libc::statvfs(path.as_ptr(), &mut stat) == 0 && stat.f_flag & libc::ST_RDONLY != 0 }
}

/// What the app knows about full-potential computer use right now: the stored
/// setting, whether the one-time card has been shown, and whether this copy is
/// elevated - which, with the setting on, is everything the hands need.
#[tauri::command]
async fn full_control_status(state: tauri::State<'_, Arc<AppState>>) -> CmdResult<Value> {
    let (enabled, prompted) = {
        let settings = state.settings.lock().unwrap();
        (settings.full_control, settings.control_prompted)
    };
    Ok(serde_json::json!({
        "enabled": enabled,
        "prompted": prompted,
        "elevated": control::elevated(),
        "ready": desktop::hands_ready(),
        "missing": desktop::hands_missing(),
        "stopKey": desktop::stop_key(),
        "sign": desktop::control_sign(),
    }))
}

/// Settings → "If I don't answer": how many minutes a question from the AI
/// waits before the card picks the recommended options itself; 0 waits
/// forever. Only the offered steps are accepted.
#[tauri::command]
fn set_ask_wait(app: AppHandle, state: tauri::State<Arc<AppState>>, minutes: u32) -> CmdResult<()> {
    if !matches!(minutes, 0 | 2 | 5 | 10 | 30) {
        return Err(format!("{minutes} minutes is not one of the offered waits"));
    }
    let mut settings = state.settings.lock().unwrap();
    settings.ask_wait_minutes = minutes;
    config::save_settings(&app, &settings).map_err(err)
}

/// Settings → "Helpers at once": how many helpers work together when a big job
/// is split across them; 0 is Off. Only what the setting offers is accepted.
/// `auto` picks Automatic, which keeps the number at the most offered.
#[tauri::command]
fn set_swarm_workers(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    workers: u32,
    auto: Option<bool>,
) -> CmdResult<()> {
    let auto = auto.unwrap_or(false);
    let workers = if auto { config::MAX_SWARM_WORKERS } else { workers };
    if config::clamp_swarm_workers(workers) != workers {
        return Err(format!("{workers} helpers is not one of the offered sizes"));
    }
    let mut settings = state.settings.lock().unwrap();
    settings.swarm_workers = workers;
    settings.swarm_auto = auto;
    config::save_settings(&app, &settings).map_err(err)
}

/// Remember that the one-time card was shown, whatever the user answered: a
/// "No" is an answer, and Settings is where it can be turned on later.
#[tauri::command]
fn control_prompt_seen(app: AppHandle, state: tauri::State<Arc<AppState>>) -> CmdResult<()> {
    let mut settings = state.settings.lock().unwrap();
    if !settings.control_prompted {
        settings.control_prompted = true;
        config::save_settings(&app, &settings).map_err(err)?;
    }
    Ok(())
}

/// Turn full potential on. Windows' ordinary consent dialog starts an elevated
/// copy and this one steps aside; every later start asks again (control.rs
/// says why there is no silent way).
#[tauri::command]
async fn full_control_enable(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> CmdResult<Value> {
    let handle = app.clone();
    let inner = state.inner().clone();
    tokio::task::spawn_blocking(move || enable_full_control(&handle, &inner))
        .await
        .map_err(|error| error.to_string())?
}

fn enable_full_control(app: &AppHandle, state: &Arc<AppState>) -> CmdResult<Value> {
    let persist = |settings: &mut config::Settings| -> CmdResult<()> {
        settings.full_control = true;
        settings.control_prompted = true;
        config::save_settings(app, settings).map_err(err)
    };

    // A Wayland desktop asks its own questions (remote control, the stop
    // shortcut) before the hands exist; an X desktop has nothing to ask.
    #[cfg(target_os = "linux")]
    desktop::ask_linux_permissions();
    if desktop::hands_ready() {
        // Already holding the rights: just switch it on.
        let mut settings = state.settings.lock().unwrap();
        persist(&mut settings)?;
        // And leave the protected copy behind, so the next start needs no prompt.
        std::thread::spawn(|| {
            if let Err(error) = control::ensure_protected_copy() {
                startup_log(&format!("full control: the protected copy was not made ({error})"));
            }
        });
        return Ok(serde_json::json!({ "status": "on", "message": desktop::control_on_note() }));
    }
    // No consent gives the hands here (a Wayland desktop, say): nothing is
    // saved, and the user hears what would. A Mac shows its own permission
    // prompts first.
    #[cfg(target_os = "macos")]
    desktop::ask_mac_permissions();
    if let Some(reason) = desktop::hands_missing() {
        return Ok(serde_json::json!({ "status": "error", "message": reason }));
    }
    // A Mac or Linux PC that holds the rights now needs no elevated copy (that
    // is Windows' consent): switch it on here.
    #[cfg(not(windows))]
    {
        let mut settings = state.settings.lock().unwrap();
        persist(&mut settings)?;
        return Ok(serde_json::json!({ "status": "on", "message": desktop::control_on_note() }));
    }

    // Saved first: the elevated copy reads the setting when it starts.
    let was_prompted = {
        let mut settings = state.settings.lock().unwrap();
        let was = settings.control_prompted;
        persist(&mut settings)?;
        was
    };
    let undo = || {
        let mut settings = state.settings.lock().unwrap();
        settings.full_control = false;
        settings.control_prompted = was_prompted;
        let _ = config::save_settings(app, &settings);
    };
    match control::relaunch_elevated(started_in_tray()) {
        Ok(true) => {
            // The elevated copy waits for this process to be gone before it
            // builds its window, so leaving now is what completes the move.
            let handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(700));
                handle.exit(0);
            });
            Ok(serde_json::json!({ "status": "restarting" }))
        }
        Ok(false) => {
            // The user answered No on the Windows dialog: nothing changed.
            undo();
            Ok(serde_json::json!({ "status": "declined" }))
        }
        Err(error) => {
            undo();
            Ok(serde_json::json!({
                "status": "error",
                "message": format!("the elevated copy could not be started: {error}")
            }))
        }
    }
}

/// Turn full potential off. The setting alone stops the driving at once; the
/// sign-in task an older build left is taken away as well, which only an elevated copy can do.
#[tauri::command]
async fn full_control_disable(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> CmdResult<Value> {
    let handle = app.clone();
    let inner = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        {
            let mut settings = inner.settings.lock().unwrap();
            settings.full_control = false;
            config::save_settings(&handle, &settings).map_err(err)?;
        }
        let removed = control::elevated() && control::delete_task().is_ok();
        control::remove_protected_copy();
        #[cfg(target_os = "linux")]
        desktop::release_linux_hands();
        Ok(serde_json::json!({ "status": "off", "taskRemoved": removed }))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The frame page's own clock: where the pointer is, in the frame's pixels,
/// and whether a click just landed. Called by the frame page alone.
#[tauri::command]
fn cu_cursor() -> Value {
    desktop::cursor_state()
}

/// The frame page reporting in. Only now may the system cursor hide, because
/// until it has painted, the app's own pointer is the only pointer in sight.
#[tauri::command]
fn cu_ready() {
    desktop::mark_ready();
}

/// The frame page cleared itself for a capture (Linux, where X cannot keep a
/// window out of one).
#[tauri::command]
fn cu_quiet() {
    desktop::mark_quiet();
}

/// Where each screen sits inside the frame window, in the frame page's own
/// pixels, so the sign is drawn once per screen on a multi-monitor desk.
#[tauri::command]
fn cu_screens() -> Value {
    desktop::overlay_screens()
}

/// Startup diagnostics: with HORMA_STARTUP_LOG set, timings go to stderr so a
/// slow launch can be measured instead of guessed at.
/// Every command passes through here on the window's own thread. The
/// watchdog is told which one that thread is inside, so a held-up window
/// names its cause (watchdog.rs `enter_command`).
fn watched<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let _inside = watchdog::enter_command(invoke.message.command());
        handler(invoke)
    }
}

fn startup_logging() -> bool {
    std::env::var_os("HORMA_STARTUP_LOG").is_some()
}

fn startup_log(label: &str) {
    if startup_logging() {
        eprintln!("[startup] arrived +{}ms  {label}", boot_elapsed_ms());
    }
}

fn startup_step<T>(label: &str, work: impl FnOnce() -> T) -> T {
    if !startup_logging() {
        return work();
    }
    let started = std::time::Instant::now();
    let value = work();
    eprintln!(
        "[startup] arrived +{}ms  {label}: {:?}",
        boot_elapsed_ms(),
        started.elapsed()
    );
    value
}

/// Lets the frontend report its own startup timings into the same log.
#[tauri::command]
fn debug_log(message: String) {
    if startup_logging() {
        println!("[startup] arrived +{}ms  {message}", boot_elapsed_ms());
    }
}

/// Answer a pending computer-use request from the browser window.
///
/// The panel performs the action against its own frame and reports back here;
/// the waiting tool picks the answer up from the pending map.
#[tauri::command]
fn browser_result(
    id: String,
    ok: bool,
    result: Option<serde_json::Value>,
    error: Option<String>,
) -> CmdResult<()> {
    let answer = if ok {
        serde_json::json!({ "ok": true, "result": result.unwrap_or(serde_json::Value::Null) })
    } else {
        serde_json::json!({
            "ok": false,
            "error": error.unwrap_or_else(|| "the browser action failed".to_string())
        })
    };
    browser::resolve(&id, answer);
    Ok(())
}

/// Capture the app's own browser window as a PNG data URL.
///
/// Computer-use screenshots come from here, so the image holds the page the
/// user can watch inside the app and nothing from the desktop.
#[tauri::command]
async fn capture_pane_png(app: AppHandle) -> CmdResult<String> {
    browser::capture_png(&app).await.map_err(err)
}

/// One frame of the app's own preview window for the phone's live view: the
/// window's chrome, plus the page's own browser view when it is showing.
#[tauri::command]
async fn preview_shot(
    app: AppHandle,
    rect: pane::ShotRect,
    viewport: pane::ViewSize,
    stage: Option<pane::ShotRect>,
    max_width: Option<u32>,
) -> CmdResult<screen::ScreenFrame> {
    let max_width = max_width.unwrap_or(1280).clamp(480, 1920);
    pane::preview_shot(&app, rect, stage, viewport, max_width)
        .await
        .map_err(err)
}

/// Milliseconds since the process started, for ordering startup diagnostics.
fn boot_elapsed_ms() -> u128 {
    static BOOT: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    BOOT.get_or_init(std::time::Instant::now)
        .elapsed()
        .as_millis()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The Chat side's PDF reader is this exe started with a flag, so a PDF that
    // crashes the reader ends that process and not the app. First of all: it
    // never builds a window.
    documents::run_helper_step();
    // Chrome starting this exe as its native messaging host (or a request to
    // register it) is a process of its own: it never builds a window.
    chrome::run_host_step();
    startup_log("run: enter");
    // Remember which binary this copy is running from: an update that replaces
    // the file underneath a running copy is how the app used to get stuck.
    control::note_exe_stamp();
    // An elevated copy waits for the copy that started it to finish exiting.
    let _ = control::run_handoff_step();
    // A plain launch while a copy already runs belongs to that copy: raise its
    // window here, before Tauri builds anything. The single-instance plugin
    // would otherwise end this process without a word whenever its message
    // cannot be delivered - and to an elevated copy it never can, which is how
    // the app "would not open" while the elevated copy was the one running.
    // The identifier comes from the context, so the names this knocks on can
    // never drift from the ones the plugin registers.
    let mut context = tauri::generate_context!();
    // A debug build runs under its own identifier (see `control::identifier`)
    // and says so in its title, so it can sit beside the installed app - and a
    // second dev copy, given a slot, sits beside the first.
    if cfg!(debug_assertions) {
        context.config_mut().identifier = control::identifier().into();
        let suffix = control::title_suffix();
        // A test may open the developer port (see `control::devtools_browser_args`).
        let devtools = control::devtools_browser_args();
        for window in &mut context.config_mut().app.windows {
            window.title.push_str(&suffix);
            if devtools.is_some() {
                window.additional_browser_args = devtools.clone();
            }
        }
    }
    // The real app version (Cargo's stays 0.1.0): an update note records it,
    // and the copy the installer brings back is recognised by a different one.
    control::set_app_version(&context.package_info().version.to_string());
    if control::raise_running_copy(&context.config().identifier) {
        std::process::exit(0);
    }
    let builder = tauri::Builder::default();
    // A Mac web engine that crashes leaves a blank window. Reload, as Tauri
    // would on its own, but write the crash down and stop after a few.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        if watchdog::web_content_crashed(webview.app_handle()) {
            let _ = webview.reload();
        }
    });
    builder
        // Launching a second copy just raises the window that is already open,
        // instead of starting a rival process against the same WebView2 data.
        // The sign-in entry is the exception: Windows starting it a second time
        // must not pop the window in the user's face.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let quiet = argv.iter().any(|arg| arg == control::TRAY_ARG);
            // A copy that survived an update still runs the old binary while
            // the file on disk is new. It must not keep the wheel: whoever
            // just started is the fresh copy, so this one hands over and goes.
            // Without this the only way out was ending the old copy by hand.
            if control::exe_changed_on_disk() {
                // The watch may already be handing this copy's job over. The
                // newcomer is on its way, and showing the old window now would
                // be showing the version that is being replaced.
                if !control::claim_restart() {
                    return;
                }
                match control::restart_into_new_copy(quiet) {
                    Ok(()) => {
                        app.exit(0);
                        return;
                    }
                    Err(error) => {
                        startup_log(&format!("update restart: the hand-off failed ({error})"))
                    }
                }
            }
            if quiet {
                return;
            }
            show_main_window(app);
        }))
        // Start with Windows (Settings). The sign-in entry carries `--tray`, so
        // the app arrives quietly in the tray instead of opening a window.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![control::TRAY_ARG]),
        ))
        // Auto-updates. The updater plugin dials the website's latest.json;
        // process provides the relaunch call used outside Windows.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // A question from the AI while the window is hidden or on another chat
        // says so with a system notification, instead of stalling silently.
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle().clone();
            startup_log("setup: begin");
            #[cfg(target_os = "linux")]
            folders::remember_app(&handle);
            // A dropped or pasted file's real path, for the page (Windows).
            drop_paths::install(&handle);
            let settings = startup_step("setup: load_settings", || {
                config::load_settings(&handle).unwrap_or_default()
            });
            // Per-project Verify and protected folders, read by every step.
            if let Ok(dir) = tauri::Manager::path(&handle).app_data_dir() {
                project_prefs::init(&dir);
                memory::init(&dir);
                skills::init(&dir);
                mcp::init(&dir);
                mods::init(&dir);
                brain::init(&dir);
                // First run only: add the default connectors (REA) so a new
                // version ships with them on. Leaves a configured client alone.
                mcp::seed_defaults();
                // Connectors start in the background: a run never waits for them.
                mcp::start_all();
            }
            // Re-open the last project so the workspace is where the user left it.
            let restored_root = settings
                .last_project
                .as_deref()
                .map(std::path::PathBuf::from)
                .filter(|path| path.is_dir());
            app.manage(std::sync::Arc::new(AppState {
                project_root: std::sync::Mutex::new(restored_root),
                settings: std::sync::Mutex::new(settings),
                usage: std::sync::Mutex::new(startup_step("setup: load_usage", || {
                    usage::load(&handle, None)
                })),
                ..Default::default()
            }));
            // The preview pane loads project pages from this server so they
            // render with the project's own stylesheets, modules and media
            // instead of resolving everything against the app itself.
            fileserver::start(app.state::<Arc<AppState>>().inner().clone());
            // A build battle does not outlive the app: copies left by a restart
            // or a crash mid-battle are removed.
            battle::sweep_leftovers();
            // The user's own Chrome reaches the app through its extension's host,
            // which is this copy: registered here, so no installer step is needed.
            chrome::start(Some(app.handle().clone()));
            chrome::register_on_start();

            // A copy that died while the system cursor was hidden must never
            // leave the user without a pointer.
            desktop::restore_cursor_if_marked();

            // Full-potential computer use. An elevated copy is the real thing:
            // it owns the takeover frame and takes an older build's sign-in
            // task away. A copy without the rights asks Windows, once per
            // start, to hand over to an elevated copy; on a No the setting
            // stays on but the hands stay away, and Settings can ask again.
            let full_control = app
                .state::<Arc<AppState>>()
                .settings
                .lock()
                .unwrap()
                .full_control;
            if control::elevated() && control::task_exists() {
                std::thread::spawn(|| {
                    let _ = control::delete_task();
                });
            }
            if full_control {
                if desktop::hands_ready() {
                    desktop::create_overlay(&handle);
                    // Once per version: the copy in the protected folder and the
                    // task that starts it, so the next start asks no one.
                    std::thread::spawn(|| {
                        if let Err(error) = control::ensure_protected_copy() {
                            startup_log(&format!("full control: the protected copy was not made ({error})"));
                        }
                    });
                } else if let Some(reason) = desktop::hands_missing() {
                    // Nothing to hand over to: the setting stays, the hands stay away.
                    startup_log(&format!("full control: not available here ({reason})"));
                } else if cfg!(debug_assertions) {
                    // A dev build never hands over: the dev server is watching
                    // this very process.
                    startup_log("full control: a dev build keeps its own window");
                } else {
                    let handoff = handle.clone();
                    std::thread::spawn(move || match control::relaunch_elevated(started_in_tray()) {
                        Ok(true) => {
                            std::thread::sleep(std::time::Duration::from_millis(700));
                            handoff.exit(0);
                        }
                        Ok(false) => startup_log("full control: Windows consent declined for this start"),
                        Err(error) => startup_log(&format!("full control: the hand-off failed ({error})")),
                    });
                }
            }
            startup_log("setup: done");

            // The tray is how the app stays reachable once the window is closed:
            // with "keep running in the tray" on (the default), the close button
            // hides the window and this icon's menu is where Open and Quit live.
            // Quit calls `app.exit` on purpose - it is the one path that must
            // bypass the frontend's close handler.
            // Windows: the app's own top row carries the window buttons
            // (buildHeader in main.ts), so the system title bar goes and the
            // top of the window is one row, not two.
            #[cfg(windows)]
            if let Some(window) = app.get_window("main") {
                let _ = window.set_decorations(false);
            }
            if let Some(tray_icon) = app.default_window_icon().cloned() {
                let open_item =
                    MenuItem::with_id(app, "open", "Open HORMACHUELOS", true, None::<&str>)?;
                let quit_item =
                    MenuItem::with_id(app, "quit", "Quit HORMACHUELOS", true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&open_item, &quit_item])?;
                TrayIconBuilder::with_id("main")
                    .icon(tray_icon)
                    .tooltip("HORMACHUELOS - closing the window keeps it running here")
                    .menu(&tray_menu)
                    // The menu belongs to right-click; a plain left click opens
                    // the window, so a stray click can never quit the app.
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "open" => show_main_window(app),
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_main_window(tray.app_handle());
                        }
                    })
                    .build(app)?;
            }

            // Let a launch that is not elevated reach this copy: Windows
            // drops a message from a lower integrity level, and tells the
            // sender nothing, so without this an ordinary launch dies unseen
            // whenever the elevated copy is the one running.
            if control::allow_launch_messages(&app.config().identifier) {
                startup_log("single instance: launch messages waved through");
            } else {
                startup_log("single instance: no window to wave messages through");
            }

            // The app's own watch over its life: raise the window for a launch
            // that could only leave a note, and hand the wheel to the copy on
            // disk when an update replaces the binary underneath this one.
            // Neither should ever need Task Manager.
            spawn_lifecycle_watch(handle.clone());

            // The question package ships with the app: install it in the
            // background so a fresh copy can raise a structured question the
            // first time the delegated agent needs one, without anyone opening
            // the packages panel. A failure here only costs that capability.
            let packages = handle.clone();
            std::thread::spawn(move || {
                let state = packages.state::<Arc<AppState>>();
                let added = pi::ensure_default_packages_once(&pi_workspace(state.inner()));
                if !added.is_empty() {
                    startup_log(&format!(
                        "setup: installed engine packages: {}",
                        added.join(", ")
                    ));
                }
            });

            // The brain's tools (Python and graphify) arrive quietly after an
            // update or a fresh install: see brain.rs.
            brain::prepare_later(handle.clone());

            // An update from another copy closes this one, so the installer can
            // replace the program: see update_quit.rs.
            update_quit::watch(handle.clone());

            // A stuck window comes back by itself: see watchdog.rs.
            watchdog::start(
                handle.clone(),
                handle.state::<Arc<AppState>>().inner().clone(),
            );

            // The window starts hidden so a slow start never shows a frozen
            // frame. If the frontend never reports ready, reveal it anyway -
            // except when Windows started the app for the tray, where staying
            // hidden is the whole point.
            if !started_in_tray() {
                let watchdog = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(8));
                    if let Some(window) = watchdog.get_window("main") {
                        if !window.is_visible().unwrap_or(false) {
                            let _ = window.show();
                        }
                    }
                });
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            let started = matches!(payload.event(), tauri::webview::PageLoadEvent::Started);
            let phase = if started { "started" } else { "finished" };
            startup_log(&format!("webview: page load {phase} {}", payload.url()));
            // The pane's native view belongs to the window, not to the page
            // that opened it: when the app's own page reloads, a view from the
            // document that is going away would keep floating over the fresh
            // app with no tab left to control it. Take it down with the
            // document that owned it.
            if started && webview.label() == "main" {
                pane::close_orphan(webview.app_handle());
            }
        })
        .invoke_handler(watched(tauri::generate_handler![
            ui_beat,
            ui_recovered,
            ui_recovery_log,
            run_active,
            host_stalls,
            create_project,
            create_project_from_template,
            template_list,
            open_project,
            current_project,
            terminal::term_open,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_close,
            terminal::term_reset,
            terminal::term_available,
            terminal::term_cli_transcript,
            battle::battle_start,
            battle::battle_keep,
            battle::battle_discard,
            close_project,
            project_list,
            projects_home,
            check_project_name,
            remove_recent_project,
            add_project_folder,
            pin_project,
            set_project_prefs,
            get_memory,
            set_memory,
            project_safety_hints,
            rename_project,
            relocate_project,
            rename_project_folder,
            reveal_path,
            path_links::path_target,
            path_links::show_path_in_folder,
            path_links::show_image,
            pick_folder,
            site_icon,
            clipboard_paths,
            link_preview,
            paint_title_bar,
            folder_path,
            set_approval,
            simplify_diagram,
            suggest_next_prompt,
            improve_prompt,
            set_prompt_suggestions,
            set_diagrams,
            set_device_ai,
            set_reply_length,
            get_settings,
            save_settings,
            save_api_key,
            get_api_key_status,
            api_key_state,
            clear_api_key,
            provider_models,
            custom_providers,
            save_custom_provider,
            remove_custom_provider,
            set_runtime_key,
            set_alias_labels,
            set_alias_multiples,
            set_alias_paces,
            measures_speed,
            set_house_settings,
            set_cu_look,
            set_backup_route,
            expo_detect,
            skills_list,
            connectors_catalog,
            connectors_for_chat,
            mods_get,
            mods_save_command,
            mods_delete_command,
            mods_save_mode,
            mods_delete_mode,
            connectors_list,
            connectors_add,
            connectors_remove,
            connectors_set_enabled,
            connectors_restart,
            connectors_sign_in,
            brain_status,
            brain_prepare,
            brain_graph_status,
            brain_build,
            brain_view,
            brain_file,
            connectors_sign_out,
            connectors_cancel_sign_in,
            skills_get,
            skills_save,
            skills_delete,
            skills_set_enabled,
            skills_import,
            expo_start,
            expo_stop,
            expo_status,
            set_alias_routes,
            test_connection,
            run_agent_cmd,
            stop_agent,
            steer_agent,
            workspace_tree,
            read_file_preview,
            restore_checkpoint,
            pi_status,
            bridge::bridge_agents,
            bridge::bridge_local_servers,
            bridge::copies::bridge_copy_possible,
            bridge::copies::bridge_copy_start,
            bridge::copies::bridge_copy_status,
            bridge::copies::bridge_copy_keep,
            bridge::copies::bridge_copy_discard,
            bridge::bridge_run,
            bridge::bridge_stop,
            bridge::bridge_active,
            bridge::bridge_answer,
            bridge::bridge_models,
            bridge::bridge_close,
            bridge::bridge_providers,
            bridge::bridge_provider_limits,
            bridge::bridge_save_providers,
            bridge::bridge_drivers,
            bridge::bridge_update,
            bridge::usage::bridge_usage_summary,
            bridge::auth::bridge_sign_in,
            bridge::auth::bridge_auth_input,
            bridge::auth::bridge_auth_resize,
            bridge::auth::bridge_auth_cancel,
            bridge::auth::bridge_sign_out,
            pi_install_package,
            pi_remove_package,
            pi_catalog,
            pi_install_many,
            pi_ui_response,
            agent_answer,
            agent_confirm,
            list_threads,
            search_threads,
            load_thread,
            save_thread,
            delete_thread,
            rename_thread,
            delete_all_threads,
            set_thread_flags,
            chat_groups,
            set_chat_groups,
            chat_group_files,
            add_chat_group_files,
            remove_chat_group_file,
            fork_thread,
            browse_dirs,
            create_folder,
            read_image_data_url,
            read_image_preview,
            transcribe_audio,
            dictation_set_hotkey,
            dictation_type_text,
            studio_models,
            pick_studio_model,
            image_select,
            image_edit,
            image_erase,
            speech::speech_start,
            speech::speech_stop,
            chrome::chrome_caption,
            chrome::chrome_panel,
            chrome::chrome_open,
            chrome::chrome_skip,
            chrome::chrome_cloud,
            chrome::chrome_cloud_frame,
            speech::speech_cancel,
            copy_image_to_clipboard,
            save_image_as,
            save_text_as,
            save_word_as,
            save_pptx_as,
            save_xlsx_as,
            save_attachment,
            paste_clipboard_image,
            attach_files,
            pick_files,
            pick_file_path,
            pick_file_paths,
            allow_media,
            usage_summary,
            usage_rates,
            usage_set_server,
            usage_clear_server,
            device_fingerprint,
            set_plan,
            usage_keep_after,
            usage_apply_set,
            usage_set_account,
            usage_report_due,
            usage_mark_reported,
            open_external,
            computer_name,
            debug_log,
            started_in_tray,
            update_starting,
            prepare_update_install,
            update_self_install,
            mac_temporary_place,
            browser_result,
            capture_pane_png,
            preview_shot,
            pane::pane_browser_open,
            pane::pane_browser_bounds,
            pane::pane_browser_navigate,
            pane::pane_browser_history,
            pane::pane_browser_devices,
            pane::pane_browser_device,
            pane::pane_browser_visible,
            pane::pane_browser_muted,
            pane::pane_browser_theme,
            pane::pane_browser_close,
            pane::pane_browser_paused,
            pane::pane_browser_remote_input,
            lanlink::lan_link_open,
            lanlink::lan_link_close,
            pane::pane_browser_release,
            pane::pane_browser_overlay,
            pane::pane_browser_state,
            pane::pane_browser_png,
            pane::pane_design_set,
            pane::pane_design_poll,
            pane::pane_design_shot,
            preview_server_url,
            preview_route,
            screen::screen_sources,
            screen::screen_frame,
            screen::screen_tiles,
            full_control_status,
            full_control_enable,
            full_control_disable,
            control_prompt_seen,
            set_ask_wait,
            set_swarm_workers,
            cu_cursor,
            cu_ready,
            cu_quiet,
            cu_screens,
            phone_extras::phone_clip_set,
            phone_extras::phone_clip_get,
            phone_extras::phone_save_download,
            phone_control::phone_control_begin,
            phone_control::phone_control_end,
            phone_control::phone_input,
            phone_control::phone_lock_computer,
            device::device_list,
            device::device_android_setup,
            device::device_android_setup_status,
            device::device_android_speedup,
            device::device_connection,
            device::device_boot,
            device::device_shutdown,
            device::device_save_screenshot,
            device::device_agent,
            device::device_model,
            device::device_open_window,
            device::device_save_recording,
            device::ssh::device_host_add,
            device::ssh::device_host_remove
        ]))
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| match event {
            tauri::RunEvent::Ready => startup_log("run: event loop ready"),
            // Whatever the app was in the middle of, the machine goes back to
            // the user on the way out: keys up, real cursor visible, frame
            // gone.
            tauri::RunEvent::Exit => {
                desktop::shutdown(app);
                // Dev servers and builds the agent left running go with the app.
                jobs::stop_all();
                terminal::close_all();
                // So does the Expo server Run on phone started.
                expo::stop();
                // And the device hub, after powering off the phones it started.
                device::stop_all();
                // And the connectors it started.
                mcp::stop_all();
            }
            _ => {}
        });
}

#[tauri::command]
fn create_project(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    parent: String,
    name: String,
    open_existing: Option<bool>,
) -> CmdResult<String> {
    create_project_inner(app, state, parent, name, open_existing.unwrap_or(false)).map_err(err)
}

/// The error a New project that already exists answers with. The frontend
/// reads the prefix and offers to open that folder instead.
const PROJECT_EXISTS: &str = "exists:";

fn create_project_inner(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    parent: String,
    name: String,
    open_existing: bool,
) -> anyhow::Result<String> {
    let name = name.trim();
    if let Some(reason) = folders::invalid_folder_name(name) {
        anyhow::bail!("{reason}");
    }
    let parent_path = std::path::PathBuf::from(parent.trim());
    // The default Projects folder is made on first use; any other parent must
    // already be there.
    let home = state.settings.lock().unwrap().projects_base();
    if !parent_path.exists() && parent_path == home {
        std::fs::create_dir_all(&parent_path)?;
    }
    if !parent_path.exists() {
        anyhow::bail!("parent folder does not exist");
    }
    let root = parent_path.join(name);
    if root.exists() {
        // Silently opening someone's existing folder as "new" hid the mix-up;
        // the user is asked first.
        if !open_existing {
            anyhow::bail!("{PROJECT_EXISTS}A folder named “{name}” is already there.");
        }
    } else {
        std::fs::create_dir_all(&root)?;
    }
    let root = normalize_root(&root)?;
    state.set_root(root.clone());
    add_recent_project(&app, &state, &root.to_string_lossy())?;
    Ok(root.to_string_lossy().into_owned())
}

/// The welcome's website templates: each one's label, a line about it and its
/// whole page, which its card shows live as the thumbnail.
#[tauri::command]
fn template_list() -> Vec<templates::Info> {
    templates::list()
}

/// A New project that begins as one of those templates: a fresh folder in
/// Projects (named for the template, numbered when that name is taken) holding
/// the page as its index.html, opened as the project. Returns its path.
#[tauri::command]
fn create_project_from_template(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    id: String,
) -> CmdResult<String> {
    let template = templates::get(&id).ok_or_else(|| format!("there is no template called \"{id}\""))?;
    let parent = state.settings.lock().unwrap().projects_base();
    std::fs::create_dir_all(&parent).map_err(err)?;
    let name = templates::free_name(&parent, template.folder);
    let root = create_project_inner(app, state, clean_path(&parent), name, false).map_err(err)?;
    std::fs::write(std::path::Path::new(&root).join("index.html"), template.page).map_err(err)?;
    Ok(root)
}

#[tauri::command]
fn open_project(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    path: String,
) -> CmdResult<String> {
    open_project_inner(app, state, path).map_err(err)
}

fn open_project_inner(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> anyhow::Result<String> {
    let root = std::path::PathBuf::from(path.trim());
    if !root.exists() {
        anyhow::bail!("folder does not exist");
    }
    let canonical = normalize_root(&root)?;
    state.set_root(canonical.clone());
    add_recent_project(&app, &state, &canonical.to_string_lossy())?;
    Ok(canonical.to_string_lossy().into_owned())
}

#[tauri::command]
fn current_project(state: tauri::State<Arc<AppState>>) -> Option<String> {
    state
        .root()
        .map(|root| root.to_string_lossy().into_owned())
}

/// How many recent projects are remembered. Pinned ones are kept on top of
/// this and never fall off.
const RECENT_PROJECTS_LIMIT: usize = 20;

fn add_recent_project(app: &AppHandle, state: &AppState, path: &str) -> anyhow::Result<()> {
    let mut settings = state.settings.lock().unwrap().clone();
    settings.recent_projects.retain(|p| p != path);
    settings.recent_projects.insert(0, path.to_string());
    trim_recents(&mut settings);
    settings.last_project = Some(path.to_string());
    config::save_settings(&app, &settings)?;
    *state.settings.lock().unwrap() = settings;
    Ok(())
}

/// Keep the list at its limit without ever dropping a pinned project.
fn trim_recents(settings: &mut config::Settings) {
    let pinned = settings.pinned_projects.clone();
    let mut unpinned = 0usize;
    settings.recent_projects.retain(|path| {
        if pinned.contains(path) {
            return true;
        }
        unpinned += 1;
        unpinned <= RECENT_PROJECTS_LIMIT
    });
}

/// Change the saved settings in one place and keep the running copy in step.
fn update_settings(
    app: &AppHandle,
    state: &AppState,
    change: impl FnOnce(&mut config::Settings),
) -> anyhow::Result<config::Settings> {
    let mut settings = state.settings.lock().unwrap().clone();
    change(&mut settings);
    let settings = config::normalize_settings(settings);
    config::save_settings(app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

/// One row of the projects list.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectInfo {
    path: String,
    /// What the app shows: the user's name for it, else the folder's.
    name: String,
    /// The folder's own name on disk.
    folder: String,
    /// False when the folder was moved or deleted since.
    exists: bool,
    pinned: bool,
    /// True when the user gave it a name of their own.
    renamed: bool,
    /// Verify before done, the test command and protected folders.
    prefs: project_prefs::ProjectPrefs,
}

/// The projects the app knows: pinned first, then the most recent.
#[tauri::command]
fn project_list(state: tauri::State<Arc<AppState>>) -> Vec<ProjectInfo> {
    let settings = state.settings.lock().unwrap().clone();
    let mut order: Vec<String> = settings.pinned_projects.clone();
    for path in &settings.recent_projects {
        if !order.contains(path) {
            order.push(path.clone());
        }
    }
    order
        .into_iter()
        .map(|path| {
            let folder = std::path::Path::new(&path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.clone());
            ProjectInfo {
                name: settings.project_label(&path),
                exists: std::path::Path::new(&path).is_dir(),
                pinned: settings.pinned_projects.contains(&path),
                renamed: settings.project_names.contains_key(&path),
                prefs: project_prefs::get(std::path::Path::new(&path)),
                folder,
                path,
            }
        })
        .collect()
}

/// Where New project creates folders (Documents\Hormachuelos by default).
/// The folder is made here so the browser can open straight into it.
#[tauri::command]
fn projects_home(state: tauri::State<Arc<AppState>>) -> CmdResult<String> {
    let home = state.settings.lock().unwrap().projects_base();
    std::fs::create_dir_all(&home).map_err(err)?;
    Ok(clean_path(&home))
}

/// Why a project name would be refused, for the New project field as the user
/// types: `None` means it is fine. `parent` also catches a name taken there.
#[tauri::command(async)]
fn check_project_name(parent: Option<String>, name: String) -> Option<String> {
    if let Some(reason) = folders::invalid_folder_name(&name) {
        return Some(reason);
    }
    let parent = parent.map(|value| value.trim().to_string()).filter(|value| !value.is_empty())?;
    if std::path::Path::new(&parent).join(name.trim()).exists() {
        return Some(format!("A folder named “{}” is already there.", name.trim()));
    }
    None
}

/// Close the open project: chats go back to plain chats with no folder.
#[tauri::command]
fn close_project(app: AppHandle, state: tauri::State<Arc<AppState>>) -> CmdResult<()> {
    state.clear_root();
    update_settings(&app, &state, |settings| settings.last_project = None).map_err(err)?;
    Ok(())
}

/// Take a project off the list. Its folder and chats stay where they are.
#[tauri::command]
fn remove_recent_project(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    path: String,
) -> CmdResult<Vec<ProjectInfo>> {
    let path = path.trim().to_string();
    update_settings(&app, &state, |settings| {
        settings.recent_projects.retain(|item| item != &path);
        settings.pinned_projects.retain(|item| item != &path);
        settings.project_names.remove(&path);
        if settings.last_project.as_deref() == Some(path.as_str()) {
            settings.last_project = None;
        }
    })
    .map_err(err)?;
    Ok(project_list(state))
}

/// Put a folder on the projects list without opening it (the phone's Add
/// folder): a bare name is a folder in Projects, made when missing; a full
/// path is a folder already on this PC. The open project and the one the app
/// reopens at launch stay as they are. Returns the folder's path.
#[tauri::command]
fn add_project_folder(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    folder: String,
) -> CmdResult<String> {
    add_project_folder_inner(&app, &state, folder.trim()).map_err(err)
}

fn add_project_folder_inner(app: &AppHandle, state: &AppState, folder: &str) -> anyhow::Result<String> {
    let looks_like_path = folder.contains(['/', '\\', ':']);
    let root = if looks_like_path {
        let path = std::path::PathBuf::from(folder.trim_matches('"'));
        // A full path on this PC only: no network share (touching one sends
        // the Windows sign-in to that server) and nothing relative to the app.
        let shown = path.to_string_lossy();
        if !path.is_absolute() || shown.starts_with("\\\\") || shown.starts_with("//") {
            anyhow::bail!("Type the full path of a folder on this computer, like C:\\Users\\you\\Projects\\site.");
        }
        if !path.is_dir() {
            anyhow::bail!("There is no folder at {folder} on this computer.");
        }
        path
    } else {
        if let Some(reason) = folders::invalid_folder_name(folder) {
            anyhow::bail!("{reason}");
        }
        let parent = state.settings.lock().unwrap().projects_base();
        std::fs::create_dir_all(&parent)?;
        let path = parent.join(folder);
        std::fs::create_dir_all(&path)?;
        path
    };
    let root = normalize_root(&root)?;
    // A whole drive is not a project: the agent would work across all of it.
    if root.parent().is_none() {
        anyhow::bail!("Pick a folder, not a whole drive.");
    }
    let path = root.to_string_lossy().into_owned();
    update_settings(app, state, |settings| {
        settings.recent_projects.retain(|item| item != &path);
        settings.recent_projects.insert(0, path.clone());
        trim_recents(settings);
    })?;
    Ok(path)
}

/// Pin a project to the top of the list, or unpin it.
#[tauri::command]
fn pin_project(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    path: String,
    pinned: bool,
) -> CmdResult<Vec<ProjectInfo>> {
    let path = path.trim().to_string();
    update_settings(&app, &state, |settings| {
        settings.pinned_projects.retain(|item| item != &path);
        if pinned {
            settings.pinned_projects.insert(0, path.clone());
            if !settings.recent_projects.contains(&path) {
                settings.recent_projects.push(path.clone());
            }
        }
        trim_recents(settings);
    })
    .map_err(err)?;
    Ok(project_list(state))
}

/// Save a project's Verify before done, test command and protected folders.
#[tauri::command]
fn set_project_prefs(
    state: tauri::State<Arc<AppState>>,
    path: String,
    prefs: project_prefs::ProjectPrefs,
) -> CmdResult<Vec<ProjectInfo>> {
    project_prefs::set(std::path::Path::new(path.trim()), prefs).map_err(err)?;
    Ok(project_list(state))
}

/// What the agent remembers, for the editor: the notes file for a scope
/// ("project" with its folder, or "personal"), and the project's instruction
/// file when it keeps one.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MemoryView {
    text: String,
    file: String,
    limit: usize,
    instructions_file: Option<String>,
}

#[tauri::command(async)]
fn get_memory(scope: String, path: Option<String>) -> CmdResult<MemoryView> {
    let project = path.as_deref().map(str::trim).filter(|p| !p.is_empty()).map(std::path::Path::new);
    let file = memory::file_for(&scope, project).map_err(err)?;
    Ok(MemoryView {
        text: memory::read(&file),
        file: file.display().to_string(),
        limit: memory::MEMORY_LIMIT,
        instructions_file: project
            .filter(|_| scope == "project")
            .and_then(memory::instructions)
            .map(|(name, _)| name.to_string()),
    })
}

/// Save the memory editor's text. `base` is what the editor opened with, so
/// notes the AI saved meanwhile are kept; returns how many were.
#[tauri::command(async)]
fn set_memory(scope: String, path: Option<String>, text: String, base: Option<String>) -> CmdResult<usize> {
    let project = path.as_deref().map(str::trim).filter(|p| !p.is_empty()).map(std::path::Path::new);
    let file = memory::file_for(&scope, project).map_err(err)?;
    memory::write_merged(&file, &text, base.as_deref()).map_err(err)
}

/// What the project menu offers: the test command the app would run, and
/// folders that look like live data to protect.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSafetyHints {
    test_command: Option<String>,
    suggested_protected: Vec<String>,
}

#[tauri::command(async)]
fn project_safety_hints(path: String) -> ProjectSafetyHints {
    let root = std::path::Path::new(path.trim());
    ProjectSafetyHints {
        test_command: project_prefs::detect_test_command(root),
        suggested_protected: project_prefs::suggest_protected(root),
    }
}

/// Give a project the name the app shows. The folder on disk keeps its own
/// name; an empty name goes back to the folder's.
#[tauri::command]
fn rename_project(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    path: String,
    name: String,
) -> CmdResult<Vec<ProjectInfo>> {
    let path = path.trim().to_string();
    let name: String = name.trim().chars().take(80).collect();
    update_settings(&app, &state, |settings| {
        let folder = std::path::Path::new(&path)
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.is_empty() || name == folder {
            settings.project_names.remove(&path);
        } else {
            settings.project_names.insert(path.clone(), name.clone());
        }
    })
    .map_err(err)?;
    Ok(project_list(state))
}

/// A project on the list whose folder moved: point the entry at the folder's
/// new place. Its saved chats, name and pin move with it, and if it was the
/// open project the app keeps working in the new place.
#[tauri::command]
fn relocate_project(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    from: String,
    to: String,
) -> CmdResult<String> {
    let from = from.trim().to_string();
    let target = PathBuf::from(to.trim());
    if !target.is_dir() {
        return Err("that folder does not exist".into());
    }
    let to = clean_path(&normalize_root(&target).map_err(err)?);
    if to == from {
        return Ok(to);
    }
    threads::move_project(&app, &from, &to).map_err(err)?;
    update_settings(&app, &state, |settings| {
        for list in [&mut settings.recent_projects, &mut settings.pinned_projects] {
            if list.contains(&to) {
                list.retain(|item| item != &from);
            } else {
                for item in list.iter_mut() {
                    if item == &from {
                        *item = to.clone();
                    }
                }
            }
        }
        if let Some(name) = settings.project_names.remove(&from) {
            settings.project_names.entry(to.clone()).or_insert(name);
        }
        if settings.last_project.as_deref() == Some(from.as_str()) {
            settings.last_project = Some(to.clone());
        }
    })
    .map_err(err)?;
    if state.root().map(|root| clean_path(&root)) == Some(from) {
        state.set_root(PathBuf::from(&to));
    }
    Ok(to)
}

/// Rename a project's folder on disk. The app refuses while one of that
/// project's chats is running (the frontend checks, since it knows which chat
/// belongs where); here the folder itself decides - Windows refuses while any
/// program is using it. Saved chats, pin and recents follow the new path.
#[tauri::command]
fn rename_project_folder(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    path: String,
    name: String,
) -> CmdResult<String> {
    let from = path.trim().to_string();
    let name = name.trim().to_string();
    if let Some(reason) = folders::invalid_folder_name(&name) {
        return Err(reason);
    }
    let source = PathBuf::from(&from);
    if !source.is_dir() {
        return Err("that folder is gone".into());
    }
    let parent = source
        .parent()
        .ok_or_else(|| "a drive cannot be renamed here".to_string())?;
    let target = parent.join(&name);
    // Windows names are not case-sensitive: "shop" -> "Shop" is a rename of
    // the same folder, not a clash with another one.
    let same_folder = target.to_string_lossy().to_lowercase() == source.to_string_lossy().to_lowercase();
    if target.exists() && !same_folder {
        return Err(format!("A folder named “{name}” is already there."));
    }
    if let Err(error) = std::fs::rename(&source, &target) {
        return Err(if error.kind() == std::io::ErrorKind::PermissionDenied || error.raw_os_error() == Some(32) || error.raw_os_error() == Some(5) {
            "Windows would not rename the folder because something is using it - a running command, an editor or a terminal open in it. Close that and try again.".into()
        } else {
            format!("Could not rename the folder: {error}")
        });
    }
    let to = clean_path(&target);
    if let Err(error) = threads::move_project(&app, &from, &to) {
        eprintln!("chats did not follow the renamed folder: {error}");
    }
    update_settings(&app, &state, |settings| {
        for list in [&mut settings.recent_projects, &mut settings.pinned_projects] {
            for item in list.iter_mut() {
                if item == &from {
                    *item = to.clone();
                }
            }
        }
        // A name the user gave stays; the folder's old name as a "name" does not.
        if let Some(label) = settings.project_names.remove(&from) {
            if label != name {
                settings.project_names.insert(to.clone(), label);
            }
        }
        if settings.last_project.as_deref() == Some(from.as_str()) {
            settings.last_project = Some(to.clone());
        }
    })
    .map_err(err)?;
    if state.root().map(|root| clean_path(&root)) == Some(from) {
        state.set_root(PathBuf::from(&to));
    }
    Ok(to)
}

/// Show a folder, or a file in its folder, in the system's file manager.
#[tauri::command(async)]
fn reveal_path(path: String) -> CmdResult<()> {
    let path = PathBuf::from(path.trim());
    if !path.exists() {
        return Err("that folder is gone".into());
    }
    path_links::reveal(&path)
}

/// The system folder picker, owned by the app window so it stays on top
/// (on Windows by its handle; on Linux the picker finds the window itself).
/// A web search result's site logo for the chat, as a data URL; null when the
/// site has none. Async, so a slow network never holds the window.
#[tauri::command]
async fn site_icon(host: String) -> Option<String> {
    websearch::site_icon(&host).await
}

/// The files and folders copied in Explorer, each marked file or folder; empty
/// when the clipboard holds none (and on systems that do not say).
/// Off the window's thread: reading the clipboard waits on the app that owns it,
/// which may be slow or hung.
#[tauri::command(async)]
fn clipboard_paths() -> Vec<drop_paths::DroppedItem> {
    drop_paths::describe(drop_paths::clipboard_paths())
}

/// The picture and title behind a link pasted into the /boost card; null when
/// it is not a platform's https page or could not be read.
#[tauri::command]
async fn link_preview(url: String) -> Option<link_preview::LinkPreview> {
    link_preview::link_preview(&url).await
}

/// The title bar in the look's colours (Windows 11; elsewhere nothing).
#[tauri::command]
fn paint_title_bar(app: AppHandle, background: String, text: String, dark: bool) {
    if let Some(window) = app.get_window("main") {
        title_bar::paint(&window, &background, &text, dark);
    }
}

#[tauri::command]
async fn pick_folder(
    app: AppHandle,
    title: Option<String>,
    start: Option<String>,
) -> CmdResult<Option<String>> {
    #[cfg(windows)]
    let owner = app
        .get_window("main")
        .and_then(|window| window.hwnd().ok())
        .map(|hwnd| hwnd.0 as isize);
    #[cfg(not(windows))]
    let owner: Option<isize> = {
        let _ = &app;
        None
    };
    let title = title.unwrap_or_else(|| "Choose a folder".into());
    tauri::async_runtime::spawn_blocking(move || {
        folders::pick_folder(owner, &title, start.as_deref())
    })
    .await
    .map_err(err)?
    .map(|picked| picked.map(|path| clean_path(std::path::Path::new(&path))))
    .map_err(err)
}

/// A busy diagram, redrawn simpler by the chat's own model. None when that
/// could not be done; the app then keeps the diagram as it was.
/// Up to three next messages the house model thinks the person may send (empty
/// when none fits). The app only shows them - nothing is sent by itself.
#[tauri::command]
async fn suggest_next_prompt(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    provider: Option<String>,
    model: Option<String>,
    asked: Vec<String>,
    reply_end: String,
) -> CmdResult<Vec<String>> {
    agent::suggest_next_prompt(&app, state.inner(), provider, model, &asked, &reply_end)
        .await
        .map_err(err)
}

/// Improve's rewrite of a draft (or, with `ask`, its questions), or null when
/// the house model could not give one; the app then adds only its details.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn improve_prompt(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    draft: String,
    kind: String,
    project: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    ask: bool,
) -> CmdResult<Option<agent::ImproveReply>> {
    agent::improve_prompt(&app, state.inner(), provider, model, &draft, &kind, project.as_deref(), ask)
        .await
        .map_err(err)
}

/// Turn the next-message suggestions on or off. On by default.
#[tauri::command]
fn set_prompt_suggestions(app: AppHandle, state: tauri::State<Arc<AppState>>, on: bool) -> CmdResult<()> {
    let mut settings = state.settings.lock().unwrap();
    settings.prompt_suggestions = on;
    config::save_settings(&app, &settings).map_err(err)
}

/// Settings > Computer use > Devices: let the AI (and Bridge agents) use the
/// Device tab's phones. The next tool list picks it up.
#[tauri::command]
fn set_device_ai(app: AppHandle, state: tauri::State<Arc<AppState>>, on: bool) -> CmdResult<()> {
    let mut settings = state.settings.lock().unwrap();
    settings.device_ai = on;
    config::save_settings(&app, &settings).map_err(err)
}

/// Turn Mermaid diagrams in replies on or off. On by default; the next run
/// picks it up.
#[tauri::command]
fn set_diagrams(app: AppHandle, state: tauri::State<Arc<AppState>>, on: bool) -> CmdResult<()> {
    let mut settings = state.settings.lock().unwrap();
    settings.diagrams = on;
    config::save_settings(&app, &settings).map_err(err)
}

/// Settings → General → Answer length: `short`, `medium` or `long`. The next
/// run picks it up.
#[tauri::command]
fn set_reply_length(app: AppHandle, state: tauri::State<Arc<AppState>>, length: String) -> CmdResult<()> {
    if !matches!(length.as_str(), "short" | "medium" | "long") {
        return Err(format!("{length} is not one of the answer lengths"));
    }
    let mut settings = state.settings.lock().unwrap();
    settings.reply_length = length;
    config::save_settings(&app, &settings).map_err(err)
}

#[tauri::command]
async fn simplify_diagram(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    code: String,
    provider: Option<String>,
    model: Option<String>,
) -> CmdResult<Option<String>> {
    agent::simplify_diagram(&app, state.inner(), provider, model, &code)
        .await
        .map_err(err)
}

/// The approval level, picked in the composer's mode menu. A run already
/// going picks the new level up at its next step.
#[tauri::command]
fn set_approval(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    level: String,
) -> CmdResult<config::Settings> {
    update_settings(&app, &state, |settings| {
        settings.approval = config::normalize_approval(&level).to_string();
    })
    .map_err(err)
}

#[tauri::command(async)]
fn get_settings(state: tauri::State<Arc<AppState>>) -> config::Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command(async)]
fn save_settings(
    app: AppHandle,
    state: tauri::State<Arc<AppState>>,
    provider: String,
    model: String,
    base_url: Option<String>,
    max_iterations: u32,
    theme: Option<String>,
    permission: Option<String>,
    workspace_dir: Option<String>,
    agent_mode: Option<String>,
    reasoning_effort: Option<String>,
    keep_running_in_tray: Option<bool>,
    fast_mode: Option<bool>,
    fusion: Option<bool>,
) -> CmdResult<config::Settings> {
    save_settings_inner(
        app,
        state,
        provider,
        model,
        base_url,
        max_iterations,
        theme,
        permission,
        workspace_dir,
        agent_mode,
        reasoning_effort,
        keep_running_in_tray,
        fast_mode,
        fusion,
    )
    .map_err(err)
}

#[allow(clippy::too_many_arguments)]
fn save_settings_inner(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    provider: String,
    model: String,
    base_url: Option<String>,
    max_iterations: u32,
    theme: Option<String>,
    permission: Option<String>,
    workspace_dir: Option<String>,
    agent_mode: Option<String>,
    reasoning_effort: Option<String>,
    keep_running_in_tray: Option<bool>,
    fast_mode: Option<bool>,
    fusion: Option<bool>,
) -> anyhow::Result<config::Settings> {
    let mut settings = state.settings.lock().unwrap().clone();
    settings.provider = provider.trim().to_string();
    settings.model = model.trim().to_string();
    settings.base_url = base_url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());
    settings.max_iterations = config::clamp_iterations(max_iterations);
    if let Some(theme) = theme {
        settings.theme = theme;
    }
    if let Some(permission) = permission {
        settings.permission = permission;
    }
    if let Some(workspace_dir) = workspace_dir {
        settings.workspace_dir = Some(workspace_dir);
    }
    if let Some(agent_mode) = agent_mode {
        settings.agent_mode = agent_mode;
    }
    if let Some(reasoning_effort) = reasoning_effort {
        settings.reasoning_effort = reasoning_effort;
    }
    if let Some(keep_running_in_tray) = keep_running_in_tray {
        settings.keep_running_in_tray = keep_running_in_tray;
    }
    if let Some(fast_mode) = fast_mode {
        settings.fast_mode = fast_mode;
    }
    if let Some(fusion) = fusion {
        settings.fusion = fusion;
    }
    let settings = config::normalize_settings(settings);
    config::save_settings(&app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

#[tauri::command]
fn save_api_key(provider: String, key: String) -> CmdResult<()> {
    let provider = provider.trim();
    // Connect screen: only an id the app's own registry offers can be stored,
    // so a mistyped call never leaves a secret under a name nothing reads.
    if !connect_provider_known(provider) {
        return Err(format!("{provider} is not a provider this app can connect."));
    }
    let key = key.trim();
    if key.is_empty() {
        return Err("Paste a key first.".into());
    }
    config::save_api_key(provider, key).map_err(err)
}

/// The provider ids the connect screen offers, as the Rust side believes them.
/// Keeping the list here as well as in `connect-registry.ts` is what makes a
/// wrong call fail loudly instead of storing a key nobody would read; the two
/// lists are one edit apart by design (see `config::env_var_for`).
fn connect_provider_known(provider: &str) -> bool {
    matches!(
        provider,
        "hormachuelos"
            | "anthropic"
            | "openai"
            | "gemini"
            | "openrouter"
            | "deepseek"
            | "ollama"
            | "opencode"
            | "commandcode"
    ) || llm::own_only_provider(provider)
        || config::custom_provider(provider).is_some()
}

/// The models a connected provider offers on the user's own key. It doubles as
/// the key's check: a refused key answers with the provider's refusal, in words.
#[tauri::command]
async fn provider_models(provider: String, key: Option<String>) -> CmdResult<Vec<llm::listing::ListedModel>> {
    let provider = provider.trim().to_string();
    if !connect_provider_known(&provider) || provider == config::ONLY_PROVIDER {
        return Err(format!("{provider} has no model list of its own."));
    }
    // A key not saved yet is checked as typed, so a refused one never
    // replaces a key that works.
    let candidate = key.map(|key| key.trim().to_string()).filter(|key| !key.is_empty());
    let key = match candidate {
        Some(key) => key,
        None => config::own_api_key(&provider)
            .ok_or_else(|| format!("No {} key is connected.", llm::provider_label(&provider)))?,
    };
    let Some(custom) = config::custom_provider(&provider) else {
        return llm::listing::list_models(&provider, &key, None).await.map_err(err);
    };
    // A custom provider lists what its endpoint offers, plus any model typed in
    // by hand; an endpoint with no list of its own still gets the typed ones.
    let listed = llm::listing::list_models(&provider, &key, Some(&custom.base_url)).await;
    let mut models = match listed {
        Ok(models) => models,
        Err(error) if custom.models.is_empty() => return Err(err(error)),
        Err(_) => Vec::new(),
    };
    for id in &custom.models {
        if !models.iter().any(|model| &model.id == id) {
            models.push(llm::listing::ListedModel { id: id.clone(), label: id.clone(), context: None });
        }
    }
    Ok(models)
}

/// The providers the user added by hand.
#[tauri::command]
fn custom_providers() -> Vec<config::CustomProvider> {
    config::custom_providers()
}

/// Adds or updates a custom provider. A key, when given, is saved with it; a
/// blank key leaves any saved one alone (a server on this PC often needs none).
#[tauri::command]
fn save_custom_provider(provider: config::CustomProvider, key: Option<String>) -> CmdResult<config::CustomProvider> {
    let saved = config::save_custom_provider(provider).map_err(err)?;
    if let Some(key) = key.as_deref().map(str::trim).filter(|key| !key.is_empty()) {
        config::save_api_key(&saved.id, key).map_err(err)?;
    }
    Ok(saved)
}

/// Forgets a custom provider and its key.
#[tauri::command]
fn remove_custom_provider(id: String) -> CmdResult<()> {
    config::remove_custom_provider(&id).map_err(err)
}

#[tauri::command(async)]
fn get_api_key_status(
    state: tauri::State<'_, Arc<AppState>>,
    provider: String,
) -> CmdResult<bool> {
    if state.runtime_key_for(provider.trim()).is_some() {
        return Ok(true);
    }
    config::api_key_status(provider.trim()).map_err(err)
}

/// Where one provider's credential comes from, for a connect row: a stored key,
/// a variable in the environment, or the session key the account handed out.
/// Never returns the secret itself - only whether an answer exists.
#[tauri::command(async)]
fn api_key_state(
    state: tauri::State<'_, Arc<AppState>>,
    provider: String,
) -> CmdResult<config::ApiKeyState> {
    let provider = provider.trim().to_string();
    let stored = config::api_key_status(&provider).unwrap_or(false);
    let environment = config::env_api_key(&provider).is_some();
    let runtime = state.runtime_key_for(&provider).is_some();
    Ok(config::ApiKeyState {
        env_var: config::env_var_for(&provider).map(str::to_string),
        provider,
        stored,
        environment,
        runtime,
        ready: stored || environment || runtime,
    })
}

#[tauri::command]
fn clear_api_key(provider: String) -> CmdResult<()> {
    config::clear_api_key(provider.trim()).map_err(err)
}

/// Adopt the API key the account hands out for a provider; `null` clears it.
/// The key lives in memory only and runs use it before the OS keyring.
#[tauri::command]
fn set_runtime_key(
    state: tauri::State<'_, Arc<AppState>>,
    provider: String,
    key: Option<String>,
) -> CmdResult<()> {
    state.set_runtime_key(&provider, key.as_deref());
    llm::set_chain_key(&provider, key.as_deref());
    if provider.trim() == "hormachuelos" {
        websearch::set_session(key.as_deref());
    }
    Ok(())
}

#[tauri::command]
fn set_alias_labels(entries: Vec<AliasLabelInput>) -> CmdResult<()> {
    config::set_alias_labels(
        entries
            .into_iter()
            .map(|entry| (entry.alias_id, entry.label, entry.company))
            .collect(),
    );
    Ok(())
}

/// The run's colours for the computer-use edge drawn into the preview page:
/// "fable" (orange), "astra" (green) or "" (the plain dark edge).
#[tauri::command]
fn set_cu_look(look: String) {
    pane::set_cu_look(&look);
}

#[tauri::command]
fn set_alias_multiples(entries: Vec<AliasMultipleInput>) -> CmdResult<()> {
    config::set_alias_multiples(
        entries
            .into_iter()
            .map(|entry| (entry.alias_id, entry.multiple))
            .collect(),
    );
    Ok(())
}

#[tauri::command]
fn set_alias_paces(entries: Vec<AliasPaceInput>) -> CmdResult<()> {
    llm::set_alias_paces(
        entries
            .into_iter()
            .map(|entry| (entry.alias_id, entry.tps))
            .collect(),
    );
    Ok(())
}

/// Whether the pill shows this model's speed as each call measured it instead
/// of guessing from the text on screen (`llm::measures_speed`).
#[tauri::command]
fn measures_speed(model: String) -> bool {
    llm::measures_speed(&model)
}

/// One pace as the frontend hands it over.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AliasPaceInput {
    alias_id: String,
    tps: f64,
}

/// Adopt the dashboard's per-name settings (the Models tab): effort ladders,
/// tok/s bands, the fast switch and the price card. The list replaces the
/// last one whole; a name or field left out keeps what this build compiled.
#[tauri::command]
fn set_house_settings(entries: Vec<HouseSettingsInput>) -> CmdResult<()> {
    let band = |low: Option<f64>, high: Option<f64>| low.zip(high);
    config::set_house_settings(
        entries
            .into_iter()
            .map(|entry| {
                let settings = config::HouseSettings {
                    efforts: entry.efforts.unwrap_or_default(),
                    pace: band(entry.pace_min, entry.pace_max),
                    fast: band(entry.fast_min, entry.fast_max),
                    price: match (entry.price_input, entry.price_output, entry.price_cache) {
                        (Some(input), Some(output), Some(cache)) => Some(config::AliasPrice { input, output, cache }),
                        _ => None,
                    },
                    levels_as_listed: entry.levels_as_listed.unwrap_or(false),
                };
                (entry.alias_id, settings)
            })
            .collect(),
    );
    Ok(())
}

/// One name's settings as the frontend hands them over.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HouseSettingsInput {
    alias_id: String,
    efforts: Option<Vec<String>>,
    pace_min: Option<f64>,
    pace_max: Option<f64>,
    fast_min: Option<f64>,
    fast_max: Option<f64>,
    price_input: Option<f64>,
    price_output: Option<f64>,
    price_cache: Option<f64>,
    levels_as_listed: Option<bool>,
}

/// One usage multiple as the frontend hands it over.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AliasMultipleInput {
    alias_id: String,
    multiple: f64,
}

/// One rename as the frontend hands it over.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AliasLabelInput {
    alias_id: String,
    label: String,
    company: Option<String>,
}

/// Every skill in reach of `project` (none for a projectless chat).
#[tauri::command(async)]
fn skills_list(project: Option<String>) -> Vec<skills::SkillInfo> {
    skills::list(project.as_deref().map(std::path::Path::new))
}

#[tauri::command(async)]
fn skills_get(project: Option<String>, name: String) -> CmdResult<skills::Skill> {
    let skill = skills::get(project.as_deref().map(std::path::Path::new), &name)
        .ok_or_else(|| format!("no skill named {name}"))?;
    // A locked skill's text stays closed: "Copy & edit" would hand it over.
    if skill.info.locked {
        return Err(format!("{name} is part of the Roblox plan"));
    }
    Ok(skill)
}

#[tauri::command(async)]
fn skills_save(
    project: Option<String>,
    scope: String,
    name: String,
    description: String,
    instructions: String,
) -> CmdResult<skills::SkillInfo> {
    skills::save(
        project.as_deref().map(std::path::Path::new),
        &scope,
        &name,
        &description,
        &instructions,
    )
    .map_err(err)
}

#[tauri::command(async)]
fn skills_delete(project: Option<String>, scope: String, name: String) -> CmdResult<()> {
    skills::delete(project.as_deref().map(std::path::Path::new), &scope, &name).map_err(err)
}

#[tauri::command(async)]
fn skills_set_enabled(project: Option<String>, scope: String, name: String, on: bool) -> CmdResult<()> {
    skills::set_enabled(project.as_deref().map(std::path::Path::new), &scope, &name, on).map_err(err)
}

/// Import a skill from a file or folder on this PC, or a link to a SKILL.md.
#[tauri::command]
async fn skills_import(project: Option<String>, scope: String, source: String) -> CmdResult<skills::SkillInfo> {
    let project_path = project.as_deref().map(std::path::Path::new);
    if let Some(url) = skills::download_url(&source) {
        let response = reqwest::Client::new()
            .get(&url)
            .timeout(std::time::Duration::from_secs(20))
            .send()
            .await
            .and_then(|response| response.error_for_status())
            .map_err(|error| format!("could not download {url}: {error}"))?;
        let text = response.text().await.map_err(|error| error.to_string())?;
        return skills::import_text(project_path, &scope, &url, &text).map_err(err);
    }
    skills::import(project_path, &scope, &source).map_err(err)
}

/// The user's custom commands and modes.
#[tauri::command(async)]
fn mods_get() -> mods::Mods {
    mods::load()
}

#[tauri::command(async)]
fn mods_save_command(previous: Option<String>, command: mods::CustomCommand) -> CmdResult<mods::CustomCommand> {
    mods::save_command(previous.as_deref(), command).map_err(err)
}

#[tauri::command(async)]
fn mods_delete_command(name: String) -> CmdResult<()> {
    mods::delete_command(&name).map_err(err)
}

#[tauri::command(async)]
fn mods_save_mode(mode: mods::CustomMode) -> CmdResult<mods::CustomMode> {
    mods::save_mode(mode).map_err(err)
}

#[tauri::command(async)]
fn mods_delete_mode(id: String) -> CmdResult<()> {
    mods::delete_mode(&id).map_err(err)
}

/// The connector gallery: what can be added, and what each one asks for.
#[tauri::command]
fn connectors_catalog() -> Vec<mcp::CatalogEntry> {
    mcp::catalog()
}

/// The gallery connectors the Chat side's Connectors menu lists (hand-added ones are listed too).
#[tauri::command]
fn connectors_for_chat() -> Vec<&'static str> {
    mcp::CHAT_CONNECTORS.to_vec()
}

/// Every connector the user added, with its live state.
#[tauri::command]
fn connectors_list() -> Vec<mcp::ConnectorStatus> {
    mcp::statuses()
}

#[tauri::command]
async fn connectors_add(
    catalog: String,
    values: std::collections::HashMap<String, String>,
) -> CmdResult<mcp::Connector> {
    tauri::async_runtime::spawn_blocking(move || mcp::add(&catalog, &values))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
async fn connectors_remove(id: String) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || mcp::remove(&id))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
async fn connectors_set_enabled(id: String, on: bool) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || mcp::set_enabled(&id, on))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
async fn connectors_restart(id: String) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || mcp::restart(&id))
        .await
        .map_err(err)?
        .map_err(err)
}

/// Sign a hosted connector in through the browser; answers once the user has
/// finished there (or gave up, or five minutes passed).
#[tauri::command]
async fn connectors_sign_in(id: String) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || mcp::sign_in(&id))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
async fn connectors_sign_out(id: String) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || mcp::sign_out(&id))
        .await
        .map_err(err)?
        .map_err(err)
}

/// Whether the brain's tools (Python and graphify) are on this PC yet.
#[tauri::command]
fn brain_status() -> brain::Status {
    brain::status()
}

/// Get the brain's tools now: a click on the brain after a failed setup.
#[tauri::command]
fn brain_prepare(app: AppHandle) {
    brain::prepare_in_background(app);
}

#[tauri::command(async)]
fn brain_graph_status(project: String) -> brain::Build {
    brain::graph_status(std::path::Path::new(&project))
}

/// Map the project (or refresh its map) in the background; "brain-graph"
/// events report how it went.
#[tauri::command(async)]
fn brain_build(app: AppHandle, project: String) -> CmdResult<()> {
    brain::build_in_background(app, std::path::PathBuf::from(project)).map_err(err)
}

#[tauri::command(async)]
fn brain_view(project: String) -> CmdResult<serde_json::Value> {
    brain::view(std::path::Path::new(&project)).map_err(err)
}

#[tauri::command(async)]
fn brain_file(project: String, path: String) -> CmdResult<serde_json::Value> {
    brain::file_detail(std::path::Path::new(&project), &path).map_err(err)
}

/// Stop waiting on a browser sign-in the user abandoned.
#[tauri::command]
fn connectors_cancel_sign_in() {
    mcp_oauth::cancel_sign_in();
}

/// Is the project at `path` an Expo app? Decides whether the header offers
/// Run on phone.
#[tauri::command(async)]
fn expo_detect(path: String) -> bool {
    expo::is_expo_project(std::path::Path::new(&path))
}

/// Start Expo in the project, for Expo Go on the client's phone.
#[tauri::command(async)]
fn expo_start(app: AppHandle, path: String, tunnel: bool) -> CmdResult<()> {
    expo::start(&app, std::path::Path::new(&path), tunnel)
}

#[tauri::command(async)]
fn expo_stop() {
    expo::stop();
}

#[tauri::command(async)]
fn expo_status() -> expo::ExpoStatus {
    expo::status()
}

#[tauri::command]
fn set_backup_route(
    state: tauri::State<'_, Arc<AppState>>,
    provider: Option<String>,
    model: Option<String>,
    key: Option<String>,
    primary_full: bool,
) -> CmdResult<()> {
    let clean = |value: Option<String>| value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let route = match (clean(provider), clean(model), clean(key)) {
        (Some(provider), Some(model), Some(key)) => Some(state::BackupRoute {
            provider,
            model,
            key,
            primary_full,
        }),
        _ => None,
    };
    *state.backup_route.lock().unwrap() = route;
    Ok(())
}

#[tauri::command]
fn set_alias_routes(
    state: tauri::State<'_, Arc<AppState>>,
    routes: Vec<state::AliasRoute>,
) -> CmdResult<()> {
    let adopted = routes
        .into_iter()
        .filter(|route| {
            !route.alias_id.trim().is_empty()
                && !route.provider.trim().is_empty()
                && !route.model.trim().is_empty()
                && !route.key.trim().is_empty()
        })
        .map(|route| (route.alias_id.trim().to_string(), route))
        .collect();
    *state.alias_routes.lock().unwrap() = adopted;
    Ok(())
}

#[tauri::command]
async fn test_connection(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    model: Option<String>,
) -> CmdResult<String> {
    test_connection_inner(&app, state, model).await.map_err(err)
}

async fn test_connection_inner(
    app: &AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    model: Option<String>,
) -> anyhow::Result<String> {
    let settings = state.settings.lock().unwrap().clone();
    let api_key = match state.runtime_key_for(&settings.provider) {
        Some(key) => Some(key),
        None => config::get_api_key(&settings.provider)?,
    };
    let model = model
        .or_else(|| Some(settings.model.clone()))
        .unwrap_or_else(|| llm::provider_default_model(&settings.provider).to_string());
    let provider_config = llm::ProviderConfig {
        provider: settings.provider.clone(),
        model: config::gateway_request_model(&settings.provider, &model),
        base_url: if settings.provider == config::ONLY_PROVIDER {
            None
        } else {
            settings.base_url.clone()
        },
        api_key,
        max_iterations: settings.max_iterations,
        reasoning_effort: "low".into(),
        // A one-off probe, not a chat: the client mints its own session id.
        session_id: None,
        // A connection test, not a house run: nothing to pace by name.
        alias_id: None,
        fast: false,
        // A probe is never billed as a fused run.
        fusion: false,
    };
    let provider = llm::build_provider(&provider_config)?;
    let tools = serde_json::Value::Null;
    let messages = vec![llm::ChatMessage {
        role: "user".into(),
        content: "Reply with the single word: ready".into(),
        images: None,
        tool_call_id: None,
        tool_name: None,
        tool_calls: None,
        provider_state: None,
    }];
    // A live run's reconnect loop belongs to the agent; a connection test
    // should answer promptly, so it waits out only a couple of transient
    // blips before reporting what the provider said.
    let mut attempt: u32 = 0;
    let response = loop {
        attempt += 1;
        let sinks = llm::StreamSinks {
            on_text: None,
            on_reasoning: None,
            on_tool_call: None,
        };
        match provider.chat(&messages, &tools, sinks).await {
            Ok(response) => break response,
            Err(error) => {
                if attempt < 3 {
                    if let Some(transient) = error.downcast_ref::<llm::Transient>() {
                        let wait = llm::backoff(attempt, transient.retry_after);
                        tokio::time::sleep(wait).await;
                        continue;
                    }
                }
                return Err(error);
            }
        }
    };
    // Book the probe's tokens too: it spends from the same key a run would. A
    // probe on the user's own key (no account key for that provider) is theirs.
    let on_own_key = settings.provider != config::ONLY_PROVIDER
        && state.runtime_key_for(&settings.provider).is_none();
    if !on_own_key {
        if let Err(error) = usage::record(app, &**state, &model, &response.usage, false, false) {
            eprintln!("usage accounting skipped: {error}");
        }
    }
    Ok(response.content.trim().chars().take(200).collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunAgentArgs {
    session_id: String,
    prompt: String,
    #[serde(default)]
    history: Vec<llm::ChatMessage>,
    #[serde(default)]
    profile: Option<String>,
    /// Files attached to this message: pasted, picked, or dropped.
    #[serde(default)]
    attachments: Vec<attachments::Attachment>,
    /// Model this chat was on when the message was sent, captured per run so
    /// changing another chat's model cannot alter a run already in flight.
    #[serde(default)]
    provider: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    compact: bool,
    /// A /swarm message: split this job across helpers for this one run.
    #[serde(default)]
    swarm: bool,
    /// Set when a paired phone sent the prompt: steps that change this PC
    /// wait for a click at the desk.
    #[serde(default)]
    remote: bool,
    /// The chat's own project (see `agent::RunRequest::scoped`).
    #[serde(default)]
    scoped: bool,
    #[serde(default)]
    project: Option<String>,
    /// The user's own mode, when one is picked: its name and instructions.
    #[serde(default)]
    custom_mode_name: Option<String>,
    #[serde(default)]
    custom_mode_instructions: Option<String>,
    /// The fast switch, when the run is on the one name sold with it.
    #[serde(default)]
    fast: bool,
    /// The Fusion switch, when the run is on Claude Opus 5.5 or Sonnet 5.5.
    #[serde(default)]
    fusion: bool,
    /// The free names' free time as the app last read it; None when unread.
    #[serde(default)]
    free_time: Option<bool>,
    /// A Chat-side chat that read something on this PC in an earlier reply.
    #[serde(default)]
    chat_read_local: bool,
    /// The effort picked in the Chat side's model menu.
    #[serde(default)]
    chat_effort: Option<String>,
    /// The Chat-side group the chat sits in.
    #[serde(default)]
    chat_group: Option<String>,
    /// A Chat-side Research report: "short", "standard" or "long".
    #[serde(default)]
    research: Option<String>,
    /// Citation style for a Chat-side Research report: "apa", "mla", "chicago" or "ieee".
    #[serde(default)]
    citation_style: Option<String>,
    /// Temporary private chat: never reads or writes memory notes.
    #[serde(default)]
    ephemeral: bool,
}

#[tauri::command]
async fn run_agent_cmd(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    args: RunAgentArgs,
) -> CmdResult<()> {
    let profile = TaskProfile::from_wire(args.profile.as_deref());
    let request = agent::RunRequest {
        session_id: args.session_id,
        prompt: args.prompt,
        history: args.history,
        profile,
        research: agent::research_for(profile, args.research.as_deref()),
        citation_style: crate::research::CitationStyle::from_wire(args.citation_style.as_deref()),
        ephemeral: args.ephemeral,
        attachments: args.attachments,
        provider: args.provider,
        model: args.model,
        compact: args.compact,
        swarm: args.swarm,
        remote: args.remote,
        scoped: args.scoped,
        project: args.project,
        custom_mode: match (args.custom_mode_name, args.custom_mode_instructions) {
            (Some(name), Some(instructions)) if !instructions.trim().is_empty() => Some((name, instructions)),
            _ => None,
        },
        fast: args.fast,
        fusion: args.fusion,
        free_time: args.free_time,
        chat_read_local: args.chat_read_local,
        chat_effort: args.chat_effort,
        chat_group: args.chat_group,
    };
    {
        let mut active = state.active_run.lock().unwrap();
        *active = Some(request.session_id.clone());
    }
    // Register the run's cancel flag before it is spawned: a Stop that lands
    // between the spawn and the task's first line would otherwise find an
    // empty map and be dropped, and the run would carry on as if the user had
    // never pressed the button.
    state
        .cancel_for(&request.session_id)
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let app_handle = app.clone();
    let state_arc: Arc<AppState> = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        agent::run_agent(app_handle, &state_arc, request).await;
    });
    Ok(())
}


/// The page is alive: it beats every two seconds, naming the chat on screen
/// and a few numbers about itself, so the watchdog can tell a stuck window
/// from a working one. Async, so a busy main thread cannot hold a beat back
/// and make a working page look stuck.
#[tauri::command(async)]
fn ui_beat(chat: Option<String>, project: Option<String>, stats: Option<watchdog::PageStats>) {
    watchdog::beat(chat, project, stats);
}

#[tauri::command(async)]
fn host_stalls() -> serde_json::Value {
    let (count, worst_ms) = watchdog::take_host_stalls();
    serde_json::json!({ "count": count, "worstMs": worst_ms })
}

#[tauri::command(async)]
fn run_active(state: tauri::State<'_, Arc<AppState>>, session_id: String) -> bool {
    state.is_running(&session_id)
}

/// The newest recovery records, for Send feedback to attach.
#[tauri::command(async)]
fn ui_recovery_log(count: Option<usize>) -> Vec<serde_json::Value> {
    watchdog::recent_recoveries(count.unwrap_or(3).min(10))
}

/// After the watchdog reloaded a stuck window: the chat that was on screen, for
/// the fresh page to reopen. Null on an ordinary start.
#[tauri::command]
fn ui_recovered() -> Option<watchdog::OnScreen> {
    watchdog::take_recovered()
}

#[tauri::command(async)]
fn stop_agent(app: AppHandle, state: tauri::State<Arc<AppState>>, session_id: Option<String>) {
    // Stop acts now, not at the end of the next tool call: the hands come off
    // the machine and the frame goes with them - unless another chat is the one
    // driving it, which a Stop pressed in this chat must leave alone.
    let driving_elsewhere = session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .is_some_and(|id| crate::lease::held_by_other(crate::lease::Kind::Desktop, id));
    if !driving_elsewhere {
        crate::desktop::disengage(&app);
    }
    match session_id
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
    {
        Some(session_id) => {
            state.stop_session(&session_id);
        }
        None => state.stop_all(),
    }
}

/// Hand a message to a chat's running task, so it joins the work in progress
/// instead of waiting for the run to end. False means nothing was running (or
/// the run already holds its fill): the chat sends it the ordinary way, as if
/// it had never been handed over.
#[tauri::command(async)]
fn steer_agent(
    state: tauri::State<Arc<AppState>>,
    session_id: String,
    id: String,
    prompt: String,
    attachments: Option<Vec<attachments::Attachment>>,
) -> bool {
    state.push_steer(
        &session_id,
        state::SteerMessage {
            id,
            text: prompt,
            attachments: attachments.unwrap_or_default(),
        },
    )
}

#[tauri::command(async)]
fn workspace_tree(state: tauri::State<Arc<AppState>>, folder: Option<String>) -> CmdResult<workspace::WorkspaceNode> {
    let root = match folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(dir) => {
            let path = PathBuf::from(dir);
            if !path.is_dir() {
                return Err("folder does not exist".to_string());
            }
            path
        }
        None => state.root().ok_or("no project open".to_string())?,
    };
    workspace::build_tree(&root).map_err(err)
}

#[tauri::command(async)]
fn read_file_preview(state: tauri::State<Arc<AppState>>, path: String, folder: Option<String>) -> CmdResult<String> {
    // Preview with the same resolution the file tools use: the open project,
    // or the fallback folder when no project is open (and anywhere in Full PC
    // mode), so the pane can show a page before any project is.
    let resolved = match folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(dir) => {
            let base = PathBuf::from(dir);
            if !base.is_dir() {
                return Err("folder does not exist".to_string());
            }
            tools::resolve_path(&base, &path, false).map_err(err)?
        }
        None => user_path(state.inner(), &path)?,
    };
    workspace::read_document(&resolved).map_err(err)
}

#[tauri::command]
fn preview_server_url() -> CmdResult<Option<String>> {
    Ok(fileserver::base_url())
}

#[tauri::command(async)]
fn preview_route(state: tauri::State<Arc<AppState>>, path: String) -> CmdResult<Option<String>> {
    let settings = state.settings.lock().unwrap().clone();
    let served = state.root().unwrap_or_else(|| settings.base_dir());
    let Ok(served_root) = std::fs::canonicalize(&served) else {
        return Ok(None);
    };
    let resolved = user_path(state.inner(), &path)?;
    let Ok(file) = std::fs::canonicalize(&resolved) else {
        return Ok(None);
    };
    let Ok(relative) = file.strip_prefix(&served_root) else {
        return Ok(None);
    };
    let route = relative.to_string_lossy().replace('\\', "/");
    Ok((!route.is_empty()).then_some(route))
}

/// The image and video models the shared accounts offer, for the model picker.
#[tauri::command]
fn studio_models() -> Vec<serde_json::Value> {
    media::studio_models()
}

/// The generation model the user picked in the model picker (None: the default).
#[tauri::command]
fn pick_studio_model(id: Option<String>) {
    media::pick_studio_model(id)
}

/// Words from a short microphone recording, for the composer's dictation
/// button. The speech model and the key stay on the server. The request
/// blocks on its own runtime, which panics on an async worker and leaves the
/// button waiting forever - so it runs on a blocking thread.
#[tauri::command]
async fn transcribe_audio(base64: String, mime: String, language: Option<String>) -> CmdResult<String> {
    tokio::task::spawn_blocking(move || media::transcribe(&base64, &mime, language.as_deref()).map_err(err))
        .await
        .map_err(|error| error.to_string())?
}

/// Update the system-wide hold-to-talk shortcut mode (`0=off`, `1=RCtrl`, `2=RAlt`, `3=Ctrl+Shift+Space`).
/// The key watcher only starts once a shortcut is turned on: until then no
/// keystroke on the PC passes through the app for it.
#[tauri::command]
fn dictation_set_hotkey(app: tauri::AppHandle, mode: u8) {
    inputwatch::set_dictation_hotkey(mode);
    #[cfg(windows)]
    if mode != 0 {
        inputwatch::ensure_started(&app);
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// Type dictated words directly into whichever window currently holds focus.
#[tauri::command]
async fn dictation_type_text(text: String) -> CmdResult<()> {
    if text.is_empty() {
        return Ok(());
    }
    tokio::task::spawn_blocking(move || {
        let cancel = std::sync::atomic::AtomicBool::new(false);
        desktop::type_text(&text, &cancel).map_err(err)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The image editor's click-to-select: the object under the clicked points of
/// a picture in the chat, as a PNG mask (white = selected).
#[tauri::command(async)]
async fn image_select(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    points: Vec<media::Point>,
    tool: Option<String>,
    text: Option<String>,
) -> CmdResult<String> {
    let resolved = resolve_image_path(&app, state.inner(), &path)?;
    let tool = tool.unwrap_or_else(|| "sam2".to_string());
    let text = text.unwrap_or_default();
    tokio::task::spawn_blocking(move || media::select(&resolved, &points, &tool, &text).map_err(err))
        .await
        .map_err(|error| error.to_string())?
}

/// Change the selected object as `prompt` says; returns the new picture's
/// path, and whether the whole picture changed (a move or a swap).
#[tauri::command(async)]
async fn image_edit(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    mask: String,
    prompt: String,
) -> CmdResult<media::Edited> {
    let resolved = resolve_image_path(&app, state.inner(), &path)?;
    tokio::task::spawn_blocking(move || media::edit(&resolved, &mask, &prompt).map_err(err))
        .await
        .map_err(|error| error.to_string())?
}

/// Take the selected object out of the picture; returns the new picture's path.
#[tauri::command(async)]
async fn image_erase(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
    mask: String,
) -> CmdResult<String> {
    let resolved = resolve_image_path(&app, state.inner(), &path)?;
    tokio::task::spawn_blocking(move || {
        media::erase(&resolved, &mask).map(|out| out.to_string_lossy().into_owned()).map_err(err)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command(async)]
fn restore_checkpoint(app: AppHandle, session_id: String) -> CmdResult<usize> {
    let dir = Manager::path(&app)
        .app_data_dir()
        .map_err(err)?
        .join("checkpoints");
    let restored = checkpoint::restore(&dir, &session_id).map_err(err)?;
    // Applied once: a second /rewind must never replay it over newer work.
    checkpoint::clear(&dir, &session_id).map_err(err)?;
    Ok(restored)
}

/// Working directory for Pi: the open project, else the configured workspace.
fn pi_workspace(state: &Arc<AppState>) -> std::path::PathBuf {
    let dir = state
        .root()
        .unwrap_or_else(|| state.settings.lock().unwrap().base_dir());
    // A missing directory would make every Pi child spawn fail.
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    pi::usable_cwd(&dir)
}

#[tauri::command]
async fn pi_status(state: tauri::State<'_, Arc<AppState>>) -> CmdResult<pi::PiStatus> {
    let cwd = pi_workspace(&state);
    tauri::async_runtime::spawn_blocking(move || pi::status(&cwd))
        .await
        .map_err(err)
}

#[tauri::command]
async fn pi_install_package(
    state: tauri::State<'_, Arc<AppState>>,
    source: String,
) -> CmdResult<String> {
    let cwd = pi_workspace(&state);
    tauri::async_runtime::spawn_blocking(move || pi::install(&source, &cwd))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
async fn pi_remove_package(
    state: tauri::State<'_, Arc<AppState>>,
    source: String,
) -> CmdResult<String> {
    let cwd = pi_workspace(&state);
    tauri::async_runtime::spawn_blocking(move || pi::remove(&source, &cwd))
        .await
        .map_err(err)?
        .map_err(err)
}

/// The most downloaded packages in the pi.dev catalog, bundled with the app.
#[tauri::command(async)]
fn pi_catalog() -> CmdResult<Value> {
    Ok(serde_json::json!({
        "snapshot": pi::CATALOG_SNAPSHOT,
        "packages": pi::catalog(),
    }))
}

/// Install several packages in one go, reporting each outcome.
///
/// A single failure does not abort the batch: the caller gets per-package
/// results so "install everything popular" can finish what it can and say
/// exactly which ones did not land.
#[tauri::command]
async fn pi_install_many(
    state: tauri::State<'_, Arc<AppState>>,
    sources: Vec<String>,
) -> CmdResult<Value> {
    let cwd = pi_workspace(&state);
    let results = tauri::async_runtime::spawn_blocking(move || {
        let mut results = Vec::new();
        for source in sources {
            let trimmed = source.trim().to_string();
            if trimmed.is_empty() {
                continue;
            }
            let outcome = match pi::install(&trimmed, &cwd) {
                Ok(_) => serde_json::json!({ "source": trimmed, "ok": true }),
                Err(error) => serde_json::json!({
                    "source": trimmed,
                    "ok": false,
                    "error": error.to_string(),
                }),
            };
            results.push(outcome);
        }
        results
    })
    .await
    .map_err(err)?;
    Ok(serde_json::json!({ "results": results }))
}

/// Answer a question that a delegated engine run is waiting on.
///
/// The app shows the question from the `pi-ui-request` event and sends the
/// user's choice here; the waiting run picks it up and continues.
#[tauri::command(async)]
fn pi_ui_response(id: String, answer: pi::UiDialogAnswer) -> CmdResult<()> {
    pi::resolve_ui(&id, answer);
    Ok(())
}

/// Answer a question the app's own agent is waiting on: the `ask_user` tool.
///
/// The question arrives on the `agent-event` stream and the run waits; this
/// hands the answer back so the run can continue.
#[tauri::command(async)]
fn agent_answer(id: String, answer: agent::AskAnswer) -> CmdResult<bool> {
    Ok(agent::resolve_answer(&id, answer))
}

/// Decide a step's confirmation. The machine's own card calls this. A Code
/// card never reaches the phone, so a phone prompt can never approve its own
/// writes there; a Bridge chat's card may also be answered from the paired
/// phone while Bridge messages from the phone are on (Phone access).
#[tauri::command(async)]
fn agent_confirm(id: String, allow: bool, remember: bool) -> CmdResult<bool> {
    Ok(agent::resolve_confirm(&id, allow, remember))
}

#[tauri::command(async)]
fn list_threads(app: AppHandle, project: Option<String>, side: Option<String>) -> CmdResult<Vec<threads::ThreadMeta>> {
    threads::list_threads(&app, project.as_deref(), side.as_deref()).map_err(err)
}

#[tauri::command(async)]
fn search_threads(
    app: AppHandle,
    project: Option<String>,
    side: Option<String>,
    query: String,
) -> CmdResult<Vec<threads::ThreadHit>> {
    threads::search_threads(&app, project.as_deref(), side.as_deref(), &query).map_err(err)
}

#[tauri::command(async)]
fn load_thread(app: AppHandle, project: Option<String>, id: String, side: Option<String>) -> CmdResult<Value> {
    threads::load_thread(&app, project.as_deref(), &id, side.as_deref()).map_err(err)
}

#[tauri::command(async)]
fn save_thread(app: AppHandle, project: Option<String>, thread: Value, side: Option<String>) -> CmdResult<()> {
    threads::save_thread(&app, project.as_deref(), &thread, side.as_deref()).map_err(err)
}

#[tauri::command(async)]
fn delete_thread(app: AppHandle, project: Option<String>, id: String, side: Option<String>) -> CmdResult<()> {
    threads::delete_thread(&app, project.as_deref(), &id, side.as_deref()).map_err(err)
}

#[tauri::command(async)]
fn rename_thread(
    app: AppHandle,
    project: Option<String>,
    id: String,
    title: String,
    side: Option<String>,
) -> CmdResult<()> {
    threads::rename_thread(&app, project.as_deref(), &id, &title, side.as_deref()).map_err(err)
}

/// Pin or archive a chat from the sidebar (or undo either).
#[tauri::command(async)]
fn set_thread_flags(
    app: AppHandle,
    project: Option<String>,
    id: String,
    pinned: Option<bool>,
    archived: Option<bool>,
    group: Option<String>,
    side: Option<String>,
) -> CmdResult<threads::ThreadFlags> {
    threads::set_thread_flags(&app, project.as_deref(), &id, pinned, archived, group.as_deref(), side.as_deref()).map_err(err)
}

/// The Chat side's groups, in the order its chat list shows them.
#[tauri::command(async)]
fn chat_groups(app: AppHandle) -> CmdResult<Vec<threads::ChatGroup>> {
    threads::chat_groups(&app).map_err(err)
}

/// Save the Chat side's groups whole; a chat whose group is gone goes back to the list.
#[tauri::command(async)]
fn set_chat_groups(app: AppHandle, groups: Vec<threads::ChatGroup>) -> CmdResult<Vec<threads::ChatGroup>> {
    threads::set_chat_groups(&app, groups).map_err(err)
}

/// A Chat group's files, by name.
#[tauri::command(async)]
fn chat_group_files(app: AppHandle, group: String) -> CmdResult<Vec<threads::GroupFile>> {
    threads::group_files(&app, &group).map_err(err)
}

/// Copy files the user picked into a Chat group; answers its files and a line
/// for each file left out.
#[tauri::command(async)]
fn add_chat_group_files(app: AppHandle, group: String, paths: Vec<String>) -> CmdResult<threads::AddedFiles> {
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    threads::add_group_files(&app, &group, &paths).map_err(err)
}

/// Remove one file from a Chat group; answers the files left.
#[tauri::command(async)]
fn remove_chat_group_file(app: AppHandle, group: String, name: String) -> CmdResult<Vec<threads::GroupFile>> {
    threads::remove_group_file(&app, &group, &name).map_err(err)
}

/// Copy a chat into a new one in the same workspace; answers the new id.
#[tauri::command(async)]
fn fork_thread(app: AppHandle, project: Option<String>, id: String, side: Option<String>) -> CmdResult<String> {
    threads::fork_thread(&app, project.as_deref(), &id, side.as_deref()).map_err(err)
}

#[tauri::command(async)]
fn delete_all_threads(app: AppHandle, project: Option<String>, side: Option<String>) -> CmdResult<usize> {
    threads::delete_all_threads(&app, project.as_deref(), side.as_deref()).map_err(err)
}

/// Strip the Windows extended-length prefix that canonicalising adds.
fn clean_path(path: &std::path::Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// Canonical project root with the `\\?\` verbatim prefix removed.
///
/// Creating and opening the same folder must produce the same string, because
/// thread storage is keyed by the project path; a `\\?\` prefix would silently
/// hide the chats recorded under the unprefixed form.
fn normalize_root(path: &std::path::Path) -> anyhow::Result<PathBuf> {
    let canonical = std::fs::canonicalize(path)?;
    Ok(PathBuf::from(clean_path(&canonical)))
}

fn system_drives() -> Vec<String> {
    (b'A'..=b'Z')
        .map(|letter| format!("{}:\\", letter as char))
        .filter(|root| std::path::Path::new(root).exists())
        .collect()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DirEntryInfo {
    name: String,
    path: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DirListing {
    path: String,
    parent: Option<String>,
    entries: Vec<DirEntryInfo>,
    drives: Vec<String>,
}

/// A folder path the user typed or pasted, cleaned up: surrounding quotes
/// (File Explorer's "Copy as path" adds them) and spaces removed, and the
/// folder's real spelling returned. None when there is no such folder.
#[tauri::command(async)]
fn folder_path(path: String) -> Option<String> {
    let cleaned = path.trim().trim_matches(|c: char| c == '"' || c == '\'').trim().to_string();
    if cleaned.is_empty() {
        return None;
    }
    let folder = PathBuf::from(&cleaned);
    if !folder.is_dir() {
        return None;
    }
    normalize_root(&folder).ok().map(|resolved| clean_path(&resolved))
}

/// Directory listing for the project browser: drives, the current folder, its
/// subfolders, and the parent folder.
#[tauri::command(async)]
fn browse_dirs(
    state: tauri::State<'_, Arc<AppState>>,
    path: Option<String>,
) -> CmdResult<DirListing> {
    let fallback = state.settings.lock().unwrap().base_dir();
    let requested = path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or(fallback);
    if !requested.exists() {
        std::fs::create_dir_all(&requested).map_err(err)?;
    }
    let current = std::fs::canonicalize(&requested).map_err(err)?;
    let mut entries: Vec<DirEntryInfo> = Vec::new();
    let reader = std::fs::read_dir(&current).map_err(|error| {
        format!("cannot read {}: {error}", clean_path(&current))
    })?;
    for entry in reader.flatten() {
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        if !is_dir {
            continue;
        }
        entries.push(DirEntryInfo {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: clean_path(&entry.path()),
        });
    }
    entries.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
    Ok(DirListing {
        path: clean_path(&current),
        parent: current.parent().map(clean_path),
        entries,
        drives: system_drives(),
    })
}

/// Create a single folder inside `parent`, used by the project browser's
/// "New folder" action.
#[tauri::command]
fn create_folder(parent: String, name: String) -> CmdResult<String> {
    let name = name.trim();
    if let Some(reason) = folders::invalid_folder_name(name) {
        return Err(reason);
    }
    let base = PathBuf::from(parent.trim());
    if !base.exists() {
        return Err("folder does not exist".into());
    }
    let target = base.join(name);
    std::fs::create_dir_all(&target).map_err(err)?;
    Ok(clean_path(&target))
}

use attachments::base64_encode;

/// Resolve a user-facing image path against the open project, or against the
/// configured workspace folder when no project is open.
fn user_path(state: &Arc<AppState>, raw: &str) -> CmdResult<PathBuf> {
    let settings = state.settings.lock().unwrap().clone();
    let base = state.root().unwrap_or_else(|| settings.base_dir());
    tools::resolve_path(&base, raw, settings.unrestricted()).map_err(err)
}

/// Read an image as a data URL so the chat can display real screenshots.
#[tauri::command(async)]
fn read_image_data_url(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> CmdResult<String> {
    let resolved = resolve_image_path(&app, state.inner(), &path)?;
    let mime = match resolved
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    };
    let bytes = std::fs::read(&resolved).map_err(err)?;
    Ok(format!("data:{mime};base64,{}", base64_encode(&bytes)))
}

/// A screenshot for the chat to draw: fitted and compressed, because a long run
/// keeps hundreds of them on screen (see attachments::preview_data_url). Save
/// and Copy still use the full file.
#[tauri::command(async)]
fn read_image_preview(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> CmdResult<String> {
    let resolved = resolve_image_path(&app, state.inner(), &path)?;
    attachments::preview_data_url(&resolved).map_err(err)
}

/// Put a screenshot on the clipboard so it can be pasted into another app.
#[tauri::command]
async fn copy_image_to_clipboard(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> CmdResult<()> {
    let resolved = resolve_image_path(&app, state.inner(), &path)?;
    tauri::async_runtime::spawn_blocking(move || tools::copy_image_to_clipboard(&resolved))
        .await
        .map_err(err)?
        .map_err(err)
}

/// Native "Save Image As..." dialog for a screenshot. Returns the saved path,
/// or null when the user cancels the dialog.
#[tauri::command]
async fn save_image_as(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    source: String,
    suggested_name: Option<String>,
) -> CmdResult<Option<String>> {
    let resolved = resolve_image_path(&app, state.inner(), &source)?;
    let name = suggested_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            resolved
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "screenshot.png".to_string())
        });
    // The dialog blocks until the user answers, so keep it off the UI thread.
    tauri::async_runtime::spawn_blocking(move || tools::save_image_as(&resolved, &name))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
async fn save_text_as(text: String, suggested_name: String, title: String) -> CmdResult<Option<String>> {
    // The dialog blocks until the user answers, so keep it off the UI thread.
    tauri::async_runtime::spawn_blocking(move || tools::save_text_as(&text, &suggested_name, &title))
        .await
        .map_err(err)?
        .map_err(err)
}

/// "Save as Word document" under a Chat answer: the answer's Markdown as a
/// .docx, where the user picks. Returns the saved path, or null when cancelled.
#[tauri::command]
async fn save_word_as(markdown: String, suggested_name: String) -> CmdResult<Option<String>> {
    save_office_as(markdown, suggested_name, "Save as Word document", word_doc::docx).await
}

/// "Save as PowerPoint slides" under a Chat answer or Document Editor: a .pptx deck.
#[tauri::command]
async fn save_pptx_as(markdown: String, suggested_name: String) -> CmdResult<Option<String>> {
    save_office_as(markdown, suggested_name, "Save as PowerPoint slides", office_export::pptx).await
}

/// "Save as Excel spreadsheet" under a Chat answer or Document Editor: an .xlsx workbook.
#[tauri::command]
async fn save_xlsx_as(markdown: String, suggested_name: String) -> CmdResult<Option<String>> {
    save_office_as(markdown, suggested_name, "Save as Excel spreadsheet", office_export::xlsx).await
}

async fn save_office_as(
    markdown: String,
    suggested_name: String,
    title: &'static str,
    build: fn(&str) -> anyhow::Result<Vec<u8>>,
) -> CmdResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = build(&markdown)?;
        tools::save_bytes_as(&bytes, &suggested_name, title)
    })
    .await
    .map_err(err)?
    .map_err(err)
}

/// Folder the current session's attachments live in: inside the open project
/// when there is one, otherwise under the app's data folder.
fn attachments_dir(app: &AppHandle, state: &Arc<AppState>) -> CmdResult<PathBuf> {
    let data = Manager::path(app).app_data_dir().map_err(err)?;
    Ok(attachments::dir_for(state.root().as_deref(), &data))
}

/// Images reused by the chat may live in the attachments folder, which is
/// outside the project when no project is open.
fn resolve_image_path(app: &AppHandle, state: &Arc<AppState>, raw: &str) -> CmdResult<PathBuf> {
    if let Ok(path) = user_path(state, raw) {
        return Ok(path);
    }
    let dir = attachments_dir(app, state)?;
    let candidate = std::fs::canonicalize(PathBuf::from(raw.trim())).map_err(err)?;
    let allowed = std::fs::canonicalize(&dir).unwrap_or(dir);
    if candidate.starts_with(&allowed) {
        Ok(candidate)
    } else {
        Err("path is outside the project".into())
    }
}

/// Store clipboard bytes: a pasted screenshot, or a file copied in Explorer.
#[tauri::command(async)]
fn save_attachment(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    name: String,
    data_base64: String,
) -> CmdResult<attachments::Attachment> {
    let dir = attachments_dir(&app, state.inner())?;
    let bytes = attachments::base64_decode(&data_base64).map_err(err)?;
    if bytes.is_empty() {
        return Err("the pasted data was empty".into());
    }
    attachments::save_bytes(&dir, &name, &bytes).map_err(err)
}

/// A picture on the clipboard, stored as an attachment; None when there is
/// none. The chat asks for it when a paste carries nothing: Linux's webview
/// (WebKitGTK) passes a copied picture on as an empty paste.
#[tauri::command(async)]
fn paste_clipboard_image(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> CmdResult<Option<attachments::Attachment>> {
    let Some(png) = clipboard_png(&app)? else {
        return Ok(None);
    };
    let dir = attachments_dir(&app, state.inner())?;
    attachments::save_bytes(&dir, "image.png", &png).map(Some).map_err(err)
}

#[cfg(target_os = "linux")]
fn clipboard_png(app: &AppHandle) -> CmdResult<Option<Vec<u8>>> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        attachments::request_clipboard_png(move |png| {
            let _ = tx.send(png);
        })
    })
    .map_err(err)?;
    rx.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "the clipboard did not answer".to_string())
}

/// Windows and macOS webviews hand a pasted picture to the page themselves.
#[cfg(not(target_os = "linux"))]
fn clipboard_png(_app: &AppHandle) -> CmdResult<Option<Vec<u8>>> {
    Ok(None)
}

/// Take files that already exist on disk: picked from the dialog, or dropped
/// onto the window. Big files are referenced in place instead of copied.
#[tauri::command(async)]
fn attach_files(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> CmdResult<Vec<attachments::Attachment>> {
    let dir = attachments_dir(&app, state.inner())?;
    let mut items = Vec::new();
    for raw in paths {
        let path = PathBuf::from(raw.trim());
        match attachments::take_path(&dir, &path) {
            Ok(item) => items.push(item),
            Err(error) => eprintln!("attachment skipped: {error}"),
        }
    }
    if items.is_empty() {
        return Err("none of those files could be attached".into());
    }
    Ok(items)
}

/// Native multi-select file dialog behind the composer's attach button.
#[tauri::command]
async fn pick_files(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> CmdResult<Vec<attachments::Attachment>> {
    let dir = attachments_dir(&app, state.inner())?;
    let picked = tauri::async_runtime::spawn_blocking(tools::pick_files)
        .await
        .map_err(err)?
        .map_err(err)?;
    let mut items = Vec::new();
    for raw in picked {
        let path = PathBuf::from(raw.trim());
        match attachments::take_path(&dir, &path) {
            Ok(item) => items.push(item),
            Err(error) => eprintln!("attachment skipped: {error}"),
        }
    }
    Ok(items)
}

/// The same file dialog, returning where the first chosen file lives instead
/// of attaching a copy - for skill import, which reads the file in place.
#[tauri::command]
async fn pick_file_path() -> CmdResult<Option<String>> {
    let picked = tauri::async_runtime::spawn_blocking(tools::pick_files)
        .await
        .map_err(err)?
        .map_err(err)?;
    Ok(picked.into_iter().next().map(|path| clean_path(std::path::Path::new(path.trim()))))
}

/// The same dialog, every chosen file's path - for the video steps' own
/// pictures and clips, which the film's run copies itself.
#[tauri::command]
async fn pick_file_paths() -> CmdResult<Vec<String>> {
    let picked = tauri::async_runtime::spawn_blocking(tools::pick_files)
        .await
        .map_err(err)?
        .map_err(err)?;
    Ok(picked.iter().map(|path| clean_path(std::path::Path::new(path.trim()))).collect())
}

#[tauri::command]
fn allow_media(app: AppHandle, path: String) -> CmdResult<bool> {
    let path = PathBuf::from(path.trim());
    if !path.is_file() {
        return Err("that file is gone".into());
    }
    match attachments::kind_for(&path) {
        "video" | "audio" | "image" => {}
        _ => return Err("that is not a media file".into()),
    }
    app.asset_protocol_scope().allow_file(&path).map_err(err)?;
    Ok(true)
}

/// Rolling token usage with cost, earnings and plan headroom.
///
/// Once the account has answered, the account's own window is what this
/// reports - the same numbers the website account page shows.
/// Each model's usage rate as the meter charges it (1.0 = the base model),
/// for the picker's "1x" badges. Reads the dashboard multiples already applied.
#[tauri::command]
fn usage_rates(models: Vec<String>) -> std::collections::HashMap<String, f64> {
    models
        .into_iter()
        .map(|model| {
            let rate = usage::rate_multiplier(&model);
            (model, rate)
        })
        .collect()
}

#[tauri::command(async)]
fn usage_summary(state: tauri::State<'_, Arc<AppState>>) -> usage::UsageSummary {
    let plan = state.settings.lock().unwrap().plan.clone();
    let entries = state.usage.lock().unwrap();
    let window = state.server_window.lock().unwrap().clone();
    usage::summarize_with(&entries, &plan, window.as_ref())
}

/// Adopt the account's windows, as the website computed them. Called after
/// every report, so the app and the account page read the same numbers.
#[tauri::command(async)]
fn usage_set_server(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    used: u64,
    limit: u64,
    resets_at: Option<u64>,
    five_hour_used: u64,
    five_hour_limit: u64,
    five_hour_resets_at: Option<u64>,
    models: Vec<usage::ServerModel>,
) -> usage::UsageSummary {
    let window = usage::ServerWindow {
        used,
        limit,
        resets_at,
        five_hour_used,
        five_hour_limit,
        five_hour_resets_at,
        models,
        // What of this PC's own ledger the numbers already hold, so spending
        // since then counts against the caps before the next report lands.
        counted_through: usage::counted_boundary(&app, &state),
    };
    *state.server_window.lock().unwrap() = Some(window.clone());
    let plan = state.settings.lock().unwrap().plan.clone();
    let entries = state.usage.lock().unwrap();
    usage::summarize_with(&entries, &plan, Some(&window))
}

/// Forget the account's window: signed out, so there is no account to read.
#[tauri::command(async)]
fn usage_clear_server(state: tauri::State<'_, Arc<AppState>>) {
    *state.server_window.lock().unwrap() = None;
}

/// This PC's hashed id, the same one every house call carries, for the
/// frontend's own calls to the account. `None` where the PC has none.
#[tauri::command(async)]
fn device_fingerprint() -> Option<String> {
    llm::device_fingerprint()
}

/// Switch the demo plan. Usage itself is untouched, so the remaining
/// percentages recompute against the new limits.
#[tauri::command(async)]
fn set_plan(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    plan: String,
) -> CmdResult<config::Settings> {
    let settings = config::enter_plan(state.settings.lock().unwrap().clone(), &plan);
    let settings = config::normalize_settings(settings);
    config::save_settings(&app, &settings).map_err(err)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

/// Apply an admin usage reset: drop entries recorded before `cutoff_ms`, once
/// per marker the dashboard wrote.
#[tauri::command(async)]
fn usage_keep_after(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    cutoff_ms: u64,
    reset_at: String,
) -> CmdResult<()> {
    usage::keep_after(&app, &**state, cutoff_ms, &reset_at).map_err(err)
}

/// This machine's own weekly window, and the part of it the account has not
/// counted yet. Reporting starts from the local ledger: the panel's number is
/// the account's window, which already holds every machine's spending.
#[tauri::command(async)]
fn usage_report_due(app: AppHandle, state: tauri::State<'_, Arc<AppState>>) -> usage::ReportDue {
    usage::report_due(&app, &**state)
}

/// The account has counted `used` tokens of this machine's weekly window, the
/// last of them at `at`.
#[tauri::command(async)]
fn usage_mark_reported(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    used: u64,
    at: u64,
) -> CmdResult<()> {
    usage::mark_reported(&app, &**state, used, at).map_err(err)
}

/// Point local usage at the signed-in account (its user id), or at the
/// signed-out ledger when `account` is null. The windows shown in the sidebar
/// swap with it, so one login never shows the previous account's usage.
#[tauri::command(async)]
fn usage_set_account(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    account: Option<String>,
) -> CmdResult<()> {
    usage::switch_account(&app, &**state, account).map_err(err)
}

/// Apply the usage level an admin set on the dashboard: rebuild the local
/// windows so they read the requested percent of this account's limits.
#[tauri::command(async)]
fn usage_apply_set(
    app: AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    set_at: String,
    pct: u32,
) -> CmdResult<()> {
    usage::apply_set(&app, &**state, &set_at, pct).map_err(err)
}

/// This computer's name ("MY-LAPTOP"), so the account page can tell one
/// signed-in PC from another. Empty when Windows does not say.
#[tauri::command]
fn computer_name() -> String {
    // macOS keeps the name people see ("Juan's MacBook Air") behind scutil.
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output() {
            let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !name.is_empty() {
                return name
                    .chars()
                    .filter(|c| !c.is_control() && *c != '"' && *c != '\\')
                    .take(40)
                    .collect();
            }
        }
    }
    // Linux keeps it in /etc/hostname; $HOSTNAME is a shell variable that
    // is rarely exported to an app started from the desktop.
    #[cfg(target_os = "linux")]
    {
        if let Ok(name) = std::fs::read_to_string("/etc/hostname") {
            let name: String = name
                .trim()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .take(40)
                .collect();
            if !name.is_empty() {
                return name;
            }
        }
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect()
}

/// Open an http(s) link in the system browser. The in-app browser pane cannot
/// render sites that refuse to be framed, so this is the escape hatch.
#[tauri::command]
fn open_external(url: String) -> CmdResult<()> {
    let url = url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("only http(s) links can be opened".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        // rundll32 hands the address over untouched; `cmd /C start` would run
        // whatever follows a & or | in the link as a command of its own.
        let mut command = std::process::Command::new("rundll32");
        command.args(["url.dll,FileProtocolHandler", &url]);
        // Without this the hand-off flashes a console over the app.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
        command.spawn().map_err(err)?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(err)?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(err)?;
    }
    Ok(())
}
