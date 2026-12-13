//! "Full potential" computer use: the app's own hands on the whole PC.
//!
//! The preview window stays the safe default - the agent drives the software's
//! own browser pane and nothing else. This module is the other half of the
//! promise: the real pointer moves, real clicks land, real keys are pressed,
//! anywhere on the machine. It only runs when the user turned full potential on
//! (the one-time card, or the Settings row) *and* the process holds
//! administrator rights, because Windows silently blocks synthetic input into
//! elevated windows unless the sender is elevated too.
//!
//! Everything is visible on purpose. A gradient frame marks the screen while
//! the app has the wheel - one frame per screen when the desk holds several -
//! the software's own white pointer glides to each target, and the user can
//! take the machine back at any moment: Esc stops the run, and any real mouse
//! or keyboard input hands the wheel straight back (every event this module
//! injects is tagged, so it never mistakes its own hands for the user's).
//!
//! Coordinates: the model reads them off the picture the app took
//! (`take_screenshot` with `target: "screen"`). That look is remembered here,
//! and every desktop_* call maps its numbers back through the same look, so
//! the numbers on the screen are the numbers in the tool call. When monitors
//! change, the next look replaces the mapping.
//!
//! Speed comes from not needing the picture at all where words will do. The
//! tools can name a screen (`desktop_screens`), name a window
//! (`desktop_windows`, `desktop_focus`), start a program and hear its window
//! (`desktop_launch`), wait for something to actually change (`desktop_wait`),
//! and every action reports what it produced - the window in front, the screen
//! the pointer is on, and whether the screen changed at all - so a run stops
//! hunting for what it just did. While the app's own window is in the way of a
//! look, it steps aside and comes back when the run lets go.

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use crate::tools::ToolRunContext;

/// How wide a screen look comes back by default. Pixels are the slowest thing
/// a run carries - the capture is encoded, uploaded and read by the model on
/// every look - and a picture's cost grows with its area. 1280 wide keeps
/// ordinary text legible on a 1080p or 1440p screen while cutting upload and
/// vision tokens significantly; a `region` close-up is the sharp look when
/// small print matters.
pub const SCREEN_LOOK_WIDTH: u32 = 1_280;

/// The overlay window's label, and the page it shows.
pub const OVERLAY_LABEL: &str = "cu-overlay";

/// The tag every synthetic event carries. The raw-input watcher reads it back
/// and ignores those events, so the app's own clicks are never mistaken for
/// the user taking the wheel.
#[cfg(windows)]
pub const INJECTED_TAG: usize = 0x484F_524D; // "HORM"

/// The app has the wheel right now: the frame is on screen and the pointer is
/// the software's own.
static ENGAGED: AtomicBool = AtomicBool::new(false);
/// The overlay page has loaded, so the app's pointer is actually drawn.
static READY: AtomicBool = AtomicBool::new(false);
/// The user touched the machine during this run. Driving stops for the rest of
/// it; a fresh message starts a fresh run.
static TAKEN_OVER: AtomicBool = AtomicBool::new(false);
/// The overlay window's native handle, so input aimed at it is never refused
/// as "one of our own windows" (the frame is click-through on purpose).
static OVERLAY_HWND: AtomicIsize = AtomicIsize::new(0);
/// Pulse counter the overlay watches to draw the ripple under each click.
static CLICKS: AtomicU64 = AtomicU64::new(0);
/// When the last synthetic event went out, for the takeover grace window.
static LAST_INJECT: Mutex<Option<std::time::Instant>> = Mutex::new(None);
static CLICK_AT: Mutex<(f64, f64)> = Mutex::new((0.0, 0.0));
/// The screen the last look saw, and how its pixels map back to the desktop.
static LOOK: Mutex<Option<Look>> = Mutex::new(None);
/// The full look the latest close-ups were cut from; empty after any other look.
static PARENT_LOOK: Mutex<Option<Look>> = Mutex::new(None);
/// The window in front when this run last looked or acted: (run, window, app,
/// title). Dec 9: Paint was brought forward, the user switched to the Claude
/// app, and eight seconds later a sequence meant for Paint clicked Claude's
/// sidebar and pressed Ctrl+A and Delete there.
static LAST_FRONT: Mutex<Option<(u64, isize, String, String)>> = Mutex::new(None);
/// A small grey copy of the last look, so a later action can answer "has
/// anything on that screen actually changed?" without paying for a whole
/// picture. It is what makes a blind `ok` a verifiable one.
static LOOK_THUMB: Mutex<Option<Thumb>> = Mutex::new(None);
/// The app's own window was hidden to get it out of the agent's way; it comes
/// back the moment the run lets go of the machine.
static APP_HIDDEN: AtomicBool = AtomicBool::new(false);
/// Where the overlay window sits, and its scale factor.
static OVERLAY_GEOM: Mutex<Option<Geom>> = Mutex::new(None);
static VIRTUAL: Mutex<Option<Rect>> = Mutex::new(None);
/// Linux: X cannot keep a window out of a capture, so the frame's page is
/// asked to clear itself for the instant of a shot, and counts each time it
/// has (`grab`).
static QUIET: AtomicBool = AtomicBool::new(false);
static QUIET_DONE: AtomicU64 = AtomicU64::new(0);


/// The picture the model last looked at, and how its pixels map back to the
/// desktop: where the picture starts, how much desk it covers, and how big the
/// picture itself came back.
#[derive(Clone, Debug)]
struct Look {
    source: String,
    label: String,
    origin_x: i32,
    origin_y: i32,
    screen_w: u32,
    screen_h: u32,
    image_w: u32,
    image_h: u32,
}

/// One screen's rectangle in desk pixels: what `image_rect_of` places inside a
/// picture that covers more than one screen.
#[derive(Clone, Debug)]
struct LookScreen {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

/// A screen as the tools name it: the number to pass as `screen`, the id the
/// monitor itself carries, and where it sits on the desk.
#[derive(Clone, Debug)]
struct Screen {
    number: usize,
    id: u32,
    label: String,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    primary: bool,
    scale: f64,
}

impl Screen {
    fn look_screen(&self) -> LookScreen {
        LookScreen {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x as f64
            && y >= self.y as f64
            && x < self.x as f64 + self.w as f64
            && y < self.y as f64 + self.h as f64
    }
}

/// A tiny grey copy of one look's picture: enough cells to tell a new window,
/// a menu or a page change from a blinking caret.
#[derive(Clone, Debug)]
struct Thumb {
    source: String,
    origin_x: i32,
    origin_y: i32,
    screen_w: u32,
    screen_h: u32,
    gray: Vec<u8>,
}

/// The change check's grid. 96x54 covers small toolbar toggles and thin Paint
/// strokes while remaining cheap to resize and compare.
const THUMB_W: u32 = 96;
const THUMB_H: u32 = 54;

/// One open window, as the tools name it: a title to match on, the app behind
/// it, where it sits on the desk, and whether it is the one in front.
#[derive(Clone, Debug)]
struct WindowEntry {
    hwnd: isize,
    title: String,
    app: String,
    /// One of the software's own windows: the agent never drives those.
    own: bool,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    minimized: bool,
    /// Filling its screen ("zoomed" in Windows' own words).
    maximized: bool,
    focused: bool,
    covered_by_other: bool,
}

impl Look {
    fn scale(&self) -> f64 {
        if self.image_w == 0 {
            1.0
        } else {
            self.screen_w as f64 / self.image_w as f64
        }
    }

    /// A point in the picture's pixels -> a point on the desktop.
    fn to_screen(&self, x: f64, y: f64) -> (f64, f64) {
        let scale = self.scale();
        (self.origin_x as f64 + x * scale, self.origin_y as f64 + y * scale)
    }

    /// A point on the desktop -> the picture's pixels.
    fn to_image(&self, x: i32, y: i32) -> (f64, f64) {
        let scale = self.scale().max(0.0001);
        (
            (x as f64 - self.origin_x as f64) / scale,
            (y as f64 - self.origin_y as f64) / scale,
        )
    }

    /// One screen's rectangle inside this picture, in picture pixels: what the
    /// model needs to know when several screens share one image.
    fn image_rect_of(&self, screen: &LookScreen) -> (i32, i32, i32, i32) {
        let (x, y) = self.to_image(screen.x, screen.y);
        let (ex, ey) = self.to_image(screen.x + screen.w as i32, screen.y + screen.h as i32);
        (x.round() as i32, y.round() as i32, ex.round() as i32, ey.round() as i32)
    }
}

#[derive(Clone, Copy, Debug)]
struct Geom {
    origin_x: i32,
    origin_y: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Rect {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

/// The app's own data folder, shared with the elevation state machine.
fn data_dir() -> PathBuf {
    crate::control::data_dir()
}

fn cursor_marker() -> PathBuf {
    data_dir().join("cursor-hidden")
}

/// The pixel size a screen recording of this monitor captures.
///
/// The desktop reports a logical size, which a display set to 125% or 150%
/// shrinks by that factor; `ddagrab` captures the real pixels. The film path
/// needs the second figure to size the take and crop the taskbar, so it is
/// worked out here once rather than in prose. A scale factor that is missing or
/// nonsense leaves the logical size alone, so a screen never reports a
/// zero-pixel recording.
fn capture_pixels(w: u32, h: u32, scale: f64) -> (u32, u32) {
    if !scale.is_finite() || scale <= 0.0 {
        return (w, h);
    }
    (
        ((w as f64) * scale).round().max(1.0) as u32,
        ((h as f64) * scale).round().max(1.0) as u32,
    )
}

/// Where the frame goes: the whole desk, or on a Mac the screen the pointer is
/// on. macOS gives every screen its own Spaces by default, and a window that
/// spans two then shows on one only - so there the frame follows the AI.
fn frame_bounds() -> Rect {
    #[cfg(target_os = "macos")]
    if let Ok(screens) = screens() {
        let (x, y) = cursor_position();
        let under = screens.iter().find(|(_, screen)| {
            x >= screen.x && y >= screen.y && x < screen.x + screen.w as i32 && y < screen.y + screen.h as i32
        });
        if let Some((_, screen)) = under.or_else(|| screens.iter().find(|(_, screen)| screen.primary)) {
            return Rect {
                x: screen.x,
                y: screen.y,
                w: screen.w,
                h: screen.h,
            };
        }
    }
    virtual_bounds()
}

/// The whole virtual desktop: every monitor, side by side.
fn virtual_bounds() -> Rect {
    if let Some(rect) = *VIRTUAL.lock().unwrap() {
        return rect;
    }
    let rect = probe_virtual();
    *VIRTUAL.lock().unwrap() = Some(rect);
    rect
}

/// Measure the desk again from scratch. Called before a look, so a monitor
/// plugged in mid-session shows up without waiting for a restart.
fn refresh_virtual() -> Rect {
    let rect = probe_virtual();
    *VIRTUAL.lock().unwrap() = Some(rect);
    rect
}

fn probe_virtual() -> Rect {
    match xcap::Monitor::all() {
        Ok(monitors) if !monitors.is_empty() => {
            let mut left = i32::MAX;
            let mut top = i32::MAX;
            let mut right = i32::MIN;
            let mut bottom = i32::MIN;
            for monitor in &monitors {
                let x = monitor.x().unwrap_or(0);
                let y = monitor.y().unwrap_or(0);
                let w = monitor.width().unwrap_or(0) as i32;
                let h = monitor.height().unwrap_or(0) as i32;
                left = left.min(x);
                top = top.min(y);
                right = right.max(x + w);
                bottom = bottom.max(y + h);
            }
            Rect {
                x: left,
                y: top,
                w: (right - left).max(1) as u32,
                h: (bottom - top).max(1) as u32,
            }
        }
        _ => Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        },
    }
}

/// Every screen, named and placed. Capture handles come along, because a look
/// needs the monitor itself, not just its description.
fn screens() -> Result<Vec<(xcap::Monitor, Screen)>> {
    let monitors = xcap::Monitor::all().map_err(|error| anyhow::anyhow!(error.to_string()))?;
    if monitors.is_empty() {
        bail!("this PC reports no screens to capture");
    }
    Ok(monitors
        .into_iter()
        .enumerate()
        .map(|(index, monitor)| {
            let info = Screen {
                number: index + 1,
                id: monitor.id().unwrap_or(index as u32),
                label: crate::screen::monitor_label_for(index, &monitor),
                x: monitor.x().unwrap_or(0),
                y: monitor.y().unwrap_or(0),
                w: monitor.width().unwrap_or(0),
                h: monitor.height().unwrap_or(0),
                primary: monitor.is_primary().unwrap_or(false),
                scale: monitor.scale_factor().unwrap_or(1.0) as f64,
            };
            (monitor, info)
        })
        .collect())
}

/// One line naming every screen, for every look's note and `desktop_screens`.
/// The model needs the whole layout in front of it to pick a screen to work on.
fn screens_note(screens: &[Screen]) -> String {
    screens
        .iter()
        .map(|screen| {
            format!(
                "{} \"{}\" {}x{} at ({}, {}){}",
                screen.number,
                screen.label,
                screen.w,
                screen.h,
                screen.x,
                screen.y,
                if screen.primary { " [main]" } else { "" }
            )
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// The descriptions alone, for the paths that only need names and rectangles.
fn screen_infos(screens: &[(xcap::Monitor, Screen)]) -> Vec<Screen> {
    screens.iter().map(|(_, screen)| screen.clone()).collect()
}

/// Which screen a desk point sits on.
fn screen_at<'a>(screens: &'a [Screen], x: f64, y: f64) -> Option<&'a Screen> {
    screens
        .iter()
        .find(|screen| screen.contains(x, y))
        .or_else(|| screens.iter().find(|screen| screen.primary))
}

#[cfg(windows)]
pub(crate) fn monitor_model(x: i32, y: i32, w: u32, h: u32) -> Option<String> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, DISPLAY_DEVICEW, HDC,
        HMONITOR, MONITORINFO, MONITORINFOEXW,
    };

    unsafe extern "system" fn collect(
        monitor: HMONITOR,
        _hdc: HDC,
        _clip: *mut windows::Win32::Foundation::RECT,
        data: LPARAM,
    ) -> BOOL {
        let list = &mut *(data.0 as *mut Vec<(windows::Win32::Foundation::RECT, [u16; 32])>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        let ok = unsafe {
            GetMonitorInfoW(monitor, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO)
        };
        if ok.as_bool() {
            list.push((info.monitorInfo.rcMonitor, info.szDevice));
        }
        BOOL(1)
    }

    let mut found: Vec<(windows::Win32::Foundation::RECT, [u16; 32])> = Vec::new();
    let ok = unsafe {
        EnumDisplayMonitors(
            None,
            None,
            Some(collect),
            LPARAM(&mut found as *mut _ as isize),
        )
    };
    if !ok.as_bool() {
        return None;
    }
    let device = found.into_iter().find(|(rect, _)| {
        rect.left == x
            && rect.top == y
            && (rect.right - rect.left) == w as i32
            && (rect.bottom - rect.top) == h as i32
    })?;
    let device = wide_text(&device.1);
    if device.is_empty() {
        return None;
    }
    let wide: Vec<u16> = device.encode_utf16().chain(std::iter::once(0)).collect();
    let mut display = DISPLAY_DEVICEW::default();
    display.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
    let ok = unsafe {
        EnumDisplayDevicesW(
            windows::core::PCWSTR(wide.as_ptr()),
            0,
            &mut display,
            0,
        )
    };
    if !ok.as_bool() {
        return None;
    }
    let model = wide_text(&display.DeviceString);
    let model = model.trim();
    // "Generic PnP Monitor" is Windows admitting it does not know; it tells the
    // user nothing, so it is treated as no name at all.
    if model.is_empty() || model.eq_ignore_ascii_case("Generic PnP Monitor") {
        None
    } else {
        Some(model.to_string())
    }
}

#[cfg(not(windows))]
pub(crate) fn monitor_model(_x: i32, _y: i32, _w: u32, _h: u32) -> Option<String> {
    None
}

/// Read a NUL-terminated UTF-16 buffer (a fixed-size Windows array) as text.
#[cfg(windows)]
pub(crate) fn wide_text(units: &[u16]) -> String {
    let end = units.iter().position(|unit| *unit == 0).unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end]).trim().to_string()
}

#[cfg(not(windows))]
pub(crate) fn wide_text(_units: &[u16]) -> String {
    String::new()
}

/// Whether the app may drive the whole PC: the user turned full potential on
/// and this copy has the hands for it.
pub fn full_potential(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    let state = app.state::<std::sync::Arc<crate::state::AppState>>();
    let enabled = state.settings.lock().unwrap().full_control;
    enabled && hands_ready()
}

/// Whether this copy can drive the machine: on Windows it must hold
/// administrator rights (Windows blocks input into elevated windows
/// otherwise); on Linux an X11 session, or a Wayland desktop that granted
/// remote control and a stop shortcut through its portals; on a Mac the user
/// must have granted Accessibility and Screen Recording.
pub fn hands_ready() -> bool {
    #[cfg(windows)]
    return crate::control::elevated();
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    return win::unavailable_reason().is_none();
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    return false;
}

/// Why the hands are missing when no consent can fix it, in words for the
/// user. None on Windows, where the answer is the consent dialog.
pub fn hands_missing() -> Option<String> {
    #[cfg(windows)]
    return None;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    return win::unavailable_reason();
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    return Some("full computer control is not available on this system yet".into());
}

/// Guard every desktop action runs behind.
fn require_power(ctx: &ToolRunContext) -> Result<()> {
    let Some(app) = ctx.app.as_ref() else {
        bail!("computer use needs the app window");
    };
    // The phone's hands and the AI's must never fight over one pointer.
    if crate::phone_control::holding() {
        bail!(
            "the owner is controlling this computer from their phone right now. Wait, or tell              them what you need."
        );
    }
    if !full_potential(app) {
        bail!(
            "computer use is set to the preview window only. Tell the user to turn on \
             Computer use full potential in Settings if they want the agent to use this PC."
        );
    }
    if taken_over() {
        bail!(
            "the user just took the mouse or keyboard. Stop driving the PC, say what you \
             found, and let them steer."
        );
    }
    Ok(())
}

// ── engagement ──────────────────────────────────────────────────────────────

pub fn engaged() -> bool {
    ENGAGED.load(Ordering::SeqCst)
}

pub fn taken_over() -> bool {
    TAKEN_OVER.load(Ordering::SeqCst)
}

/// A new run starts with a clean slate: the user's last takeover belongs to the
/// run it stopped.
pub fn begin_run() {
    TAKEN_OVER.store(false, Ordering::SeqCst);
}

/// The app takes the wheel: the frame goes up and the system cursor is hidden
/// in favour of the software's own pointer.
pub fn engage(app: &tauri::AppHandle) {
    if ENGAGED.swap(true, Ordering::SeqCst) {
        return;
    }
    // Esc must stop a run that is driving the PC even with no page open, so
    // the watcher starts the moment the wheel is taken, not when a pane shows.
    crate::inputwatch::ensure_started(app);
    ensure_overlay(app);
    show_overlay(app, true);
    if READY.load(Ordering::SeqCst) {
        hide_system_cursor();
    }
}

/// The app lets go: keys are released, the cursor comes back, the frame goes,
/// and the software's own window comes back if it stepped aside.
pub fn disengage(app: &tauri::AppHandle) {
    release_all();
    show_cursor_and_clear_marker();
    if ENGAGED.swap(false, Ordering::SeqCst) {
        show_overlay(app, false);
    }
    restore_app_window(app);
}

/// Esc: stop everything this instant. The run is cancelled and the wheel is
/// handed back before anything else happens.
pub fn panic_stop(app: &tauri::AppHandle) {
    disengage(app);
    use tauri::Manager;
    let state = app.state::<std::sync::Arc<crate::state::AppState>>();
    state.stop_all();
}

/// The process is going away: leave the machine exactly as it was found.
pub fn shutdown(app: &tauri::AppHandle) {
    disengage(app);
}

/// If an earlier run died while the cursor was hidden, put it back. Checked at
/// startup, before any window is shown.
pub fn restore_cursor_if_marked() {
    show_cursor_and_clear_marker();
}

// ── the overlay window ──────────────────────────────────────────────────────

/// Build the frame window, hidden. Called once the app knows full potential is
/// on; it stays for the life of the process and is only shown while engaged.
pub fn create_overlay(app: &tauri::AppHandle) {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return;
    }
    // An X desktop without a compositor cannot show a see-through window: the
    // frame would black out the screen. There the user keeps the real pointer
    // and Escape, with no frame.
    #[cfg(target_os = "linux")]
    if !win::composited() {
        crate::startup_log("computer-use frame: no compositor on this desktop, so no frame");
        return;
    }
    // A rebuilt frame must report in again before the system cursor may hide:
    // the signal belongs to the page that is on screen now.
    READY.store(false, Ordering::SeqCst);
    let rect = frame_bounds();
    let builder = WebviewWindowBuilder::new(
        app,
        OVERLAY_LABEL,
        WebviewUrl::App("overlay.html".into()),
    )
    .title("HORMACHUELOS computer use")
    .decorations(false)
    // On a Mac a clear window takes tauri's macos-private-api (Cargo.toml).
    .transparent(true);
    // A debug copy with its developer port open gives every window the same
    // start arguments, or WebView2 refuses this one.
    let builder = match crate::control::devtools_browser_args() {
        Some(args) => builder.additional_browser_args(&args),
        None => builder,
    };
    let built = builder
    .shadow(false)
    .resizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .focused(false)
    .focusable(false)
    .visible(false)
    .build();
    let window = match built {
        Ok(window) => window,
        Err(error) => {
            crate::startup_log(&format!("computer-use frame: could not be created ({error})"));
            return;
        }
    };
    place_frame(&window, rect);
    // GTK makes a window's X window only when it is first shown, and the
    // click-through request needs one (tao unwraps it and aborts the app), so
    // the hidden frame is given its X window now.
    #[cfg(target_os = "linux")]
    if let Ok(gtk_window) = window.gtk_window() {
        use gtk::prelude::WidgetExt;
        gtk_window.realize();
    }
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_always_on_top(true);
    // The AI may switch workspace (bringing a window forward does): the frame
    // follows, as a Mac's does across Spaces.
    #[cfg(target_os = "linux")]
    let _ = window.set_visible_on_all_workspaces(true);
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            OVERLAY_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
            // Keep the frame out of every capture: the model must see the
            // desktop itself, never its own decorations.
            use windows::Win32::UI::WindowsAndMessaging::{
                SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
            };
            let _ = unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) };
        }
    }
    // A frame built while the wheel is already held goes up on the spot. The
    // old code left that to the next engagement, and the engagement had
    // already happened - so a rebuilt frame could sit hidden for a whole run,
    // with the system cursor hidden too and no pointer anywhere.
    #[cfg(target_os = "linux")]
    CLICKS_PASS.store(false, Ordering::SeqCst);
    if frame_wanted() {
        let _ = window.show();
    }
    // Above the menu bar and the Dock, on every Space, out of every picture.
    // This runs on the main thread, which AppKit insists on.
    #[cfg(target_os = "macos")]
    if let Ok(ns_window) = window.ns_window() {
        win::raise_frame(ns_window as usize, frame_wanted());
    }
    crate::startup_log("computer-use frame: ready");
}

