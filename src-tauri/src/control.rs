//! Full-potential setup: the user's own Windows consent, once per start.
//!
//! Windows gives administrator rights in exactly one respectful way: the
//! user's own click on the UAC dialog. Anything else - a service that runs
//! behind their back, a token stolen from another process, a UAC bypass - is
//! how malware behaves, and none of it lives here.
//!
//! So each start of the app with full potential on asks Windows once, and that
//! consent starts an elevated copy that takes over. Older builds registered a
//! scheduled task that started the app elevated at sign-in without asking, but
//! the app is installed per user, in a folder any program can write to: a
//! program that swapped the exe or a DLL there got administrator rights at the
//! next sign-in, past UAC (security review, 4 Nov 2026). An elevated copy of
//! this build takes that task away.
//!
//! One consent per update. Asking at every start was the price of that rule, so
//! the elevated copy, once the user has said Yes, also puts a copy of the app in
//! `%ProgramFiles%\HORMACHUELOS` - a folder only an administrator can write -
//! and registers a task with no trigger that starts THAT copy elevated, on
//! request. Later starts ask that task instead of Windows: no prompt, and still
//! nothing a program in the user's folder can swap, because the task points at
//! the protected file, never at the user's. A new version finds the protected
//! copy stale (its stamp names another version) and asks once more. If the task
//! cannot start the copy for any reason, the start falls back to the prompt, so
//! the worst case is the old behaviour.
//!
//! The hand-off is a two-step dance, because two copies of the app must never
//! fight over the single-instance lock: the running copy writes `handoff.json`
//! with its own process id, starts the elevated copy, and exits; the elevated
//! copy waits for that process to be gone before it builds its window. Nothing
//! is left to a race.
//!
//! What elevation cannot reach, and the app says so plainly: the UAC dialog
//! itself, the lock screen, Ctrl+Alt+Del, and kernel-level anti-cheat.

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// The scheduled task older builds registered to start the app elevated at
/// sign-in. Only ever deleted now (see the module note).
pub const TASK_NAME: &str = "HORMACHUELOS Full Control";
/// The argument an elevated copy starts with: wait for the old copy, then run.
pub const HANDOFF_ARG: &str = "--control-handoff";
/// The argument a quiet start carries - Start with Windows uses it, and it is
/// what keeps the window hidden.
pub const TRAY_ARG: &str = "--tray";

static ELEVATED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
static FROM_LOGON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The bundle identifier. The app's data folder is named after it - and so are
/// the single-instance mutex and its hidden window, which must be findable
/// before Tauri is built. (The names themselves are built from the identifier
/// Tauri carries, so the two can never drift apart.)
///
/// A debug build answers to its own, so it runs beside the installed app with
/// its own lock, data folder and sign-in. Sharing one, a debug launch raised
/// the installed window and quit.
pub const IDENTIFIER: &str = if cfg!(debug_assertions) {
    "com.chmoralla.hormachuelos.dev"
} else {
    "com.chmoralla.hormachuelos"
};

/// The environment variable that gives a debug build its own slot.
///
/// One dev app is the default. A second one needs a second identity, since two
/// copies under one identifier fight over the same lock, data folder and
/// sign-in - the newcomer only raises the window that is already open. Set this
/// to 2 (or higher) and the debug build answers to its own, so it runs beside
/// the first.
pub const DEV_SLOT_VAR: &str = "HORMACHUELOS_DEV_SLOT";

/// The identifier this process answers to. In a shipped build it is the shipped
/// one. In a debug build it is the dev identity, or a numbered one when
/// `DEV_SLOT_VAR` names a slot.
pub fn identifier() -> &'static str {
    static RESOLVED: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    RESOLVED.get_or_init(|| {
        if !cfg!(debug_assertions) {
            return IDENTIFIER.to_string();
        }
        let slot = std::env::var(DEV_SLOT_VAR).ok();
        dev_identity(slot.as_deref())
    })
}

/// The dev identity for a slot, as read from `DEV_SLOT_VAR`. Slot 1 (and no
/// slot at all) is the plain dev identity, so an unset variable keeps the app
/// exactly as it was.
fn dev_identity(slot: Option<&str>) -> String {
    let slot = slot.and_then(|raw| raw.trim().parse::<u8>().ok());
    match slot {
        Some(n) if n >= 2 => format!("{IDENTIFIER}{n}"),
        _ => IDENTIFIER.to_string(),
    }
}

