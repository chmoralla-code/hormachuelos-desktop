//! Watches the user's own input over the pane's browser view, so the AI can
//! park itself the moment a person takes the wheel.
//!
//! Computer use drives the page through the WebView2 DevTools protocol, which
//! never passes through the operating system's input stack - so anything this
//! module sees came from a person, and no "was that me?" filter is needed.
//! Only input that lands on the pane's own window, while that window is the
//! one showing, counts: typing in the app's chat or clicking its toolbar stays
//! the app's business, and the page's own clicks only pause once.
//!
//! Input is observed with Raw Input (an invisible window registered with
//! RIDEV_INPUTSINK) instead of low-level hooks. Hooks are skipped when a
//! callback takes too long and can be silently removed afterwards, and on
//! some systems a lone low-level keyboard hook is never called at all until
//! another process installs one of its own. Raw Input has neither failure
//! mode: its contract is the hidden window's message queue.
//!
//! Events arrive on the watch thread that owns the hidden window, so the
//! handlers never block: they read lock-free flags, claim the takeover
//! atomically, and hand the real work (hiding the cursor overlay, telling the
//! pane) to a worker thread.
//!
//! Only Escape interrupts the AI: in the pane it parks the run (the toolbar
//! shows Paused until Resume), and with full-potential computer use it stops
//! the run from anywhere on the machine. Moving or clicking the mouse, the
//! wheel, a touchpad brushed by a resting finger, and every other key leave the
//! run alone - they used to hand the wheel back, and a stray touch kept
//! cutting runs short.
//!
//! The same thread carries one more job since full-potential computer use
//! arrived: Escape, from anywhere on the machine, stops a run that is driving
//! the PC. Raw Input cannot say whether a key was typed by a person or pushed
//! by `SendInput`, so that one key is watched with a low-level keyboard hook,
//! whose `LLKHF_INJECTED` flag answers exactly that. Everything else stays on
//! Raw Input, which is the more dependable of the two.
//!
//! A phone session (phone_control.rs) adds two jobs. A real Escape ends it at
//! once, on the same hook. And the person at the desk moving or clicking the
//! real mouse is reported to the webview, which pauses the phone for a moment:
//! that needs a low-level mouse hook too, for its `LLMHF_INJECTED` flag, so it
//! is installed only while a session is live and removed when it ends.

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::OnceLock;

use tauri::AppHandle;

/// The pane's child window, 0 while no remote page is showing.
static PANE_HWND: AtomicIsize = AtomicIsize::new(0);
/// The watch thread is started once and stays for the life of the process.
static INSTALLED: OnceLock<()> = OnceLock::new();
/// The handle the watch thread reports through.
static APP: OnceLock<AppHandle> = OnceLock::new();

// Diagnostics: how often keyboard and mouse events arrive, and how often they
// claim the takeover. Only reported when the app runs with HORMA_STARTUP_LOG=1,
// so normal runs stay quiet.
static KB_CALLS: AtomicU64 = AtomicU64::new(0);
static MB_CALLS: AtomicU64 = AtomicU64::new(0);
static KB_CLAIMS: AtomicU64 = AtomicU64::new(0);
static MB_CLAIMS: AtomicU64 = AtomicU64::new(0);

/// The watch thread's id, so a phone session can ask it to add or drop the
/// mouse hook (hooks belong to the thread that installed them). 0 until up.
#[cfg_attr(not(windows), allow(dead_code))]
static WATCH_THREAD: AtomicU32 = AtomicU32::new(0);
/// Global hold-to-talk shortcut: 0=off, 1=Right Ctrl, 2=Right Alt, 3=Ctrl+Shift+Space.
static DICTATION_HOTKEY: AtomicU8 = AtomicU8::new(0);
#[cfg(windows)]
static HOTKEY_DOWN: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static HOTKEY_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static HOTKEY_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(windows)]
static CTRL_DOWN: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static SHIFT_DOWN: AtomicBool = AtomicBool::new(false);
/// When the real mouse was last reported, in ms since the process started,
/// so the webview hears about it at most twice a second.
static MOUSE_SAID: AtomicU64 = AtomicU64::new(0);
/// The thread message that says "a phone session began or ended".
#[cfg(windows)]
const WM_PHONE: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x50;