/// Put the frame exactly over the whole desk, in true screen pixels.
///
/// A window stretched across monitors with different scaling is resized by
/// Windows the moment it crosses onto the other one, which left the frame too
/// big or too small and drew one screen's outline over the next. Each place is
/// therefore read back and made again until the window really covers the desk.
fn place_frame(window: &tauri::WebviewWindow, rect: Rect) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            win::place_frame(hwnd.0 as isize, rect);
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = window.set_position(tauri::PhysicalPosition::new(rect.x, rect.y));
        let _ = window.set_size(tauri::PhysicalSize::new(rect.w, rect.h));
    }
    // A Mac's desk is in points, which are what tauri calls logical units.
    #[cfg(target_os = "macos")]
    {
        let _ = window.set_position(tauri::LogicalPosition::new(rect.x, rect.y));
        let _ = window.set_size(tauri::LogicalSize::new(rect.w, rect.h));
    }
    *OVERLAY_GEOM.lock().unwrap() = Some(Geom {
        origin_x: rect.x,
        origin_y: rect.y,
    });
}

/// The frame belongs on screen: the AI holds the wheel, or a phone does.
fn frame_wanted() -> bool {
    engaged() || crate::phone_control::holding()
}

/// Put the frame up (or take it down) for a phone session. The AI's own
/// engagement is not touched, so the system cursor stays visible: the person
/// at the desk watches the real pointer move under the phone's taps.
pub(crate) fn show_phone_frame(app: &tauri::AppHandle, visible: bool) {
    use tauri::Manager;
    if visible {
        ensure_overlay(app);
    } else if engaged() {
        // The AI took the wheel back in between; its frame stays.
        return;
    }
    show_overlay(app, visible);
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else {
        return;
    };
    #[cfg(windows)]
    if visible {
        if let Ok(hwnd) = window.hwnd() {
            win::raise_frame(hwnd.0 as isize);
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(ns_window) = window.ns_window() {
        let ns_window = ns_window as usize;
        let _ = app.run_on_main_thread(move || win::raise_frame(ns_window, frame_wanted()));
    }
    // X11 makes the frame click-through only by hand, and keep_overlay_up (which
    // does it for the AI) never runs for a phone: without this the full-screen
    // frame would catch every tap. The frame maps a moment after it is shown.
    #[cfg(target_os = "linux")]
    if visible {
        let deadline = std::time::Instant::now() + Duration::from_millis(1500);
        while !win::pass_clicks_through() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    let _ = window;
}

fn ensure_overlay(app: &tauri::AppHandle) {
    use tauri::Manager;
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return;
    }
    // Window creation belongs to the event loop; when this is already the main
    // thread the call is immediate, otherwise it is posted and done a moment
    // later. Either way the action itself never waits on it.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || create_overlay(&handle));
}

/// Linux: whether the frame on screen now has been made click-through yet.
#[cfg(target_os = "linux")]
static CLICKS_PASS: AtomicBool = AtomicBool::new(false);

fn show_overlay(app: &tauri::AppHandle, visible: bool) {
    use tauri::Manager;
    #[cfg(target_os = "linux")]
    CLICKS_PASS.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        if visible {
            // The desktop can change between runs - a monitor plugged in, a
            // resolution switched - so the frame is measured again each time it
            // goes up, and the pointer mapping is kept in step with it.
            place_frame(&window, frame_bounds());
            let _ = window.show();
        } else {
            let _ = window.hide();
        }
    }
}

/// The overlay page reports that it painted: only now can the system cursor go,
/// because until then the visible pointer is the only pointer there is.
pub fn mark_ready() {
    READY.store(true, Ordering::SeqCst);
    if engaged() {
        hide_system_cursor();
    }
}

/// The frame must never be off the screen or under another window while the
/// app drives this PC, because the software's pointer is the only pointer the
/// user has: the real one is hidden on purpose. Every call re-asserts it -
/// present, visible, and in the topmost band - which also heals the frame
/// after a window it was working in came to the front, or after the app's own
/// window stepped aside. If the frame cannot be up, the real cursor comes
/// back rather than leaving the user with no pointer at all.
fn keep_overlay_up(app: &tauri::AppHandle) {
    use tauri::Manager;
    if !engaged() {
        return;
    }
    if app.get_webview_window(OVERLAY_LABEL).is_none() {
        // Built on the main thread a moment from now, and it shows itself
        // then. Until it does, the user keeps their own pointer.
        ensure_overlay(app);
        show_cursor_and_clear_marker();
        return;
    }
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else {
        return;
    };
    if !window.is_visible().unwrap_or(false) {
        show_overlay(app, true);
    }
    // Re-placed on every action: a monitor rearranged or rescaled mid-run, or
    // Windows resizing the frame on its own, is healed before the next click.
    place_frame(&window, frame_bounds());
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            win::raise_frame(hwnd.0 as isize);
        }
    }
    // AppKit takes window changes from the main thread only; the window lives
    // as long as the app, so its pointer is still good when this runs.
    #[cfg(target_os = "macos")]
    if let Ok(ns_window) = window.ns_window() {
        let ns_window = ns_window as usize;
        // Checked again on the main thread: Esc may have taken the frame down
        // while this waited there.
        let _ = app.run_on_main_thread(move || {
            if engaged() {
                win::raise_frame(ns_window, true)
            }
        });
    }
    #[cfg(target_os = "linux")]
    {
        // A frame shown just now is mapped a moment later, and the click that
        // follows must not land on it: the first time, wait (briefly) for it.
        let first = !CLICKS_PASS.swap(true, Ordering::SeqCst);
        let deadline = std::time::Instant::now() + Duration::from_millis(600);
        while !win::pass_clicks_through() && first && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    let up = window.is_visible().unwrap_or(false);
    if up && READY.load(Ordering::SeqCst) {
        hide_system_cursor();
    } else {
        // No frame, no software pointer: the user keeps their own one.
        show_cursor_and_clear_marker();
    }
}

/// What the overlay needs every few frames: where the pointer is (in its own
/// pixels) and whether a click just landed.
pub fn cursor_state() -> Value {
    let (x, y) = cursor_position();
    let geom = *OVERLAY_GEOM.lock().unwrap();
    // Screen pixels from the frame's corner. The page divides by its own
    // devicePixelRatio: the one scale that is always right for the window it
    // is drawn in, whichever monitor Windows counts the frame as being on.
    let (cx, cy) = match geom {
        Some(geom) => (
            x as f64 - geom.origin_x as f64,
            y as f64 - geom.origin_y as f64,
        ),
        None => (x as f64, y as f64),
    };
    let (click_x, click_y) = *CLICK_AT.lock().unwrap();
    let (rx, ry) = match geom {
        Some(geom) => (click_x - geom.origin_x as f64, click_y - geom.origin_y as f64),
        None => (click_x, click_y),
    };
    json!({
        "engaged": engaged(),
        "x": cx,
        "y": cy,
        "clicks": CLICKS.load(Ordering::SeqCst),
        "clickX": rx,
        "clickY": ry,
        "quiet": QUIET.load(Ordering::SeqCst),
        // The banner a phone session shows instead of the AI's pill.
        "phone": crate::phone_control::banner(),
    })
}

/// Watch for the user's Escape on an X desktop or a Mac (inputwatch's thread).
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn watch_escape(on_escape: impl Fn()) {
    win::watch_escape(on_escape)
}

/// The frame page has cleared itself for a capture (`grab`).
pub fn mark_quiet() {
    QUIET_DONE.fetch_add(1, Ordering::SeqCst);
}

/// Capture one monitor. Windows keeps the frame out of every capture itself;
/// X cannot, so on Linux the frame's page clears itself for the instant of the
/// shot and comes straight back - the model must see the desk, not the sign.
/// A Mac does the same: the frame asks to be left out of pictures, but newer
/// macOS versions stopped honouring that for some ways of taking them.
fn grab(monitor: &xcap::Monitor) -> Result<image::RgbaImage> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let quiet = engaged() && READY.load(Ordering::SeqCst);
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if quiet {
        let before = QUIET_DONE.load(Ordering::SeqCst);
        QUIET.store(true, Ordering::SeqCst);
        let deadline = std::time::Instant::now() + Duration::from_millis(400);
        while QUIET_DONE.load(Ordering::SeqCst) == before && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        // One more frame for the compositor to draw the desk without it.
        std::thread::sleep(Duration::from_millis(35));
    }
    let frame = monitor
        .capture_image()
        .map_err(|error| anyhow::anyhow!(error.to_string()));
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if quiet {
        QUIET.store(false, Ordering::SeqCst);
    }
    frame
}

/// Where each screen sits inside the frame window, in the frame page's own
/// pixels. On a desk with more than one monitor the sign is drawn once per
/// screen, so the user can see which screen is which while the agent works.
pub fn overlay_screens() -> Value {
    let geom = OVERLAY_GEOM.lock().unwrap().unwrap_or(Geom {
        origin_x: 0,
        origin_y: 0,
    });
    let screens = match screens() {
        Ok(screens) => screens,
        Err(_) => Vec::new(),
    };
    let items: Vec<Value> = screens
        .iter()
        // A Mac's frame covers one screen (frame_bounds): only that one is drawn.
        .filter(|(_, screen)| {
            !cfg!(target_os = "macos") || (screen.x == geom.origin_x && screen.y == geom.origin_y)
        })
        .map(|(_, screen)| {
            json!({
                "label": screen.label,
                "x": screen.x - geom.origin_x,
                "y": screen.y - geom.origin_y,
                "width": screen.w,
                "height": screen.h,
                "primary": screen.primary,
            })
        })
        .collect();
    // Screen pixels, like cu_cursor: the page scales them itself.
    json!({ "screens": items, "units": "physical" })
}

// ── looking ─────────────────────────────────────────────────────────────────

/// Photograph the desktop for the model and remember how its pixels map back.
///
/// One screen by default, `screen: "all"` for the whole desk in one picture,
/// `window: "Chrome"` for just one window, or `region` for a close-up of the
/// last picture. Whatever comes back, the note names every screen on the desk
/// and where the pointer is, so the next click needs no second look to place
/// it.
pub fn look(ctx: &ToolRunContext, args: &Value, max_width: u32) -> Result<Value> {
    let shot = look_now(ctx, args, max_width);
    // The run has now seen what is in front, so acting there is its choice.
    if shot.is_ok() {
        remember_front(ctx.run_id);
    }
    shot
}

fn look_now(ctx: &ToolRunContext, args: &Value, max_width: u32) -> Result<Value> {
    // A look is driving: it raises the frame and hides the real cursor, so it
    // answers to the same guard as every other desktop action. In particular,
    // a screenshot must never undo the user's takeover by putting the frame
    // back up over the machine they just took back.
    require_power(ctx)?;
    // The desk can change between runs - a monitor plugged in, a resolution
    // switched - so the layout is measured before the frame goes up.
    refresh_virtual();
    // Looking is driving: the frame goes up while the agent's eyes are on the
    // user's screen, so Escape stops the looking like any other action.
    if let Some(app) = ctx.app.as_ref() {
        engage(app);
        // A look is exactly when the frame matters most: the user watches the
        // screen the agent is reading, and the software's pointer is the only
        // pointer they have.
        keep_overlay_up(app);
    }
    let max_width = max_width.clamp(480, 3_200);
    let want = args
        .get("screen")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let region = parse_region(args)?;
    if let Some(window) = args
        .get("window")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return look_window(ctx, window, region.as_ref(), max_width);
    }
    if let Some(region) = region {
        return look_region(ctx, &region, max_width);
    }
    let screens = screens()?;
    if matches!(
        want.to_ascii_lowercase().as_str(),
        "all" | "desk" | "everything" | "both" | "*"
    ) {
        return look_desk(ctx, &screens, max_width);
    }
    let names: Vec<Screen> = screens
        .iter()
        .map(|(_, screen)| screen.clone())
        .collect();
    let index = pick_screen(&names, want);
    look_screen(ctx, &screens, index, max_width)
}