/// Debug builds only: the start arguments every app window's web engine gets
/// when `HORMA_DEVTOOLS_PORT` names a port. WebView2 ignores
/// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS in a copy run as administrator, so
/// this is how a test drives that copy over its developer port. Every window
/// on the app's web profile must get the very same list, or WebView2 refuses
/// the later ones (the computer-use frame went missing without it).
pub fn devtools_browser_args() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let port = std::env::var("HORMA_DEVTOOLS_PORT").ok()?.trim().parse::<u16>().ok()?;
    // wry's own defaults, which an explicit list replaces, then the port.
    Some(format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --remote-debugging-port={port}"
    ))
}

/// What a window title carries after the app's name. A shipped build adds
/// nothing; a dev build says which one it is, so two of them can be told apart.
pub fn title_suffix() -> String {
    if !cfg!(debug_assertions) {
        return String::new();
    }
    let slot = std::env::var(DEV_SLOT_VAR).ok();
    let named = dev_identity(slot.as_deref());
    if named == IDENTIFIER {
        " (dev)".to_string()
    } else {
        format!(" (dev {})", &named[IDENTIFIER.len()..])
    }
}

/// Where the app's own data lives. Matches Tauri's `app_data_dir`
/// (`%APPDATA%\<identifier>` on Windows), and is knowable before Tauri is
/// built - which the hand-off needs, since it happens before any window exists.
/// A Mac app opened from Finder runs in `/`, so a relative fallback there
/// would point at a folder nothing can write.
pub fn data_dir() -> PathBuf {
    let home = || std::env::var("HOME").unwrap_or_else(|_| ".".into());
    let base = if cfg!(windows) {
        std::env::var("APPDATA").unwrap_or_else(|_| ".".into())
    } else if cfg!(target_os = "macos") {
        format!("{}/Library/Application Support", home())
    } else {
        std::env::var("XDG_DATA_HOME").unwrap_or_else(|_| format!("{}/.local/share", home()))
    };
    PathBuf::from(base).join(identifier())
}

fn handoff_file() -> PathBuf {
    data_dir().join("handoff.json")
}

fn exe_path() -> Result<PathBuf> {
    Ok(std::env::current_exe()?)
}

/// Whether this process holds administrator rights right now.
pub fn elevated() -> bool {
    *ELEVATED.get_or_init(detect_elevated)
}

#[cfg(windows)]
fn detect_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut size = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut size,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
fn detect_elevated() -> bool {
    false
}

/// A hidden command, so no console ever flashes over the app.
fn hidden_command(program: &str) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

#[cfg(windows)]
fn schtasks(args: &[&str]) -> Result<std::process::Output> {
    Ok(hidden_command("schtasks").args(args).output()?)
}

#[cfg(not(windows))]
fn schtasks(_args: &[&str]) -> Result<std::process::Output> {
    bail!("computer use is only available on Windows")
}

/// Whether the full-potential task is registered on this PC.
pub fn task_exists() -> bool {
    task_registered(TASK_NAME)
}

fn task_registered(name: &str) -> bool {
    match schtasks(&["/Query", "/TN", name]) {
        Ok(output) => output.status.success(),
        Err(_) => false,
    }
}

/// Take an older build's sign-in task away. Needs an elevated copy.
pub fn delete_task() -> Result<()> {
    let output = schtasks(&["/Delete", "/F", "/TN", TASK_NAME])?;
    if !output.status.success() {
        let text = String::from_utf8_lossy(&output.stderr).trim().to_string();
        bail!("the sign-in task could not be removed: {text}");
    }
    Ok(())
}

/// Ask Windows to start this program elevated with `params`. The user sees the
/// standard consent dialog, and nothing happens unless they accept it
/// themselves; `Ok(false)` is their No.
#[cfg(windows)]
fn shell_runas(params: &str) -> Result<bool> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::GetLastError;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let exe = exe_path()?;
    let verb = to_wide("runas");
    let file = to_wide(&exe.to_string_lossy());
    let params = to_wide(params);
    let handle = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR(params.as_ptr()),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    // ShellExecuteW answers with 32 or less when it failed, and the reason is
    // in the last error. 1223 is ERROR_CANCELLED: the user said No on the
    // Windows consent dialog, which is a legitimate answer, not a failure.
    if handle.0 as usize <= 32 {
        let code = unsafe { GetLastError() }.0;
        if code == 1223 {
            return Ok(false);
        }
        bail!("Windows could not start the elevated copy (error {code})");
    }
    Ok(true)
}

#[cfg(not(windows))]
fn shell_runas(_params: &str) -> Result<bool> {
    bail!("computer use is only available on Windows")
}