/// Start watching for human input over the given browser view window.
pub fn watch(app: &AppHandle, pane_hwnd: isize) {
    if pane_hwnd != 0 {
        PANE_HWND.store(pane_hwnd, Ordering::SeqCst);
    }
    ensure_started(app);
}

/// Make sure the watch thread is running. The pane starts it when a page shows
/// up; full-potential computer use starts it the moment the app takes the
/// wheel, because Escape must stop a run even with no page open.
pub fn ensure_started(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if INSTALLED.set(()).is_ok() {
        let _ = std::thread::Builder::new()
            .name("input-watch".to_string())
            .spawn(watch_loop);
        let _ = std::thread::Builder::new()
            .name("input-watch-log".to_string())
            .spawn(diag_loop);
    }
}

/// A phone session began or ended: the watch thread adds or drops its mouse
/// hook. If the thread is not up yet it reads the session itself on start.
pub fn phone_changed() {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;
        let thread = WATCH_THREAD.load(Ordering::SeqCst);
        if thread != 0 {
            let _ = unsafe { PostThreadMessageW(thread, WM_PHONE, WPARAM(0), LPARAM(0)) };
        }
    }
}

/// A real Escape during a phone session: end it, on a worker, because the
/// input thread must never wait.
fn phone_escape() {
    let Some(app) = APP.get() else {
        return;
    };
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("phone-escape".to_string())
        .spawn(move || crate::phone_control::escape(&app));
}

/// The real mouse moved or clicked during a phone session: tell the webview,
/// at most every 500 ms.
#[cfg_attr(not(windows), allow(dead_code))]
fn phone_mouse() {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    let now = START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64 + 1;
    let said = MOUSE_SAID.load(Ordering::Relaxed);
    if said != 0 && now.saturating_sub(said) < 500 {
        return;
    }
    if MOUSE_SAID
        .compare_exchange(said, now, Ordering::SeqCst, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    let Some(app) = APP.get() else {
        return;
    };
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("phone-mouse".to_string())
        .spawn(move || {
            use tauri::Emitter;
            let _ = app.emit("phone-control-mouse", ());
        });
}

/// Update the global hold-to-talk shortcut mode and reset any in-flight hold
/// state. The same mode again changes nothing, so a held key survives.
pub fn set_dictation_hotkey(mode: u8) {
    if DICTATION_HOTKEY.swap(mode, Ordering::SeqCst) == mode {
        return;
    }
    #[cfg(windows)]
    {
        HOTKEY_DOWN.store(false, Ordering::SeqCst);
        HOTKEY_GEN.fetch_add(1, Ordering::SeqCst);
        // A take under way would wait for a key-up that no longer counts.
        if HOTKEY_ACTIVE.swap(false, Ordering::SeqCst) {
            emit_dictation_hotkey("stop", false);
        }
    }
}

/// A mouse button or wheel while the shortcut is held: it was Ctrl+click or
/// Ctrl+scroll, not talking. A pending hold is dropped, a started take cancelled.
#[cfg(windows)]
fn dictation_mouse() {
    if !HOTKEY_DOWN.load(Ordering::Relaxed) && !HOTKEY_ACTIVE.load(Ordering::Relaxed) {
        return;
    }
    HOTKEY_GEN.fetch_add(1, Ordering::SeqCst);
    if HOTKEY_ACTIVE.swap(false, Ordering::SeqCst) {
        emit_dictation_hotkey("cancel", false);
    }
}

/// Right Alt let go on its own opens the menu bar in most Windows programs,
/// and the typed words would then pick menu items. A press of an unassigned
/// key while Alt is still down (0xE8) makes the release a chord instead.
#[cfg(windows)]
fn mask_alt_menu() {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };
    let key = |flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0xE8),
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: crate::desktop::INJECTED_TAG,
            },
        },
    };
    let inputs = [key(KEYBD_EVENT_FLAGS(0)), key(KEYEVENTF_KEYUP)];
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
}