/// A picture about to become a look: the pixels plus the desk rectangle they
/// cover, so scaling, saving and the model's note share one geometry.
struct Shot {
    image: image::RgbaImage,
    source: String,
    label: String,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

/// One screen, whole: the ordinary look, at native resolution by default so
/// text and icons come back legible without a second, closer look.
fn look_screen(
    ctx: &ToolRunContext,
    screens: &[(xcap::Monitor, Screen)],
    index: usize,
    max_width: u32,
) -> Result<Value> {
    let (monitor, info) = &screens[index];
    hide_app_if_covering(
        ctx,
        &[Rect {
            x: info.x,
            y: info.y,
            w: info.w,
            h: info.h,
        }],
    );
    let frame = grab(monitor)?;
    let describe = format!("\"{}\", the whole screen", info.label);
    look_result(
        ctx,
        Shot {
            image: frame,
            source: format!("monitor:{}", info.id),
            label: info.label.clone(),
            x: info.x,
            y: info.y,
            w: info.w,
            h: info.h,
        },
        max_width,
        screens,
        "screen",
        &describe,
    )
}

/// Every screen at once, as one picture of the desk. Refused when the screens
/// use different scaling, because one stitched picture would line up badly -
/// which is worse than no picture, since the model reads its numbers off it.
fn look_desk(
    ctx: &ToolRunContext,
    screens: &[(xcap::Monitor, Screen)],
    max_width: u32,
) -> Result<Value> {
    if screens.len() > 1 {
        let first = screens[0].1.scale;
        if screens
            .iter()
            .any(|(_, screen)| (screen.scale - first).abs() > 0.01)
        {
            bail!(
                "these screens use different display scaling ({}), so one picture of the whole \
                 desk would stretch one screen against the other and the model's numbers would \
                 land on the wrong pixels. Look at one screen at a time instead: screen \"1\", \
                 \"2\", and so on.",
                screens
                    .iter()
                    .map(|(_, screen)| format!("{}: {}x", screen.number, screen.scale))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
    }
    let areas: Vec<Rect> = screens
        .iter()
        .map(|(_, screen)| Rect {
            x: screen.x,
            y: screen.y,
            w: screen.w,
            h: screen.h,
        })
        .collect();
    hide_app_if_covering(ctx, &areas);
    let desk = capture_desk(screens)?;
    let bounds = virtual_bounds();
    let describe = if screens.len() > 1 {
        format!("all {} screens at once, in one picture of the desk", screens.len())
    } else {
        "\"the only screen\", the whole desk".to_string()
    };
    look_result(
        ctx,
        Shot {
            image: desk,
            source: "desk".to_string(),
            label: if screens.len() > 1 {
                "the whole desk".to_string()
            } else {
                screens[0].1.label.clone()
            },
            x: bounds.x,
            y: bounds.y,
            w: bounds.w,
            h: bounds.h,
        },
        max_width,
        screens,
        "desk",
        &describe,
    )
}

/// A close-up of part of the last picture: the cheap way to read one dialog,
/// menu or button without spending a whole screen of pixels on it.
fn look_region(ctx: &ToolRunContext, region: &Region, max_width: u32) -> Result<Value> {
    let previous = frame_for(
        &look_mapping()?,
        PARENT_LOOK.lock().unwrap().clone(),
        &[(region.x, region.y), (region.x + region.w, region.y + region.h)],
    );
    if region.x < 0.0
        || region.y < 0.0
        || region.x + region.w > previous.image_w as f64 + 0.5
        || region.y + region.h > previous.image_h as f64 + 0.5
    {
        bail!(
            "that region is outside the last picture, \"{}\", which is {}x{} pixels. Read the \
             numbers off that image, or take a fresh look first.",
            previous.label,
            previous.image_w,
            previous.image_h
        );
    }
    let (sx, sy) = previous.to_screen(region.x, region.y);
    let (ex, ey) = previous.to_screen(region.x + region.w, region.y + region.h);
    let rect = Rect {
        x: sx.round() as i32,
        y: sy.round() as i32,
        w: (ex - sx).round().max(1.0) as u32,
        h: (ey - sy).round().max(1.0) as u32,
    };
    let screens = screens()?;
    let holder = screens.iter().find(|(_, screen)| {
        screen.x <= rect.x
            && screen.y <= rect.y
            && rect.x + rect.w as i32 <= screen.x + screen.w as i32
            && rect.y + rect.h as i32 <= screen.y + screen.h as i32
    });
    let Some((_, holder)) = holder else {
        bail!(
            "that close-up crosses the edge of a screen. Ask for a smaller region, or look at \
             one screen first with screen \"1\", \"2\", and so on - desktop_screens lists them."
        );
    };
    hide_app_if_covering(ctx, &[rect]);
    let image = capture_rect(&screens, rect)?;
    // Said in the last picture's own numbers: the desk position alone left Muse
    // Ember (9 Dec) unsure which frame its next clicks were in, and it spent a
    // fresh look and several misclicks finding out.
    let describe = format!(
        "a close-up of the part of your last picture from ({:.0}, {:.0}) to ({:.0}, {:.0}), \
         enlarged; from now on clicks are read off this close-up, not the last picture, so take \
         a fresh full look before using that picture's numbers again. It shows \"{}\" at ({}, {}) \
         on the desk",
        region.x,
        region.y,
        region.x + region.w,
        region.y + region.h,
        holder.label,
        rect.x,
        rect.y
    );
    look_result(
        ctx,
        Shot {
            image,
            source: format!("monitor:{}", holder.id),
            label: format!("close-up on \"{}\"", holder.label),
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        },
        max_width,
        &screens,
        "closeup",
        &describe,
    )
}

/// Crop a requested `region` inside a target window: using the previous `Look` scale
/// when it already shows that window, or window-relative pixel offsets otherwise.
fn window_subrect(
    window_rect: Rect,
    region: &Region,
    previous: Option<&Look>,
    window_source: &str,
) -> Result<Rect> {
    let win_left = window_rect.x;
    let win_top = window_rect.y;
    let win_right = window_rect.x + window_rect.w as i32;
    let win_bottom = window_rect.y + window_rect.h as i32;
    let (raw_left, raw_top, raw_right, raw_bottom) = match previous {
        Some(prev) if prev.source == window_source => {
            if region.x < 0.0
                || region.y < 0.0
                || region.x + region.w > prev.image_w as f64 + 0.5
                || region.y + region.h > prev.image_h as f64 + 0.5
            {
                bail!(
                    "that region is outside the last picture, \"{}\", which is {}x{} pixels. Read \
                     the numbers off that image, or take a fresh look first.",
                    prev.label,
                    prev.image_w,
                    prev.image_h
                );
            }
            let (sx, sy) = prev.to_screen(region.x, region.y);
            let (ex, ey) = prev.to_screen(region.x + region.w, region.y + region.h);
            (
                sx.round() as i32,
                sy.round() as i32,
                ex.round() as i32,
                ey.round() as i32,
            )
        }
        _ => (
            win_left + region.x.round() as i32,
            win_top + region.y.round() as i32,
            win_left + (region.x + region.w).round() as i32,
            win_top + (region.y + region.h).round() as i32,
        ),
    };
    let left = raw_left.clamp(win_left, win_right);
    let top = raw_top.clamp(win_top, win_bottom);
    let right = raw_right.clamp(win_left, win_right);
    let bottom = raw_bottom.clamp(win_top, win_bottom);
    if right <= left || bottom <= top {
        bail!("that close-up sits outside the window boundaries");
    }
    Ok(Rect {
        x: left,
        y: top,
        w: (right - left) as u32,
        h: (bottom - top) as u32,
    })
}

/// One window's rectangle (or a close-up region inside it), cut out of the screen it
/// sits on. What comes back is the window as it looks right now - including anything in
/// front of it - so the model never sees content it could not actually click.
fn look_window(
    ctx: &ToolRunContext,
    want: &str,
    region: Option<&Region>,
    max_width: u32,
) -> Result<Value> {
    let screens = screens()?;
    let list = win::windows();
    let mut target = best_match(&list, want)
        .cloned()
        .ok_or_else(|| {
            anyhow::anyhow!(
                "no open window matches \"{want}\". Call desktop_windows to see what is open."
            )
        })?;
    if target.own {
        bail!("that window is the software's own; aim at the user's own apps instead");
    }
    // A minimized window has no place on the desk - Windows parks it off the
    // screen entirely - so it is brought back first, which is what a person
    // does before looking at it. Photographing it where it "is" would show
    // bare desk, and a click aimed there would land on bare desk too.
    let mut woke = false;
    if target.minimized {
        win::unminimize(target.hwnd);
        if let Some(fresh) = window_now(target.hwnd) {
            target = fresh;
        }
        woke = !target.minimized;
        if target.minimized {
            bail!(
                "\"{}\" is minimized and the system would not bring it back; call desktop_focus on \
                 it first",
                target.title
            );
        }
    }
    if target.w == 0 || target.h == 0 {
        bail!("\"{}\" has no visible area to photograph", target.title);
    }
    let screen_infos_list = screen_infos(&screens);
    // Windows adds invisible resize borders (-8..-9px) to maximized windows, which would cross
    // outside a single monitor and trigger both an "outside the picture" crop error and a slow
    // multi-monitor capture_desk fallback. Clamp maximized/nearly-fitted windows to their own
    // monitor bounds, otherwise clamp to virtual_bounds.
    let window_rect = clamp_window_rect(
        Rect {
            x: target.x,
            y: target.y,
            w: target.w,
            h: target.h,
        },
        target.maximized,
        &screen_infos_list,
        virtual_bounds(),
    )
    .ok_or_else(|| anyhow::anyhow!("\"{}\" has no visible area on screen to photograph", target.title))?;
    let window_source = format!("window:{}", target.hwnd);
    let rect = if let Some(region) = region {
        window_subrect(window_rect, region, look_if_any().as_ref(), &window_source)?
    } else {
        window_rect
    };
    hide_app_if_covering(ctx, &[rect]);
    let image = capture_rect(&screens, rect)?;
    let prefix = if region.is_some() {
        "a close-up of the window"
    } else {
        "the window"
    };
    let describe = format!(
        "{prefix} \"{}\" ({}) at ({}, {}){}{}",
        target.title,
        if target.app.is_empty() {
            "unknown app"
        } else {
            target.app.as_str()
        },
        rect.x,
        rect.y,
        if woke {
            ", brought back from the taskbar to be photographed"
        } else {
            ""
        },
        if target.covered_by_other {
            ", partly covered by another window"
        } else {
            ""
        }
    );
    let label = if region.is_some() {
        format!("close-up on \"{}\"", target.title)
    } else {
        format!("the window \"{}\"", target.title)
    };
    let name = if region.is_some() {
        "window-closeup"
    } else {
        "window"
    };
    let result = look_result(
        ctx,
        Shot {
            image,
            source: window_source,
            label,
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        },
        max_width,
        &screens,
        name,
        &describe,
    )?;
    Ok(result)
}

fn clamp_window_rect(
    target: Rect,
    maximized: bool,
    screens: &[Screen],
    vb: Rect,
) -> Option<Rect> {
    let center_x = target.x as f64 + target.w as f64 / 2.0;
    let center_y = target.y as f64 + target.h as f64 / 2.0;
    let holder = screens.iter().find(|s| s.contains(center_x, center_y));
    let clamp_to = if let Some(s) = holder {
        let sx2 = s.x + s.w as i32;
        let sy2 = s.y + s.h as i32;
        let tx2 = target.x + target.w as i32;
        let ty2 = target.y + target.h as i32;
        let small_overhang = (s.x - target.x).max(0) <= 24
            && (s.y - target.y).max(0) <= 24
            && (tx2 - sx2).max(0) <= 24
            && (ty2 - sy2).max(0) <= 24;
        if maximized || small_overhang {
            Rect {
                x: s.x,
                y: s.y,
                w: s.w,
                h: s.h,
            }
        } else {
            vb
        }
    } else {
        vb
    };
    let left = target.x.max(clamp_to.x);
    let top = target.y.max(clamp_to.y);
    let right = (target.x + target.w as i32).min(clamp_to.x + clamp_to.w as i32);
    let bottom = (target.y + target.h as i32).min(clamp_to.y + clamp_to.h as i32);
    (right > left && bottom > top).then_some(Rect {
        x: left,
        y: top,
        w: (right - left) as u32,
        h: (bottom - top) as u32,
    })
}

/// The desk rectangle a picture covers: the pixels of the monitor under it, or
/// of the whole desk when it crosses a screen edge.
fn capture_rect(screens: &[(xcap::Monitor, Screen)], rect: Rect) -> Result<image::RgbaImage> {
    let holder = screens.iter().find(|(_, screen)| {
        screen.x <= rect.x
            && screen.y <= rect.y
            && rect.x + rect.w as i32 <= screen.x + screen.w as i32
            && rect.y + rect.h as i32 <= screen.y + screen.h as i32
    });
    if let Some((monitor, screen)) = holder {
        let frame = grab(monitor)?;
        // A Mac counts the desk in points and captures in pixels (two per point
        // on a Retina screen); everywhere else the two are the same.
        let ratio = frame.width() as f64 / screen.w.max(1) as f64;
        let x = ((rect.x - screen.x) as f64 * ratio).round() as i32;
        let y = ((rect.y - screen.y) as f64 * ratio).round() as i32;
        let w = ((rect.w as f64 * ratio).round() as u32).min(frame.width().saturating_sub(x.max(0) as u32));
        let h = ((rect.h as f64 * ratio).round() as u32).min(frame.height().saturating_sub(y.max(0) as u32));
        return crop_image(&frame, x, y, w, h);
    }
    let desk = capture_desk(screens)?;
    let bounds = virtual_bounds();
    crop_image(
        &desk,
        rect.x - bounds.x,
        rect.y - bounds.y,
        rect.w,
        rect.h,
    )
}

/// Every screen stitched into one picture of the desk, in desk coordinates.
fn capture_desk(screens: &[(xcap::Monitor, Screen)]) -> Result<image::RgbaImage> {
    let bounds = virtual_bounds();
    let mut canvas =
        image::RgbaImage::from_pixel(bounds.w, bounds.h, image::Rgba([18, 18, 20, 255]));
    for (monitor, screen) in screens {
        match grab(monitor) {
            Ok(frame) => {
                // The canvas is in desk units: a Retina capture (pixels) comes
                // down to the screen's points first.
                let frame = if frame.dimensions() == (screen.w, screen.h) || screen.w == 0 || screen.h == 0 {
                    frame
                } else {
                    image::imageops::resize(&frame, screen.w, screen.h, image::imageops::FilterType::Triangle)
                };
                image::imageops::overlay(
                    &mut canvas,
                    &frame,
                    (screen.x - bounds.x) as i64,
                    (screen.y - bounds.y) as i64,
                );
            }
            Err(error) => {
                crate::startup_log(&format!(
                    "computer use: screen \"{}\" did not answer the capture ({error})",
                    screen.label
                ));
            }
        }
    }
    Ok(canvas)
}

/// Cut a rectangle out of a picture, refusing politely when it does not fit.
fn crop_image(image: &image::RgbaImage, x: i32, y: i32, w: u32, h: u32) -> Result<image::RgbaImage> {
    let (width, height) = image.dimensions();
    if x < 0 || y < 0 || w == 0 || h == 0 || x as u32 + w > width || y as u32 + h > height {
        bail!("that part of the screen is outside the picture ({width}x{height})");
    }
    Ok(image::imageops::crop_imm(image, x as u32, y as u32, w, h).to_image())
}

/// Scale it, keep it, encode it, remember a grey copy - and write the note that
/// tells the model where every screen and the pointer are.
#[allow(clippy::too_many_arguments)]
fn look_result(
    ctx: &ToolRunContext,
    shot: Shot,
    max_width: u32,
    screens: &[(xcap::Monitor, Screen)],
    name: &str,
    describe: &str,
) -> Result<Value> {
    let Shot {
        image,
        source,
        label,
        x,
        y,
        w,
        h,
    } = shot;
    let thumb = small_gray(&image);
    let (width, height) = image.dimensions();
    let dynamic = image::DynamicImage::ImageRgba8(image);
    let scaled = if width > max_width && width > 0 {
        let target_height =
            ((height as f64) * (max_width as f64) / (width as f64)).round().max(1.0) as u32;
        dynamic.resize_exact(
            max_width,
            target_height,
            image::imageops::FilterType::Triangle,
        )
    } else {
        dynamic
    };
    let (image_w, image_h) = (scaled.width(), scaled.height());
    let rgb = scaled.to_rgb8();
    let mut bytes: Vec<u8> = Vec::new();
    rgb.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(
        &mut bytes,
        65,
    ))
    .map_err(|error| anyhow::anyhow!(error.to_string()))?;

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file = crate::tools::screenshot_dir(ctx).join(format!("{name}-{stamp}.jpg"));
    std::fs::write(&file, &bytes)?;

    let look = Look {
        source: source.clone(),
        label: label.clone(),
        origin_x: x,
        origin_y: y,
        screen_w: w,
        screen_h: h,
        image_w,
        image_h,
    };
    let names = screen_infos(screens);
    let scale = look.scale();
    *LOOK_THUMB.lock().unwrap() = Some(Thumb {
        source,
        origin_x: x,
        origin_y: y,
        screen_w: w,
        screen_h: h,
        gray: thumb,
    });
    let previous = LOOK.lock().unwrap().replace(look.clone());
    {
        let mut parent = PARENT_LOOK.lock().unwrap();
        if name.ends_with("closeup") {
            if parent.is_none() {
                *parent = previous;
            }
        } else {
            *parent = None;
        }
    }

    // The note is the model's map: what this picture is, every screen on the
    // desk, and where the pointer is. It is read on every look, so it stays
    // short - but it never leaves out a screen, because "there is another
    // screen you are not looking at" is the one thing that must not be a
    // surprise.
    let (px, py) = cursor_position();
    let (image_px, image_py) = look.to_image(px, py);
    let inside = image_px >= 0.0
        && image_py >= 0.0
        && image_px <= image_w as f64
        && image_py <= image_h as f64;
    let pointer = if inside {
        format!(
            "The pointer is at about ({}, {}) in this picture.",
            image_px.round(),
            image_py.round()
        )
    } else {
        let on = screen_at(&names, px as f64, py as f64)
            .map(|screen| screen.label.clone())
            .unwrap_or_else(|| "no screen".to_string());
        format!("The pointer is outside this picture, on \"{on}\".")
    };
    let mut inventory = format!(
        "The desk holds {}: {}",
        if names.len() == 1 { "1 screen" } else { "these screens" },
        screens_note(&names)
    );
    if look.source == "desk" {
        let map = names
            .iter()
            .map(|screen| {
                let (ix, iy, ex, ey) = look.image_rect_of(&screen.look_screen());
                format!("\"{}\" is at ({ix}, {iy}) to ({ex}, {ey})", screen.label)
            })
            .collect::<Vec<_>>()
            .join("; ");
        inventory = format!("{inventory}. In this picture: {map}");
    }
    let note = format!(
        "This is the live desktop: {describe}. {image_w}x{image_h} pixels of it are in this \
         picture (that part of the desk is {w}x{h}, starting at ({x}, {y})). {inventory}. Every \
         desktop_* coordinate is read off THIS picture - pass the numbers exactly as they appear \
         here, with no arithmetic. {pointer}"
    );

    Ok(json!({
        "ok": true,
        "path": crate::tools::display_path(&file),
        "captured": label,
        "screen": look.source,
        "width": image_w,
        "height": image_h,
        "screenWidth": w,
        "screenHeight": h,
        "origin": { "x": x, "y": y },
        "scale": (scale * 1000.0).round() / 1000.0,
        "attachNote": note,
    }))
}

/// A 96x54 grey copy of a picture: directly samples cell centers in integer
/// luma (hundreds of times faster than resizing the full framebuffer).
fn small_gray(image: &image::RgbaImage) -> Vec<u8> {
    let (w, h) = image.dimensions();
    let total = (THUMB_W * THUMB_H) as usize;
    if w == 0 || h == 0 {
        return vec![0; total];
    }
    let raw = image.as_raw();
    let stride = w as usize * 4;
    let mut out = Vec::with_capacity(total);
    for gy in 0..THUMB_H {
        let sy = (((gy as u64 * 2 + 1) * h as u64) / (THUMB_H as u64 * 2)).min(h as u64 - 1) as usize;
        let row_off = sy * stride;
        for gx in 0..THUMB_W {
            let sx = (((gx as u64 * 2 + 1) * w as u64) / (THUMB_W as u64 * 2)).min(w as u64 - 1) as usize;
            let idx = row_off + sx * 4;
            let r = raw[idx] as u32;
            let g = raw[idx + 1] as u32;
            let b = raw[idx + 2] as u32;
            out.push(((r * 77 + g * 150 + b * 29) >> 8) as u8);
        }
    }
    out
}

/// Whether the screen already looks different from the picture the model last
/// saw (refreshing `LOOK_THUMB` when it does so chained steps stay accurate).
/// `None` when there is no picture to compare against or the foreground window switched.
fn changed_since_look() -> Option<bool> {
    let thumb = LOOK_THUMB.lock().unwrap().clone()?;
    if let Some(hwnd_str) = thumb.source.strip_prefix("window:") {
        if let Ok(hwnd) = hwnd_str.trim().parse::<isize>() {
            if let Some((front_hwnd, _, _)) = win::foreground() {
                if front_hwnd != hwnd {
                    return None;
                }
            }
        }
    }
    let now_img = capture_area(&thumb)?;
    let now = small_gray(&now_img);
    let changed = grids_differ(&thumb.gray, &now);
    if changed {
        let mut guard = LOOK_THUMB.lock().unwrap();
        if let Some(current) = guard.as_mut() {
            if current.source == thumb.source
                && current.origin_x == thumb.origin_x
                && current.origin_y == thumb.origin_y
                && current.screen_w == thumb.screen_w
                && current.screen_h == thumb.screen_h
            {
                current.gray = now;
            }
        }
    }
    Some(changed)
}

/// Capture the same desk rectangle a thumb was made from.
fn capture_area(thumb: &Thumb) -> Option<image::RgbaImage> {
    let screens = screens().ok()?;
    if thumb.source == "desk" {
        let desk = capture_desk(&screens).ok()?;
        let bounds = virtual_bounds();
        return crop_image(
            &desk,
            thumb.origin_x - bounds.x,
            thumb.origin_y - bounds.y,
            thumb.screen_w,
            thumb.screen_h,
        )
        .ok();
    }
    if thumb.source.starts_with("window:") {
        return capture_rect(
            &screens,
            Rect {
                x: thumb.origin_x,
                y: thumb.origin_y,
                w: thumb.screen_w,
                h: thumb.screen_h,
            },
        )
        .ok();
    }
    let id = thumb.source.strip_prefix("monitor:")?.parse::<u32>().ok()?;
    let (monitor, screen) = screens
        .iter()
        .find(|(monitor, _)| monitor.id().ok() == Some(id))?;
    let frame = grab(monitor).ok()?;
    // A picture is in pixels, a Mac screen in points (Retina: 2 to 1).
    let ratio = frame.width() as f64 / screen.w.max(1) as f64;
    let scaled = |value: f64| (value * ratio).round();
    let x = scaled((thumb.origin_x - screen.x) as f64) as i32;
    let y = scaled((thumb.origin_y - screen.y) as f64) as i32;
    // Rounding must not reach one pixel past the picture's edge.
    let w = (scaled(thumb.screen_w as f64) as u32).min(frame.width().saturating_sub(x.max(0) as u32));
    let h = (scaled(thumb.screen_h as f64) as u32).min(frame.height().saturating_sub(y.max(0) as u32));
    crop_image(&frame, x, y, w, h).ok()
}

/// Two grey copies of the same area: moved when at least 4 cells differ
/// noticeably, which still ignores 1-2 cell cursor carets or clock ticks while
/// catching toolbar toggles, color selections and thin drawing strokes.
fn grids_differ(before: &[u8], now: &[u8]) -> bool {
    if before.len() != now.len() || before.is_empty() {
        return true;
    }
    let moved = before
        .iter()
        .zip(now)
        .filter(|(left, right)| (**left as i32 - **right as i32).abs() > 8)
        .count();
    moved >= 4
}

/// How long a change check watches before it settles for "nothing moved", and
/// how often it looks meanwhile. A window usually appears within a frame or
/// two, so polling in small steps answers "changed" far sooner than the old
/// fixed sleep did, while the deadline keeps the worst case the same.
// 320, not 200: Paint's ribbon repaints later than 200 ms and read as "nothing changed".
const SCREEN_CHANGE_MS: u64 = 320;
const SCREEN_POLL_MS: u64 = 25;

thread_local! {
    /// Set during intermediate sequence steps (or when an inline screenshot will
    /// immediately follow) so we skip redundant thumbnail change polling.
    static SKIP_CHANGE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// Set inside `desktop_sequence` to skip cursor-glide sleeps and per-step state blocks.
    static IN_SEQUENCE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn in_sequence() -> bool {
    IN_SEQUENCE.with(|cell| cell.get())
}

struct SkipChangeGuard(bool);

impl SkipChangeGuard {
    fn enter(skip: bool) -> Self {
        let prev = SKIP_CHANGE.with(|cell| {
            let old = cell.get();
            cell.set(skip);
            old
        });
        SkipChangeGuard(prev)
    }
}

impl Drop for SkipChangeGuard {
    fn drop(&mut self) {
        SKIP_CHANGE.with(|cell| cell.set(self.0));
    }
}

struct SequenceGuard(bool);

impl SequenceGuard {
    fn enter() -> Self {
        let prev = IN_SEQUENCE.with(|cell| {
            let old = cell.get();
            cell.set(true);
            old
        });
        SequenceGuard(prev)
    }
}

impl Drop for SequenceGuard {
    fn drop(&mut self) {
        IN_SEQUENCE.with(|cell| cell.set(self.0));
    }
}

fn foreground_key() -> Option<(isize, String)> {
    win::foreground().map(|(hwnd, title, _)| (hwnd, title))
}

/// Note what is in front now: the run has just looked at it or put it there.
fn remember_front(run_id: u64) {
    *LAST_FRONT.lock().unwrap() = win::foreground().map(|(hwnd, title, app)| (run_id, hwnd, app, title));
}

/// This software's own program: its windows come forward for approvals and
/// are never a target, so they never count as the user switching away.
fn own_app(app: &str) -> bool {
    let stem = |name: &str| name.trim().to_ascii_lowercase().trim_end_matches(".exe").to_string();
    !app.trim().is_empty()
        && std::env::current_exe()
            .ok()
            .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()))
            .is_some_and(|own| stem(&own) == stem(app))
}

/// Why an action must not run: another program came to the front since the
/// run last looked or acted. A window of the same program (a dialog it opened)
/// and this software's own windows do not count.
fn switched_away(
    last: Option<&(u64, isize, String, String)>,
    run_id: u64,
    now: Option<&(isize, String, String)>,
    own: impl Fn(&str) -> bool,
) -> Option<String> {
    let (seen_run, seen_hwnd, seen_app, seen_title) = last?;
    let (hwnd, title, app) = now?;
    if *seen_run != run_id
        || seen_hwnd == hwnd
        || app.trim().is_empty()
        || seen_app.eq_ignore_ascii_case(app)
        || own(app)
        || own(seen_app)
    {
        return None;
    }
    Some(format!(
        "nothing was clicked or typed: \"{title}\" ({app}) came to the front since your last step, \
         over \"{seen_title}\" ({seen_app}) - the user or another program switched windows. Never \
         act in a window you did not choose: bring yours back with desktop_focus (or ask the user, \
         if they are working there), then look again before you act."
    ))
}

fn foreground_changed(
    before: Option<&(isize, String)>,
    after: Option<&(isize, String)>,
) -> bool {
    match (before, after) {
        (Some(b), Some(a)) => b.0 != a.0 || b.1 != a.1,
        _ => false,
    }
}

/// Watch the screen for a moment after an action, and say whether anything
/// moved - returning the moment it did (including when a dialog/window switches).
fn screen_changed_after(
    ctx: &ToolRunContext,
    before_front: Option<&(isize, String)>,
) -> Option<bool> {
    if SKIP_CHANGE.with(|cell| cell.get()) {
        return None;
    }
    if LOOK_THUMB.lock().unwrap().is_none() {
        return foreground_changed(before_front, foreground_key().as_ref()).then_some(true);
    }
    let deadline = std::time::Instant::now() + Duration::from_millis(SCREEN_CHANGE_MS);
    loop {
        std::thread::sleep(Duration::from_millis(SCREEN_POLL_MS));
        if ctx.cancel.load(Ordering::SeqCst) {
            return None;
        }
        if foreground_changed(before_front, foreground_key().as_ref()) {
            return Some(true);
        }
        match changed_since_look() {
            Some(true) => return Some(true),
            None => return None,
            Some(false) => {
                if std::time::Instant::now() >= deadline {
                    return Some(foreground_changed(before_front, foreground_key().as_ref()));
                }
            }
        }
    }
}

/// Fold the change check into a result: true, false, or nothing said when the
/// check could not be made.
fn report_change(mut result: Value, changed: Option<bool>) -> Value {
    match changed {
        Some(true) => {
            result["screenChanged"] = json!(true);
        }
        Some(false) => {
            result["screenChanged"] = json!(false);
            result["note"] = json!(
                "nothing on screen looks different yet. Some windows take a moment to appear - \
                 look before repeating the same click or key."
            );
        }
        None => {}
    }
    result
}

/// A rectangle of the last picture the model asked to see closer.
#[derive(Clone, Copy, Debug)]
struct Region {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn parse_region(args: &Value) -> Result<Option<Region>> {
    let Some(value) = args.get("region") else {
        return Ok(None);
    };
    let map = value.as_object().ok_or_else(|| {
        anyhow::anyhow!(
            "region must be an object like {{\"x\": 100, \"y\": 200, \"width\": 400, \"height\": 300}}"
        )
    })?;
    let number = |keys: &[&str]| -> Result<f64> {
        keys.iter()
            .find_map(|key| map.get(*key).and_then(Value::as_f64))
            .ok_or_else(|| anyhow::anyhow!("region needs a number '{name}'", name = keys[0]))
    };
    let region = Region {
        x: number(&["x"])?,
        y: number(&["y"])?,
        w: number(&["width", "w"])?,
        h: number(&["height", "h"])?,
    };
    if region.w <= 0.0 || region.h <= 0.0 {
        bail!("region needs a positive width and height");
    }
    Ok(Some(region))
}

/// Which screen a look asks for: a number, an id, a label fragment or a name
/// the user would use, and the main screen when nothing is named.
fn pick_screen(screens: &[Screen], want: &str) -> usize {
    let want = want.trim().to_ascii_lowercase();
    if want.is_empty() {
        return screens
            .iter()
            .position(|screen| screen.primary)
            .unwrap_or(0);
    }
    if let Some(rest) = want.strip_prefix("monitor:") {
        if let Ok(id) = rest.trim().parse::<u32>() {
            if let Some(index) = screens.iter().position(|screen| screen.id == id) {
                return index;
            }
        }
    }
    if let Ok(number) = want.parse::<usize>() {
        if number >= 1 && number <= screens.len() {
            return number - 1;
        }
    }
    screens
        .iter()
        .position(|screen| screen.label.to_ascii_lowercase().contains(&want))
        .unwrap_or_else(|| {
            screens
                .iter()
                .position(|screen| screen.primary)
                .unwrap_or(0)
        })
}

/// The app's own window steps out of the way when a look would otherwise be a
/// picture of it: the software must never be what the model sees while it is
/// hunting for the user's window. It comes back when the run lets go.
fn hide_app_if_covering(ctx: &ToolRunContext, areas: &[Rect]) {
    use tauri::Manager;
    if APP_HIDDEN.load(Ordering::SeqCst) {
        return;
    }
    let Some(app) = ctx.app.as_ref() else {
        return;
    };
    let Some(window) = app.get_window("main") else {
        return;
    };
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }
    // Wayland does not say where the window is, so any look may hold it.
    if !place_unknown() {
        let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else {
            return;
        };
        let window_rect = Rect {
            x: position.x,
            y: position.y,
            w: size.width,
            h: size.height,
        };
        let covers = |area: &Rect| {
            area.x < window_rect.x + window_rect.w as i32
                && window_rect.x < area.x + area.w as i32
                && area.y < window_rect.y + window_rect.h as i32
                && window_rect.y < area.y + area.h as i32
        };
        if !areas.iter().any(covers) {
            return;
        }
    }
    if window.hide().is_ok() {
        APP_HIDDEN.store(true, Ordering::SeqCst);
        // A breath for the desktop to repaint without the window in it.
        std::thread::sleep(Duration::from_millis(70));
        crate::startup_log("computer use: the app window stepped aside");
    }
}

/// Put the app's own window back after it stepped aside. Called whenever the
/// run lets go of the machine - stopped, finished, taken over, or on exit.
fn restore_app_window(app: &tauri::AppHandle) {
    if !APP_HIDDEN.swap(false, Ordering::SeqCst) {
        return;
    }
    use tauri::Manager;
    if let Some(window) = app.get_window("main") {
        let _ = window.show();
        if taken_over() {
            // The user is steering somewhere else; their focus is not ours to take.
            return;
        }
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// ── the tools ───────────────────────────────────────────────────────────────

fn inline_look_args(args: &Value) -> Value {
    if let Some(window) = text_arg(args, "window") {
        return json!({ "window": window });
    }
    if let Some(screen) = text_arg(args, "screen") {
        return json!({ "screen": screen });
    }
    if let Some(last) = LOOK.lock().unwrap().clone() {
        if last.source == "desk" {
            return json!({ "screen": "all" });
        }
        if last.source.starts_with("monitor:") {
            return json!({ "screen": last.source });
        }
        if let Some(hwnd_str) = last.source.strip_prefix("window:") {
            if let Ok(hwnd) = hwnd_str.trim().parse::<isize>() {
                if let Some(win_entry) = window_now(hwnd) {
                    if !win_entry.minimized && !win_entry.title.trim().is_empty() {
                        return json!({ "window": win_entry.title });
                    }
                }
            }
        }
    }
    json!({})
}

fn click_element_arg(args: &Value) -> Option<String> {
    text_arg(args, "element")
        .or_else(|| text_arg(args, "text"))
        .or_else(|| text_arg(args, "name"))
}

fn batch_click_spec(step: &Value) -> Option<(Option<String>, String, Option<String>)> {
    if step.get("action").and_then(Value::as_str).map(str::trim) != Some("click") {
        return None;
    }
    let element = click_element_arg(step)?;
    let button = parse_button(step).ok()?;
    if button != Button::Left || parse_clicks(step) != 1 {
        return None;
    }
    let window = text_arg(step, "window");
    let role = text_arg(step, "role");
    Some((window, element, role))
}

fn same_window_target(a: &Option<String>, b: &Option<String>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => x.eq_ignore_ascii_case(y),
        _ => false,
    }
}

fn click_did_text(
    control: &crate::uia::Control,
    pressed: Option<(&'static str, bool)>,
    button: Button,
    clicks: u32,
    window_title: &str,
) -> String {
    let what = crate::uia::describe(control);
    match pressed {
        Some((how, false)) => format!("{how} {what} in \"{window_title}\""),
        Some((how, true)) => format!(
            "{how} {what} in \"{window_title}\" - it is still busy, most likely a dialog it opened"
        ),
        None => {
            let label = match button {
                Button::Left => "left",
                Button::Right => "right",
                Button::Middle => "middle",
            };
            let times = if clicks > 1 {
                format!(" x{clicks}")
            } else {
                String::new()
            };
            format!("{label} click{times} on {what} in \"{window_title}\"")
        }
    }
}

fn click_control_mouse(
    ctx: &ToolRunContext,
    control: &crate::uia::Control,
    button: Button,
    clicks: u32,
) -> Result<()> {
    let (cx, cy) = control.center();
    refuse_own_window(cx, cy)?;
    if in_sequence() {
        win::move_to(cx, cy)?;
    } else {
        let from = cursor_position();
        glide((from.0 as f64, from.1 as f64), (cx, cy), &ctx.cancel)?;
    }
    for index in 0..clicks {
        if ctx.cancel.load(Ordering::SeqCst) {
            release_all();
            bail!("cancelled");
        }
        click_once(button)?;
        if index + 1 < clicks {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    Ok(())
}

fn run_batch_clicks(
    ctx: &ToolRunContext,
    batch_steps: &[&Value],
    want_shot: bool,
    total_steps: usize,
    base_index: usize,
    completed: &mut Vec<Value>,
) -> Result<usize> {
    let first = batch_steps[0];
    let window = control_window(first, true)?;
    let press_steps: Vec<crate::uia::BatchPressStep> = batch_steps
        .iter()
        .filter_map(|step| {
            batch_click_spec(step)
                .map(|(_, want, role)| crate::uia::BatchPressStep { want, role })
        })
        .collect();
    let mut record_outcomes = |outcomes: Vec<crate::uia::BatchPressOutcome>| -> Result<usize> {
        let count = outcomes.len();
        for (offset, outcome) in outcomes.into_iter().enumerate() {
            let step_idx = base_index + offset;
            let is_last = step_idx + 1 == total_steps;
            let _skip_guard = SkipChangeGuard::enter(!is_last || want_shot);
            match outcome {
                crate::uia::BatchPressOutcome::Done {
                    control,
                    how,
                    pending,
                } => {
                    let (cx, cy) = control.center();
                    follow_control(&ctx.cancel, cx, cy);
                    register_click(cx, cy);
                    let did = click_did_text(
                        &control,
                        Some((how, pending)),
                        Button::Left,
                        1,
                        &window.title,
                    );
                    completed.push(json!({ "action": "click", "did": did }));
                }
                crate::uia::BatchPressOutcome::NeedsMouse { control } => {
                    let (cx, cy) = control.center();
                    click_control_mouse(ctx, &control, Button::Left, 1)?;
                    register_click(cx, cy);
                    let _ = screen_changed_after(ctx, None);
                    let did = click_did_text(&control, None, Button::Left, 1, &window.title);
                    completed.push(json!({ "action": "click", "did": did }));
                }
            }
        }
        Ok(count)
    };
    match crate::uia::press_batch(window.hwnd, &press_steps, &ctx.cancel) {
        Ok(outcomes) => record_outcomes(outcomes),
        Err(batch_err) => {
            let _ = record_outcomes(batch_err.completed);
            bail!(
                "step {} (click) failed after {} completed step(s): {}",
                base_index + 1 + batch_err.step_index,
                completed.len(),
                batch_err.error
            );
        }
    }
}

fn tool_sequence(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let raw_steps = args
        .get("steps")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing non-empty 'steps' array"))?;
    // Waits are pauses between actions, not actions: they do not count toward
    // the 12 (Nov 23: two Paint sequences were refused for their waits).
    let acting = raw_steps
        .iter()
        .filter(|step| step.get("action").and_then(Value::as_str).map(str::trim) != Some("wait"))
        .count();
    if acting > 12 || raw_steps.len() > 24 {
        bail!(
            "desktop_sequence supports at most 12 actions per call ({acting} given); wait steps do \
             not count, up to 24 steps in all"
        );
    }
    let seq_window = text_arg(args, "window");
    let steps: Vec<Value> = if let Some(ref win_name) = seq_window {
        raw_steps
            .iter()
            .map(|step| {
                let action = step.get("action").and_then(Value::as_str).map(str::trim);
                let has_win = text_arg(step, "window").is_some();
                let has_target = match action {
                    Some("click") => click_element_arg(step).is_some(),
                    Some("type") => text_arg(step, "element").is_some(),
                    _ => false,
                };
                if has_target && !has_win {
                    let mut cloned = step.clone();
                    if let Some(obj) = cloned.as_object_mut() {
                        obj.insert("window".into(), json!(win_name));
                    }
                    cloned
                } else {
                    step.clone()
                }
            })
            .collect()
    } else {
        raw_steps.clone()
    };
    let want_shot = crate::tools::arg_bool(args, "screenshot").unwrap_or(false);
    let _seq_guard = SequenceGuard::enter();
    let mut completed: Vec<Value> = Vec::with_capacity(steps.len());
    let mut index = 0usize;
    while index < steps.len() {
        if ctx.cancel.load(Ordering::SeqCst) {
            release_all();
            bail!("cancelled");
        }
        if let Some((first_win, _, _)) = batch_click_spec(&steps[index]) {
            let mut end = index + 1;
            while end < steps.len() {
                if let Some((win, _, _)) = batch_click_spec(&steps[end]) {
                    if same_window_target(&first_win, &win) {
                        end += 1;
                        continue;
                    }
                }
                break;
            }
            if end - index >= 2 {
                let slice: Vec<&Value> = steps[index..end].iter().collect();
                let handled = run_batch_clicks(
                    ctx,
                    &slice,
                    want_shot,
                    steps.len(),
                    index,
                    &mut completed,
                )?;
                index += handled.max(1);
                continue;
            }
        }
        let step = &steps[index];
        let action = step
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let is_last = index + 1 == steps.len();
        let _skip_guard = SkipChangeGuard::enter(!is_last || want_shot);
        let outcome = match action {
            "focus" => tool_focus(step),
            "launch" => tool_launch(ctx, step),
            "click" => tool_click(ctx, step),
            "drag" => tool_drag(ctx, step),
            "draw" => tool_draw(ctx, step),
            "type" => tool_type(ctx, step),
            "keys" => tool_keys(ctx, step),
            "scroll" => tool_scroll(ctx, step),
            "move" => tool_move(ctx, step),
            "wait" => tool_wait(ctx, step),
            other => bail!(
                "step {} has unknown action '{other}'; use focus, launch, click, drag, draw, type, keys, scroll, move or wait",
                index + 1
            ),
        };
        match outcome {
            Ok(val) => {
                let did = val
                    .get("did")
                    .and_then(Value::as_str)
                    .unwrap_or(action);
                completed.push(json!({ "action": action, "did": did }));
            }
            Err(err) => {
                bail!(
                    "step {} ({action}) failed after {} completed step(s): {err}",
                    index + 1,
                    completed.len()
                );
            }
        }
        index += 1;
    }
    Ok(json!({
        "ok": true,
        "did": format!("ran {} step(s)", completed.len()),
        "steps": completed,
        "state": state_block(),
    }))
}

/// Dispatch one desktop_* call.
pub fn run_tool(ctx: &ToolRunContext, name: &str, args: &Value) -> Result<Value> {
    require_power(ctx)?;
    let Some(app) = ctx.app.as_ref() else {
        bail!("computer use needs the app window");
    };
    #[cfg(target_os = "linux")]
    let _ = GUARD_APP.set(app.clone());
    #[cfg(windows)]
    win::per_monitor_thread();
    refresh_virtual();
    engage(app);
    keep_overlay_up(app);
    // Let the frame paint before the first move when it was just created.
    if !READY.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(70));
        refresh_virtual();
    }
    // While macOS keeps keys secret no Esc can stop the run, so no input is
    // sent; looking and listing stay open.
    #[cfg(target_os = "macos")]
    if win::secure_input_on()
        && !matches!(name, "desktop_screens" | "desktop_windows" | "desktop_wait" | "desktop_find")
    {
        bail!(
            "macOS secure input is on (a password field has the focus, or Terminal's Secure \
             Keyboard Entry), so the user's Esc cannot stop you: nothing was sent. Ask the user \
             to move the focus out of the password field or turn Secure Keyboard Entry off."
        );
    }
    // A click or key sent to a window the run never chose cannot be taken
    // back by any look. A sequence that starts by bringing its own window
    // forward chooses again.
    let acts = matches!(
        name,
        "desktop_click"
            | "desktop_drag"
            | "desktop_draw"
            | "desktop_scroll"
            | "desktop_type"
            | "desktop_keys"
            | "desktop_sequence"
    );
    let refocuses = args
        .get("steps")
        .and_then(Value::as_array)
        .and_then(|steps| steps.first())
        .and_then(|step| step.get("action"))
        .and_then(Value::as_str)
        .is_some_and(|action| matches!(action.trim(), "focus" | "launch"));
    if acts && !refocuses {
        let last = LAST_FRONT.lock().unwrap().clone();
        if let Some(note) = switched_away(last.as_ref(), ctx.run_id, win::foreground().as_ref(), own_app) {
            bail!("{note}");
        }
    }
    let want_shot = crate::tools::arg_bool(args, "screenshot").unwrap_or(false)
        && matches!(
            name,
            "desktop_click"
                | "desktop_drag"
                | "desktop_draw"
                | "desktop_type"
                | "desktop_keys"
                | "desktop_scroll"
                | "desktop_focus"
                | "desktop_launch"
                | "desktop_sequence"
        );
    let mut outcome = {
        let _skip_guard = SkipChangeGuard::enter(want_shot);
        match name {
            "desktop_move" => tool_move(ctx, args),
            "desktop_click" => tool_click(ctx, args),
            "desktop_drag" => tool_drag(ctx, args),
            "desktop_draw" => tool_draw(ctx, args),
            "desktop_scroll" => tool_scroll(ctx, args),
            "desktop_type" => tool_type(ctx, args),
            "desktop_keys" => tool_keys(ctx, args),
            "desktop_screens" => tool_screens(),
            "desktop_windows" => tool_windows(),
            "desktop_focus" => tool_focus(args),
            "desktop_launch" => tool_launch(ctx, args),
            "desktop_wait" => tool_wait(ctx, args),
            "desktop_find" => tool_find(args),
            "desktop_sequence" => tool_sequence(ctx, args),
            other => bail!("unknown desktop action: {other}"),
        }
    };
    if want_shot {
        if let Ok(ref mut value) = outcome {
            let look_args = inline_look_args(args);
            let mut shot_res = look(ctx, &look_args, SCREEN_LOOK_WIDTH);
            if shot_res.is_err()
                && (look_args.get("window").is_some() || look_args.get("screen").is_some())
            {
                shot_res = look(ctx, &json!({}), SCREEN_LOOK_WIDTH);
            }
            match shot_res {
                Ok(shot) => {
                    for key in [
                        "path",
                        "captured",
                        "screen",
                        "width",
                        "height",
                        "screenWidth",
                        "screenHeight",
                        "origin",
                        "scale",
                        "attachNote",
                    ] {
                        if let Some(field) = shot.get(key) {
                            value[key] = field.clone();
                        }
                    }
                }
                Err(err) => {
                    value["screenshotError"] = json!(err.to_string());
                }
            }
        }
    }
    // What is in front now is the run's own doing; a list of windows or
    // controls shows no screen, so it chooses nothing.
    if outcome.is_ok() && !matches!(name, "desktop_windows" | "desktop_screens" | "desktop_find") {
        remember_front(ctx.run_id);
    }
    // Re-asserted after the action too: bringing a window to the front is
    // exactly what used to leave the frame and its pointer buried behind it.
    keep_overlay_up(app);
    outcome
}

fn state_block_in_step() -> Value {
    if in_sequence() {
        Value::Null
    } else {
        state_block()
    }
}

/// What is in front, where the pointer is, and which screen that is. Every
/// desktop_* result carries this, so "ok" is never a blind word again: the
/// model can see the state it produced instead of hunting for it.
fn state_block() -> Value {
    let names = screen_infos(&screens().unwrap_or_default());
    let (px, py) = cursor_position();
    let pointer_screen =
        screen_at(&names, px as f64, py as f64).map(|screen| screen.label.clone());
    let (active, active_screen) = match win::foreground() {
        Some((hwnd, title, app)) => {
            let on = win::window_rect(hwnd).and_then(|rect| {
                screen_at(
                    &names,
                    (rect.x + rect.w as i32 / 2) as f64,
                    (rect.y + rect.h as i32 / 2) as f64,
                )
                .map(|screen| screen.label.clone())
            });
            let name = if app.is_empty() {
                title
            } else {
                format!("{title} ({app})")
            };
            (name, on)
        }
        None => ("(nothing)".to_string(), None),
    };
    json!({
        "active": active,
        "activeScreen": active_screen,
        "pointerScreen": pointer_screen,
    })
}

/// The same window, as it is right now: the facts a tool reports are read
/// after it changed something, never before.
fn window_now(hwnd: isize) -> Option<WindowEntry> {
    win::windows().into_iter().find(|entry| entry.hwnd == hwnd)
}

/// The window a name means: title or app, best match first, front-most first
/// when several tie. Names are matched the way a person would say them, so
/// "chrome" finds "New Tab - Google Chrome" without the model knowing a title.
fn best_match<'a>(windows: &'a [WindowEntry], want: &str) -> Option<&'a WindowEntry> {
    let want = want.trim().to_ascii_lowercase();
    if want.is_empty() {
        return None;
    }
    let mut best: Option<(i32, &WindowEntry)> = None;
    for entry in windows {
        let title = entry.title.to_ascii_lowercase();
        let app = entry.app.to_ascii_lowercase();
        let mut score = if title == want {
            100
        } else if app == want {
            90
        } else if title.starts_with(&want) {
            80
        } else if app.starts_with(&want) {
            75
        } else if title.contains(&want) {
            60
        } else if app.contains(&want) {
            50
        } else {
            0
        };
        if score == 0 {
            continue;
        }
        if entry.focused {
            score += 10;
        }
        if entry.minimized {
            // Between two windows with the same name, the one already on the
            // desk is the one to drive; the other stays a fallback.
            score -= 15;
        }
        if best.as_ref().map(|(top, _)| score > *top).unwrap_or(true) {
            best = Some((score, entry));
        }
    }
    best.map(|(_, entry)| entry)
}

/// Every screen, with its number and where it sits: the answer to "how many
/// screens does this machine have", without spending a picture on it.
fn tool_screens() -> Result<Value> {
    let screens = screens()?;
    let desk = virtual_bounds();
    let items: Vec<Value> = screens
        .iter()
        .map(|(_, screen)| {
            // What a screen recording of this monitor actually comes out as.
            // `size` is the logical desktop, which a scaled display (125%,
            // 150%) shrinks; ddagrab captures the real pixels, so the film
            // path reads its recording width here instead of multiplying by
            // hand and getting the taskbar crop wrong.
            let (px, py) = capture_pixels(screen.w, screen.h, screen.scale);
            json!({
                "number": screen.number,
                "label": screen.label,
                "size": format!("{}x{}", screen.w, screen.h),
                "at": { "x": screen.x, "y": screen.y },
                "primary": screen.primary,
                "scale": screen.scale,
                "pixels": format!("{px}x{py}"),
            })
        })
        .collect();
    Ok(json!({
        "ok": true,
        "did": format!("listed {} screen(s)", screens.len()),
        "screens": items,
        "desk": { "width": desk.w, "height": desk.h, "x": desk.x, "y": desk.y },
        "state": state_block(),
    }))
}

/// Every open window, named and placed: what the model should ask for by name
/// instead of hunting for on the screen.
fn tool_windows() -> Result<Value> {
    let windows = win::windows();
    let names = screen_infos(&screens().unwrap_or_default());
    let mut items: Vec<Value> = windows
        .iter()
        .take(40)
        .map(|entry| {
            let on = screen_at(
                &names,
                (entry.x + entry.w as i32 / 2) as f64,
                (entry.y + entry.h as i32 / 2) as f64,
            )
            .map(|screen| screen.label.clone());
            json!({
                "title": entry.title,
                "app": entry.app,
                "screen": on,
                "size": format!("{}x{}", entry.w, entry.h),
                "minimized": entry.minimized,
                "maximized": entry.maximized,
                "focused": entry.focused,
                // Something else sits over the middle of it, so a screen
                // recording is filming that thing and not this window. The
                // film path needs this to tell "behind something" from "on
                // screen"; a minimized window reports it false, since there is
                // nothing to be covered by until it is restored.
                "covered_by_other": entry.covered_by_other && !entry.minimized,
                "own": entry.own,
            })
        })
        .collect();
    if windows.len() > items.len() {
        items.push(json!({ "title": format!("... and {} more", windows.len() - items.len()) }));
    }
    Ok(json!({
        "ok": true,
        "did": format!("listed {} open window(s)", windows.len()),
        "windows": items,
        "note": "the software's own windows are marked own: true and are never targets",
        "state": state_block(),
    }))
}

/// Bring a named window to the front - the fast path to a window that is
/// buried behind others or minimized, which is the thing hunting the taskbar
/// used to waste a run on.
fn tool_focus(args: &Value) -> Result<Value> {
    let want = args
        .get("window")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing 'window': name the window, e.g. \"chrome\""))?;
    let list = win::windows();
    let target = best_match(&list, want)
        .cloned()
        .ok_or_else(|| {
            anyhow::anyhow!(
                "no open window matches \"{want}\". Call desktop_windows to see what is open, or \
                 desktop_launch to start it."
            )
        })?;
    if target.own {
        bail!("that window is the software's own; the agent never drives it");
    }
    let maximize = crate::tools::arg_bool(args, "maximize")
        .unwrap_or(false);
    let was_minimized = target.minimized;
    win::bring_to_front(target.hwnd)?;
    if was_minimized {
        std::thread::sleep(Duration::from_millis(90));
    }
    let mut filled = win::is_maximized(target.hwnd);
    if maximize {
        filled = win::maximize(target.hwnd);
    }
    let now = window_now(target.hwnd).unwrap_or(target);
    let names = screen_infos(&screens().unwrap_or_default());
    let on = screen_at(
        &names,
        (now.x + now.w as i32 / 2) as f64,
        (now.y + now.h as i32 / 2) as f64,
    )
    .map(|screen| screen.label.clone());
    let did = match (was_minimized, maximize, filled) {
        (true, true, true) => format!(
            "brought \"{}\" back from the taskbar and filled its screen with it",
            now.title
        ),
        (true, true, false) => format!(
            "brought \"{}\" back from the taskbar; the system would not maximize it",
            now.title
        ),
        (true, false, _) => format!("brought \"{}\" back from the taskbar", now.title),
        (false, true, true) => format!("brought \"{}\" to the front and filled its screen with it", now.title),
        (false, true, false) => format!(
            "brought \"{}\" to the front; the system would not maximize it",
            now.title
        ),
        (false, false, _) => format!("brought \"{}\" to the front", now.title),
    };
    let mut result = json!({
        "ok": true,
        "did": did,
        "window": {
            "title": now.title,
            "app": now.app,
            "screen": on,
            "size": format!("{}x{}", now.w, now.h),
            "minimized": now.minimized,
            "maximized": now.maximized,
            // False here is the confirmation that a look will show this
            // window: nothing else is sitting over the middle of it.
            "covered_by_other": now.covered_by_other && !now.minimized,
        },
        "state": state_block_in_step(),
    });
    if maximize && !filled {
        result["note"] = json!(
            "that window keeps its own size; drive it as it is, or look at it and click inside it"
        );
    }
    if result["window"]["covered_by_other"] == json!(true) {
        result["note"] = json!(
            "something is still over the middle of it, so a screen recording would film that \
             instead. Bring it fully forward, minimize the thing on top, or film a screen the \
             user is not working on."
        );
    }
    Ok(result)
}