#[cfg(windows)]
fn to_wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[derive(Serialize, Deserialize)]
struct Handoff {
    pid: u32,
    tray: bool,
}

/// True when the copy that handed over was a quiet sign-in start rather than
/// the user's own click, so the window stays hidden.
pub fn started_by_logon_task() -> bool {
    FROM_LOGON.load(std::sync::atomic::Ordering::SeqCst)
}

/// The elevated copy (or an older build's sign-in task): let the copy that
/// started it finish first, then start normally. The window is hidden only
/// when nobody asked for it - a sign-in start keeps the tray promise, a
/// hand-off from the shortcut shows it.
pub fn run_handoff_step() -> bool {
    if !std::env::args().any(|arg| arg == HANDOFF_ARG) {
        return false;
    }
    match std::fs::read_to_string(handoff_file()) {
        Ok(text) => {
            let _ = std::fs::remove_file(handoff_file());
            let handoff = serde_json::from_str::<Handoff>(&text).ok();
            match handoff {
                Some(handoff) => {
                    wait_for_pid(handoff.pid, Duration::from_secs(25));
                    if handoff.tray {
                        FROM_LOGON.store(true, std::sync::atomic::Ordering::SeqCst);
                    }
                }
                None => {
                    let tray = std::env::args().any(|arg| arg == TRAY_ARG);
                    FROM_LOGON.store(tray, std::sync::atomic::Ordering::SeqCst);
                }
            }
        }
        // No hand-off file. The sign-in task's copy carries `--tray` and stays
        // quiet; anything else that arrives this way - an installer reopening
        // the app after an update, a restart - was asked for, so its window
        // must come up. Guessing "sign-in" here is what left the app running
        // invisibly in the tray until it was ended by hand.
        Err(_) => {
            let tray = std::env::args().any(|arg| arg == TRAY_ARG);
            FROM_LOGON.store(tray, std::sync::atomic::Ordering::SeqCst);
        }
    }
    true
}

#[cfg(windows)]
fn wait_for_pid(pid: u32, timeout: Duration) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    if pid == 0 || pid == std::process::id() {
        return;
    }
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) else {
            return;
        };
        let millis = timeout.as_millis().min(u32::MAX as u128) as u32;
        // The wait ends the moment the old copy is gone; the timeout is only
        // there so a wedged copy can never keep this one from starting.
        let _ = WaitForSingleObject(handle, millis);
        let _ = CloseHandle(handle);
    }
}

#[cfg(not(windows))]
fn wait_for_pid(_pid: u32, _timeout: Duration) {}

/// Leave the note the elevated copy reads: who to wait for, and whether the
/// start was a quiet one.
fn write_handoff(tray: bool) -> Result<()> {
    let _ = std::fs::create_dir_all(data_dir());
    let payload = serde_json::to_string(&Handoff {
        pid: std::process::id(),
        tray,
    })?;
    std::fs::write(handoff_file(), payload)?;
    Ok(())
}