#[cfg(windows)]
fn emit_dictation_hotkey(action: &'static str, external: bool) {
    let Some(app) = APP.get() else {
        return;
    };
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("dictation-hotkey".to_string())
        .spawn(move || {
            use tauri::Emitter;
            let _ = app.emit(
                "dictation://hotkey",
                serde_json::json!({ "action": action, "external": external }),
            );
        });
}

/// The pane's view is gone; stop treating its window as a target.
pub fn forget() {
    PANE_HWND.store(0, Ordering::SeqCst);
}

/// A person pressed Escape in the page: pause the run, once. Returns true
/// when this event won the claim, so the diagnostics can attribute it.
fn note_human_input() -> bool {
    // Only the pane's live page counts. The check is lock-free on purpose: it
    // runs on the thread the operating system hands input to, so nothing here
    // can wait on a lock - in particular not on a Tauri call or the view
    // manager.
    if !crate::pane::is_live() {
        return false;
    }
    if !crate::pane::claim_takeover() {
        return false;
    }
    let Some(app) = APP.get() else {
        return false;
    };
    let app = app.clone();
    // The input thread must return immediately; whatever hides the overlay or
    // tells the pane may take a moment.
    let _ = std::thread::Builder::new()
        .name("takeover".to_string())
        .spawn(move || crate::pane::announce_takeover(&app));
    true
}

/// Whether one of our windows is foreground, so a stray global event does not
/// hand the pane over while the user is working somewhere else.
#[cfg(windows)]
fn ours_is_foreground() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_invalid() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(foreground, Some(&mut pid));
        pid == std::process::id()
    }
}

/// Whether the pane's window holds keyboard focus.
#[cfg(windows)]
fn pane_has_focus() -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, IsChild, GUITHREADINFO,
    };

    let pane = PANE_HWND.load(Ordering::SeqCst);
    if pane == 0 {
        return false;
    }
    #[allow(clippy::needless_update)]
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let thread = GetWindowThreadProcessId(GetForegroundWindow(), None);
        if GetGUIThreadInfo(thread, &mut info).is_err() {
            return false;
        }
        let focus = info.hwndFocus;
        if focus.is_invalid() {
            return false;
        }
        let pane = HWND(pane as *mut _);
        focus == pane || IsChild(pane, focus).as_bool()
    }
}