/// Open a program, a file, a folder or a web address, and (by default) wait a
/// short moment for its window so the next call has something real to act on.
///
/// The window comes up maximized by default: a launch is how most runs start,
/// and a window filling its screen is the easiest thing in the world to look at
/// and click in. `maximize: false` leaves the app's own size alone.
fn tool_launch(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let target = args
        .get("target")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| {
            anyhow::anyhow!("missing 'target': a program, file, folder or web address to open")
        })?;
    let wait_ms = match crate::tools::arg_u64(args, "waitMs") {
        Some(ms) => ms.min(6_000),
        None => {
            if crate::tools::arg_bool(args, "wait") == Some(false) {
                0
            } else {
                2_500
            }
        }
    };
    let maximize = crate::tools::arg_bool(args, "maximize")
        .unwrap_or(true);
    let new_window = crate::tools::arg_bool(args, "newWindow").unwrap_or(false);
    // An app or file that is already open comes to the front instead of a
    // second copy being started (unless `newWindow: true` explicitly requests a
    // fresh instance): that is what the user means by "open chrome" when chrome
    // is already running, and it saves the wait entirely. A web address is never
    // matched this way - it always means "go there".
    let mut appeared: Option<WindowEntry> = None;
    if !new_window && !target.contains("://") {
        let stem = std::path::Path::new(target)
            .file_stem()
            .and_then(|text| text.to_str())
            .unwrap_or(target);
        if let Some(existing) = best_match(&win::windows(), stem).cloned() {
            if !existing.own {
                let _ = win::bring_to_front(existing.hwnd);
                if maximize {
                    win::maximize(existing.hwnd);
                }
                appeared = Some(existing);
            }
        }
    }
    let already = appeared.is_some();
    if !already {
        let before: Vec<isize> = win::windows().iter().map(|entry| entry.hwnd).collect();
        win::shell_open(target, maximize, new_window)?;
        let deadline = std::time::Instant::now() + Duration::from_millis(wait_ms);
        while wait_ms > 0 && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(90));
            if ctx.cancel.load(Ordering::SeqCst) {
                bail!("cancelled");
            }
            if let Some(found) = win::windows()
                .into_iter()
                .find(|entry| !before.contains(&entry.hwnd) && !entry.own)
            {
                appeared = Some(found);
                break;
            }
        }
    }
    // A window the run just made is put in the state the run needs: filling
    // its screen, so the next picture of that screen is a picture of the app.
    if let Some(window) = &appeared {
        if maximize && !window.maximized {
            win::maximize(window.hwnd);
        }
    }
    // The window's facts are read after the dust settled: a maximize moves a
    // window, so its size and screen are only true once it is done moving.
    let appeared = appeared.map(|window| window_now(window.hwnd).unwrap_or(window));
    let did = match (&appeared, already) {
        (Some(window), true) => format!(
            "\"{target}\" was already open; brought its window \"{}\" to the front",
            window.title
        ),
        (Some(window), false) => format!(
            "opened \"{target}\"; its window \"{}\" is now open{}",
            window.title,
            if window.maximized {
                " and filling its screen"
            } else {
                ""
            }
        ),
        (None, _) if wait_ms == 0 => format!("asked the system to open \"{target}\""),
        (None, _) => format!(
            "asked the system to open \"{target}\"; no new window appeared in {wait_ms} ms"
        ),
    };
    let names = screen_infos(&screens().unwrap_or_default());
    let mut result = json!({
        "ok": true,
        "did": did,
        "state": state_block_in_step(),
    });
    if let Some(window) = appeared {
        let on = screen_at(
            &names,
            (window.x + window.w as i32 / 2) as f64,
            (window.y + window.h as i32 / 2) as f64,
        )
        .map(|screen| screen.label.clone());
        result["window"] = json!({
            "title": window.title,
            "app": window.app,
            "screen": on,
            "size": format!("{}x{}", window.w, window.h),
            "minimized": window.minimized,
            "maximized": window.maximized,
            "focused": window.focused,
        });
        result["note"] = json!(if !window.focused {
            "it is not in front yet - look at its screen and click it once before typing into it"
        } else if maximize && !window.maximized {
            "it keeps its own size; look at it (or photograph it with window: \"...\") and click \
             inside it"
        } else {
            "look at it (or photograph it with window: \"...\") before clicking anything in it"
        });
    } else if wait_ms > 0 {
        result["note"] = json!(
            "it may still be starting. desktop_windows or desktop_wait with window will show it \
             when it arrives."
        );
    }
    Ok(result)
}