/// Wait until the elevated copy has taken the note away (it does so the moment
/// it starts). False when `limit` passes first; the note is then removed, so a
/// copy that never came leaves nothing behind.
fn wait_for_handoff_taken(limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while handoff_file().exists() {
        if Instant::now() >= deadline {
            let _ = std::fs::remove_file(handoff_file());
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    true
}

/// Hand this process over to an elevated copy: leave the note, start the copy,
/// and let the caller end this one a moment later. `Ok(false)` means the user
/// said No, and this copy carries on without the rights.
///
/// With this version's protected copy in place the copy is started by the
/// on-demand task, with no prompt (see the module note). Any trouble there falls
/// back to Windows' own prompt, which is how every start used to ask.
pub fn relaunch_elevated(tray: bool) -> Result<bool> {
    write_handoff(tray)?;
    if protected_ready() {
        if run_start_task() && wait_for_handoff_taken(Duration::from_secs(8)) {
            return Ok(true);
        }
        // The task did not bring the copy up: ask the other way, with a fresh note.
        let _ = std::fs::remove_file(handoff_file());
        write_handoff(tray)?;
    }
    match shell_runas(HANDOFF_ARG) {
        Ok(true) => {}
        other => {
            let _ = std::fs::remove_file(handoff_file());
            return other;
        }
    }
    // The elevated copy takes the note away the moment it starts, so the note
    // still lying there means nobody is coming - and this copy must stay
    // rather than leave the user with no app at all.
    if !wait_for_handoff_taken(Duration::from_secs(15)) {
        bail!("the elevated copy did not start; this copy stays open");
    }
    Ok(true)
}

// ── one consent per update: the protected copy ───────────────────────────────

/// The on-demand task that starts the protected copy with administrator rights.
/// It has no trigger: nothing starts it but this app, on a start that asks for
/// full potential.
pub const START_TASK: &str = "HORMACHUELOS Elevated Start";

/// Where the protected copy lives: a folder only an administrator can write.
/// None on other systems and in a dev build, which never hands over.
fn protected_dir() -> Option<PathBuf> {
    if !cfg!(windows) || cfg!(debug_assertions) {
        return None;
    }
    std::env::var_os("ProgramFiles").map(|base| PathBuf::from(base).join("HORMACHUELOS"))
}

fn protected_exe() -> Option<PathBuf> {
    let name = std::env::current_exe().ok()?.file_name()?.to_owned();
    Some(protected_dir()?.join("app").join(name))
}

/// The note that says the copy is whole: the version it holds, written last.
fn protected_stamp_file() -> Option<PathBuf> {
    Some(protected_dir()?.join("version.txt"))
}

/// Whether `path` sits inside `dir`, ignoring case and a `\\?\` prefix.
fn is_inside(path: &std::path::Path, dir: &std::path::Path) -> bool {
    let clean = |value: &std::path::Path| {
        value
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_lowercase()
    };
    let (path, dir) = (clean(path), clean(dir));
    let dir = dir.trim_end_matches(['\\', '/']);
    path.strip_prefix(dir)
        .is_some_and(|rest| rest.starts_with(['\\', '/']))
}

/// True when this copy is the protected one.
pub fn running_protected() -> bool {
    match (exe_path(), protected_dir()) {
        (Ok(exe), Some(dir)) => is_inside(&exe, &dir),
        _ => false,
    }
}

/// The protected copy holds this version and is whole.
fn protected_current() -> bool {
    let (Some(exe), Some(stamp)) = (protected_exe(), protected_stamp_file()) else {
        return false;
    };
    let version = app_version();
    !version.is_empty()
        && exe.is_file()
        && std::fs::read_to_string(stamp).is_ok_and(|text| text.trim() == version)
}

/// A start can skip the prompt: this version's protected copy is there and the
/// task that starts it is registered.
fn protected_ready() -> bool {
    protected_current() && task_registered(START_TASK)
}

/// Ask the task to start the protected copy. True when Windows accepted the
/// request; whether the copy really came up is the note's to say.
fn run_start_task() -> bool {
    schtasks(&["/Run", "/TN", START_TASK]).is_ok_and(|output| output.status.success())
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The task definition: no trigger, the user's own account, the highest rights
/// that account holds, and one action - the protected copy with the hand-off
/// argument. Nothing in it is read from a place a program could change.
fn start_task_xml(user: &str, exe: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts HORMACHUELOS with administrator rights for Full potential, without a prompt. Registered by the app after one consent per update.</Description>
  </RegistrationInfo>
  <Triggers />
  <Principals>
    <Principal id="Author">
      <UserId>{user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{exe}</Command>
      <Arguments>{arg}</Arguments>
    </Exec>
  </Actions>
</Task>
"#,
        user = xml_escape(user),
        exe = xml_escape(exe),
        arg = HANDOFF_ARG
    )
}

/// UTF-16 with a byte-order mark, which is what Task Scheduler reads.
fn utf16_file(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xFE];
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x400 != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &std::fs::Metadata) -> bool {
    false
}

/// Copy the install folder. The uninstaller stays behind, and so does anything
/// that is a link or a junction: following one could pull files from anywhere
/// into a folder only an administrator may write.
fn copy_tree(from: &std::path::Path, to: &std::path::Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_lowercase();
        if lower == "uninstall.exe" || lower.ends_with(".tmp") {
            continue;
        }
        let metadata = entry.metadata()?;
        if is_reparse_point(&metadata) {
            continue;
        }
        let target = to.join(&name);
        if metadata.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if metadata.is_file() {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Put this version's copy in the protected folder and register the task that
/// starts it. Needs an elevated copy that is not itself the protected one.
fn install_protected_copy() -> Result<()> {
    if !elevated() {
        bail!("the protected copy needs administrator rights");
    }
    // An elevated copy whose program file was swapped underneath it is not one
    // to copy from: the user said Yes to the file that started, not this one.
    if exe_changed_on_disk() {
        bail!("the program file changed since this copy started; it is not copied into the protected folder");
    }
    let (Some(dir), Some(exe), Some(stamp)) = (protected_dir(), protected_exe(), protected_stamp_file()) else {
        bail!("there is no protected folder on this system");
    };
    let source = exe_path()?
        .parent()
        .map(std::path::Path::to_path_buf)
        .ok_or_else(|| anyhow::anyhow!("the program folder is unknown"))?;
    let user = format!(
        "{}\\{}",
        std::env::var("USERDOMAIN").unwrap_or_default(),
        std::env::var("USERNAME").unwrap_or_default()
    );
    if user.len() < 3 || user.starts_with('\\') || user.ends_with('\\') {
        bail!("the signed-in user is unknown");
    }

    // The stamp goes first, so a copy half-made never reads as current.
    let _ = std::fs::remove_file(&stamp);
    let app_dir = dir.join("app");
    let _ = std::fs::remove_dir_all(&app_dir);
    copy_tree(&source, &app_dir)?;
    if !exe.is_file() {
        bail!("the program file was not copied");
    }

    // The task file is written in the protected folder: a temp folder the user
    // can write would let a program swap the task between the write and the read.
    let xml_path = dir.join("start-task.xml");
    std::fs::write(&xml_path, utf16_file(&start_task_xml(&user, &exe.to_string_lossy())))?;
    let created = schtasks(&["/Create", "/F", "/TN", START_TASK, "/XML", &xml_path.to_string_lossy()]);
    let _ = std::fs::remove_file(&xml_path);
    let output = created?;
    if !output.status.success() {
        let text = String::from_utf8_lossy(&output.stderr).trim().to_string();
        bail!("the start task could not be registered: {text}");
    }

    std::fs::write(&stamp, app_version())?;
    Ok(())
}

/// Make sure the next start can skip the prompt: called by an elevated copy
/// that came up through the prompt (or an update), once per version. A no-op in
/// the protected copy itself and when the copy is already current.
pub fn ensure_protected_copy() -> Result<()> {
    if !elevated() || running_protected() || protected_dir().is_none() || protected_ready() {
        return Ok(());
    }
    install_protected_copy()
}

/// Take the protected copy and its task away - full potential is off. Needs an
/// elevated copy for the task; the folder goes only when this is not the copy
/// running from it, and anything left over is inert (no task starts it).
pub fn remove_protected_copy() {
    if !elevated() {
        return;
    }
    let _ = schtasks(&["/Delete", "/F", "/TN", START_TASK]);
    if let Some(stamp) = protected_stamp_file() {
        let _ = std::fs::remove_file(stamp);
    }
    if !running_protected() {
        if let Some(dir) = protected_dir() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

// ── updates: coming back open, and never as the old copy ─────────────────────

fn update_marker_file() -> PathBuf {
    data_dir().join("update-restart.json")
}

#[derive(Serialize, Deserialize)]
struct UpdateRestart {
    /// The copy that asked for the update - the one the installer replaces.
    pid: u32,
    at_ms: u64,
    /// The app version that asked. The copy an update brings back runs a
    /// different one. Empty on a note written by a build before this field.
    #[serde(default)]
    version: String,
}

/// The app's own version, from the Tauri config (Cargo's stays 0.1.0). Set once
/// at startup, before anything reads or writes an update note.
static APP_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();

pub fn set_app_version(version: &str) {
    let _ = APP_VERSION.set(version.trim().to_string());
}

fn app_version() -> &'static str {
    APP_VERSION.get().map(String::as_str).unwrap_or("")
}

/// Whether the copy running now is the one an update brought back, given the
/// note the update card left.
///
/// This used to ask "is my program file newer than the note?". The installer
/// keeps the file's build-time date, which is always older than the click on
/// Update, so the answer was always no: the note was never claimed, and a copy
/// the installer restarted with `--tray` (Start with Windows, the Full Control
/// sign-in task) came back hidden in the tray - the app looked like it had not
/// reopened at all. The version is what really changes across an update.
fn claims_update_note(note: &UpdateRestart, now_ms: u64, my_pid: u32, my_version: &str) -> bool {
    let fresh = note.at_ms > 0 && now_ms.saturating_sub(note.at_ms) < 15 * 60_000;
    // The copy that asked is still the old one; it never eats its own note.
    let mine = note.pid == my_pid;
    // A note from a build that did not record its version (0.1.91 and older):
    // a fresh note from another process is the update coming back.
    let upgraded = note.version.is_empty() || my_version.is_empty() || note.version != my_version;
    fresh && !mine && upgraded
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or(0)
}

/// The update card says the installer is about to run: leave the note that
/// makes whichever copy comes back open its window. An update is a start the
/// user asked for, never a quiet one, and after installing, the copy on disk
/// starts the same way the sign-in task does - indistinguishable without this.
pub fn note_update_starting() -> Result<()> {
    let _ = std::fs::create_dir_all(data_dir());
    let payload = serde_json::to_string(&UpdateRestart {
        pid: std::process::id(),
        at_ms: now_ms(),
        version: app_version().to_string(),
    })?;
    std::fs::write(update_marker_file(), payload)?;
    Ok(())
}

/// Whether the copy running now is the one an update brought back. Decided
/// once per process, and a note older than a quarter hour is stale. See
/// [`claims_update_note`] for who may claim it.
pub fn update_restart_shows_window() -> bool {
    use std::sync::atomic::{AtomicBool, Ordering};
    static SHOWS: AtomicBool = AtomicBool::new(false);
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let Ok(text) = std::fs::read_to_string(update_marker_file()) else {
            return;
        };
        let Ok(note) = serde_json::from_str::<UpdateRestart>(&text) else {
            let _ = std::fs::remove_file(update_marker_file());
            return;
        };
        let now = now_ms();
        let fresh = note.at_ms > 0 && now.saturating_sub(note.at_ms) < 15 * 60_000;
        let claimed = claims_update_note(&note, now, std::process::id(), app_version());
        if claimed || !fresh {
            let _ = std::fs::remove_file(update_marker_file());
        }
        SHOWS.store(claimed, Ordering::SeqCst);
    });
    SHOWS.load(Ordering::SeqCst)
}

/// The moment this copy started, so a binary replaced underneath it can be
/// noticed later. Kept as the file's own stamp: an update writes a new file.
static EXE_STAMP: std::sync::OnceLock<Option<std::time::SystemTime>> = std::sync::OnceLock::new();

fn exe_modified() -> Option<std::time::SystemTime> {
    let exe = std::env::current_exe().ok()?;
    std::fs::metadata(exe).ok()?.modified().ok()
}

/// Remember the binary this copy is running from. Called once, at startup.
pub fn note_exe_stamp() {
    let _ = EXE_STAMP.set(exe_modified());
}

/// True when the file on disk is no longer the one this process started from:
/// an update replaced it while this copy kept running. Such a copy is a ghost -
/// it holds the single-instance lock with the old code, so the app "will not
/// open" until it is ended by hand. It steps aside instead.
pub fn exe_changed_on_disk() -> bool {
    match (EXE_STAMP.get(), exe_modified()) {
        (Some(Some(before)), Some(now)) => *before != now,
        _ => false,
    }
}

/// Whether this copy asked for the update now landing on disk: the update
/// card's note carries its process id and is fresh.
fn own_update_pending() -> bool {
    let Ok(text) = std::fs::read_to_string(update_marker_file()) else {
        return false;
    };
    serde_json::from_str::<UpdateRestart>(&text)
        .is_ok_and(|note| note.pid == std::process::id() && now_ms().saturating_sub(note.at_ms) < 15 * 60_000)
}

/// Hand the wheel to the copy on disk after an update replaced this one, with
/// the same note the elevated hand-off uses. The note carries this process id,
/// so the newcomer waits for this copy to be gone: no two copies ever fight
/// over the single-instance lock. `tray` is how the newcomer was asked for - a
/// click on the icon shows the window, a quiet start stays quiet.
pub fn restart_into_new_copy(tray: bool) -> Result<()> {
    // A program started from an elevated copy inherits its rights. A program
    // file that changed underneath it without an update this copy asked for
    // may be someone else's, and must not get administrator rights silently.
    if elevated() && !own_update_pending() {
        bail!("the program file changed without an update from this copy; it is not started with administrator rights");
    }
    hand_off_to_new_copy(tray)
}

/// Start a fresh copy after this one's window hung for good (watchdog.rs);
/// the caller then ends this copy. Nothing needs to have changed on disk: the
/// fresh copy is the same program. If the file did change underneath an
/// elevated copy, it is not started, for the reason above.
pub fn restart_after_hang(tray: bool) -> Result<()> {
    if elevated() && exe_changed_on_disk() && !own_update_pending() {
        bail!("the program file changed without an update from this copy; it is not started with administrator rights");
    }
    hand_off_to_new_copy(tray)
}

/// Leave the hand-off note and start the copy on disk, which waits for this
/// process to be gone before it takes over.
fn hand_off_to_new_copy(tray: bool) -> Result<()> {
    let _ = std::fs::create_dir_all(data_dir());
    let payload = serde_json::to_string(&Handoff {
        pid: std::process::id(),
        tray,
    })?;
    std::fs::write(handoff_file(), payload)?;
    let exe = exe_path()?;
    let mut command = hidden_command(&exe.to_string_lossy());
    command.arg(HANDOFF_ARG);
    if command.spawn().is_err() {
        let _ = std::fs::remove_file(handoff_file());
        bail!("the copy on disk could not be started");
    }
    Ok(())
}

// ── reaching the copy that is already running ────────────────────────────────

// The single-instance plugin holds a mutex (`{identifier}-sim`) and keeps a
// hidden window (`{identifier}-sic`/`-siw`). Those names are the plugin's, but
// they are the only door into a running copy, and the app must knock on it
// itself: the plugin ends the newcomer without a word whenever the message
// cannot be delivered, and to an elevated copy it never can.

/// The plugin's private WM_COPYDATA tag, so a message sent from here reads
/// exactly like the one the plugin sends itself.
const SINGLE_INSTANCE_DATA: usize = 1542;

/// True when another copy of the app holds the single-instance lock. Opening
/// the mutex works even from a copy without the rights - read access crosses
/// the integrity boundary, which is exactly what window messages cannot do.
#[cfg(windows)]
fn copy_is_running(identifier: &str) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};

    let name = to_wide(&format!("{identifier}-sim"));
    match unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, PCWSTR(name.as_ptr())) } {
        Ok(handle) => {
            let _ = unsafe { CloseHandle(handle) };
            true
        }
        Err(_) => false,
    }
}