/// Encode a name as a null-terminated wide string for the window APIs.
#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The thread that owns the hidden window: register both raw-input devices,
/// then pump the queue they post WM_INPUT to.
#[cfg(windows)]
fn watch_loop() {
    use windows::Win32::Foundation::HINSTANCE;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage, MSG, WH_KEYBOARD_LL,
    };

    let module = unsafe { GetModuleHandleW(None) }
        .ok()
        .map(|module| HINSTANCE(module.0));
    let Some(module) = module else {
        crate::startup_log("input-watch: no module handle for its hidden window");
        return;
    };
    if let Err(error) = register_raw_input(module) {
        crate::startup_log(&format!("input-watch: raw input is unavailable ({error})"));
        return;
    }
    // Escape has to stop a full-potential run no matter which window is in
    // front, and it has to tell the app's own synthetic Escape from the user's.
    // Raw Input carries no such signal; the low-level hook does, so it watches
    // exactly that one key while raw input keeps watching everything else.
    match unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0) } {
        Ok(_) => {
            if crate::startup_logging() {
                eprintln!("[input-watch] escape hook installed");
            }
        }
        Err(error) => crate::startup_log(&format!(
            "input-watch: the escape hook is unavailable ({error})"
        )),
    }
    if crate::startup_logging() {
        eprintln!("[input-watch] raw input registered");
    }

    // The hidden window gave this thread its message queue, so a phone
    // session's note can be posted from here on; a session already live
    // before that is picked up by the first sync.
    WATCH_THREAD.store(unsafe { GetCurrentThreadId() }, Ordering::SeqCst);
    let mut mouse_hook = None;
    sync_mouse_hook(&mut mouse_hook);

    let mut message = MSG::default();
    while unsafe { GetMessageW(&mut message, None, 0, 0) }.as_bool() {
        if message.hwnd.is_invalid() && message.message == WM_PHONE {
            sync_mouse_hook(&mut mouse_hook);
            continue;
        }
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

/// The mouse hook is up exactly while a phone session is: every mouse event
/// on the machine passes through it, so it is never left installed for nothing.
#[cfg(windows)]
fn sync_mouse_hook(hook: &mut Option<windows::Win32::UI::WindowsAndMessaging::HHOOK>) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowsHookExW, UnhookWindowsHookEx, WH_MOUSE_LL,
    };
    let want = crate::phone_control::holding();
    if want && hook.is_none() {
        match unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), None, 0) } {
            Ok(installed) => *hook = Some(installed),
            Err(error) => crate::startup_log(&format!(
                "input-watch: the phone's mouse hook is unavailable ({error})"
            )),
        }
    } else if !want {
        if let Some(installed) = hook.take() {
            let _ = unsafe { UnhookWindowsHookEx(installed) };
        }
    }
}

/// The real mouse during a phone session. Input the app sent (the phone's own
/// taps) is marked injected or carries the app's tag; anything else is the
/// person at the desk.
#[cfg(windows)]
unsafe extern "system" fn mouse_hook(
    code: i32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HC_ACTION, LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED, MSLLHOOKSTRUCT,
    };

    if code == HC_ACTION as i32 && lparam.0 != 0 && crate::phone_control::holding() {
        let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
        let injected = info.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) != 0
            || info.dwExtraInfo == crate::desktop::INJECTED_TAG;
        // The cursor snap after an injected move may arrive unflagged; the
        // grace window keeps the phone's own drag from pausing itself.
        if !injected && !crate::desktop::injected_recently() {
            phone_mouse();
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Create the invisible window that receives WM_INPUT and register the
/// keyboard and mouse for it, even while it is not the foreground window.
#[cfg(windows)]
fn register_raw_input(
    module: windows::Win32::Foundation::HINSTANCE,
) -> windows::core::Result<()> {
    use windows::Win32::UI::Input::{RegisterRawInputDevices, RAWINPUTDEVICE, RIDEV_INPUTSINK};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, RegisterClassW, WINDOW_EX_STYLE, WNDCLASSW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_POPUP,
    };

    let class_name = wide("horma-input-watch");
    let window_name = wide("Hormachuelos input watch");
    #[allow(clippy::needless_update)]
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: module,
        lpszClassName: windows::core::PCWSTR(class_name.as_ptr()),
        ..Default::default()
    };
    // "Class already exists" is fine: the class lives as long as the process
    // and only one watch thread is ever started.
    unsafe { RegisterClassW(&class) };

    let window = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0),
            windows::core::PCWSTR(class_name.as_ptr()),
            windows::core::PCWSTR(window_name.as_ptr()),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(module),
            None,
        )
    }?;

    // Usage page 1 is the generic desktop controls; usage 6 is the keyboard,
    // usage 2 the mouse. INPUTSINK delivers both regardless of focus.
    let devices = [
        RAWINPUTDEVICE {
            usUsagePage: 0x01,
            usUsage: 0x06,
            dwFlags: RIDEV_INPUTSINK,
            hwndTarget: window,
        },
        RAWINPUTDEVICE {
            usUsagePage: 0x01,
            usUsage: 0x02,
            dwFlags: RIDEV_INPUTSINK,
            hwndTarget: window,
        },
    ];
    unsafe { RegisterRawInputDevices(&devices, std::mem::size_of::<RAWINPUTDEVICE>() as u32) }
}