/// Wait for something: a plain pause, a window to appear or come to the front,
/// or the screen the model is looking at to change. This is the tool that
/// replaces looking again and again at a screen that has not caught up.
fn tool_wait(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let started = std::time::Instant::now();
    if let Some(ms) = crate::tools::arg_u64(args, "ms") {
        let ms = ms.min(10_000);
        std::thread::sleep(Duration::from_millis(ms));
        return Ok(json!({
            "ok": true,
            "did": format!("waited {ms} ms"),
            "state": state_block_in_step(),
        }));
    }
    let window_want = args
        .get("window")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let until_change = crate::tools::arg_bool(args, "change")
        .unwrap_or(false);
    if window_want.is_none() && !until_change {
        bail!("say what to wait for: ms, window or change: true");
    }
    if until_change && LOOK_THUMB.lock().unwrap().is_none() {
        bail!(
            "nothing has been looked at yet, so there is nothing to watch for changes. Take a \
             screen look first."
        );
    }
    let timeout = crate::tools::arg_u64(args, "timeoutMs")
        .unwrap_or(5_000)
        .clamp(200, 15_000);
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout);
    let mut appeared = false;
    let mut changed = false;
    while std::time::Instant::now() < deadline {
        if ctx.cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        if let Some(want) = window_want {
            if let Some(hit) = best_match(&win::windows(), want) {
                if hit.focused || started.elapsed() >= Duration::from_millis(400) {
                    appeared = true;
                    break;
                }
            }
        }
        if until_change && changed_since_look() == Some(true) {
            changed = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    let waited = started.elapsed().as_millis() as u64;
    let mut result = json!({
        "ok": true,
        "did": if appeared {
            format!("waited {waited} ms: that window is now open")
        } else if changed {
            format!("waited {waited} ms: the screen changed")
        } else {
            format!("waited {waited} ms: nothing changed")
        },
        "appeared": appeared,
        "changed": changed,
        "state": state_block_in_step(),
    });
    if !appeared && !changed {
        result["note"] = json!(
            "nothing moved within the timeout. Look before acting again - the click or key may \
             not have landed the way you expected."
        );
    }
    Ok(result)
}

fn look_mapping() -> Result<Look> {
    LOOK.lock()
        .unwrap()
        .clone()
        .ok_or_else(|| {
            anyhow::anyhow!(
                "no screen has been looked at yet. Call take_screenshot with target \"screen\" \
                 first, then pass coordinates read off that image."
            )
        })
}

fn need_number(args: &Value, key: &str) -> Result<f64> {
    args.get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| anyhow::anyhow!("missing number '{key}'"))
}

fn optional_number(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(Value::as_f64)
}

/// A point in the last look's pixels -> desktop pixels, kept inside the screen.
fn screen_point(look: &Look, args: &Value) -> Result<(f64, f64)> {
    let x = need_number(args, "x")?;
    let y = need_number(args, "y")?;
    let frame = frame_for(look, PARENT_LOOK.lock().unwrap().clone(), &[(x, y)]);
    let look = &frame;
    // A look is scaled down to keep uploads small, so the picture is usually
    // smaller than the screen. A number taken from anywhere but that picture is
    // a number from nowhere; say so instead of clicking somewhere random.
    if x < 0.0 || y < 0.0 || x > look.image_w as f64 || y > look.image_h as f64 {
        bail!(
            "the point ({x}, {y}) is outside the \"{}\" picture, which is {}x{} pixels. Call \
             take_screenshot with target \"screen\" again and read the numbers off that image.",
            look.label,
            look.image_w,
            look.image_h,
        );
    }
    let (sx, sy) = look.to_screen(x, y);
    let left = look.origin_x as f64 + 1.0;
    let top = look.origin_y as f64 + 1.0;
    let right = look.origin_x as f64 + look.screen_w as f64 - 2.0;
    let bottom = look.origin_y as f64 + look.screen_h as f64 - 2.0;
    Ok((sx.clamp(left, right), sy.clamp(top, bottom)))
}

/// The picture some points were read off: the last look, or - when they only
/// fit the full look a close-up was cut from - that one. A close-up is for
/// reading small print; numbers outside it came from the full picture (Nov 23:
/// clicks after a palette close-up were refused as "outside the picture").
fn frame_for(look: &Look, parent: Option<Look>, points: &[(f64, f64)]) -> Look {
    let fits = |frame: &Look| {
        points.iter().all(|&(x, y)| {
            x >= 0.0 && y >= 0.0 && x <= frame.image_w as f64 && y <= frame.image_h as f64
        })
    };
    if !fits(look) {
        if let Some(parent) = parent.filter(|parent| fits(parent)) {
            return parent;
        }
    }
    look.clone()
}

fn image_point(look: &Look, x: f64, y: f64) -> (f64, f64) {
    let (ix, iy) = look.to_image(x.round() as i32, y.round() as i32);
    ((ix * 10.0).round() / 10.0, (iy * 10.0).round() / 10.0)
}

fn cursor_note(look: &Look) -> Value {
    let (x, y) = cursor_position();
    let (ix, iy) = image_point(look, x as f64, y as f64);
    json!({ "x": ix, "y": iy })
}

/// The last look, when there has been one. Keys, typing and a click where the
/// pointer already is name no picture coordinates, so they must not demand a
/// screenshot first: a run that works through named controls never takes one,
/// and its first key press failed with "no screen has been looked at yet".
fn look_if_any() -> Option<Look> {
    LOOK.lock().unwrap().clone()
}

/// Where the pointer is: in the last look's pixels when there is one, in screen
/// pixels when there is not.
fn cursor_note_any(look: Option<&Look>) -> Value {
    match look {
        Some(look) => cursor_note(look),
        None => {
            let (x, y) = cursor_position();
            json!({ "x": x, "y": y, "in": "screen pixels" })
        }
    }
}

/// The pointer travels to a control that was just pressed or filled by name.
/// Those calls go through the control's own automation and never needed the
/// mouse - which left the software's pointer parked where it was while things
/// happened on screen, so it looked as if the mouse did not work. Best effort
/// and only while the frame is up: nobody sees the pointer otherwise.
fn follow_control(cancel: &AtomicBool, x: f64, y: f64) {
    if !(ENGAGED.load(Ordering::SeqCst) && READY.load(Ordering::SeqCst)) {
        return;
    }
    let desk = virtual_bounds();
    let on_desk = x >= desk.x as f64
        && y >= desk.y as f64
        && x < (desk.x + desk.w as i32) as f64
        && y < (desk.y + desk.h as i32) as f64;
    if !on_desk || win::own_window_at(x, y) {
        return;
    }
    if in_sequence() {
        let _ = win::move_to(x, y);
        return;
    }
    let from = cursor_position();
    let _ = glide((from.0 as f64, from.1 as f64), (x, y), cancel);
}

// ── named controls ──────────────────────────────────────────────────────────
//
// The fast path. A screenshot costs a capture, an upload and the model reading
// numbers off pixels - seconds per click. Most buttons, menus, tabs and fields
// on Windows already say what they are through UI Automation, so these calls
// ask the window instead of looking at it (see `uia.rs`). The picture stays
// the fallback for canvases, games and custom-drawn apps.

/// A non-empty string argument, trimmed.
fn text_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

/// The window a named-control call works in: the one named in `window`, else
/// the user's window in front, else their top-most one that is on the desk.
/// With `front`, it is also brought to the front, so what the call does lands
/// where the user - and the next keystroke - expects it.
fn control_window(args: &Value, front: bool) -> Result<WindowEntry> {
    let list = win::windows();
    let target = match text_arg(args, "window") {
        Some(want) => best_match(&list, &want).cloned().ok_or_else(|| {
            anyhow::anyhow!(
                "no open window matches \"{want}\". Call desktop_windows to see what is open, or \
                 desktop_launch to start it."
            )
        })?,
        None => list
            .iter()
            .find(|entry| entry.focused && !entry.own)
            .or_else(|| list.iter().find(|entry| !entry.own && !entry.minimized))
            .cloned()
            .ok_or_else(|| {
                anyhow::anyhow!(
                    "none of the user's windows is open. Name one with window, or open it with \
                     desktop_launch."
                )
            })?,
    };
    if target.own {
        bail!("that window is the software's own; the agent never drives it");
    }
    if target.minimized || (front && !target.focused) {
        // Best effort: a control's own pattern works on a window behind the
        // others, so Windows refusing to raise it is no reason to give up.
        let _ = win::bring_to_front(target.hwnd);
        if target.minimized {
            std::thread::sleep(Duration::from_millis(160));
        }
    }
    Ok(window_now(target.hwnd).unwrap_or(target))
}

/// Where a desk point sits in the picture the model last looked at, when that
/// picture covers it - so a listed control can still be aimed at by x/y.
fn picture_point(x: f64, y: f64) -> Option<(i64, i64)> {
    let look = LOOK.lock().unwrap().clone()?;
    let (ix, iy) = look.to_image(x.round() as i32, y.round() as i32);
    let inside =
        ix >= 0.0 && iy >= 0.0 && ix <= look.image_w as f64 && iy <= look.image_h as f64;
    inside.then(|| (ix.round() as i64, iy.round() as i64))
}

fn control_json(control: &crate::uia::Control) -> Value {
    let (cx, cy) = control.center();
    let mut value = json!({
        "name": control.name.trim(),
        "role": control.role,
    });
    if let Some((px, py)) = picture_point(cx, cy) {
        value["at"] = json!([px, py]);
    }
    value
}

/// List the controls a window holds by name: the picture, in words, at a
/// fraction of the cost.
fn tool_find(args: &Value) -> Result<Value> {
    let window = control_window(args, false)?;
    let mut controls = crate::uia::list(window.hwnd)?;
    let role = text_arg(args, "role");
    if let Some(want) = text_arg(args, "name") {
        controls.retain(|control| crate::uia::score(control, &want, role.as_deref(), false) > 0);
    } else if let Some(role) = role.as_ref().map(|text| text.to_lowercase()) {
        controls.retain(|control| control.role == role || control.role.contains(&role));
    }
    let limit = crate::tools::arg_u64(args, "limit")
        .unwrap_or(80)
        .clamp(1, 300) as usize;
    let total = controls.len();
    let lines: Vec<String> = controls
        .iter()
        .take(limit)
        .map(|control| {
            let (cx, cy) = control.center();
            match picture_point(cx, cy) {
                Some((px, py)) => format!("{} at ({px}, {py})", crate::uia::describe(control)),
                None => crate::uia::describe(control),
            }
        })
        .collect();
    let note = if total == 0 {
        "This window names none of its controls (or none match): it is probably a canvas, a \
         game or a custom-drawn app. Look with take_screenshot target \"screen\" and click by x/y."
            .to_string()
    } else {
        let mut note = "Press one with desktop_click element: \"<its name>\" (add role when two \
                        share a name) and fill a field with desktop_type element - no screenshot \
                        needed."
            .to_string();
        if total > lines.len() {
            note.push_str(&format!(
                " Only the first {} of {total} are shown; pass name or role to narrow the list.",
                lines.len()
            ));
        }
        note
    };
    Ok(json!({
        "ok": true,
        "window": window.title,
        "app": window.app,
        "count": total,
        "controls": lines,
        "note": note,
        "state": state_block(),
    }))
}