#[cfg(not(windows))]
fn copy_is_running(_identifier: &str) -> bool {
    false
}

#[cfg(windows)]
fn single_instance_window(identifier: &str) -> Option<windows::Win32::Foundation::HWND> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::WindowsAndMessaging::FindWindowW;

    let class = to_wide(&format!("{identifier}-sic"));
    let title = to_wide(&format!("{identifier}-siw"));
    unsafe { FindWindowW(PCWSTR(class.as_ptr()), PCWSTR(title.as_ptr())) }.ok()
}

/// How a knock on the running copy went.
#[cfg(windows)]
#[derive(PartialEq)]
enum Knock {
    /// The running copy took the message and shows its window.
    Delivered,
    /// Windows stopped the message on the way (an elevated copy, UIPI).
    Blocked,
    /// The running copy's window thread did not answer: it is stuck.
    Hung,
}

/// How long the running copy gets to answer a launch.
#[cfg(windows)]
const KNOCK_TIMEOUT_MS: u32 = 5_000;

/// The plugin's own message, payload and all: the working directory, then the
/// arguments `|`-joined, NUL-terminated. Windows answers zero when it blocks
/// the message, so the caller can tell a delivery from a silence.
///
/// The send has a time limit. A plain send to a copy whose window thread is
/// stuck never returns, so the launch hung beside it: the client clicked the
/// icon again and again, nothing opened, and only ending the app in Task
/// Manager brought it back.
#[cfg(windows)]
fn send_single_instance_message(window: windows::Win32::Foundation::HWND) -> Knock {
    use windows::Win32::Foundation::{GetLastError, ERROR_TIMEOUT, LPARAM, WPARAM};
    use windows::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_COPYDATA,
    };

    let cwd = std::env::current_dir().unwrap_or_default();
    let args = std::env::args().collect::<Vec<String>>().join("|");
    let payload = format!("{}|{}\0", cwd.to_string_lossy(), args);
    let bytes = payload.as_bytes();
    let data = COPYDATASTRUCT {
        dwData: SINGLE_INSTANCE_DATA,
        cbData: bytes.len() as u32,
        lpData: bytes.as_ptr() as *mut _,
    };
    let mut answer = 0usize;
    let sent = unsafe {
        SendMessageTimeoutW(
            window,
            WM_COPYDATA,
            WPARAM(0),
            LPARAM(&data as *const COPYDATASTRUCT as isize),
            SMTO_BLOCK | SMTO_ABORTIFHUNG,
            KNOCK_TIMEOUT_MS,
            Some(&mut answer),
        )
    };
    if sent.0 != 0 {
        return if answer == 1 { Knock::Delivered } else { Knock::Blocked };
    }
    // A timeout (or a thread Windows already counts as hung) is the stuck copy;
    // any other failure is the message being stopped on the way.
    if unsafe { GetLastError() } == ERROR_TIMEOUT {
        Knock::Hung
    } else {
        Knock::Blocked
    }
}