/// The hidden window's procedure: only WM_INPUT matters, everything else goes
/// back to the default handling.
#[cfg(windows)]
unsafe extern "system" fn window_proc(
    hwnd: windows::Win32::Foundation::HWND,
    message: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::{DefWindowProcW, WM_INPUT};

    if message == WM_INPUT {
        handle_raw_input(windows::Win32::UI::Input::HRAWINPUT(lparam.0 as *mut _));
    }
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}

/// What a person just did to a full-potential run: pressed Escape. It is
/// handed to a worker, because the input thread must never wait on anything -
/// least of all on the run that is being stopped.
enum DesktopAction {
    /// Escape: stop the run this instant.
    Panic,
}

fn spawn_desktop_action(action: DesktopAction) {
    let Some(app) = APP.get() else {
        return;
    };
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("desktop-handover".to_string())
        .spawn(move || match action {
            DesktopAction::Panic => crate::desktop::panic_stop(&app),
        });
}

/// The one low-level hook the app installs: Escape. Windows calls it on the
/// thread that installed it - the watch thread, which already pumps messages -
/// so it returns immediately and lets the worker do the stopping. A key the
/// app itself pushed is marked injected, and one carrying the app's own tag is
/// skipped too, so pressing Escape through a desktop tool never stops the very
/// run that asked for it.
#[cfg(windows)]
unsafe extern "system" fn keyboard_hook(
    code: i32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HC_ACTION, KBDLLHOOKSTRUCT, LLKHF_INJECTED, WM_KEYDOWN, WM_KEYUP,
        WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    if code == HC_ACTION as i32 && lparam.0 != 0 {
        let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        let msg = wparam.0 as u32;
        let pressed = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
        let released = msg == WM_KEYUP || msg == WM_SYSKEYUP;
        let mine = (info.flags & LLKHF_INJECTED).0 != 0
            || info.dwExtraInfo == crate::desktop::INJECTED_TAG;

        if !mine && (pressed || released) {
            let vk = info.vkCode;
            if vk == 0xA2 || vk == 0xA3 {
                CTRL_DOWN.store(pressed, Ordering::Relaxed);
            } else if vk == 0xA0 || vk == 0xA1 {
                SHIFT_DOWN.store(pressed, Ordering::Relaxed);
            }

            // 0x1B is Escape: stops desktop automation, phone control, or active hotkey dictation.
            if pressed && vk == 0x1B {
                if crate::phone_control::holding() {
                    phone_escape();
                }
                if crate::desktop::engaged() {
                    spawn_desktop_action(DesktopAction::Panic);
                }
                if HOTKEY_ACTIVE.swap(false, Ordering::SeqCst) {
                    HOTKEY_DOWN.store(false, Ordering::SeqCst);
                    HOTKEY_GEN.fetch_add(1, Ordering::SeqCst);
                    emit_dictation_hotkey("cancel", false);
                }
            }

            let mode = DICTATION_HOTKEY.load(Ordering::Relaxed);
            if mode == 1 || mode == 2 {
                let target_vk = if mode == 1 { 0xA3 } else { 0xA5 };
                if vk == target_vk {
                    if pressed {
                        if !HOTKEY_DOWN.swap(true, Ordering::SeqCst) {
                            let generation = HOTKEY_GEN.fetch_add(1, Ordering::SeqCst) + 1;
                            let _ = std::thread::Builder::new()
                                .name("dictation-hold".to_string())
                                .spawn(move || {
                                    // Brief hold avoids hijacking quick Right-Ctrl/Alt chords.
                                    std::thread::sleep(std::time::Duration::from_millis(220));
                                    if HOTKEY_DOWN.load(Ordering::SeqCst)
                                        && HOTKEY_GEN.load(Ordering::SeqCst) == generation
                                        && DICTATION_HOTKEY.load(Ordering::SeqCst) == mode
                                        && !HOTKEY_ACTIVE.swap(true, Ordering::SeqCst)
                                    {
                                        if mode == 2 {
                                            mask_alt_menu();
                                        }
                                        emit_dictation_hotkey("start", !ours_is_foreground());
                                    }
                                });
                        }
                    } else {
                        HOTKEY_DOWN.store(false, Ordering::SeqCst);
                        HOTKEY_GEN.fetch_add(1, Ordering::SeqCst);
                        if HOTKEY_ACTIVE.swap(false, Ordering::SeqCst) {
                            emit_dictation_hotkey("stop", false);
                        }
                    }
                } else if pressed && HOTKEY_DOWN.load(Ordering::Relaxed) && !HOTKEY_ACTIVE.load(Ordering::Relaxed) {
                    // Any companion key (e.g. RightCtrl+C) cancels the pending hold timer.
                    HOTKEY_GEN.fetch_add(1, Ordering::SeqCst);
                }
            } else if mode == 3 {
                if pressed
                    && vk == 0x20
                    && CTRL_DOWN.load(Ordering::Relaxed)
                    && SHIFT_DOWN.load(Ordering::Relaxed)
                {
                    if !HOTKEY_ACTIVE.swap(true, Ordering::SeqCst) {
                        emit_dictation_hotkey("start", !ours_is_foreground());
                    }
                    return LRESULT(1);
                }
                if released
                    && HOTKEY_ACTIVE.load(Ordering::Relaxed)
                    && (vk == 0x20 || vk == 0xA0 || vk == 0xA1 || vk == 0xA2 || vk == 0xA3)
                    && HOTKEY_ACTIVE.swap(false, Ordering::SeqCst)
                {
                    emit_dictation_hotkey("stop", false);
                }
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Read one raw-input packet and route it by device type.
#[cfg(windows)]
fn handle_raw_input(input: windows::Win32::UI::Input::HRAWINPUT) {
    use windows::Win32::UI::Input::{
        GetRawInputData, RAWINPUT, RAWINPUTHEADER, RID_INPUT, RIM_TYPEKEYBOARD, RIM_TYPEMOUSE,
    };

    // The struct itself is the largest packet that can arrive (keyboard or
    // mouse), and its alignment keeps the pointer cast below sound.
    let mut buffer = std::mem::MaybeUninit::<RAWINPUT>::uninit();
    let mut size = std::mem::size_of::<RAWINPUT>() as u32;
    let header_size = std::mem::size_of::<RAWINPUTHEADER>() as u32;
    let read = unsafe {
        GetRawInputData(
            input,
            RID_INPUT,
            Some(buffer.as_mut_ptr().cast()),
            &mut size,
            header_size,
        )
    };
    if read == 0 || read == u32::MAX {
        return;
    }
    let raw = unsafe { buffer.assume_init_ref() };
    if raw.header.dwType == RIM_TYPEKEYBOARD.0 {
        let keyboard = unsafe { raw.data.keyboard };
        note_keyboard(&keyboard);
    } else if raw.header.dwType == RIM_TYPEMOUSE.0 {
        let mouse = unsafe { raw.data.mouse };
        note_mouse(&mouse);
    }
}

/// A raw keyboard packet can report a key going down or up; only downs count.
#[cfg(windows)]
fn note_keyboard(keyboard: &windows::Win32::UI::Input::RAWKEYBOARD) {
    use windows::Win32::UI::WindowsAndMessaging::{WM_KEYDOWN, WM_SYSKEYDOWN};

    // 0xFF is VK_NONE, the placeholder for events that carry no key.
    if keyboard.VKey == 0 || keyboard.VKey == 0xFF {
        return;
    }
    if keyboard.Message != WM_KEYDOWN && keyboard.Message != WM_SYSKEYDOWN {
        return;
    }
    KB_CALLS.fetch_add(1, Ordering::Relaxed);
    // The hook above is the sure path; this one covers a system where the
    // lone hook is never called.
    if keyboard.VKey == 0x1B
        && crate::phone_control::holding()
        && keyboard.ExtraInformation as usize != crate::desktop::INJECTED_TAG
        && !crate::desktop::injected_recently()
    {
        phone_escape();
    }
    // Full-potential computer use drives the whole PC, so a real Escape
    // anywhere stops the run - and the app's own tagged input never does.
    // Every other key leaves the run alone. The hook above catches Escape even
    // while the app is mid-typing, where this grace window would hide it.
    if crate::desktop::engaged() {
        if keyboard.VKey == 0x1B
            && keyboard.ExtraInformation as usize != crate::desktop::INJECTED_TAG
            && !crate::desktop::injected_recently()
        {
            spawn_desktop_action(DesktopAction::Panic);
            KB_CLAIMS.fetch_add(1, Ordering::Relaxed);
        }
        return;
    }
    if crate::startup_logging() {
        eprintln!(
            "[input-watch] keydown vk={:#x} fg={} focus={}",
            keyboard.VKey,
            ours_is_foreground(),
            pane_has_focus()
        );
    }
    // In the pane, Escape parks the run; other keys do not.
    if keyboard.VKey == 0x1B && ours_is_foreground() && pane_has_focus() && note_human_input() {
        KB_CLAIMS.fetch_add(1, Ordering::Relaxed);
    }
}

/// A raw mouse packet can carry button downs, wheel turns, or pure movement.
/// None of them interrupts the AI any more - only Escape does - so the mouse
/// is only counted, for the startup log.
#[cfg(windows)]
fn note_mouse(mouse: &windows::Win32::UI::Input::RAWMOUSE) {
    use windows::Win32::UI::WindowsAndMessaging::{
        RI_MOUSE_BUTTON_4_DOWN, RI_MOUSE_BUTTON_5_DOWN, RI_MOUSE_HWHEEL, RI_MOUSE_LEFT_BUTTON_DOWN,
        RI_MOUSE_MIDDLE_BUTTON_DOWN, RI_MOUSE_RIGHT_BUTTON_DOWN, RI_MOUSE_WHEEL,
    };

    let flags = unsafe { mouse.Anonymous.Anonymous.usButtonFlags } as u32;
    let clicking = flags
        & (RI_MOUSE_LEFT_BUTTON_DOWN
            | RI_MOUSE_RIGHT_BUTTON_DOWN
            | RI_MOUSE_MIDDLE_BUTTON_DOWN
            | RI_MOUSE_BUTTON_4_DOWN
            | RI_MOUSE_BUTTON_5_DOWN
            | RI_MOUSE_WHEEL
            | RI_MOUSE_HWHEEL);
    if clicking == 0 {
        return;
    }
    MB_CALLS.fetch_add(1, Ordering::Relaxed);
    if mouse.ulExtraInformation as usize != crate::desktop::INJECTED_TAG {
        dictation_mouse();
    }
}

/// Report what the watch thread has seen every few seconds, for the startup
/// log that HORMA_STARTUP_LOG=1 asks for.
#[cfg(windows)]
fn diag_loop() {
    loop {
        std::thread::sleep(std::time::Duration::from_secs(5));
        if crate::startup_logging() {
            eprintln!(
                "[input-watch] seen kb={} mb={} kb-claims={} mb-claims={}",
                KB_CALLS.load(Ordering::SeqCst),
                MB_CALLS.load(Ordering::SeqCst),
                KB_CLAIMS.load(Ordering::SeqCst),
                MB_CLAIMS.load(Ordering::SeqCst),
            );
        }
    }
}

/// On an X desktop or a Mac the thread's one job is Escape: it stops a
/// full-potential run from anywhere, and the app's own Escape never does.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn watch_loop() {
    crate::desktop::watch_escape(|| {
        if crate::phone_control::holding() {
            phone_escape();
        }
        if crate::desktop::engaged() {
            spawn_desktop_action(DesktopAction::Panic);
        }
    });
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn watch_loop() {}

#[cfg(not(windows))]
fn diag_loop() {}