/// Press a control by name. A plain left click goes through the control's own
/// automation pattern when it has one - no pointer travel, no picture; a
/// right, middle or double click, or a control with no pattern, gets the real
/// mouse at its centre.
fn click_element(ctx: &ToolRunContext, args: &Value, want: &str) -> Result<Value> {
    let before_front = foreground_key();
    let button = parse_button(args)?;
    let clicks = parse_clicks(args);
    let role = text_arg(args, "role");
    let window = control_window(args, true)?;
    let plain = button == Button::Left && clicks == 1;
    let (control, pattern) = if plain {
        match crate::uia::press(window.hwnd, want, role.as_deref())? {
            (control, crate::uia::Pressed::Done { how, pending }) => (control, Some((how, pending))),
            (control, crate::uia::Pressed::NeedsMouse) => (control, None),
        }
    } else {
        let controls = crate::uia::list(window.hwnd)?;
        let control = crate::uia::best(&controls, want, role.as_deref(), false)
            .map(|(_, control)| control.clone())
            .ok_or_else(|| crate::uia::no_match_for(want, role.as_deref(), &controls))?;
        (control, None)
    };
    let (cx, cy) = control.center();
    if pattern.is_none() {
        click_control_mouse(ctx, &control, button, clicks)?;
    } else {
        // The ripple marks the control either way; a control pressed through its own
        // pattern gets the pointer too, so the user sees it arrive where it acted.
        follow_control(&ctx.cancel, cx, cy);
    }
    register_click(cx, cy);
    let mut changed = screen_changed_after(ctx, before_front.as_ref());
    let state = state_block_in_step();
    if changed == Some(false) && foreground_changed(before_front.as_ref(), foreground_key().as_ref()) {
        changed = Some(true);
    }
    let did = click_did_text(&control, pattern, button, clicks, &window.title);
    let result = json!({
        "ok": true,
        "did": did,
        "control": control_json(&control),
        "state": state,
    });
    Ok(report_change(result, changed))
}

/// Fill a field by name. A plain field takes the whole text at once (what was
/// in it is replaced); anything else is focused and typed into at its caret.
fn type_element(ctx: &ToolRunContext, args: &Value, want: &str) -> Result<Value> {
    let text = args
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("missing text"))?;
    if text.is_empty() {
        bail!("nothing to type");
    }
    let text: String = text.chars().take(4_000).collect();
    let typed = text.chars().count();
    let role = text_arg(args, "role");
    let window = control_window(args, true)?;
    let (control, direct) = crate::uia::set_text(window.hwnd, want, role.as_deref(), &text)?;
    let (field_x, field_y) = control.center();
    follow_control(&ctx.cancel, field_x, field_y);
    if !direct {
        refuse_own_focus()?;
        type_text(&text, &ctx.cancel)?;
    }
    if crate::tools::arg_bool(args, "submit").unwrap_or(false) {
        std::thread::sleep(Duration::from_millis(30));
        refuse_own_focus()?;
        press_keys(&[vk_named("enter")?], &ctx.cancel)?;
    }
    let what = crate::uia::describe(&control);
    let did = if direct {
        format!("set {what} to {typed} characters")
    } else {
        format!("typed {typed} characters into {what}")
    };
    Ok(json!({
        "ok": true,
        "did": did,
        "typed": text.chars().take(120).collect::<String>(),
        "control": control_json(&control),
        "state": state_block_in_step(),
    }))
}

fn tool_move(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let look = look_mapping()?;
    let (sx, sy) = screen_point(&look, args)?;
    refuse_own_window(sx, sy)?;
    if in_sequence() {
        win::move_to(sx, sy)?;
    } else {
        let from = cursor_position();
        glide((from.0 as f64, from.1 as f64), (sx, sy), &ctx.cancel)?;
    }
    Ok(json!({
        "ok": true,
        "did": "moved the pointer",
        "cursor": cursor_note(&look),
        "state": state_block_in_step(),
    }))
}

fn parse_button(args: &Value) -> Result<Button> {
    Ok(match args.get("button").and_then(Value::as_str).unwrap_or("left") {
        "right" => Button::Right,
        "middle" => Button::Middle,
        "left" | "" => Button::Left,
        other => bail!("unknown button '{other}'; use left, right or middle"),
    })
}

fn parse_clicks(args: &Value) -> u32 {
    crate::tools::arg_u64(args, "clicks")
        .unwrap_or(1)
        .clamp(1, 3) as u32
}

/// Where a click by coordinates lands once it is aimed.
struct Aim {
    x: f64,
    y: f64,
    /// The control under the final point, when the screen said.
    hit: Option<crate::uia::Control>,
    /// The point was moved onto a control it just missed.
    snapped: bool,
}

/// How far, in screen pixels, a click may be moved onto a control it missed.
const SNAP_REACH: i32 = 22;

/// The distance from a point to a control's box; 0 inside it.
fn distance_to(control: &crate::uia::Control, x: f64, y: f64) -> f64 {
    let dx = (control.x as f64 - x).max(0.0).max(x - (control.x + control.w) as f64);
    let dy = (control.y as f64 - y).max(0.0).max(y - (control.y + control.h) as f64);
    (dx * dx + dy * dy).sqrt()
}

/// Aim a left click. A picture read by eye is often a few pixels off, and a
/// point that lands on the bare background beside a button clicks nothing.
/// When the point is on no control - or on one where any point is fine (a
/// field, a slider) it stays exactly as aimed - but a button, link, tab, menu
/// item or list entry sits within a few pixels, the click is moved onto it:
/// the part of it nearest the aim, kept off its very edges.
fn aim_click(x: f64, y: f64) -> Aim {
    let at = (x.round() as i32, y.round() as i32);
    let mut points = vec![at];
    for reach in [SNAP_REACH / 2, SNAP_REACH] {
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)] {
            points.push((at.0 + dx * reach, at.1 + dy * reach));
        }
    }
    let as_aimed = |hit: Option<crate::uia::Control>| Aim { x, y, hit, snapped: false };
    let Ok(hits) = crate::uia::hits(points) else {
        return as_aimed(None);
    };
    let here = hits.first().cloned().flatten();
    if let Some(hit) = &here {
        if hit.pressable || crate::uia::takes_any_point(&hit.control.role) {
            return as_aimed(Some(hit.control.clone()));
        }
    }
    let nearest = hits
        .iter()
        .skip(1)
        .flatten()
        .filter(|hit| hit.pressable && hit.control.enabled)
        // A whole panel or page is not a near miss.
        .filter(|hit| hit.control.w <= 900 && hit.control.h <= 300)
        .map(|hit| (distance_to(&hit.control, x, y), hit.control.clone()))
        .filter(|(distance, _)| *distance <= SNAP_REACH as f64)
        .min_by(|a, b| a.0.total_cmp(&b.0));
    let Some((_, control)) = nearest else {
        return as_aimed(here.map(|hit| hit.control));
    };
    let inner = |start: i32, size: i32, value: f64| {
        let low = start as f64 + size as f64 * 0.25;
        let high = start as f64 + size as f64 * 0.75;
        value.clamp(low, high.max(low))
    };
    Aim {
        x: inner(control.x, control.w, x),
        y: inner(control.y, control.h, y),
        hit: Some(control),
        snapped: true,
    }
}

fn tool_click(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    // A control named by the model needs no picture at all: no look, no
    // coordinates, often not even the pointer.
    if let Some(element) = click_element_arg(args) {
        return click_element(ctx, args, &element);
    }
    let button = parse_button(args)?;
    let clicks = parse_clicks(args);
    let x_opt = optional_number(args, "x");
    let y_opt = optional_number(args, "y");
    if x_opt.is_some() != y_opt.is_some() {
        bail!("both x and y are required when clicking by coordinates");
    }
    let has_point = x_opt.is_some() && y_opt.is_some();
    let look = if has_point { Some(look_mapping()?) } else { look_if_any() };
    let mut aimed: Option<Aim> = None;
    let target = if let (true, Some(look)) = (has_point, look.as_ref()) {
        let (sx, sy) = screen_point(look, args)?;
        refuse_own_window(sx, sy)?;
        // A left click is settled onto a control it just missed; a right or
        // middle click often means the empty space itself (a context menu).
        let aim = if button == Button::Left {
            aim_click(sx, sy)
        } else {
            Aim { x: sx, y: sy, hit: None, snapped: false }
        };
        if aim.snapped {
            refuse_own_window(aim.x, aim.y)?;
        }
        let from = cursor_position();
        glide((from.0 as f64, from.1 as f64), (aim.x, aim.y), &ctx.cancel)?;
        let point = (aim.x.round() as i32, aim.y.round() as i32);
        aimed = Some(aim);
        point
    } else {
        // Clicking "where the pointer already is" answers to the same deny
        // list: the check is about the point being clicked, not how it was
        // chosen.
        let (cx, cy) = cursor_position();
        refuse_own_window(cx as f64, cy as f64)?;
        (cx, cy)
    };
    let before_front = foreground_key();
    let (x, y) = target;
    for index in 0..clicks {
        if ctx.cancel.load(Ordering::SeqCst) {
            release_all();
            bail!("cancelled");
        }
        // The user's own mouse no longer stops a run, so it may have moved the
        // pointer since the glide: put it back on the target right before the
        // press, or the click lands wherever their hand left it.
        win::move_to(x as f64, y as f64)?;
        click_once(button)?;
        if index + 1 < clicks {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    register_click(x as f64, y as f64);
    // The honest part: whether that click actually changed anything. A blind
    // "ok" is what sent the old runs clicking the same pixel over and over.
    let mut changed = screen_changed_after(ctx, before_front.as_ref());
    let state = state_block_in_step();
    if changed == Some(false) && foreground_changed(before_front.as_ref(), foreground_key().as_ref()) {
        changed = Some(true);
    }
    let label = match button {
        Button::Left => "left",
        Button::Right => "right",
        Button::Middle => "middle",
    };
    let times = if clicks > 1 {
        format!(" x{clicks}")
    } else {
        String::new()
    };
    let mut result = json!({
        "ok": true,
        "did": format!("{label} click{times} at {x},{y}"),
        "cursor": cursor_note_any(look.as_ref()),
        "state": state,
    });
    // What the click landed on, so a near miss is visible in the answer.
    if let Some(aim) = &aimed {
        if let Some(control) = &aim.hit {
            result["clicked"] = control_json(control);
        }
        if aim.snapped {
            result["aimed"] = json!(
                "the point was on no control, a few pixels from this one - the click was moved onto it"
            );
        }
    }
    Ok(report_change(result, changed))
}

fn tool_drag(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let from_x = need_number(args, "fromX")?;
    let from_y = need_number(args, "fromY")?;
    let to_x = need_number(args, "toX")?;
    let to_y = need_number(args, "toY")?;
    let look = frame_for(
        &look_mapping()?,
        PARENT_LOOK.lock().unwrap().clone(),
        &[(from_x, from_y), (to_x, to_y)],
    );
    let (sx, sy) = look.to_screen(from_x, from_y);
    let (ex, ey) = look.to_screen(to_x, to_y);
    refuse_own_window(sx, sy)?;
    refuse_own_window(ex, ey)?;
    let steps = crate::tools::arg_u64(args, "durationMs")
        .unwrap_or(600)
        .clamp(150, 4_000);
    let before_front = foreground_key();
    let start = cursor_position();
    glide((start.0 as f64, start.1 as f64), (sx, sy), &ctx.cancel)?;
    std::thread::sleep(Duration::from_millis(60));
    mouse_button(Button::Left, true)?;
    let outcome = glide_timed((sx, sy), (ex, ey), steps, &ctx.cancel);
    mouse_button(Button::Left, false)?;
    outcome?;
    let mut changed = screen_changed_after(ctx, before_front.as_ref());
    let state = state_block_in_step();
    if changed == Some(false) && foreground_changed(before_front.as_ref(), foreground_key().as_ref()) {
        changed = Some(true);
    }
    let result = json!({
        "ok": true,
        "did": "dragged and released",
        "cursor": cursor_note(&look),
        "state": state,
    });
    Ok(report_change(result, changed))
}

/// One whole brush stroke in one call: press at the first point, glide through
/// every point in order, release. Drawing with single moves costs a call and a
/// look per step; a stroke costs one.
fn tool_draw(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let points = parse_points(args)?;
    let look = frame_for(&look_mapping()?, PARENT_LOOK.lock().unwrap().clone(), &points);
    let mut screen_points = Vec::with_capacity(points.len());
    for (x, y) in &points {
        let (sx, sy) = look.to_screen(*x, *y);
        refuse_own_window(sx, sy)?;
        screen_points.push((sx, sy));
    }
    let segment = |pair: &[(f64, f64)]| {
        ((pair[1].0 - pair[0].0).powi(2) + (pair[1].1 - pair[0].1).powi(2)).sqrt()
    };
    // The stroke's own length sets the default pace, so a long outline takes
    // about a second and a tiny tick stays instant.
    let total: f64 = screen_points.windows(2).map(segment).sum();
    let duration = crate::tools::arg_u64(args, "durationMs")
        .unwrap_or_else(|| (total * 0.55).round() as u64)
        .clamp(120, 6_000);
    let before_front = foreground_key();
    let start = cursor_position();
    glide((start.0 as f64, start.1 as f64), screen_points[0], &ctx.cancel)?;
    std::thread::sleep(Duration::from_millis(40));
    mouse_button(Button::Left, true)?;
    let lengths: Vec<f64> = screen_points.windows(2).map(segment).collect();
    let durations = segment_durations_ms(&lengths, duration);
    // Every segment gets its share of the total duration, so the brush moves
    // steadily through every corner instead of rushing later segments.
    let stroke = (|| -> Result<()> {
        for (pair, ms) in screen_points.windows(2).zip(durations) {
            glide_timed(pair[0], pair[1], ms, &ctx.cancel)?;
        }
        Ok(())
    })();
    mouse_button(Button::Left, false)?;
    stroke?;
    let mut changed = screen_changed_after(ctx, before_front.as_ref());
    let state = state_block_in_step();
    if changed == Some(false) && foreground_changed(before_front.as_ref(), foreground_key().as_ref()) {
        changed = Some(true);
    }
    let result = json!({
        "ok": true,
        "did": format!(
            "drew one stroke through {} points, {} px of line",
            screen_points.len(),
            total.round()
        ),
        "cursor": cursor_note(&look),
        "state": state,
    });
    Ok(report_change(result, changed))
}

/// Read a stroke's points: `[[x, y], ..]` or `[{"x": .., "y": ..}, ..]`. The
/// list is capped - a stroke is a stroke, not a script that runs for minutes.
fn parse_points(args: &Value) -> Result<Vec<(f64, f64)>> {
    let Some(items) = args.get("points").and_then(Value::as_array) else {
        bail!("missing points: the list of points the stroke passes through");
    };
    let mut points = Vec::with_capacity(items.len());
    for item in items {
        let pair = match item {
            Value::Array(pair) if pair.len() == 2 => (pair[0].as_f64(), pair[1].as_f64()),
            Value::Object(_) => (
                crate::tools::arg_f64(item, "x"),
                crate::tools::arg_f64(item, "y"),
            ),
            _ => (None, None),
        };
        match pair {
            (Some(x), Some(y)) => points.push((x, y)),
            _ => bail!("every point needs an x and a y, as [x, y] or {{\"x\": .., \"y\": ..}}"),
        }
    }
    if points.len() < 2 {
        bail!("a stroke needs at least two points");
    }
    points.truncate(400);
    Ok(points)
}

/// How a scroll reports itself. The words have to match the direction that was
/// actually sent: a turn upward said "down" read to the model as a scroll that
/// had not happened, so it tried again, and again, and the page never moved.
fn scroll_wording(amount: f64, horizontal: bool, steps: u32) -> String {
    let direction = match (horizontal, amount < 0.0) {
        (true, true) => "left",
        (true, false) => "right",
        (false, true) => "up",
        (false, false) => "down",
    };
    format!(
        "scrolled {direction} {} notch{}",
        amount.abs(),
        if steps == 1 { "" } else { "es" }
    )
}

fn tool_scroll(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let has_point = optional_number(args, "x").is_some() && optional_number(args, "y").is_some();
    let look = if has_point { Some(look_mapping()?) } else { look_if_any() };
    let mut wheel_at = None;
    if let (true, Some(look)) = (has_point, look.as_ref()) {
        let (sx, sy) = screen_point(look, args)?;
        refuse_own_window(sx, sy)?;
        let from = cursor_position();
        glide((from.0 as f64, from.1 as f64), (sx, sy), &ctx.cancel)?;
        std::thread::sleep(Duration::from_millis(25));
        wheel_at = Some((sx, sy));
    } else {
        // A wheel turn lands on whatever is under the pointer, the app's own
        // window included, so it gets the same refusal as a named point.
        let (cx, cy) = cursor_position();
        refuse_own_window(cx as f64, cy as f64)?;
    }
    let amount = crate::tools::arg_f64(args, "amount")
        .unwrap_or(3.0)
        .clamp(-30.0, 30.0);
    let horizontal = crate::tools::arg_bool(args, "horizontal")
        .unwrap_or(false);
    let steps = amount.abs().ceil().max(1.0) as u32;
    // The wheel is read by the window that holds the keyboard focus, not by the
    // one under the pointer - a click lands where it is aimed, a wheel turn does
    // not. At the start of a step that focus is usually the software's own
    // window, so a turn sent with nothing focused first scrolled the app itself
    // and the window the agent was reading never moved: the run saw the same
    // "scrolled" answer every time and the page stayed where it was. Hand the
    // window under the aim the foreground before the first notch. Best-effort -
    // a window that refuses the foreground still gets the wheel, which is what
    // used to happen.
    let (aim_x, aim_y) = match wheel_at {
        Some(point) => point,
        None => {
            let (cx, cy) = cursor_position();
            (cx as f64, cy as f64)
        }
    };
    if let Some(hwnd) = win::top_window_at(aim_x, aim_y) {
        let _ = win::bring_to_front(hwnd);
    }
    for _ in 0..steps {
        if ctx.cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        // A wheel turn scrolls whatever is under the pointer: keep it on the
        // aimed spot even if the user's hand moved the mouse meanwhile.
        if let Some((px, py)) = wheel_at {
            win::move_to(px, py)?;
        }
        wheel(amount.signum() as i32, horizontal)?;
        std::thread::sleep(Duration::from_millis(20));
    }
    // Said the way it was done. A turn upward reported as "down" read to the
    // model as a scroll that had not happened, so it tried again and again.
    Ok(json!({
        "ok": true,
        "did": scroll_wording(amount, horizontal, steps),
        "cursor": cursor_note_any(look.as_ref()),
        "state": state_block_in_step(),
    }))
}

fn tool_type(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    if let Some(element) = text_arg(args, "element") {
        return type_element(ctx, args, &element);
    }
    let look = look_if_any();
    let text = args
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("missing text"))?;
    if text.is_empty() {
        bail!("nothing to type");
    }
    refuse_own_focus()?;
    // A wall of text is a wall of real keystrokes, so it is capped: a bad call
    // must never spend minutes typing into whatever window happens to be up.
    let text: String = text.chars().take(4_000).collect();
    let typed = text.chars().count();
    type_text(&text, &ctx.cancel)?;
    if crate::tools::arg_bool(args, "submit").unwrap_or(false) {
        std::thread::sleep(Duration::from_millis(30));
        press_keys(&[vk_named("enter")?], &ctx.cancel)?;
    }
    Ok(json!({
        "ok": true,
        "did": format!("typed {typed} characters"),
        "typed": text.chars().take(120).collect::<String>(),
        "cursor": cursor_note_any(look.as_ref()),
        "state": state_block_in_step(),
    }))
}

fn tool_keys(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let look = look_if_any();
    let spec = match args.get("keys") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("+"),
        _ => bail!("missing keys, e.g. \"ctrl+s\" or [\"ctrl\", \"s\"]"),
    };
    let keys = parse_keys(&spec)?;
    refuse_own_focus()?;
    let before_front = foreground_key();
    press_keys(&keys, &ctx.cancel)?;
    let mut changed = screen_changed_after(ctx, before_front.as_ref());
    let state = state_block_in_step();
    if changed == Some(false) && foreground_changed(before_front.as_ref(), foreground_key().as_ref()) {
        changed = Some(true);
    }
    let result = json!({
        "ok": true,
        "did": format!("pressed {spec}"),
        "cursor": cursor_note_any(look.as_ref()),
        "state": state,
    });
    Ok(report_change(result, changed))
}

// ── raw input ───────────────────────────────────────────────────────────────