/// End the copy whose window thread stopped answering - what the client did
/// by hand in Task Manager - and wait for it to be gone, so this launch can
/// take the single-instance lock and become the app. False when it cannot be
/// ended (an elevated copy, out of reach of an ordinary launch).
#[cfg(windows)]
fn end_stuck_copy(window: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{
        OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    let Ok(process) = (unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid) }) else {
        return false;
    };
    let ended = unsafe { TerminateProcess(process, 1) }.is_ok()
        && unsafe { WaitForSingleObject(process, 10_000) } == WAIT_OBJECT_0;
    let _ = unsafe { CloseHandle(process) };
    ended
}

/// A launch that found a copy already running: ask that copy to show itself,
/// and say whether this launch has done its part (the caller leaves when it
/// has).
///
/// The plugin's message goes first. When Windows has blocked it - the running
/// copy is the elevated one, and a lower integrity level may not talk to a
/// higher one, silently - a note file does the talking instead: files cross
/// that boundary the other way round, and the running copy's watch is looking
/// for the note.
#[cfg(windows)]
pub fn raise_running_copy(identifier: &str) -> bool {
    // The hand-off copy has its own dance: it waits for the copy it replaces
    // and then becomes the app. It must never be talked out of that.
    if std::env::args().any(|arg| arg == HANDOFF_ARG) {
        return false;
    }
    if !copy_is_running(identifier) {
        return false;
    }
    // The click that started this launch can be handed over with it: without
    // that, the running copy may show its window without being allowed to
    // raise it. Best effort - a refusal costs the raise, never the window.
    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(u32::MAX);
    }
    let quiet = std::env::args().any(|arg| arg == TRAY_ARG);
    if let Some(window) = single_instance_window(identifier) {
        match send_single_instance_message(window) {
            Knock::Delivered => return true,
            // A stuck copy cannot show anything: end it, and this launch
            // carries on to become the app in its place.
            Knock::Hung if end_stuck_copy(window) => return false,
            _ => {}
        }
    }
    let _ = write_show_request(quiet);
    true
}