#[cfg(windows)]
mod win {
    use super::*;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
        KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
        MOUSEINPUT, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
        MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, BringWindowToTop, EnumWindows, GetAncestor, GetCursorPos,
        GetForegroundWindow, GetSystemMetrics, GetWindowLongPtrW, GetWindowPlacement,
        GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsChild, IsIconic,
        IsWindowVisible, IsZoomed, SetCursorPos, SetForegroundWindow, SetWindowPos, ShowWindow,
        SystemParametersInfoW, WindowFromPoint, ASFW_ANY, GA_ROOT, GWL_EXSTYLE, HWND_NOTOPMOST,
        HWND_TOPMOST, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        SPIF_SENDCHANGE, SPI_SETCURSORS, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        SW_MAXIMIZE, SW_RESTORE, SW_SHOWMAXIMIZED, SW_SHOWNORMAL, WINDOWPLACEMENT, WS_EX_TOOLWINDOW,
    };

    fn mouse_flags(parts: &[MOUSE_EVENT_FLAGS]) -> MOUSE_EVENT_FLAGS {
        MOUSE_EVENT_FLAGS(parts.iter().fold(0, |all, part| all | part.0))
    }

    fn key_flags(parts: &[KEYBD_EVENT_FLAGS]) -> KEYBD_EVENT_FLAGS {
        KEYBD_EVENT_FLAGS(parts.iter().fold(0, |all, part| all | part.0))
    }

    pub(super) fn send(inputs: &[INPUT]) -> Result<()> {
        if inputs.is_empty() {
            return Ok(());
        }
        let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            let code = unsafe { windows::Win32::Foundation::GetLastError() };
            bail!(
                "Windows refused that input (error {}). It is probably an administrator \
                 window; say so instead of retrying.",
                code.0
            );
        }
        *LAST_INJECT.lock().unwrap() = Some(std::time::Instant::now());
        Ok(())
    }

    /// Put this thread in true screen pixels (per-monitor aware v2), the same
    /// pixels the screenshots and the monitor layout are measured in.
    pub(super) fn per_monitor_thread() {
        use windows::Win32::UI::HiDpi::{
            SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        };
        unsafe {
            let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
    }

    /// Cover exactly `rect` with the frame, and check that it did: a move onto
    /// a monitor with other scaling makes Windows resize the window on its own,
    /// so the place is made again until the window reads back right.
    pub(super) fn place_frame(hwnd: isize, rect: super::Rect) {
        use windows::Win32::UI::WindowsAndMessaging::SWP_NOZORDER;
        let hwnd = HWND(hwnd as *mut _);
        if hwnd.is_invalid() {
            return;
        }
        per_monitor_thread();
        for _ in 0..3 {
            let mut now = RECT::default();
            let placed = unsafe { GetWindowRect(hwnd, &mut now) }.is_ok()
                && now.left == rect.x
                && now.top == rect.y
                && now.right - now.left == rect.w as i32
                && now.bottom - now.top == rect.h as i32;
            if placed {
                return;
            }
            unsafe {
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    rect.x,
                    rect.y,
                    rect.w as i32,
                    rect.h as i32,
                    SWP_NOACTIVATE | SWP_NOZORDER,
                );
            }
        }
    }

    /// Move the real pointer to a desk pixel.
    ///
    /// Sends a real `SendInput` absolute virtual-desk move first so windows and
    /// WinUI 3 canvases receive genuine pointer-move / drag events at every glide
    /// step, then verifies `cursor_pos()` and snaps with `SetCursorPos` only if
    /// normalized rounding left the cursor off by a pixel across mixed-DPI monitors.
    pub(super) fn move_to(x: f64, y: f64) -> Result<()> {
        per_monitor_thread();
        let target = (x.round() as i32, y.round() as i32);
        let (vx, vy, vw, vh) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            )
        };
        let (vx, vy, vw, vh) = if vw > 0 && vh > 0 {
            (vx, vy, vw, vh)
        } else {
            let rect = virtual_bounds();
            (rect.x, rect.y, rect.w as i32, rect.h as i32)
        };
        let (nx, ny) = super::normalize_virtual_point(target.0, target.1, vx, vy, vw, vh);
        let flags = mouse_flags(&[
            MOUSEEVENTF_MOVE,
            MOUSEEVENTF_ABSOLUTE,
            MOUSEEVENTF_VIRTUALDESK,
        ]);
        send(&[INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: nx,
                    dy: ny,
                    mouseData: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: INJECTED_TAG,
                },
            },
        }])?;
        if cursor_pos() != target {
            let _ = unsafe { SetCursorPos(target.0, target.1) };
        }
        Ok(())
    }

    pub(super) fn button_event(button: Button, down: bool) -> Result<()> {
        let flag = match (button, down) {
            (Button::Left, true) => MOUSEEVENTF_LEFTDOWN,
            (Button::Left, false) => MOUSEEVENTF_LEFTUP,
            (Button::Right, true) => MOUSEEVENTF_RIGHTDOWN,
            (Button::Right, false) => MOUSEEVENTF_RIGHTUP,
            (Button::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
            (Button::Middle, false) => MOUSEEVENTF_MIDDLEUP,
        };
        send(&[INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: mouse_flags(&[flag]),
                    time: 0,
                    dwExtraInfo: INJECTED_TAG,
                },
            },
        }])
    }

    pub(super) fn wheel_event(notches: i32, horizontal: bool) -> Result<()> {
        // The tool's positive turns down or right. Windows counts the vertical
        // wheel the other way (positive is a turn away from the user, which
        // scrolls up), so only that one is flipped.
        let (data, flag) = if horizontal {
            ((notches * 120) as u32, MOUSEEVENTF_HWHEEL)
        } else {
            ((-notches * 120) as u32, MOUSEEVENTF_WHEEL)
        };
        send(&[INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: data,
                    dwFlags: mouse_flags(&[flag]),
                    time: 0,
                    dwExtraInfo: INJECTED_TAG,
                },
            },
        }])
    }

    pub(super) fn key_event(vk: u16, extended: bool, down: bool) -> Result<()> {
        let mut flags = Vec::new();
        if extended {
            flags.push(KEYEVENTF_EXTENDEDKEY);
        }
        if !down {
            flags.push(KEYEVENTF_KEYUP);
        }
        send(&[INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    wScan: 0,
                    dwFlags: key_flags(&flags),
                    time: 0,
                    dwExtraInfo: INJECTED_TAG,
                },
            },
        }])
    }

    /// A whole string as keyboard input: every UTF-16 unit goes down and up in
    /// one SendInput call, which is what makes typing a sentence one round trip
    /// instead of one per character.
    pub(super) fn unicode_text(units: &[u16]) -> Result<()> {
        let mut inputs = Vec::with_capacity(units.len() * 2);
        for unit in units {
            for down in [true, false] {
                let flags = if down {
                    vec![KEYEVENTF_UNICODE]
                } else {
                    vec![KEYEVENTF_UNICODE, KEYEVENTF_KEYUP]
                };
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0),
                            wScan: *unit,
                            dwFlags: key_flags(&flags),
                            time: 0,
                            dwExtraInfo: INJECTED_TAG,
                        },
                    },
                });
            }
        }
        send(&inputs)
    }

    pub(super) fn cursor_pos() -> (i32, i32) {
        let mut point = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut point) }.is_err() {
            return (0, 0);
        }
        (point.x, point.y)
    }

    /// Whether a point belongs to one of the app's own windows - the software
    /// is off limits to itself, so the frame it draws is the one exception.
    pub(super) fn own_window_at(x: f64, y: f64) -> bool {
        let point = POINT {
            x: x.round() as i32,
            y: y.round() as i32,
        };
        let under = unsafe { WindowFromPoint(point) };
        if under.is_invalid() {
            return false;
        }
        let overlay = OVERLAY_HWND.load(Ordering::SeqCst);
        if overlay != 0 {
            let overlay = HWND(overlay as *mut _);
            if under == overlay || unsafe { IsChild(overlay, under).as_bool() } {
                return false;
            }
        }
        // The window under the point is often a child, and the app's web view
        // is a child owned by the WebView2 helper process - so its own process
        // id says nothing. The top-level window it sits in is the app's.
        let root = unsafe { GetAncestor(under, GA_ROOT) };
        let mine = std::process::id();
        [under, root].into_iter().filter(|window| !window.is_invalid()).any(|window| {
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
            pid == mine
        })
    }

    /// The top-level window under a point: the one a wheel turn is read by.
    ///
    /// None when the point lands on one of the app's own windows (the frame
    /// included - it is click-through, so a wheel "over" it belongs to whatever
    /// is beneath). The wheel needs the name of a window to hand the
    /// foreground to, and the app is never that window.
    pub(super) fn top_window_at(x: f64, y: f64) -> Option<isize> {
        let point = POINT {
            x: x.round() as i32,
            y: y.round() as i32,
        };
        let under = unsafe { WindowFromPoint(point) };
        if under.is_invalid() {
            return None;
        }
        let root = unsafe { GetAncestor(under, GA_ROOT) };
        let root = if root.is_invalid() { under } else { root };
        let overlay = OVERLAY_HWND.load(Ordering::SeqCst);
        if overlay != 0 && root.0 as isize == overlay {
            return None;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(root, Some(&mut pid)) };
        if pid == std::process::id() {
            return None;
        }
        Some(root.0 as isize)
    }

    /// Whether one of the app's own windows holds the keyboard focus right
    /// now. Typing has no point to check, so this is the check it gets: the
    /// keys would land wherever focus is, and focus must not be on us. The
    /// frame never counts - it is built non-activating and never takes focus.
    pub(super) fn own_window_focused() -> bool {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_invalid() {
            return false;
        }
        let overlay = OVERLAY_HWND.load(Ordering::SeqCst);
        if overlay != 0 && hwnd.0 as isize == overlay {
            return false;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        pid == std::process::id()
    }

    /// A window's title, as Windows holds it.
    fn window_title(hwnd: HWND) -> String {
        let mut buffer = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, &mut buffer) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buffer[..len as usize])
            .trim()
            .to_string()
    }

    /// The program behind a window ("chrome.exe"), for naming and matching.
    fn process_name(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buffer = [0u16; 512];
            let mut size = buffer.len() as u32;
            let name = if QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buffer.as_mut_ptr()),
                &mut size,
            )
            .is_ok()
            {
                let full = String::from_utf16_lossy(&buffer[..size as usize]);
                full.rsplit(['\\', '/']).next().unwrap_or("").to_string()
            } else {
                String::new()
            };
            let _ = CloseHandle(handle);
            name
        }
    }

    /// A window's place on the desk, in desktop pixels. A minimized window has
    /// no place of its own - Windows parks it off the desk entirely - so its
    /// normal rectangle is reported instead: that is where it comes back to,
    /// and it is what a person means by "where is that window".
    pub(super) fn window_rect(hwnd: isize) -> Option<Rect> {
        let hwnd = HWND(hwnd as *mut _);
        unsafe {
            if IsIconic(hwnd).as_bool() {
                let mut placement = WINDOWPLACEMENT::default();
                placement.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
                if GetWindowPlacement(hwnd, &mut placement).is_ok() {
                    let rect = placement.rcNormalPosition;
                    return Some(Rect {
                        x: rect.left,
                        y: rect.top,
                        w: (rect.right - rect.left).max(0) as u32,
                        h: (rect.bottom - rect.top).max(0) as u32,
                    });
                }
            }
            let mut rect = RECT::default();
            let dwm_ok = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut rect as *mut RECT as *mut core::ffi::c_void,
                std::mem::size_of::<RECT>() as u32,
            )
            .is_ok()
                && rect.right > rect.left
                && rect.bottom > rect.top;
            if !dwm_ok && GetWindowRect(hwnd, &mut rect).is_err() {
                return None;
            }
            Some(Rect {
                x: rect.left,
                y: rect.top,
                w: (rect.right - rect.left).max(0) as u32,
                h: (rect.bottom - rect.top).max(0) as u32,
            })
        }
    }

    /// Bring a minimized window back onto the desk. Returns whether it was
    /// minimized at all - the callers say so in their answer, because putting a
    /// window back is something the user sees.
    pub(super) fn unminimize(hwnd: isize) -> bool {
        let hwnd = HWND(hwnd as *mut _);
        if hwnd.is_invalid() || !unsafe { IsIconic(hwnd) }.as_bool() {
            return false;
        }
        unsafe {
            let _ = ShowWindow(hwnd, SW_RESTORE);
            std::thread::sleep(Duration::from_millis(120));
        }
        true
    }

    /// Fill the screen with a window. That is the state which makes driving an
    /// app fast - the whole screen is the app, so a picture of it is a picture
    /// of everything - and it is what Windows calls "zoomed". Returns whether
    /// the window ended up maximized, so the answer can be honest when some
    /// fixed-size window refuses.
    pub(super) fn maximize(hwnd: isize) -> bool {
        let hwnd = HWND(hwnd as *mut _);
        if hwnd.is_invalid() {
            return false;
        }
        unsafe {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
                std::thread::sleep(Duration::from_millis(80));
            }
            let _ = ShowWindow(hwnd, SW_MAXIMIZE);
            std::thread::sleep(Duration::from_millis(60));
            IsZoomed(hwnd).as_bool()
        }
    }

    /// Whether a window is filling its screen right now.
    pub(super) fn is_maximized(hwnd: isize) -> bool {
        let hwnd = HWND(hwnd as *mut _);
        if hwnd.is_invalid() {
            return false;
        }
        unsafe { IsZoomed(hwnd).as_bool() }
    }

    /// The window in front right now: its handle, title and app.
    pub(super) fn foreground() -> Option<(isize, String, String)> {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_invalid() {
            return None;
        }
        let title = window_title(hwnd);
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let app = process_name(pid);
        if title.is_empty() && app.is_empty() {
            return None;
        }
        Some((hwnd.0 as isize, title, app))
    }

    /// Every open window the agent could use: titled, visible, not a tool
    /// window, not one of our own decorations. Top of the pile first.
    pub(super) fn windows() -> Vec<WindowEntry> {
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            let list = &mut *(data.0 as *mut Vec<WindowEntry>);
            if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
                return BOOL(1);
            }
            let ex_style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
            if ex_style & WS_EX_TOOLWINDOW.0 as isize != 0 {
                return BOOL(1);
            }
            // A cloaked window is marked "visible" by Windows but is not really
            // on screen - the ghost of a closed store app, for instance.
            let mut cloaked = 0u32;
            let cloaked_ok = unsafe {
                DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_CLOAKED,
                    &mut cloaked as *mut u32 as *mut core::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                )
            }
            .is_ok();
            if cloaked_ok && cloaked != 0 {
                return BOOL(1);
            }
            let title = window_title(hwnd);
            if title.is_empty() {
                return BOOL(1);
            }
            let Some(rect) = window_rect(hwnd.0 as isize) else {
                return BOOL(1);
            };
            if rect.w == 0 || rect.h == 0 {
                return BOOL(1);
            }
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
            let own = pid == std::process::id();
            // The frame itself is a decoration, not a window anyone can use.
            if own && title.contains("computer use") {
                return BOOL(1);
            }
            // Is something else sitting on top of the middle of it?
            let middle = POINT {
                x: rect.x + rect.w as i32 / 2,
                y: rect.y + rect.h as i32 / 2,
            };
            let under = unsafe { WindowFromPoint(middle) };
            let mut covered = false;
            if !under.is_invalid() {
                let root = unsafe { GetAncestor(under, GA_ROOT) };
                covered = root != hwnd && root != HWND(std::ptr::null_mut());
                if covered {
                    let mut under_pid = 0u32;
                    unsafe { GetWindowThreadProcessId(root, Some(&mut under_pid)) };
                    // Our own frame lying over a window does not count.
                    covered = under_pid != std::process::id();
                }
            }
            let focused = unsafe { GetForegroundWindow() } == hwnd;
            list.push(WindowEntry {
                hwnd: hwnd.0 as isize,
                title,
                app: process_name(pid),
                own,
                x: rect.x,
                y: rect.y,
                w: rect.w,
                h: rect.h,
                minimized: unsafe { IsIconic(hwnd) }.as_bool(),
                maximized: unsafe { IsZoomed(hwnd) }.as_bool(),
                focused,
                covered_by_other: covered,
            });
            BOOL(1)
        }

        let mut list: Vec<WindowEntry> = Vec::new();
        let _ = unsafe { EnumWindows(Some(collect), LPARAM(&mut list as *mut _ as isize)) };
        list
    }

    /// Keep the frame at the top of the topmost band. Re-asserted before and
    /// after every action, because that is what the frame's own pointer depends
    /// on: while the real cursor is hidden, the frame is the only pointer the
    /// user has.
    ///
    /// Always re-assert, never "only if the style bit is missing": the bit
    /// stays set even when another always-on-top window (Task Manager, Discord,
    /// a media player) has climbed above the frame inside the same band. A
    /// one-shot `HWND_TOPMOST` is what walks it back to the top of that band.
    pub(super) fn raise_frame(hwnd: isize) {
        let hwnd = HWND(hwnd as *mut _);
        if hwnd.is_invalid() {
            return;
        }
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    /// Bring a window to the front and un-minimize it, without the user having
    /// to hunt for it on the taskbar. Windows guards the foreground, so this
    /// asks politely first and only then insists.
    /// True when the window's thread does not answer a no-op message within
    /// 1.5 s - what Windows shows as "Not Responding".
    fn not_responding(hwnd: HWND) -> bool {
        use windows::Win32::Foundation::{GetLastError, ERROR_TIMEOUT, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_NULL};
        let answered = unsafe {
            SendMessageTimeoutW(hwnd, WM_NULL, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, 1_500, None)
        };
        answered.0 == 0 && unsafe { GetLastError() } == ERROR_TIMEOUT
    }

    pub(super) fn bring_to_front(hwnd: isize) -> Result<()> {
        let hwnd = HWND(hwnd as *mut _);
        if hwnd.is_invalid() {
            bail!("that window is gone");
        }
        // Restoring or raising a hung window waits on it forever: one
        // desktop_focus sat 310 s on a frozen Paint (Nov 23).
        if not_responding(hwnd) {
            bail!(
                "that window is not responding (Windows shows it as \"Not Responding\"), so \
                 nothing was sent to it. Wait a few seconds and try again; if it stays frozen, \
                 tell the user instead of driving it."
            );
        }
        unsafe {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
                std::thread::sleep(Duration::from_millis(120));
                // Windows ignores a restore aimed at a window this app may not
                // touch - almost always one running as administrator. Saying
                // so plainly stops a run from guessing: guessing led one to
                // kill and relaunch the very app it was asked to film.
                if IsIconic(hwnd).as_bool() {
                    bail!(
                        "Windows refused to restore that window - it is still minimized. This usually means the app runs as administrator and this software does not. Ask the user to click it on the taskbar (or start both the same way), then look again. Do not kill, relaunch or script around the app."
                    );
                }
            }
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
            // Attaching to both the foreground thread's input queue and the
            // target window's thread queue is what lets a background app hand
            // focus cleanly across unrelated processes.
            let front = GetForegroundWindow();
            let front_thread = GetWindowThreadProcessId(front, None);
            let target_thread = GetWindowThreadProcessId(hwnd, None);
            let me = GetCurrentThreadId();
            let attached_front = front_thread != 0
                && front_thread != me
                && AttachThreadInput(me, front_thread, true).as_bool();
            let attached_target = target_thread != 0
                && target_thread != me
                && target_thread != front_thread
                && AttachThreadInput(me, target_thread, true).as_bool();
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            let _ = SetForegroundWindow(hwnd);
            let _ = BringWindowToTop(hwnd);
            if attached_target {
                let _ = AttachThreadInput(me, target_thread, false);
            }
            if attached_front {
                let _ = AttachThreadInput(me, front_thread, false);
            }
            std::thread::sleep(Duration::from_millis(40));
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
            // A short topmost blip + explicit activate/show nudge: the fallback
            // Windows honours even across UWP / third-party frame hosts.
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            let _ = SetForegroundWindow(hwnd);
            let _ = BringWindowToTop(hwnd);
            std::thread::sleep(Duration::from_millis(60));
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
        }
        bail!(
            "Windows would not hand that window the foreground. Look at the screen it is on \
             and click it once instead."
        )
    }

    /// Open a program, a file or a web address the way the Run box does: the
    /// name is enough ("chrome", "notepad", a folder, an https link).
    ///
    /// `maximize` travels with the launch as the show command, because that is
    /// the moment Windows and the app itself decide the window's first size:
    /// browsers and editors honour "maximized" here and come up filling the
    /// screen instead of in a small box that is slow to work in.
    pub(super) fn shell_open(target: &str, maximize: bool, _new_window: bool) -> Result<()> {
        let wide = |text: &str| -> Vec<u16> {
            text.encode_utf16().chain(std::iter::once(0)).collect()
        };
        let verb = wide("open");
        let file = wide(target);
        let show = if maximize {
            SW_SHOWMAXIMIZED
        } else {
            SW_SHOWNORMAL
        };
        let handle = unsafe {
            ShellExecuteW(
                None,
                windows::core::PCWSTR(verb.as_ptr()),
                windows::core::PCWSTR(file.as_ptr()),
                windows::core::PCWSTR::null(),
                windows::core::PCWSTR::null(),
                show,
            )
        };
        if handle.0 as isize <= 32 {
            let code = unsafe { windows::Win32::Foundation::GetLastError() }.0;
            // 740 (ERROR_ELEVATION_REQUIRED) is the one failure the run can
            // act on rather than guess about: the program's manifest demands
            // administrator and this copy is not elevated, so no tool here can
            // drive it. Say that in the tool's own words - the film path in
            // the motion-video skill keys off exactly this - instead of
            // leaving the model to infer it from a bare error number.
            if code == 740 {
                bail!(
                    "os error 740: \"{target}\" needs administrator and this copy of the app \
                     does not have it, so nothing here can drive that window. Do not retry it, \
                     do not script around it, and do not kill or relaunch the user's app: when \
                     the program is the project open in this workspace, build a copy that runs \
                     without admin (asInvoker, with its own app identifier) and film that; \
                     otherwise ask the user to open it and say that nothing could reach it."
                );
            }
            bail!(
                "Windows could not open \"{target}\" (error {code}). Check the name, or give the \
                 full path to the program or file."
            );
        }
        Ok(())
    }

    /// Hide the system pointer while the app drives: the white arrow on the
    /// frame is the pointer the user sees.
    pub(super) fn hide_cursor() -> bool {
        use windows::Win32::UI::WindowsAndMessaging::{CreateCursor, SetSystemCursor, OCR_NORMAL};

        // A fully transparent cursor: the AND mask keeps the destination (all
        // ones) and the XOR mask paints nothing (all zeros).
        let and_mask = [0xFFu8; 32 * 32 / 8];
        let xor_mask = [0x00u8; 32 * 32 / 8];
        let cursor = unsafe {
            CreateCursor(
                None,
                0,
                0,
                32,
                32,
                and_mask.as_ptr().cast(),
                xor_mask.as_ptr().cast(),
            )
        };
        let Ok(cursor) = cursor else {
            return false;
        };
        if unsafe { SetSystemCursor(cursor, OCR_NORMAL) }.is_err() {
            return false;
        }
        true
    }

    /// Put the normal cursors back. `SPI_SETCURSORS` reloads them from the
    /// user's settings, which is what every app expects to find.
    pub(super) fn restore_cursor() {
        let _ = unsafe {
            SystemParametersInfoW(SPI_SETCURSORS, 0, None, SPIF_SENDCHANGE)
        };
    }

    /// Keys currently held down by a call that has not finished. A stop or a
    /// takeover releases every one of them.
    pub(super) fn pressed_keys() -> Vec<u16> {
        let mut held = HELD.lock().unwrap();
        let keys = held.keys.clone();
        held.keys.clear();
        keys
    }
}

#[cfg(target_os = "linux")]
#[path = "desktop_x11.rs"]
mod win;

/// Ask a Wayland desktop its own questions (remote control, the stop
/// shortcut), waiting on the user's answers; nothing on X11.
#[cfg(target_os = "linux")]
pub fn ask_linux_permissions() {
    win::ask_permissions()
}

/// Full potential turned off: let go of a Wayland desktop's session.
#[cfg(target_os = "linux")]
pub fn release_linux_hands() {
    win::release()
}

/// The key that stops a run, when it is not plain Esc (a Wayland desktop's
/// shortcut), for every text that tells the user how to stop.
pub fn stop_key() -> Option<String> {
    #[cfg(target_os = "linux")]
    return win::stop_key();
    #[cfg(not(target_os = "linux"))]
    return None;
}

/// What marks the screen while the AI has control, when it is not the frame
/// (a Wayland desktop's own remote-control sign).
pub fn control_sign() -> Option<String> {
    #[cfg(target_os = "linux")]
    return win::control_sign();
    #[cfg(not(target_os = "linux"))]
    return None;
}

/// What to tell the user once control is on, when the stop is not plain Esc.
pub fn control_on_note() -> Option<String> {
    #[cfg(target_os = "linux")]
    return win::stop_note();
    #[cfg(not(target_os = "linux"))]
    return None;
}

/// A window's process, title and inner top-left corner, for named controls.
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn window_identity(hwnd: isize) -> Option<(u32, String, (i32, i32))> {
    win::identity(hwnd)
}

/// True when the window's process appears frozen or stopped on macOS / Linux.
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn is_window_hung(hwnd: isize) -> bool {
    win::is_window_hung(hwnd)
}

/// Parse Linux `/proc/<pid>/stat` state character (handling spaces or parentheses inside comm).
#[cfg(any(target_os = "linux", test))]
fn proc_stat_stopped(stat: &str) -> bool {
    let Some((_, after)) = stat.rsplit_once(')') else {
        return false;
    };
    let state = after.trim_start().as_bytes().first().copied();
    matches!(state, Some(b'T' | b't' | b'Z'))
}

/// The topmost window under a desk point, never this app's (for the look under a click).
#[cfg(target_os = "linux")]
pub(crate) fn window_at(x: i32, y: i32) -> Option<isize> {
    win::top_window_at(x as f64, y as f64)
}

// Open to the crate: named controls (uia_mac.rs) use its Accessibility helpers.
#[cfg(target_os = "macos")]
#[path = "desktop_mac.rs"]
pub(crate) mod win;

/// Ask macOS for Accessibility and Screen Recording: each shows its own prompt.
#[cfg(target_os = "macos")]
pub fn ask_mac_permissions() {
    win::ask_permissions()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod win {
    use super::*;

    pub(super) fn send(_inputs: &[u8]) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn move_to(_x: f64, _y: f64) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn button_event(_button: Button, _down: bool) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn wheel_event(_notches: i32, _horizontal: bool) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn key_event(_vk: u16, _extended: bool, _down: bool) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn unicode_text(_units: &[u16]) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn cursor_pos() -> (i32, i32) {
        (0, 0)
    }
    pub(super) fn own_window_at(_x: f64, _y: f64) -> bool {
        false
    }
    pub(super) fn top_window_at(_x: f64, _y: f64) -> Option<isize> {
        None
    }
    pub(super) fn own_window_focused() -> bool {
        false
    }
    pub(super) fn hide_cursor() -> bool {
        false
    }
    pub(super) fn restore_cursor() {}
    pub(super) fn pressed_keys() -> Vec<u16> {
        Vec::new()
    }
    pub(super) fn windows() -> Vec<WindowEntry> {
        Vec::new()
    }
    pub(super) fn foreground() -> Option<(isize, String, String)> {
        None
    }
    pub(super) fn window_rect(_hwnd: isize) -> Option<Rect> {
        None
    }
    pub(super) fn unminimize(_hwnd: isize) -> bool {
        false
    }
    pub(super) fn maximize(_hwnd: isize) -> bool {
        false
    }
    pub(super) fn is_maximized(_hwnd: isize) -> bool {
        false
    }
    pub(super) fn bring_to_front(_hwnd: isize) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
    pub(super) fn shell_open(_target: &str, _maximize: bool, _new_window: bool) -> Result<()> {
        bail!("computer use is only available on Windows")
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Button {
    Left,
    Right,
    Middle,
}

struct Held {
    keys: Vec<u16>,
    buttons: Vec<Button>,
}

static HELD: Mutex<Held> = Mutex::new(Held {
    keys: Vec::new(),
    buttons: Vec::new(),
});

fn remember_key(vk: u16) {
    let mut held = HELD.lock().unwrap();
    if !held.keys.contains(&vk) {
        held.keys.push(vk);
    }
}

fn forget_key(vk: u16) {
    let mut held = HELD.lock().unwrap();
    held.keys.retain(|key| *key != vk);
}

fn remember_button(button: Button) {
    let mut held = HELD.lock().unwrap();
    if !held.buttons.contains(&button) {
        held.buttons.push(button);
    }
}

fn forget_button(button: Button) {
    let mut held = HELD.lock().unwrap();
    held.buttons.retain(|item| *item != button);
}

// ── actions ─────────────────────────────────────────────────────────────────

fn cursor_position() -> (i32, i32) {
    win::cursor_pos()
}

fn refuse_own_window(x: f64, y: f64) -> Result<()> {
    if win::own_window_at(x, y) {
        bail!(
            "that point is on the software's own window, which it never drives. Aim at the \
             user's apps instead."
        );
    }
    if own_window_showing(false) {
        bail!(
            "the software's own window is on screen, and this Wayland desktop does not say \
             where, so no click can be sure to miss it. Take a screenshot first (the window \
             steps aside), or ask the user to minimise it."
        );
    }
    Ok(())
}

/// The app, for the own-window checks a Wayland desktop cannot answer.
#[cfg(target_os = "linux")]
static GUARD_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// Wayland tells no app where windows are or which holds the focus, so the
/// desktop's own answers above are always "no" there.
fn place_unknown() -> bool {
    #[cfg(target_os = "linux")]
    return win::wayland_session();
    #[cfg(not(target_os = "linux"))]
    return false;
}

/// Where the desktop cannot say (Wayland), the software's own windows count as
/// under every point while one shows, and as holding the keys while one has
/// the focus. Unknown counts as yes.
fn own_window_showing(focused: bool) -> bool {
    if !place_unknown() {
        return false;
    }
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        let Some(app) = GUARD_APP.get() else {
            return true;
        };
        return app.windows().into_iter().any(|(label, window)| {
            label != OVERLAY_LABEL
                && window.is_visible().unwrap_or(true)
                && !window.is_minimized().unwrap_or(false)
                && (!focused || window.is_focused().unwrap_or(true))
        });
    }
    #[allow(unreachable_code)]
    {
        let _ = focused;
        false
    }
}

/// Typing and key presses carry no point of their own - the keys land wherever
/// the focus is - so their version of the deny list checks the foreground
/// window instead. Without this, a run that types before clicking anywhere
/// types into the app's own chat box, which is the one window it must never
/// drive.
fn refuse_own_focus() -> Result<()> {
    if win::own_window_focused() || own_window_showing(true) {
        bail!(
            "the software's own window holds the keyboard focus, so those keys would land in \
             the app itself. Click the field in the user's window first (desktop_click), or \
             bring that window to the front (desktop_focus), then type."
        );
    }
    Ok(())
}

/// Travel the pointer to a point. Quick on purpose: the glide is there so the
/// user can follow the pointer, not to pace the run - a long trip across the
/// desk is about 120 ms, a short hop a few frames.
fn glide(from: (f64, f64), to: (f64, f64), cancel: &AtomicBool) -> Result<()> {
    // The software's pointer is the animation: the frame page draws it and
    // follows the real cursor. With no frame painted there is nobody watching
    // it, so the move lands at once instead of paying for the glide.
    if !(ENGAGED.load(Ordering::SeqCst) && READY.load(Ordering::SeqCst)) {
        return win::move_to(to.0, to.1);
    }
    let distance = ((to.0 - from.0).powi(2) + (to.1 - from.1).powi(2)).sqrt();
    let steps = ((distance / 30.0).ceil() as i64).clamp(3, 12);
    glide_steps(from, to, steps as u32, 4, cancel)
}

fn glide_timed(from: (f64, f64), to: (f64, f64), duration_ms: u64, cancel: &AtomicBool) -> Result<()> {
    let steps = ((duration_ms / 16).clamp(6, 220)) as u32;
    let pause = (duration_ms / steps as u64).max(4);
    glide_steps(from, to, steps, pause, cancel)
}

fn glide_steps(
    from: (f64, f64),
    to: (f64, f64),
    steps: u32,
    pause_ms: u64,
    cancel: &AtomicBool,
) -> Result<()> {
    // Always paced, even with no frame painted: a drag or brush stroke needs
    // every move delivered while the button is down. Sent back to back, Windows
    // merges them and the app sees only the last point (a closed shape became a dot).
    for step in 1..=steps {
        if cancel.load(Ordering::SeqCst) {
            release_all();
            bail!("cancelled");
        }
        let t = step as f64 / steps as f64;
        // Ease in and out, so the pointer starts and lands softly.
        let eased = if t < 0.5 {
            2.0 * t * t
        } else {
            1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
        };
        let x = from.0 + (to.0 - from.0) * eased;
        let y = from.1 + (to.1 - from.1) * eased;
        win::move_to(x, y)?;
        std::thread::sleep(Duration::from_millis(pause_ms));
    }
    Ok(())
}

fn normalize_virtual_point(
    target_x: i32,
    target_y: i32,
    vx: i32,
    vy: i32,
    vw: i32,
    vh: i32,
) -> (i32, i32) {
    let nx = (((target_x - vx) as f64 + 0.5) * 65_536.0 / vw.max(1) as f64)
        .floor()
        .clamp(0.0, 65_535.0) as i32;
    let ny = (((target_y - vy) as f64 + 0.5) * 65_536.0 / vh.max(1) as f64)
        .floor()
        .clamp(0.0, 65_535.0) as i32;
    (nx, ny)
}

fn segment_durations_ms(lengths: &[f64], duration_ms: u64) -> Vec<u64> {
    let total: f64 = lengths.iter().sum();
    let count = lengths.len().max(1);
    lengths
        .iter()
        .map(|len| {
            let share = if total > 0.0 {
                *len / total
            } else {
                1.0 / count as f64
            };
            (duration_ms as f64 * share).round().max(16.0) as u64
        })
        .collect()
}

pub(crate) fn click_once(button: Button) -> Result<()> {
    mouse_button(button, true)?;
    std::thread::sleep(Duration::from_millis(45));
    mouse_button(button, false)?;
    std::thread::sleep(Duration::from_millis(35));
    Ok(())
}

pub(crate) fn mouse_button(button: Button, down: bool) -> Result<()> {
    if down {
        remember_button(button);
    } else {
        forget_button(button);
    }
    win::button_event(button, down)
}

pub(crate) fn wheel(notches: i32, horizontal: bool) -> Result<()> {
    win::wheel_event(notches, horizontal)
}

/// Move the real pointer straight to a desk point, no glide: a phone's finger
/// already is the animation.
pub(crate) fn move_pointer(x: f64, y: f64) -> Result<()> {
    win::move_to(x, y)
}

/// Every monitor as (id, x, y, w, h), the ids the phone's picker uses
/// (`monitor:<id>`, screen.rs) and the desk pixels the pointer moves in.
pub(crate) fn monitor_rects() -> Result<Vec<(u32, i32, i32, u32, u32)>> {
    Ok(screens()?
        .into_iter()
        .map(|(_, screen)| (screen.id, screen.x, screen.y, screen.w, screen.h))
        .collect())
}

/// A window's place as (x, y, w, h) in the same desk pixels, read now: it may
/// have moved since the phone's picture was taken.
pub(crate) fn window_rect_now(hwnd: isize) -> Option<(i32, i32, u32, u32)> {
    #[cfg(windows)]
    win::per_monitor_thread();
    win::window_rect(hwnd).map(|rect| (rect.x, rect.y, rect.w, rect.h))
}

/// Bring a window to the front for the phone, unless it already is: keys
/// land where the focus is, and re-raising on every tap would flicker.
pub(crate) fn focus_window(hwnd: isize) -> Result<()> {
    if win::foreground().is_some_and(|(front, _, _)| front == hwnd) {
        return Ok(());
    }
    win::unminimize(hwnd);
    win::bring_to_front(hwnd)
}

fn register_click(x: f64, y: f64) {
    *CLICK_AT.lock().unwrap() = (x, y);
    CLICKS.fetch_add(1, Ordering::SeqCst);
}

/// Type literal text, as one input batch per run of characters.
///
/// SendInput takes an array, so a sentence costs one call instead of a 10ms
/// sleep per character. Enter and Tab still break the run where they would have
/// been pressed, and a batch stays small enough that a slow window cannot choke
/// on it.
pub(crate) fn type_text(text: &str, cancel: &AtomicBool) -> Result<()> {
    let mut batch: Vec<u16> = Vec::with_capacity(64);
    for ch in text.chars() {
        if cancel.load(Ordering::SeqCst) {
            release_all();
            bail!("cancelled");
        }
        match ch {
            '\n' => {
                flush_unicode(&mut batch)?;
                press_keys(&[vk_named("enter")?], cancel)?;
            }
            '\t' => {
                flush_unicode(&mut batch)?;
                press_keys(&[vk_named("tab")?], cancel)?;
            }
            '\r' => {}
            other => {
                // Flush before a character that would not fit whole, so a
                // surrogate pair is never split across two input batches.
                if batch.len() + 2 > 128 {
                    flush_unicode(&mut batch)?;
                }
                let mut buffer = [0u16; 2];
                for unit in other.encode_utf16(&mut buffer) {
                    batch.push(*unit);
                }
            }
        }
    }
    flush_unicode(&mut batch)?;
    Ok(())
}

/// Send one run of characters and start the next batch.
fn flush_unicode(batch: &mut Vec<u16>) -> Result<()> {
    if batch.is_empty() {
        return Ok(());
    }
    win::unicode_text(batch)?;
    batch.clear();
    Ok(())
}

pub(crate) fn press_keys(keys: &[u16], cancel: &AtomicBool) -> Result<()> {
    for key in keys {
        if cancel.load(Ordering::SeqCst) {
            release_all();
            bail!("cancelled");
        }
        if let Err(error) = key_down(*key) {
            // Keys already down would make every later key a shortcut.
            release_all();
            return Err(error);
        }
        std::thread::sleep(Duration::from_millis(18));
    }
    for key in keys.iter().rev() {
        key_up(*key);
    }
    Ok(())
}

fn key_down(vk: u16) -> Result<()> {
    remember_key(vk);
    win::key_event(vk, is_extended(vk), true)
}

fn key_up(vk: u16) {
    forget_key(vk);
    let _ = win::key_event(vk, is_extended(vk), false);
}

fn is_extended(vk: u16) -> bool {
    matches!(
        vk,
        // The navigation cluster, insert and delete.
        0x21..=0x2E
        // Right ctrl and right alt, the Windows keys, the menu key.
            | 0xA3 | 0xA5 | 0x5B | 0x5C | 0x5D
        // Numpad divide and num lock.
            | 0x6F | 0x90
    )
}

/// Release everything still held. Called on stop, takeover and exit, so no key
/// is ever left down on the user's machine.
pub fn release_all() {
    let keys = win::pressed_keys();
    for key in keys.iter().rev() {
        let _ = win::key_event(*key, is_extended(*key), false);
    }
    let held = {
        let mut held = HELD.lock().unwrap();
        std::mem::take(&mut held.buttons)
    };
    for button in held {
        let _ = win::button_event(button, false);
    }
}

// ── keys ────────────────────────────────────────────────────────────────────

pub(crate) fn vk_named(name: &str) -> Result<u16> {
    let name = name.trim().to_ascii_lowercase();
    let vk = match name.as_str() {
        "ctrl" | "control" => 0xA2,   // left ctrl
        "rctrl" => 0xA3,
        "shift" => 0xA0,              // left shift
        "rshift" => 0xA1,
        "alt" => 0xA4,                // left menu
        "ralt" => 0xA5,
        "win" | "meta" | "super" | "cmd" | "command" => 0x5B,
        "option" | "opt" => 0xA4,
        "enter" | "return" => 0x0D,
        "esc" | "escape" => 0x1B,
        "tab" => 0x09,
        "space" | "spacebar" => 0x20,
        "backspace" => 0x08,
        "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "up" | "arrowup" => 0x26,
        "down" | "arrowdown" => 0x28,
        "left" | "arrowleft" => 0x25,
        "right" | "arrowright" => 0x27,
        "capslock" => 0x14,
        "printscreen" => 0x2C,
        "pause" => 0x13,
        "apps" | "menu" => 0x5D,
        _ => {
            if let Some(rest) = name.strip_prefix('f') {
                if let Ok(number) = rest.parse::<u16>() {
                    if (1..=12).contains(&number) {
                        return Ok(0x70 + number - 1);
                    }
                }
            }
            if name.chars().count() == 1 {
                let ch = name.chars().next().unwrap();
                return vk_for_char(ch);
            }
            bail!("unknown key '{name}'");
        }
    };
    Ok(vk)
}

/// The virtual key a printable character needs, shift included when the
/// keyboard layout asks for it (`VkKeyScanW` answers exactly that).
#[cfg(windows)]
fn vk_for_char(ch: char) -> Result<u16> {
    use windows::Win32::UI::Input::KeyboardAndMouse::VkKeyScanW;
    let scan = unsafe { VkKeyScanW(ch as u16) };
    if scan == -1 {
        bail!("no key produces '{ch}'");
    }
    let vk = (scan as u16) & 0xFF;
    Ok(vk)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn vk_for_char(ch: char) -> Result<u16> {
    win::vk_for_char(ch).ok_or_else(|| anyhow::anyhow!("no key produces '{ch}'"))
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn vk_for_char(_ch: char) -> Result<u16> {
    bail!("computer use is only available on Windows")
}

/// Parse "ctrl+shift+s", "alt+tab", "enter" into the keys to hold.
fn parse_keys(spec: &str) -> Result<Vec<u16>> {
    let mut keys: Vec<u16> = Vec::new();
    for piece in spec.split('+') {
        let piece = piece.trim();
        if piece.is_empty() {
            continue;
        }
        let vk = vk_named(piece)?;
        if !keys.contains(&vk) {
            keys.push(vk);
        }
    }
    if keys.is_empty() {
        bail!("no keys to press");
    }
    Ok(keys)
}

// ── cursor hiding ───────────────────────────────────────────────────────────

fn hide_system_cursor() {
    if cursor_marker().exists() {
        return;
    }
    let _ = std::fs::create_dir_all(data_dir());
    let _ = std::fs::write(cursor_marker(), b"hidden");
    if !win::hide_cursor() {
        let _ = std::fs::remove_file(cursor_marker());
    }
}

fn show_cursor_and_clear_marker() {
    if !cursor_marker().exists() {
        return;
    }
    win::restore_cursor();
    let _ = std::fs::remove_file(cursor_marker());
}

/// Whether a key event is ours: the raw-input watcher uses this to tell the
/// user's hands from the app's own.
pub fn injected_recently() -> bool {
    let stamp = *LAST_INJECT.lock().unwrap();
    match stamp {
        Some(instant) => instant.elapsed() < Duration::from_millis(600),
        None => false,
    }
}