#[cfg(not(windows))]
pub fn raise_running_copy(_identifier: &str) -> bool {
    false
}

/// Let a launch that is not elevated reach this copy.
///
/// Windows drops window messages from a lower integrity level to a higher one
/// (UIPI) - and tells the sender nothing, which is how a launch "did nothing"
/// while the elevated copy kept running, and how an update's reopen died in
/// silence. Waving WM_COPYDATA through on the single-instance window is what
/// makes an ordinary launch land again. Answers whether the window was there
/// to be waved through, so a startup log can tell the whole story.
#[cfg(windows)]
pub fn allow_launch_messages(identifier: &str) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        ChangeWindowMessageFilterEx, MSGFLT_ALLOW, WM_COPYDATA,
    };

    match single_instance_window(identifier) {
        Some(window) => unsafe {
            ChangeWindowMessageFilterEx(window, WM_COPYDATA, MSGFLT_ALLOW, None).is_ok()
        },
        None => false,
    }
}

#[cfg(not(windows))]
pub fn allow_launch_messages(_identifier: &str) -> bool {
    false
}

fn show_request_file() -> PathBuf {
    data_dir().join("show-window.json")
}

#[derive(Serialize, Deserialize)]
struct ShowRequest {
    at_ms: u64,
    quiet: bool,
}

/// A launch that could not say it out loud leaves this note instead.
fn write_show_request(quiet: bool) -> Result<()> {
    let _ = std::fs::create_dir_all(data_dir());
    let payload = serde_json::to_string(&ShowRequest {
        at_ms: now_ms(),
        quiet,
    })?;
    std::fs::write(show_request_file(), payload)?;
    Ok(())
}

/// Take a pending "show yourself" note, if there is one. A note older than a
/// minute belongs to a launch that was since answered or has given up, so it
/// is dropped. `Some(quiet)` carries the launch's own wish: a quiet start
/// wants no window, only to be heard.
pub fn take_show_request() -> Option<bool> {
    take_show_request_at(&show_request_file())
}

fn take_show_request_at(path: &std::path::Path) -> Option<bool> {
    let text = std::fs::read_to_string(path).ok()?;
    let _ = std::fs::remove_file(path);
    let note: ShowRequest = serde_json::from_str(&text).ok()?;
    let fresh = note.at_ms > 0 && now_ms().saturating_sub(note.at_ms) < 60_000;
    fresh.then_some(note.quiet)
}

/// Only one hand-over may be started, however many ways ask for it - the watch
/// and the single-instance callback can both spot the same replaced binary.
static RESTART_CLAIMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Claim the one hand-over this process may start. True for the first caller.
pub fn claim_restart() -> bool {
    !RESTART_CLAIMED.swap(true, std::sync::atomic::Ordering::SeqCst)
}

