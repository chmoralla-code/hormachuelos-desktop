//! The preview pane's real browser.
//!
//! The pane used to be an iframe, and a site that refuses to be framed - YouTube,
//! Facebook, Google - could never load there; the pane just showed a blank page.
//! This module owns a WebView2 child view that sits exactly where the pane's
//! stage is, so any address loads and behaves like a browser: clicks, typing,
//! scrolling and logins all work, and the page keeps a profile of its own.
//!
//! The same view is what computer use drives once a remote page is showing.
//! Input goes through the WebView2 DevTools protocol, so it is real browser
//! input - trusted, animated, and seen by canvas games and native widgets alike -
//! rather than synthetic DOM events a cross-origin frame could never receive.
//! On Linux and macOS the view is WebKit, which has no such protocol: the same
//! calls are carried out by `pane_webkit` with page scripts and page events.

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use serde_json::{json, Value};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl,
};

/// Label of the child view. The pane shows one remote page at a time, so one
/// view is enough; it is created lazily and hidden rather than recreated.
pub const LABEL: &str = "pane-browser";

/// Fired on every navigation so the pane's address bar and tab follow the page,
/// including when the user clicks a link inside it.
pub const NAV_EVENT: &str = "pane-browser-nav";

/// Fired as the AI drives the page, so the toolbar can say so and the pane can
/// bring itself forward; the frontend holds it for a moment after the last call.
pub const DRIVE_EVENT: &str = "pane-browser-driving";

/// Fired with the injected pointer's new spot (page pixels, plus the page's own
/// size), so the phone's live preview can ring the place the AI clicked.
pub const POINTER_EVENT: &str = "pane-browser-pointer";

/// Fired when the user presses Escape in the page: the run is parked and the
/// toolbar shows Paused until the user presses Resume.
pub const TAKEOVER_EVENT: &str = "pane-browser-takeover";

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);
const ACTION_TIMEOUT: Duration = Duration::from_secs(15);

/// Arguments for the pane's own WebView2 environment.
///
/// Cheap laptops are where the pane feels slow: Chromium blocklists older
/// GPUs, and Windows parks the rendering of a window that is not in front, so
/// the page drops frames while the AI works in the background. These switches
/// keep the hardware path on and the page live. wry's default `ms*` and
/// autoplay switches are repeated here because custom arguments replace the
/// defaults instead of adding to them.
///
/// `--disable-frame-rate-limit` is the one switch that trades heat for speed:
/// it uncaps the frame rate instead of letting WebView2 follow the display's
/// refresh rate, so simple animations look smoother but a weak GPU works
/// harder and frames can be less even. It is asked for by the user through
/// `--` on the command line, so the default stays the cool, steady one.
// The GPU blocklist is respected: graphics cards and drivers Edge knows to be
// unstable draw in software instead. Forcing the GPU on them (the old
// --ignore-gpu-blocklist / --enable-gpu-rasterization) left the preview blank
// and unanswering on those PCs while the rest of the app worked.
const PANE_BROWSER_ARGS: &str = concat!(
    // SmartScreen stays on: this browser goes wherever a run sends it, downloads included.
    "--disable-features=msWebOOUI,msPdfOOUI,CalculateNativeWinOcclusion ",
    "--autoplay-policy=no-user-gesture-required ",
    "--enable-accelerated-video-decode ",
    "--disable-background-timer-throttling ",
    "--disable-renderer-backgrounding ",
    "--disable-backgrounding-occluded-windows"
);

/// Extra pane switches the user asked for on the command line, e.g.
/// `hormachuelos.exe --disable-frame-rate-limit`. Anything after `--` is passed
/// straight to the pane's WebView2, so an option can be tried without a rebuild.
fn pane_args_from_command_line() -> String {
    let mut extra = String::new();
    for arg in std::env::args().skip(1) {
        let arg = arg.trim();
        if arg.starts_with("--") && arg.len() > 2 && !arg.starts_with("--disable-features") {
            extra.push_str(arg);
            extra.push(' ');
        }
    }
    extra
}

/// True while a remote page is the pane's visible surface. A hidden view still
/// exists, so this is what tells tools the page can be driven natively.
static ACTIVE: AtomicBool = AtomicBool::new(false);

/// Safe mode: after the pane stopped answering, it is rebuilt without the GPU
/// and in a profile of its own (a still-running frozen browser keeps the old
/// one locked), and stays that way for the rest of the session.
static SAFE_MODE: AtomicBool = AtomicBool::new(false);
const SAFE_EXTRA_ARGS: &str = " --disable-gpu --disable-gpu-compositing";

/// Protocol calls in a row the pane failed to answer, and whether a rebuild is
/// under way (only one at a time).
static STALLS: AtomicUsize = AtomicUsize::new(0);
static RECOVERING: AtomicBool = AtomicBool::new(false);

/// The page the pane shows and where it sits, so a rebuilt pane comes back on
/// the same page in the same place.
static LAST_OPEN: std::sync::Mutex<Option<(String, f64, f64, f64, f64)>> = std::sync::Mutex::new(None);

fn remember_page(url: &str) {
    if let Ok(mut held) = LAST_OPEN.lock() {
        if let Some(open) = held.as_mut() {
            open.0 = url.to_string();
        }
    }
}

fn remember_bounds(x: f64, y: f64, width: f64, height: f64) {
    if let Ok(mut held) = LAST_OPEN.lock() {
        if let Some(open) = held.as_mut() {
            open.1 = x;
            open.2 = y;
            open.3 = width;
            open.4 = height;
        }
    }
}

/// True once the user takes over: actions that change the page are refused with
/// a message the model can relay, until Resume clears it. Looking at the page
/// is always allowed, because a model that cannot read the page cannot explain
/// what it is waiting for either.
static PAUSED: AtomicBool = AtomicBool::new(false);

/// Whether the injected cursor and outline are on the page right now, so a
/// screenshot knows it must hide them and put them back.
static OVERLAY: AtomicBool = AtomicBool::new(false);

/// The driving model's colours for the computer-use edge on the page: "fable"
/// (FABLE 5, orange), "astra" (GPT-6 Astra and GPT-6 Sol, green), or empty for
/// the plain dark edge. The chat sets it when a run starts (`set_cu_look`).
static CU_LOOK: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// Remember the look the next overlay draws in; anything unknown is plain.
pub fn set_cu_look(look: &str) {
    let look = match look.trim() {
        "fable" => "fable",
        "astra" => "astra",
        _ => "",
    };
    if let Ok(mut held) = CU_LOOK.lock() {
        *held = look.to_string();
    }
}

fn cu_look() -> String {
    CU_LOOK.lock().map(|held| held.clone()).unwrap_or_default()
}

/// The app's active background colour (`r, g, b`) and dark flag, kept so newly
/// opened or recovered browser views match the running look from the first pixel.
static THEME: std::sync::Mutex<Option<(u8, u8, u8, bool)>> = std::sync::Mutex::new(None);

/// Parse `"#rrggbb"` (case-insensitive, trimmed) into RGB bytes.
fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let text = hex.trim().strip_prefix('#')?;
    if text.len() != 6 || !text.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let value = u32::from_str_radix(text, 16).ok()?;
    Some(((value >> 16) as u8, (value >> 8) as u8, value as u8))
}

fn current_theme() -> Option<(u8, u8, u8, bool)> {
    THEME.lock().ok().and_then(|held| *held)
}

/// Apply the app's background colour and preferred light/dark colour scheme to `view`.
fn apply_webview_theme(view: &tauri::Webview, r: u8, g: u8, b: u8, dark: bool) {
    let _ = view.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
    #[cfg(target_os = "windows")]
    let _ = view.with_webview(move |platform| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
        };
        use windows::core::Interface;

        let scheme = if dark {
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
        } else {
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
        };
        if let Ok(core) = platform.controller().CoreWebView2() {
            if let Ok(core13) = core.cast::<ICoreWebView2_13>() {
                if let Ok(profile) = core13.Profile() {
                    let _ = profile.SetPreferredColorScheme(scheme);
                }
            }
        }
    });
    #[cfg(not(target_os = "windows"))]
    let _ = dark;
}

/// True while design mode's element picker is armed in the page. The picker's
/// own clicks are the user inspecting the page, not taking the wheel from a
/// run, so the input watcher stands down while it is on.
static DESIGN: AtomicBool = AtomicBool::new(false);

/// True while the pane's own file choosers are being swallowed, so a click on
/// an upload control cannot park the native Windows picker over the app. That
/// picker can be filled by no protocol call and shown by no screenshot, so
/// keeping it from opening is what lets `browser_upload` put files in the page
/// at all.
static INTERCEPTING: AtomicBool = AtomicBool::new(false);

/// True once the protocol refused chooser interception - WebView2 builds differ
/// in what they expose - so the drive stops asking and closes the picker by
/// hand instead.
static INTERCEPT_REFUSED: AtomicBool = AtomicBool::new(false);

/// The pane view's own window, kept so the drive can find and close the file
/// picker that view opens.
static VIEW_HWND: AtomicIsize = AtomicIsize::new(0);

/// Serializes the chooser's on/off calls. Arming happens on a tool's thread and
/// disarming on a release thread, and an out-of-order pair would leave the
/// page's pickers switched off while the drive believed they were swallowed.
static CHOOSER_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn parse_url(raw: &str) -> Result<tauri::Url, String> {
    raw.trim()
        .parse::<tauri::Url>()
        .map_err(|error| format!("that is not an address a browser can open: {error}"))
}

fn spot(x: f64, y: f64) -> LogicalPosition<f64> {
    LogicalPosition::new(x, y)
}

fn area(width: f64, height: f64) -> LogicalSize<f64> {
    // A zero-sized webview is refused by the runtime, and a collapsed pane has
    // no width to give.
    LogicalSize::new(width.max(1.0), height.max(1.0))
}

/// The page's own history, which is the only history that knows where a remote
/// page has been: the pane cannot see the child view's stack.
fn history_script(action: &str) -> Result<&'static str, String> {
    match action {
        "back" => Ok("history.back()"),
        "forward" => Ok("history.forward()"),
        "reload" => Ok("location.reload()"),
        other => Err(format!("unknown browser action: {other}")),
    }
}

// ----- Device view ----------------------------------------------------------

/// The kinds of screen the pane's toolbar can hand a page.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ScreenKind {
    Desktop,
    Phone,
    Tablet,
}

/// Whose phone or tablet a preset is: it decides the browser the page is told
/// it runs in, so a site that treats iOS and Android differently shows the
/// version its real visitors on that device get.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Platform {
    Desktop,
    Ios,
    Android,
}

impl Platform {
    fn id(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Ios => "ios",
            Self::Android => "android",
        }
    }
}

/// One entry in the device menu: the frame the page is asked to fit, and the
/// kind of user agent that goes with it.
#[derive(Clone, Copy, Debug)]
struct ScreenSpec {
    id: &'static str,
    label: &'static str,
    width: f64,
    height: f64,
    kind: ScreenKind,
    platform: Platform,
}

const fn device(
    id: &'static str,
    label: &'static str,
    width: f64,
    height: f64,
    kind: ScreenKind,
    platform: Platform,
) -> ScreenSpec {
    ScreenSpec { id, label, width, height, kind, platform }
}

/// Desktop, then the iOS and Android presets, in menu order. The sizes are the
/// CSS pixels each real device reports, so a page's media queries answer the
/// way they would on that device. "iphone", "pixel" and "ipad" are the ids
/// earlier builds used, kept so nothing that remembers them breaks.
const SCREENS: [ScreenSpec; 9] = [
    device("desktop", "Desktop", 0.0, 0.0, ScreenKind::Desktop, Platform::Desktop),
    device("iphone", "iPhone 16", 390.0, 844.0, ScreenKind::Phone, Platform::Ios),
    device("iphone-pro-max", "iPhone 16 Pro Max", 440.0, 956.0, ScreenKind::Phone, Platform::Ios),
    device("iphone-se", "iPhone SE", 375.0, 667.0, ScreenKind::Phone, Platform::Ios),
    device("ipad", "iPad mini", 768.0, 1024.0, ScreenKind::Tablet, Platform::Ios),
    device("pixel", "Pixel 8", 412.0, 915.0, ScreenKind::Phone, Platform::Android),
    device("galaxy-s24", "Galaxy S24", 360.0, 780.0, ScreenKind::Phone, Platform::Android),
    device("galaxy-a", "Galaxy A55", 384.0, 832.0, ScreenKind::Phone, Platform::Android),
    device("galaxy-tab", "Galaxy Tab S9", 800.0, 1280.0, ScreenKind::Tablet, Platform::Android),
];

/// Every preset's id, desktop first: what `browser_open` offers as `device` in
/// the user's Chrome too (chrome.rs), where the extension has the same list.
pub fn screen_ids() -> impl Iterator<Item = &'static str> {
    SCREENS.iter().map(|screen| screen.id)
}

/// The preset a menu id names, case-insensitively.
fn screen_spec(id: &str) -> Option<ScreenSpec> {
    let wanted = id.trim();
    SCREENS
        .iter()
        .copied()
        .find(|screen| screen.id.eq_ignore_ascii_case(wanted))
}

/// The viewport the page will actually get: the preset, shrunk to whatever
/// room the pane's stage has. Whole pixels, because the page's viewport and
/// the native view's rectangle have to be the same size for it to stay sharp.
fn screen_size(width: f64, height: f64) -> Option<(f64, f64)> {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return None;
    }
    let clamp = |value: f64| value.clamp(64.0, 8000.0).round();
    Some((clamp(width), clamp(height)))
}

/// The Chrome version out of the user agent the view is really running, so a
/// phone profile never claims a build the browser does not have.
fn chrome_version(user_agent: &str) -> Option<&str> {
    let rest = user_agent.split("Chrome/").nth(1)?;
    let end = rest
        .find(|letter: char| !(letter.is_ascii_digit() || letter == '.'))
        .unwrap_or(rest.len());
    (end > 0).then_some(&rest[..end])
}

/// The scale factor to emulate with: the display's own when the page could be
/// asked for it, 1.0 when it could not. Keeping the display's factor is what
/// makes the page's physical pixels and the view's own pixels the same size, so
/// nothing is resampled.
fn screen_scale(reported: f64) -> f64 {
    if reported.is_finite() && (0.5..=8.0).contains(&reported) {
        reported
    } else {
        1.0
    }
}

/// A phone or tablet user agent in place of the desktop one.
///
/// Android devices get Chrome on Android, built on the browser's own version.
/// Apple devices get Safari on iOS: an iPhone preset that announced itself as
/// Android used to make sites serve their Android page to what was meant to be
/// an iPhone. Tablets drop the "Mobile" marker on Android so sites that key on
/// it serve their tablet layout rather than the phone one.
fn mobile_user_agent(user_agent: &str, kind: ScreenKind, platform: Platform) -> String {
    if platform == Platform::Ios {
        let device = if kind == ScreenKind::Tablet {
            "iPad; CPU OS 18_5 like Mac OS X"
        } else {
            "iPhone; CPU iPhone OS 18_5 like Mac OS X"
        };
        return format!(
            "Mozilla/5.0 ({device}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
        );
    }
    let version = chrome_version(user_agent).unwrap_or("124.0.0.0");
    let mobile = if kind == ScreenKind::Tablet { "" } else { " Mobile" };
    format!(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) \
         Chrome/{version}{mobile} Safari/537.36"
    )
}

/// The protocol calls that put the view into a screen's frame. Desktop is the
/// reset, so it takes back every override an earlier device set.
fn screen_calls(
    screen: ScreenSpec,
    size: Option<(f64, f64)>,
    user_agent: &str,
    scale: f64,
) -> Vec<(&'static str, Value)> {
    match screen.kind {
        ScreenKind::Desktop => vec![
            ("Emulation.clearDeviceMetricsOverride", json!({})),
            (
                "Emulation.setUserAgentOverride",
                json!({ "userAgent": "", "platform": "" }),
            ),
            (
                "Emulation.setTouchEmulationEnabled",
                json!({ "enabled": false }),
            ),
        ],
        ScreenKind::Phone | ScreenKind::Tablet => {
            let (width, height) = size.unwrap_or((screen.width, screen.height));
            vec![
                (
                    "Emulation.setDeviceMetricsOverride",
                    json!({
                        "width": width,
                        "height": height,
                        // The page and the view are the same size in CSS
                        // pixels, so with the display's own factor the page's
                        // physical pixels and the view's are the same too:
                        // nothing is scaled and text stays crisp.
                        "deviceScaleFactor": screen_scale(scale),
                        "mobile": true,
                    }),
                ),
                (
                    "Emulation.setUserAgentOverride",
                    json!({
                        "userAgent": mobile_user_agent(user_agent, screen.kind, screen.platform),
                        "platform": match (screen.platform, screen.kind) {
                            (Platform::Ios, ScreenKind::Tablet) => "iPad",
                            (Platform::Ios, _) => "iPhone",
                            _ => "Android",
                        },
                    }),
                ),
                (
                    "Emulation.setTouchEmulationEnabled",
                    json!({ "enabled": true, "maxTouchPoints": 5 }),
                ),
            ]
        }
    }
}

fn view(app: &AppHandle) -> Result<tauri::Webview, String> {
    app.get_webview(LABEL)
        .ok_or_else(|| "the browser pane is not open".to_string())
}

/// Open a remote page in the pane's real browser view, creating it on first use.
///
/// This command must stay `async`: a synchronous command runs on the window's
/// own thread, and creating the child view there waits on the very thread it
/// is already on (the WebView2 deadlock Tauri documents for `add_child`).
#[tauri::command]
pub async fn pane_browser_open(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Ok(mut held) = LAST_OPEN.lock() {
        *held = Some((url.clone(), x, y, width, height));
    }
    open_view(&app, &url, x, y, width, height)
}

/// Create the pane's view, or move an existing one onto `url`. Never call this
/// on the window's own thread (see `pane_browser_open`).
fn open_view(app: &AppHandle, url: &str, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let app = app.clone();
    let target = parse_url(url)?;
    hide_leftover_frames(&app);
    if let Ok(existing) = view(&app) {
        let _ = place(&existing, x, y, width, height);
        let _ = existing.show();
        ACTIVE.store(true, Ordering::SeqCst);
        return existing.navigate(target).map_err(|error| error.to_string());
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "the app window is gone".to_string())?;
    // The pane runs its own WebView2 profile so the arguments below never
    // collide with the app's own webview (one environment per data folder).
    let profile = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("the browser pane has no data folder: {error}"))?
        .join(if SAFE_MODE.load(Ordering::SeqCst) { "pane-browser-safe" } else { "pane-browser" });
    let args = if SAFE_MODE.load(Ordering::SeqCst) {
        format!("{PANE_BROWSER_ARGS}{SAFE_EXTRA_ARGS}")
    } else {
        PANE_BROWSER_ARGS.to_string()
    };
    std::fs::create_dir_all(&profile)
        .map_err(|error| format!("the browser pane could not prepare its profile: {error}"))?;
    let follow = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(target))
        // Every page records its own errors from the first line it
        // runs, so browser_read can report what broke (PAGE_ERRORS_SCRIPT).
        .initialization_script(PAGE_ERRORS_SCRIPT)
        // A game's mouse-look never snaps to a random angle on a bogus
        // jump while the pointer is locked (POINTER_GUARD_SCRIPT) - in
        // an embedded frame too, where games are often hosted.
        .initialization_script_for_all_frames(POINTER_GUARD_SCRIPT)
        // Ctrl +/- zoom works, like the browser the user is used to.
        .zoom_hotkeys_enabled(true)
        .data_directory(profile)
        .additional_browser_args(&args)
        .on_navigation(move |url| {
            remember_page(url.as_str());
            let _ = follow.emit(NAV_EVENT, url.to_string());
            true
        });
    // Windows sees a person's Escape through its input watcher; WebKit's page does.
    #[cfg(not(target_os = "windows"))]
    let builder = builder.initialization_script_for_all_frames(crate::pane_webkit::ESCAPE_WATCH_SCRIPT);
    let builder = if let Some((r, g, b, _)) = current_theme() {
        builder.background_color(tauri::window::Color(r, g, b, 255))
    } else {
        builder
    };
    window
        .add_child(builder, spot(x, y), area(width, height))
        .map_err(|error| format!("the browser pane could not start: {error}"))?;
    ACTIVE.store(true, Ordering::SeqCst);
    #[cfg(target_os = "linux")]
    if let Ok(created) = view(&app) {
        place(&created, x, y, width, height)?;
    }

    // Remember the view's own window so the input watcher can tell a person's
    // clicks and typing apart from the AI's protocol-driven actions.
    if let Ok(created) = view(&app) {
        if let Some((r, g, b, dark)) = current_theme() {
            apply_webview_theme(&created, r, g, b, dark);
        }
        let (tx, rx) = std::sync::mpsc::channel::<isize>();
        let _ = created.with_webview(move |platform| {
            #[cfg(target_os = "windows")]
            let hwnd = unsafe {
                use windows::Win32::Foundation::HWND;
                let mut window = HWND::default();
                platform
                    .controller()
                    .ParentWindow(&mut window)
                    .map(|_| window.0 as isize)
                    .unwrap_or(0)
            };
            #[cfg(not(target_os = "windows"))]
            let hwnd = 0;
            VIEW_HWND.store(hwnd, Ordering::SeqCst);
            let _ = tx.send(hwnd);
        });
        if let Ok(hwnd) = rx.recv_timeout(Duration::from_secs(5)) {
            crate::inputwatch::watch(&app, hwnd);
        }
    }
    Ok(())
}

/// Keep the view exactly over the pane's stage as the window and panel resize.
#[tauri::command]
pub async fn pane_browser_bounds(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    remember_bounds(x, y, width, height);
    let Ok(existing) = view(&app) else {
        return Ok(());
    };
    place(&existing, x, y, width, height)
}

/// Put the view over the pane's stage. On Linux Tauri packs a child view into
/// the window's vertical box below the app's own page and ignores its bounds,
/// so there it floats over the app's page instead (`pane_webkit::float`).
fn place(view: &tauri::Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    return crate::pane_webkit::float(view, x, y, width, height);
    #[cfg(not(target_os = "linux"))]
    {
        view.set_position(spot(x, y)).map_err(|error| error.to_string())?;
        view.set_size(area(width, height)).map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub async fn pane_browser_navigate(app: AppHandle, url: String) -> Result<(), String> {
    let target = parse_url(&url)?;
    view(&app)?
        .navigate(target)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn pane_browser_history(app: AppHandle, action: String) -> Result<(), String> {
    let script = history_script(&action)?;
    view(&app)?
        .eval(script)
        .map_err(|error| error.to_string())
}

/// The device menu's entries, straight from the table the emulation uses.
#[tauri::command]
pub fn pane_browser_devices() -> Value {
    Value::Array(
        SCREENS
            .iter()
            .map(|screen| {
                json!({
                    "id": screen.id,
                    "label": screen.label,
                    "width": screen.width,
                    "height": screen.height,
                    "mobile": screen.kind != ScreenKind::Desktop,
                    "platform": screen.platform.id(),
                })
            })
            .collect(),
    )
}

/// Show the pane's page in a device's frame - a phone or a tablet - or as a
/// plain desktop again.
///
/// The frontend passes the size the pane could actually give the frame, so the
/// page's viewport and the native view's rectangle are one and the same and
/// nothing is scaled: what the page lays out is what the user sees. The call
/// is a no-op when no remote page is open yet; the emulation lands with the
/// next show.
#[tauri::command]
pub async fn pane_browser_device(
    app: AppHandle,
    device: String,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let screen = screen_spec(&device).ok_or_else(|| format!("unknown device view: {device}"))?;
    let size = match screen.kind {
        ScreenKind::Desktop => None,
        ScreenKind::Phone | ScreenKind::Tablet => {
            Some(screen_size(width, height).ok_or_else(|| "the device view has no room".to_string())?)
        }
    };
    if view(&app).is_err() {
        return Ok(());
    }
    // What the view is really running as: its own agent keeps the phone profile
    // honest, and the display's factor keeps the page's pixels the same size as
    // the view's. One probe answers both, and its failure only means defaults.
    let (user_agent, scale) = match screen.kind {
        ScreenKind::Desktop => (String::new(), 1.0),
        _ => match evaluate(&app, "({ ua: navigator.userAgent, dpr: window.devicePixelRatio })") {
            Ok(value) => (
                value
                    .get("ua")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                value.get("dpr").and_then(Value::as_f64).unwrap_or(1.0),
            ),
            Err(_) => (String::new(), 1.0),
        },
    };
    for (method, params) in screen_calls(screen, size, &user_agent, scale) {
        cdp(&app, method, &params, ACTION_TIMEOUT).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Hide the view while something else owns the screen (a modal, the lightbox,
/// a menu) instead of letting it float over the app's own overlays.
#[tauri::command]
pub async fn pane_browser_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    ACTIVE.store(visible, Ordering::SeqCst);
    let Ok(existing) = view(&app) else {
        return Ok(());
    };
    if visible {
        existing.show().map_err(|error| error.to_string())
    } else {
        existing.hide().map_err(|error| error.to_string())
    }
}

/// Silence the view (true) or let it be heard again (false).
///
/// Hiding the view leaves its page running, music and all: a site with a song
/// kept playing after its tab or the whole panel was closed (Oct 20). WebView2
/// mutes the whole view - audio and video elements and Web Audio alike - and a
/// page that is muted keeps its place, so showing it again picks up where it was.
#[tauri::command]
pub async fn pane_browser_muted(app: AppHandle, muted: bool) -> Result<(), String> {
    let Ok(existing) = view(&app) else {
        return Ok(());
    };
    existing
        .with_webview(move |platform| {
            #[cfg(target_os = "windows")]
            unsafe {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
                use windows::core::Interface;
                if let Ok(core) = platform.controller().CoreWebView2() {
                    if let Ok(core) = core.cast::<ICoreWebView2_8>() {
                        let _ = core.SetIsMuted(muted);
                    }
                }
            }
            #[cfg(not(target_os = "windows"))]
            crate::webview_js::mute(platform, muted);
        })
        .map_err(|error| error.to_string())
}

/// Sync the pane's real browser view with the app's active background colour
/// and light/dark look, remembering it for views opened later.
#[tauri::command]
pub async fn pane_browser_theme(
    app: AppHandle,
    background: String,
    dark: bool,
) -> Result<(), String> {
    let Some((r, g, b)) = parse_hex_rgb(&background) else {
        return Ok(());
    };
    if let Ok(mut held) = THEME.lock() {
        *held = Some((r, g, b, dark));
    }
    if let Ok(existing) = view(&app) {
        apply_webview_theme(&existing, r, g, b, dark);
    }
    Ok(())
}

/// The window work behind closing the pane's view, shared by the close
/// command and the page-load cleanup that runs outside an async context.
fn close_view(app: &AppHandle) {
    ACTIVE.store(false, Ordering::SeqCst);
    DESIGN.store(false, Ordering::SeqCst);
    // The view takes its pickers and its window with it; a fresh view starts
    // unarmed.
    INTERCEPTING.store(false, Ordering::SeqCst);
    VIEW_HWND.store(0, Ordering::SeqCst);
    crate::inputwatch::forget();
    if let Ok(existing) = view(app) {
        let _ = existing.close();
    }
    #[cfg(target_os = "macos")]
    crate::webview_js::forget_mute();
    hide_leftover_frames(app);
    // WebView2 finishes taking the view down after close() returns; sweep
    // again once it has, so its frame never stays behind.
    let later = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(800));
        hide_leftover_frames(&later);
    });
}

/// Hide the empty frames closed pane views leave on the app window.
///
/// Closing a child webview takes its browser away but can leave its host
/// window (class `WRY_WEBVIEW`) behind: invisible to the eye, still marked
/// visible, and still on top of the app at the pane's old place - so a long
/// session that opened and closed the pane many times ended up with a stack of
/// them over the chat, swallowing clicks on the scroll buttons and Stop. A
/// live view always holds a `Chrome_*` window inside its frame; a frame with
/// none is a leftover and is hidden. The app's own view and the pane's live
/// view are never touched.
#[cfg(target_os = "windows")]
pub fn hide_leftover_frames(app: &AppHandle) -> usize {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, GetClassNameW, IsWindowVisible, ShowWindow, SW_HIDE,
    };

    fn class_of(window: HWND) -> String {
        let mut class = [0u16; 64];
        let length = unsafe { GetClassNameW(window, &mut class) };
        if length <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&class[..length as usize])
    }

    unsafe extern "system" fn find_browser(window: HWND, data: LPARAM) -> BOOL {
        let found = unsafe { &mut *(data.0 as *mut bool) };
        if class_of(window).starts_with("Chrome_") {
            *found = true;
            return BOOL(0);
        }
        BOOL(1)
    }

    unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
        let frames = unsafe { &mut *(data.0 as *mut Vec<HWND>) };
        if class_of(window) == "WRY_WEBVIEW" && unsafe { IsWindowVisible(window) }.as_bool() {
            frames.push(window);
        }
        BOOL(1)
    }

    let Some(window) = app.get_window("main") else { return 0 };
    let Ok(main) = window.hwnd() else { return 0 };
    let main = HWND(main.0 as _);
    let mut frames: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumChildWindows(Some(main), Some(collect), LPARAM(&mut frames as *mut _ as isize));
    }
    let mut hidden = 0;
    for frame in frames {
        let mut has_browser = false;
        unsafe {
            let _ = EnumChildWindows(Some(frame), Some(find_browser), LPARAM(&mut has_browser as *mut _ as isize));
        }
        if !has_browser {
            unsafe {
                let _ = ShowWindow(frame, SW_HIDE);
            }
            hidden += 1;
        }
    }
    if hidden > 0 {
        crate::startup_log(&format!("browser pane: hid {hidden} leftover view frame(s)"));
    }
    hidden
}

#[cfg(not(target_os = "windows"))]
pub fn hide_leftover_frames(_app: &AppHandle) -> usize {
    0
}

/// Drop the view entirely: the pane is showing a project page again, or the
/// last remote tab is gone.
#[tauri::command]
pub async fn pane_browser_close(app: AppHandle) -> Result<(), String> {
    close_view(&app);
    Ok(())
}

/// Take down a view left over from a document that is going away.
///
/// The view lives on the window, not in the page that opened it, so reloading
/// the app's own page would leave it floating over the fresh app with no tab
/// list left to control it. The page-load hook calls this when the app's own
/// webview starts loading; the new document boots with no remote tabs, so
/// nothing is lost by closing it.
pub fn close_orphan(app: &AppHandle) {
    let app = app.clone();
    // The hook fires on the event-loop thread that reported the load; the
    // window work goes through the async runtime so that load is not stalled.
    tauri::async_runtime::spawn(async move {
        close_view(&app);
    });
}

/// The user took over (true) or pressed Resume (false).
#[tauri::command]
pub async fn pane_browser_paused(app: AppHandle, paused: bool) -> Result<(), String> {
    PAUSED.store(paused, Ordering::SeqCst);
    if paused {
        let _ = overlay_visible(&app, false);
        // The page is the user's now: its own pickers go back to them.
        let held = app.clone();
        std::thread::spawn(move || disarm_chooser(&held));
    }
    Ok(())
}

/// The AI has stopped driving the pane.
///
/// The file pickers it was swallowing are handed back to the user, and a dialog
/// one of its clicks left open is closed rather than parked in front of the
/// app.
#[tauri::command]
pub fn pane_browser_release(app: AppHandle) {
    std::thread::spawn(move || {
        disarm_chooser(&app);
        close_file_dialog(&app);
    });
}

/// Show or hide the computer-use cursor and outline on the page itself.
#[tauri::command]
pub async fn pane_browser_overlay(app: AppHandle, visible: bool) -> Result<(), String> {
    overlay_visible(&app, visible).map_err(|error| error.to_string())
}

/// Arm or disarm design mode's element picker in the pane's page.
///
/// The picker is injected into the page itself, so it works on any site the
/// pane can show, cross-origin ones included. Toggling it off reaches a hidden
/// view too, so a picker can never stay armed behind the user's back.
#[tauri::command]
pub async fn pane_design_set(app: AppHandle, on: bool) -> Result<(), String> {
    DESIGN.store(on, Ordering::SeqCst);
    if view(&app).is_err() {
        return Ok(());
    }
    let script = format!("({DESIGN_FN})({})", json!({ "on": on }));
    evaluate(&app, &script)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// What the picker sees right now: the hovered element and the one picked since
/// the last poll, which the poll consumes. Null while no page is showing.
#[tauri::command]
pub async fn pane_design_poll(app: AppHandle) -> Result<Value, String> {
    if !is_active(&app) {
        return Ok(Value::Null);
    }
    // Re-arming on every poll keeps a page that navigated mid-design in step:
    // the injection is idempotent, so no listener is ever added twice.
    let script = format!(
        "({DESIGN_FN})({}); window.__horma_design && window.__horma_design.report ? window.__horma_design.report() : null",
        json!({ "on": true })
    );
    evaluate(&app, &script).map_err(|error| error.to_string())
}

/// The picked element's own pixels, taken through the page's protocol endpoint
/// so the image is that feature alone. The picker's highlight is hidden for the
/// shot and put back afterwards.
#[tauri::command]
pub async fn pane_design_shot(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<Value, String> {
    if !is_active(&app) {
        return Err("the browser pane is not showing".into());
    }
    let _ = evaluate(&app, &format!("({DESIGN_FN})({})", json!({ "on": true, "hide": true })));
    let pad = 10.0;
    let clip = json!({
        "x": (x - pad).max(0.0),
        "y": (y - pad).max(0.0),
        "width": (width + pad * 2.0).max(1.0),
        "height": (height + pad * 2.0).max(1.0),
        "scale": 1
    });
    let result = cdp(
        &app,
        "Page.captureScreenshot",
        &json!({ "format": "png", "captureBeyondViewport": true, "clip": clip }),
        CAPTURE_TIMEOUT,
    );
    let _ = evaluate(&app, &format!("({DESIGN_FN})({})", json!({ "on": true, "restore": true })));
    let reply = result.map_err(|error| error.to_string())?;
    let data = reply
        .get("data")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if data.is_empty() {
        return Err("the browser pane returned an empty screenshot".into());
    }
    Ok(json!({ "png": format!("data:image/png;base64,{data}") }))
}

/// The page's own readiness, for the pane to wait out a slow navigation.
#[tauri::command]
pub async fn pane_browser_state(app: AppHandle) -> Result<Value, String> {
    evaluate(
        &app,
        r#"(function () {
            return {
                ready: document.readyState !== "loading",
                url: location.href,
                title: document.title
            };
        })()"#,
    )
    .map_err(|error| error.to_string())
}

/// The owner's own hands on the page, from their phone ("Take the wheel"): a
/// tap, typed text, one key or a scroll, at page pixels. A person is driving, so
/// the AI's pause does not apply and its pointer stays away. Only the desk's
/// handler for an approved phone's command calls this.
#[tauri::command]
pub async fn pane_browser_remote_input(
    app: AppHandle,
    kind: String,
    x: Option<f64>,
    y: Option<f64>,
    text: Option<String>,
    dy: Option<f64>,
) -> Result<Value, String> {
    if !is_active(&app) {
        return Err("no web page is showing in the preview".into());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<Value> {
        match kind.as_str() {
            "tap" => {
                let (Some(x), Some(y)) = (x, y) else {
                    bail!("a tap needs a spot");
                };
                pointer_click_with(&app, x, y, "left", 1, true)?;
                Ok(json!({ "tapped": { "x": round(x), "y": round(y) } }))
            }
            "type" => type_with(&app, &json!({ "text": text.unwrap_or_default() }), true),
            "key" => press_with(&app, &json!({ "key": text.unwrap_or_default() }), true),
            "scroll" => scroll_with(&app, &json!({ "x": x, "y": y, "dy": dy.unwrap_or(400.0) }), true),
            other => bail!("the phone cannot \"{other}\" the page"),
        }
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

/// The page in the pane's own view, as a PNG data URL: the still that stands in
/// for the view while the design box covers it. A capture of the app window
/// would show the app itself there, squeezed into the pane.
#[tauri::command]
pub async fn pane_browser_png(app: AppHandle) -> Result<String, String> {
    capture_png(&app).map_err(|error| error.to_string())
}

/// Whether a remote page is currently living in its own browser view. A capture
/// of the app window would not contain it, so callers ask first.
pub fn is_open(app: &AppHandle) -> bool {
    app.get_webview(LABEL).is_some()
}

/// Whether the child view is the pane's visible surface, which is when tools
/// drive it through the protocol instead of the pane's event bridge.
pub fn is_active(app: &AppHandle) -> bool {
    is_live() && is_open(app)
}

/// The same state without the app handle: true while a remote page is the
/// pane's visible surface. The input watcher reports from its own thread,
/// where a check that can wait on a lock would stall the events behind it, so
/// it reads this flag instead of asking the view.
pub fn is_live() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

/// Claim the takeover the moment a person's input is seen, so an action that is
/// already on its way is refused rather than racing the user's own input.
pub fn claim_takeover() -> bool {
    // Design mode is the user inspecting the page: its clicks pick elements
    // instead of taking the wheel, so they must not park a run behind Paused.
    if DESIGN.load(Ordering::SeqCst) {
        return false;
    }
    !PAUSED.swap(true, Ordering::SeqCst)
}

/// Finish a takeover off the input thread: the cursor overlay belongs to the
/// AI, and the pane needs to hear about it to offer Resume.
pub fn announce_takeover(app: &AppHandle) {
    let _ = overlay_visible(app, false);
    // The person is in the page now, so its pickers are theirs again.
    let held = app.clone();
    std::thread::spawn(move || disarm_chooser(&held));
    let _ = app.emit(TAKEOVER_EVENT, ());
}

/// The address the view is showing, for tool results that name the page.
pub fn current_url(app: &AppHandle) -> Option<String> {
    app.get_webview(LABEL)?.url().ok().map(|url| url.to_string())
}

/// What the AI hears when it tries to act on PinoyBoosting's money pages.
pub(crate) const BOOST_PAGE_REFUSAL: &str = "Ordering, paying and account pages on pinoyboosting.com are off limits to the AI. Tell the user to do this themselves, or to use /boost in the chat.";

/// PinoyBoosting's route folders (its Next.js `src/app`) where an order is
/// placed or paid, the wallet is topped up, VIP is bought, an account is made
/// or signed in to, or the admin works. Reading them stays allowed.
const BOOST_GUARDED: &[&str] = &[
    "app", "admin", "admin-app", "api", "order-page", "track", "vip", "login", "auth", "reset-password", "quick-start",
    // No such folder yet; kept so a future checkout page is closed from day one.
    "checkout",
];

/// Whether `url` is one of PinoyBoosting's ordering, paying or account pages,
/// which the AI may look at but never click, type or press on. Orders are paid
/// only by a person's own click.
pub(crate) fn is_guarded_boost_page(url: &str) -> bool {
    let Ok(url) = tauri::Url::parse(url.trim()) else { return false };
    let host = url.host_str().unwrap_or("").trim_end_matches('.');
    if host != "pinoyboosting.com" && !host.ends_with(".pinoyboosting.com") {
        return false;
    }
    let first = url.path_segments().and_then(|mut parts| parts.next()).unwrap_or("");
    BOOST_GUARDED.iter().any(|guarded| first.eq_ignore_ascii_case(guarded))
}

// ----- DevTools protocol ----------------------------------------------------

/// One DevTools protocol call against the pane's view, awaited to completion.
///
/// The webview owns the browser process, so the only way in is its protocol
/// endpoint; `with_webview` hands out the controller, the call runs there, and
/// the reply arrives later through the completed handler.
fn cdp(app: &AppHandle, method: &str, params: &Value, timeout: Duration) -> Result<Value> {
    match cdp_once(app, method, params, timeout) {
        Ok(value) => {
            STALLS.store(0, Ordering::SeqCst);
            Ok(value)
        }
        Err(error) => {
            let text = error.to_string();
            let stalled = text.contains("did not answer in time") || text.contains("is not ready yet");
            if !stalled {
                return Err(error);
            }
            // Twice in a row with no answer: the pane's browser is frozen (a
            // blank page that never replies). Rebuild it in safe mode on the
            // same page and try the call once more, so neither the run nor
            // the person is left stuck in front of a dead pane.
            let stalls = STALLS.fetch_add(1, Ordering::SeqCst) + 1;
            if stalls < 2 || RECOVERING.swap(true, Ordering::SeqCst) {
                return Err(error);
            }
            let healed = recover(app);
            RECOVERING.store(false, Ordering::SeqCst);
            STALLS.store(0, Ordering::SeqCst);
            match healed {
                Ok(()) => cdp_once(app, method, params, timeout)
                    .map_err(|again| anyhow!("{again} (the browser pane was restarted in safe mode)")),
                Err(reason) => Err(anyhow!("{text}; restarting the browser pane failed: {reason}")),
            }
        }
    }
}

/// Take the frozen view down and bring it back in safe mode on the same page.
fn recover(app: &AppHandle) -> Result<()> {
    let Some((url, x, y, width, height)) = LAST_OPEN.lock().ok().and_then(|held| held.clone()) else {
        bail!("there is no page to bring back");
    };
    SAFE_MODE.store(true, Ordering::SeqCst);
    crate::startup_log("browser pane: not answering, restarting it in safe mode");
    let was_visible = ACTIVE.load(Ordering::SeqCst);
    close_view(app);
    for _ in 0..30 {
        if view(app).is_err() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    open_view(app, &url, x, y, width, height).map_err(|error| anyhow!(error))?;
    if !was_visible {
        if let Ok(rebuilt) = view(app) {
            let _ = rebuilt.hide();
        }
        ACTIVE.store(false, Ordering::SeqCst);
    }
    // Give the fresh page a moment to load before it is asked anything.
    std::thread::sleep(Duration::from_millis(1500));
    Ok(())
}

#[cfg(target_os = "windows")]
fn cdp_once(app: &AppHandle, method: &str, params: &Value, timeout: Duration) -> Result<Value> {
    use windows::core::PCWSTR;

    let existing = view(app).map_err(|error| anyhow!(error))?;
    let (tx, rx) = mpsc::channel::<Result<Value>>();
    let reply = tx.clone();
    let method_name = method.to_string();
    let payload_text = params.to_string();

    existing
        .with_webview(move |platform| {
            use webview2_com::CallDevToolsProtocolMethodCompletedHandler;

            // This closure owns the UI thread while it runs, so it only starts
            // the call; the answer arrives later through the handler.
            unsafe {
                let core = match platform.controller().CoreWebView2() {
                    Ok(core) => core,
                    Err(error) => {
                        let _ = reply.send(Err(anyhow!(
                            "the browser pane is not ready yet: {error}"
                        )));
                        return;
                    }
                };
                let method = wide(&method_name);
                let payload = wide(&payload_text);
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |outcome: windows::core::Result<()>, body: String| {
                        let answer = match outcome {
                            Ok(()) => parse_reply(&body),
                            Err(error) => Err(anyhow!("the browser pane call failed: {error}")),
                        };
                        let _ = reply.send(answer);
                        Ok(())
                    },
                ));
                if let Err(error) = core.CallDevToolsProtocolMethod(
                    PCWSTR::from_raw(method.as_ptr()),
                    PCWSTR::from_raw(payload.as_ptr()),
                    &handler,
                ) {
                    let _ = tx.send(Err(anyhow!("the browser pane call failed: {error}")));
                }
            }
        })
        .map_err(|error| anyhow!("could not reach the browser pane: {error}"))?;

    match rx.recv_timeout(timeout) {
        Ok(answer) => answer,
        Err(_) => Err(anyhow!("the browser pane did not answer in time")),
    }
}

/// WebKit has no DevTools endpoint for an embedded view: `pane_webkit` carries
/// the call out with page scripts and events instead.
#[cfg(not(target_os = "windows"))]
fn cdp_once(app: &AppHandle, method: &str, params: &Value, timeout: Duration) -> Result<Value> {
    crate::pane_webkit::call(app, method, params, timeout)
}

/// The protocol's reply body as a JSON value.
fn parse_reply(body: &str) -> Result<Value> {
    serde_json::from_str::<Value>(body)
        .map_err(|error| anyhow!("the browser pane's reply was unreadable: {error}"))
}

/// Run a script in the page and bring its value home; CDP exceptions surface as
/// errors instead of silent nulls.
fn evaluate(app: &AppHandle, script: &str) -> Result<Value> {
    let body = cdp(
        app,
        "Runtime.evaluate",
        &json!({ "expression": script, "returnByValue": true, "awaitPromise": true }),
        ACTION_TIMEOUT,
    )?;
    if let Some(exception) = body.get("exceptionDetails") {
        bail!("{}", exception_message(exception));
    }
    Ok(body
        .get("result")
        .and_then(|result| result.get("value"))
        .cloned()
        .unwrap_or(Value::Null))
}

/// Run a script that hands back an element, and keep the protocol's handle to
/// it: a node the page owns can only be acted on through that handle.
#[cfg(target_os = "windows")]
fn evaluate_handle(app: &AppHandle, script: &str) -> Result<String> {
    let body = cdp(
        app,
        "Runtime.evaluate",
        &json!({ "expression": script, "returnByValue": false }),
        ACTION_TIMEOUT,
    )?;
    if let Some(exception) = body.get("exceptionDetails") {
        bail!("{}", exception_message(exception));
    }
    body.get("result")
        .and_then(|result| result.get("objectId"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| anyhow!("the page's file input went away before the files could be set"))
}

/// The message a rejected script carries, in the page's own words.
fn exception_message(exception: &Value) -> String {
    exception
        .get("exception")
        .and_then(|value| value.get("description"))
        .and_then(Value::as_str)
        .or_else(|| exception.get("text").and_then(Value::as_str))
        .unwrap_or("the page rejected the script")
        .to_string()
}

// ----- Files into the page --------------------------------------------------

/// Swallow the page's file choosers while the drive is at the page.
///
/// A click on an upload control would otherwise open the native Windows picker:
/// a dialog no protocol call can fill and no screenshot can show, parked over
/// the app until the user closes it. With interception on, the page waits for
/// the files [`upload`] sets instead and the drive can carry on.
fn arm_chooser(app: &AppHandle) {
    if INTERCEPTING.load(Ordering::SeqCst)
        || INTERCEPT_REFUSED.load(Ordering::SeqCst)
        || !is_active(app)
    {
        return;
    }
    // The flags are read again under the lock: a release that was in flight may
    // have just handed the pickers back, and this enable must come after it.
    let _guard = CHOOSER_LOCK.lock().unwrap_or_else(|held| held.into_inner());
    if INTERCEPTING.load(Ordering::SeqCst) || INTERCEPT_REFUSED.load(Ordering::SeqCst) {
        return;
    }
    match cdp(
        app,
        "Page.setInterceptFileChooserDialog",
        &json!({ "enabled": true }),
        ACTION_TIMEOUT,
    ) {
        Ok(_) => INTERCEPTING.store(true, Ordering::SeqCst),
        // WebView2 builds vary in what they expose. A refusal is remembered so
        // every later click does not pay for the same call; `upload` closes the
        // picker by hand instead.
        Err(_) => INTERCEPT_REFUSED.store(true, Ordering::SeqCst),
    }
}

/// Give the page's own file choosers back: the user is in the pane now, or the
/// drive is over, and their clicks deserve the real picker.
fn disarm_chooser(app: &AppHandle) {
    let _guard = CHOOSER_LOCK.lock().unwrap_or_else(|held| held.into_inner());
    if !INTERCEPTING.swap(false, Ordering::SeqCst) {
        return;
    }
    let _ = cdp(
        app,
        "Page.setInterceptFileChooserDialog",
        &json!({ "enabled": false }),
        ACTION_TIMEOUT,
    );
}

/// Close the pane's own file picker, if one is open.
///
/// It is a native dialog owned by the pane's window: no protocol call reaches
/// it and no screenshot shows it, so a click that opened one would leave it
/// sitting in front of the app until the user got rid of it. Only a dialog
/// owned by the pane is touched, never a window of the app's own.
#[cfg(target_os = "windows")]
fn close_file_dialog(_app: &AppHandle) -> bool {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindow, PostMessageW, GW_OWNER, WM_CLOSE,
    };

    struct Watching {
        owner: HWND,
        closed: bool,
    }

    unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
        let watching = unsafe { &mut *(data.0 as *mut Watching) };
        if GetWindow(window, GW_OWNER).ok() != Some(watching.owner) {
            return BOOL(1);
        }
        let mut class = [0u16; 64];
        let length = GetClassNameW(window, &mut class);
        if length <= 0 {
            return BOOL(1);
        }
        let name = String::from_utf16_lossy(&class[..length as usize]);
        // The classic picker and the shell's alternate-modal host are the two
        // shapes Windows uses for this dialog.
        if name == "#32770" || name.starts_with("Alternate") {
            let _ = PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0));
            watching.closed = true;
        }
        BOOL(1)
    }

    let owner = VIEW_HWND.load(Ordering::SeqCst);
    if owner == 0 {
        return false;
    }
    let mut watching = Watching {
        owner: HWND(owner as *mut _),
        closed: false,
    };
    unsafe {
        let _ = EnumWindows(
            Some(visit),
            LPARAM(&mut watching as *mut Watching as isize),
        );
    }
    watching.closed
}

#[cfg(not(target_os = "windows"))]
fn close_file_dialog(_app: &AppHandle) -> bool {
    false
}

/// The script that finds the file input [`upload`] should fill.
///
/// An input the drive clicked is preferred; otherwise the page's own first
/// enabled one. The page's count comes back with the answer so the model can
/// name a selector when a page holds several.
fn upload_find_script(selector: &str) -> String {
    let wanted = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r##"(function () {{
    var wanted = {wanted};
    var inputs = Array.prototype.slice.call(document.querySelectorAll('input[type="file"]'));
    var el = null;
    var why = "";
    if (wanted) {{
        el = document.querySelector(wanted);
        if (!el) return {{ ok: false, why: "nothing on the page matches " + wanted }};
        why = "the file input you named";
    }} else {{
        var remembered = window.__horma_file_input;
        if (remembered && remembered.isConnected) {{
            el = remembered;
            why = "the upload control the click aimed at";
        }}
        if (!el) {{
            for (var i = 0; i < inputs.length; i++) {{
                if (!inputs[i].disabled) {{ el = inputs[i]; break; }}
            }}
            if (el) {{
                why = inputs.length > 1
                    ? "the page's first file input (it holds " + inputs.length + ")"
                    : "the page's file input";
            }}
        }}
    }}
    if (!el) {{
        return {{ ok: false, why: "this page has no file input to fill; a page that asks for files through the File System Access API instead cannot be given them, so say plainly that the upload could not be done" }};
    }}
    if (el.tagName !== "INPUT" || el.type !== "file") {{
        return {{ ok: false, why: (wanted || "that element") + " is not a file input" }};
    }}
    window.__horma_file_input = el;
    return {{ ok: true, why: why, count: inputs.length }};
}})()"##
    )
}

/// Remember the upload control a click was aimed at, so a page holding several
/// file inputs still hands [`upload`] the one the click meant.
fn remember_upload_control(app: &AppHandle, selector: &str) {
    if selector.is_empty() {
        return;
    }
    let wanted = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".to_string());
    let script = format!(
        r##"(function () {{
    var el = document.querySelector({wanted});
    if (!el) return false;
    var input = null;
    if (el.tagName === "INPUT" && el.type === "file") input = el;
    else if (el.tagName === "LABEL" && el.control && el.control.type === "file") input = el.control;
    if (!input) return false;
    window.__horma_file_input = input;
    return true;
}})()"##
    );
    let _ = evaluate(app, &script);
}

/// Put files from this PC into the page's own file input.
///
/// The files go in through the protocol, exactly as if they had been chosen by
/// hand: the page's own change event carries them on, and the native picker
/// never opens.
fn upload(app: &AppHandle, args: &Value) -> Result<Value> {
    let files: Vec<String> = args
        .get("files")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if files.is_empty() {
        bail!("browser_upload needs at least one file path");
    }
    for file in &files {
        if !std::path::Path::new(file).is_file() {
            bail!("there is no file at {file}");
        }
    }

    // A click that asked for files may have opened the native picker already
    // (interception is not in every WebView2 build). It belongs to the pane, so
    // it can be taken away here before the files go in.
    close_file_dialog(app);

    let found = evaluate(app, &upload_find_script(text(args, "selector").trim()))?;
    if !found.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        bail!(
            "{}",
            found
                .get("why")
                .and_then(Value::as_str)
                .unwrap_or("this page has no file input to fill")
        );
    }

    #[cfg(target_os = "windows")]
    {
        let handle = evaluate_handle(app, "window.__horma_file_input")?;
        cdp(
            app,
            "DOM.setFileInputFiles",
            &json!({ "files": files, "objectId": handle }),
            ACTION_TIMEOUT,
        )?;
    }
    #[cfg(not(target_os = "windows"))]
    crate::pane_webkit::set_files(app, &files, ACTION_TIMEOUT)?;

    let names: Vec<String> = files
        .iter()
        .map(|file| {
            std::path::Path::new(file)
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| file.clone())
        })
        .collect();
    Ok(json!({
        "attached": names,
        "into": found.get("why").and_then(Value::as_str).unwrap_or("the page's file input"),
        "fileInputs": found.get("count").and_then(Value::as_u64).unwrap_or(1)
    }))
}

// ----- Computer use ---------------------------------------------------------

/// Run one computer-use action against the live page. Actions are serialized by
/// the agent loop that calls them, so no two input sequences can interleave.
/// `session` names the chat driving, so the pane can surface only when that
/// chat is the one on screen.
/// Prepare the pane overlay and upload chooser before driving the live page.
fn begin_drive(app: &AppHandle, session: &str, action: &str, args: &Value) -> Result<()> {
    if PAUSED.load(Ordering::SeqCst) {
        bail!(
            "the user is using the browser pane right now, so that action was not sent. Tell them what you were about to do and wait for their go-ahead - they can hand the page back by pressing Resume in the pane or sending you a message; looking at the page still works meanwhile"
        );
    }
    let _ = app.emit(DRIVE_EVENT, drive_note(session, action, args));
    // A click on an upload control must not open the Windows picker: the
    // page waits for `browser_upload` to name the files instead.
    arm_chooser(app);
    // Show the outline even for actions with no pointer target of their
    // own (a key press, text into the focused element). The pointer is a
    // courtesy to the user, so a page that refuses it does not stop the
    // action itself.
    let _ = overlay_move(app, None, false);
    Ok(())
}

/// What the drive event says about one action, for the toolbar and the phone's
/// live caption: the action and, for a click or hover, the words of what it
/// aims at (or the key pressed). Typed text never rides along.
fn drive_note(session: &str, action: &str, args: &Value) -> Value {
    let words = |key: &str, most: usize| {
        args.get(key)
            .and_then(Value::as_str)
            .map(|text| text.trim().chars().take(most).collect::<String>())
            .filter(|text| !text.is_empty())
    };
    let label = match action {
        "click" | "hover" => words("name", 40).or_else(|| words("text", 40)),
        "press" => words("key", 20),
        _ => None,
    };
    json!({ "on": true, "session": session, "action": action, "label": label })
}

/// Run one computer-use action against the live page. Actions are serialized by
/// the agent loop that calls them, so no two input sequences can interleave.
/// `session` names the chat driving, so the pane can surface only when that
/// chat is the one on screen.
pub fn act(app: &AppHandle, session: &str, action: &str, args: &Value) -> Result<Value> {
    if !is_active(app) {
        bail!("no remote page is open in the browser pane");
    }
    if matches!(action, "click" | "type" | "press" | "drag" | "upload")
        && current_url(app).is_some_and(|url| is_guarded_boost_page(&url))
    {
        bail!(BOOST_PAGE_REFUSAL);
    }
    // Looking at the page changes nothing, so it is allowed even while the user
    // has the pane: the model can still see where things stand. Only an action
    // that would fight the user's own hands is refused.
    if !matches!(action, "read" | "current") {
        begin_drive(app, session, action, args)?;
    }
    match action {
        "read" => read(app, args),
        "current" => current(app),
        "click" => click_with(app, args, false),
        "type" => type_with(app, args, false),
        "press" => press_with(app, args, false),
        "scroll" => scroll_with(app, args, false),
        "hover" => hover(app, args),
        "drag" => drag(app, args),
        "upload" => upload(app, args),
        other => bail!("the browser pane cannot \"{other}\""),
    }
}

/// Execute up to 12 browser actions in one round-trip against the active pane:
/// arming chooser/overlay once and skipping intermediate cursor-glide sleeps.
pub fn sequence(app: &AppHandle, session: &str, args: &Value, cancel: &AtomicBool) -> Result<Value> {
    if !is_active(app) {
        bail!("no remote page is open in the browser pane");
    }
    let steps = args
        .get("steps")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| anyhow!("missing non-empty 'steps' array"))?;
    if steps.len() > 12 {
        bail!("browser_sequence supports at most 12 steps per call");
    }
    begin_drive(app, session, "sequence", &Value::Null)?;
    let mut completed: Vec<Value> = Vec::with_capacity(steps.len());
    for (index, step) in steps.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        let action = step
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        // Checked each step: an earlier step may have navigated there.
        if matches!(action, "click" | "type" | "press")
            && current_url(app).is_some_and(|url| is_guarded_boost_page(&url))
        {
            bail!(BOOST_PAGE_REFUSAL);
        }
        // Each step names itself, so the phone's caption follows the steps.
        let _ = app.emit(DRIVE_EVENT, drive_note(session, action, step));
        let outcome = match action {
            "click" => click_with(app, step, true),
            "type" => type_with(app, step, true),
            "press" => press_with(app, step, true),
            "scroll" => scroll_with(app, step, true),
            "hover" => hover(app, step),
            "wait" => {
                let ms = crate::tools::arg_f64(step, "ms")
                    .map(|n| n.round().clamp(0.0, 5_000.0) as u64)
                    .unwrap_or(0);
                let mut left = ms;
                while left > 0 {
                    if cancel.load(Ordering::SeqCst) {
                        bail!("cancelled");
                    }
                    let slice = left.min(50);
                    std::thread::sleep(Duration::from_millis(slice));
                    left -= slice;
                }
                Ok(json!({ "waitedMs": ms }))
            }
            other => bail!(
                "step {} has unknown action '{other}'; use click, type, press, scroll, hover or wait",
                index + 1
            ),
        };
        match outcome {
            Ok(val) => completed.push(json!({ "action": action, "result": val })),
            Err(err) => {
                bail!(
                    "step {} ({action}) failed after {} completed step(s): {err}",
                    index + 1,
                    completed.len()
                );
            }
        }
    }
    std::thread::sleep(Duration::from_millis(30));
    Ok(json!({
        "ok": true,
        "did": format!("ran {} step(s)", completed.len()),
        "steps": completed,
    }))
}

#[derive(Debug, PartialEq)]
struct Target {
    selector: String,
    label: String,
    tag: String,
    x: f64,
    y: f64,
    editable: bool,
    theme: String,
}

impl Target {
    fn from_value(value: &Value) -> Result<Target> {
        if let Some(error) = value.get("error").and_then(Value::as_str) {
            bail!("{error}");
        }
        let x = value.get("x").and_then(Value::as_f64);
        let y = value.get("y").and_then(Value::as_f64);
        let (Some(x), Some(y)) = (x, y) else {
            bail!("nothing matched; call browser_read first and click by the selector it lists, or give text or x/y");
        };
        Ok(Target {
            selector: text(value, "selector"),
            label: text(value, "label"),
            tag: text(value, "tag"),
            x,
            y,
            editable: value
                .get("editable")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            theme: text(value, "theme"),
        })
    }

    fn describe(&self) -> String {
        if self.label.is_empty() {
            self.tag.clone()
        } else {
            format!("{} \"{}\"", self.tag, self.label)
        }
    }
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// What the page looks like right now: address, title, text and the controls the
/// model can aim at, each with a selector and a real centre point.
fn read(app: &AppHandle, args: &Value) -> Result<Value> {
    let wanted = crate::tools::arg_f64(args, "max");
    let max = wanted.map(|n| n.clamp(10.0, 400.0) as u64).unwrap_or(120);
    let script = read_script(max);
    evaluate(app, &script)
}

fn current(app: &AppHandle) -> Result<Value> {
    evaluate(
        app,
        r#"(function () {
            return { url: location.href, path: "", title: document.title };
        })()"#,
    )
}

/// Best-effort read of post-click toggle/details/theme state so `browser_click` and
/// `browser_sequence` immediately report whether a toggle or `<details>` item flipped.
fn attach_post_click_state(app: &AppHandle, target: &Target, result: &mut Value) {
    let payload = json!({
        "selector": target.selector,
        "beforeLabel": target.label,
        "beforeTheme": target.theme,
    });
    let script = format!(
        "({})({})",
        POST_CLICK_STATE_FN,
        serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string())
    );
    if let Ok(Value::Object(extra)) = evaluate(app, &script) {
        for (key, value) in extra {
            result[key] = value;
        }
    }
}

fn click_with(app: &AppHandle, args: &Value, fast: bool) -> Result<Value> {
    let (button, clicks) = click_kind(args)?;
    let target = Target::from_value(&resolve_target(app, args, true)?)?;
    let _ = overlay_move(app, Some((target.x, target.y)), true);
    pointer_click_with(app, target.x, target.y, button, clicks, fast)?;
    remember_upload_control(app, &target.selector);
    let mut result = json!({
        "clicked": target.describe(),
        "selector": target.selector,
        "at": { "x": round(target.x), "y": round(target.y) }
    });
    if button != "left" {
        result["button"] = json!(button);
    }
    if clicks > 1 {
        result["clicks"] = json!(clicks);
    }
    attach_post_click_state(app, &target, &mut result);
    Ok(result)
}

/// The button and the number of presses a browser_click asks for.
fn click_kind(args: &Value) -> Result<(&'static str, u64)> {
    let button = match args
        .get("button")
        .and_then(Value::as_str)
        .map(|b| b.trim().to_ascii_lowercase())
    {
        None => "left",
        Some(b) if b.is_empty() || b == "left" => "left",
        Some(b) if b == "right" => "right",
        Some(b) if b == "middle" => "middle",
        Some(b) => bail!("browser_click takes button left, right or middle, not {b}"),
    };
    let clicks = crate::tools::arg_u64(args, "clicks").unwrap_or(1).clamp(1, 3);
    Ok((button, clicks))
}

fn type_with(app: &AppHandle, args: &Value, fast: bool) -> Result<Value> {
    let text_value = args.get("text").and_then(Value::as_str).unwrap_or("");
    if text_value.is_empty() {
        bail!("browser_type needs text to type");
    }
    // With no target named, the page's focused element takes the text.
    let target = if named_target(args) {
        Some(Target::from_value(&resolve_target(app, args, false)?)?)
    } else {
        None
    };
    if let Some(spot) = target.as_ref() {
        // A file input takes no text at all: left alone, the type call did
        // nothing and still reported success, which read as "attached" to the
        // model and as nothing happening to the user.
        if spot.tag == "input[file]" {
            bail!(
                "{} is a file input, which takes no typing; give it the files with browser_upload instead",
                spot.describe()
            );
        }
        let _ = overlay_move(app, Some((spot.x, spot.y)), false);
        pointer_click_with(app, spot.x, spot.y, "left", 1, fast)?;
    }
    cdp(
        app,
        "Input.insertText",
        &json!({ "text": text_value }),
        ACTION_TIMEOUT,
    )?;
    if crate::tools::arg_bool(args, "submit").unwrap_or(false) {
        key_event_with(app, "Enter", fast)?;
    }
    Ok(json!({
        "typed": shorten(text_value, 60),
        "into": target.map(|spot| spot.describe()).unwrap_or_else(|| "the focused element".to_string())
    }))
}

fn press_with(app: &AppHandle, args: &Value, fast: bool) -> Result<Value> {
    let key = args
        .get("key")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if key.is_empty() {
        bail!("browser_press needs a key such as Enter or ArrowRight");
    }
    key_event_with(app, &key, fast)?;
    Ok(json!({ "pressed": key }))
}

/// `text` or `selector` on a scroll: the element to bring into view, without
/// the distance or point that a plain wheel turn uses.
pub(crate) fn scroll_target(args: &Value) -> Option<Value> {
    let mut wanted = serde_json::Map::new();
    for key in ["text", "selector"] {
        if let Some(value) = args.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()) {
            wanted.insert(key.into(), json!(value));
        }
    }
    (!wanted.is_empty()).then_some(Value::Object(wanted))
}

/// What a scroll says when nothing on the page is what it was sent to.
fn scroll_miss(wanted: &Value) -> String {
    let named = match wanted.get("text").and_then(Value::as_str) {
        Some(text) => format!("shows \"{text}\""),
        None => format!("matches {}", text(wanted, "selector")),
    };
    format!("nothing on the page {named}; call browser_read to see what it holds")
}

/// Bring the named element to the middle of the window in one step, instead
/// of a guessed distance and another look. Looking the element up scrolls it
/// into view, centred.
fn scroll_to_with(app: &AppHandle, wanted: &Value, fast: bool) -> Result<Value> {
    let before = evaluate(app, "Math.round(window.scrollY)")?.as_f64().unwrap_or(0.0);
    let mut aim = wanted.clone();
    aim["forScroll"] = json!(true);
    let found = resolve_target(app, &aim, true)?;
    if let Some(error) = found.get("error").and_then(Value::as_str) {
        if error.contains("not a valid CSS selector") {
            bail!("{error}");
        }
        bail!("{}", scroll_miss(wanted));
    }
    let target = Target::from_value(&found)?;
    let _ = overlay_move(app, Some((target.x, target.y)), false);
    std::thread::sleep(Duration::from_millis(if fast { 25 } else { 80 }));
    let after = evaluate(app, "Math.round(window.scrollY)")?.as_f64().unwrap_or(0.0);
    Ok(json!({
        "scrolledTo": target.describe(),
        "selector": target.selector,
        "scrolled": (after - before) as i64,
        "y": after as i64
    }))
}

fn scroll_with(app: &AppHandle, args: &Value, fast: bool) -> Result<Value> {
    if let Some(wanted) = scroll_target(args) {
        return scroll_to_with(app, &wanted, fast);
    }
    let dy = crate::tools::arg_f64(args, "dy").unwrap_or(400.0);
    let point = match (
        crate::tools::arg_f64(args, "x"),
        crate::tools::arg_f64(args, "y"),
    ) {
        (Some(x), Some(y)) => (x, y),
        _ => viewport_center(app)?,
    };
    let before = evaluate(app, "Math.round(window.scrollY)")?
        .as_f64()
        .unwrap_or(0.0);
    let _ = overlay_move(app, Some(point), false);
    cdp(
        app,
        "Input.dispatchMouseEvent",
        &json!({
            "type": "mouseWheel", "x": point.0, "y": point.1,
            "deltaX": 0, "deltaY": dy
        }),
        ACTION_TIMEOUT,
    )?;
    std::thread::sleep(Duration::from_millis(if fast { 25 } else { 80 }));
    let after = evaluate(app, "Math.round(window.scrollY)")?
        .as_f64()
        .unwrap_or(0.0);
    Ok(json!({ "scrolled": (after - before) as i64, "y": after as i64 }))
}

fn hover(app: &AppHandle, args: &Value) -> Result<Value> {
    let target = Target::from_value(&resolve_target(app, args, true)?)?;
    let _ = overlay_move(app, Some((target.x, target.y)), false);
    cdp(
        app,
        "Input.dispatchMouseEvent",
        &json!({ "type": "mouseMoved", "x": target.x, "y": target.y, "buttons": 0 }),
        ACTION_TIMEOUT,
    )?;
    Ok(json!({
        "hovered": target.describe(),
        "selector": target.selector,
        "at": { "x": round(target.x), "y": round(target.y) }
    }))
}

/// A press, a few moves and a release, which is what drag handles listen for.
fn drag(app: &AppHandle, args: &Value) -> Result<Value> {
    let from_args = json!({
        "selector": args.get("selector").cloned().unwrap_or(Value::Null),
        "name": args.get("name").cloned().unwrap_or(Value::Null),
        "text": args.get("text").cloned().unwrap_or(Value::Null),
        "x": args.get("x").cloned().unwrap_or(Value::Null),
        "y": args.get("y").cloned().unwrap_or(Value::Null)
    });
    let from = Target::from_value(&resolve_target(app, &from_args, true)?)?;
    let to = match (
        args.get("toSelector"),
        crate::tools::arg_f64(args, "toX"),
        crate::tools::arg_f64(args, "toY"),
    ) {
        (Some(selector), _, _) => {
            let to_args = json!({ "selector": selector });
            Target::from_value(&resolve_target(app, &to_args, false)?)?
        }
        (_, Some(x), Some(y)) => Target {
            selector: String::new(),
            label: String::new(),
            tag: "point".to_string(),
            x,
            y,
            editable: false,
            theme: String::new(),
        },
        _ => bail!("browser_drag needs toSelector, or toX and toY"),
    };
    let _ = overlay_move(app, Some((from.x, from.y)), false);
    // A `draggable` element starts an HTML5 drag, which injected mouse moves
    // never begin (Dec 10: the page saw no dragstart, so nothing dropped).
    // Its drag events are played in the page instead, and the result says
    // whether the page took the drop.
    let html5 = evaluate(app, &html5_drag_script(from.x, from.y, to.x, to.y))?;
    if let Some(dropped) = html5.get("dropped").and_then(Value::as_bool) {
        let _ = overlay_move(app, Some((to.x, to.y)), false);
        let mut result = json!({
            "dragged": from.describe(),
            "to": { "x": round(to.x), "y": round(to.y) },
            "html5Drag": true,
            "dropped": dropped
        });
        if !dropped {
            result["note"] = json!(if html5.get("started").and_then(Value::as_bool) == Some(false) {
                "the page cancelled the drag at its start"
            } else {
                "the page does not take a drop at that spot"
            });
        }
        return Ok(result);
    }
    mouse(app, "mouseMoved", from.x, from.y, 0)?;
    mouse(app, "mousePressed", from.x, from.y, 1)?;
    for step in 1..=6 {
        let t = step as f64 / 6.0;
        let x = from.x + (to.x - from.x) * t;
        let y = from.y + (to.y - from.y) * t;
        mouse(app, "mouseMoved", x, y, 1)?;
        std::thread::sleep(Duration::from_millis(14));
    }
    mouse(app, "mouseReleased", to.x, to.y, 0)?;
    Ok(json!({
        "dragged": from.describe(),
        "to": { "x": round(to.x), "y": round(to.y) }
    }))
}

/// The page's own drag events for an HTML5 drag from one point to another,
/// sharing one DataTransfer as a real drag does. Returns null when the start
/// is not inside a `draggable` element, so a plain mouse drag runs instead.
fn html5_drag_script(from_x: f64, from_y: f64, to_x: f64, to_y: f64) -> String {
    format!(
        r#"(() => {{
  const start = document.elementFromPoint({from_x}, {from_y});
  const source = start && start.closest('[draggable="true"]');
  if (!source) return null;
  const data = new DataTransfer();
  const fire = (target, type, x, y) => {{
    const event = new DragEvent(type, {{ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: data }});
    target.dispatchEvent(event);
    return event;
  }};
  if (fire(source, 'dragstart', {from_x}, {from_y}).defaultPrevented) return {{ started: false, dropped: false }};
  fire(source, 'drag', {from_x}, {from_y});
  const over = document.elementFromPoint({to_x}, {to_y}) || document.body;
  fire(over, 'dragenter', {to_x}, {to_y});
  const dropped = fire(over, 'dragover', {to_x}, {to_y}).defaultPrevented;
  if (dropped) fire(over, 'drop', {to_x}, {to_y});
  else fire(over, 'dragleave', {to_x}, {to_y});
  fire(source, 'dragend', {to_x}, {to_y});
  return {{ started: true, dropped }};
}})()"#
    )
}

// ----- Input primitives -----------------------------------------------------

fn pointer_click_with(
    app: &AppHandle,
    x: f64,
    y: f64,
    button: &str,
    clicks: u64,
    fast: bool,
) -> Result<()> {
    mouse(app, "mouseMoved", x, y, 0)?;
    // The injected pointer glides to the spot; give it a beat on standalone calls
    // so the picture matches the input, but skip glide waits inside `sequence`.
    if !fast && pane_watchable(app) {
        std::thread::sleep(Duration::from_millis(75));
    }
    let held = match button {
        "right" => 2,
        "middle" => 4,
        _ => 1,
    };
    // A double click is two presses, the second counted as 2: that count is
    // what makes the page see a dblclick (3 selects a paragraph).
    for count in 1..=clicks {
        mouse_button(app, "mousePressed", x, y, button, held, count)?;
        mouse_button(app, "mouseReleased", x, y, button, 0, count)?;
    }
    std::thread::sleep(Duration::from_millis(if fast { 20 } else { 25 }));
    Ok(())
}

/// Whether the pane could be on screen right now: the app window is up and not
/// minimized. False also while computer use has the window stepped aside, which
/// is the same as hidden.
fn pane_watchable(app: &AppHandle) -> bool {
    let Some(window) = app.get_window("main") else {
        return false;
    };
    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
}

fn mouse(app: &AppHandle, kind: &str, x: f64, y: f64, buttons: u64) -> Result<()> {
    mouse_button(app, kind, x, y, "left", buttons, 1)
}

fn mouse_button(
    app: &AppHandle,
    kind: &str,
    x: f64,
    y: f64,
    button: &str,
    buttons: u64,
    clicks: u64,
) -> Result<()> {
    cdp(
        app,
        "Input.dispatchMouseEvent",
        &json!({
            "type": kind,
            "x": x,
            "y": y,
            "button": if kind == "mouseMoved" { "none" } else { button },
            "buttons": buttons,
            "clickCount": if kind == "mousePressed" || kind == "mouseReleased" { clicks } else { 0 }
        }),
        ACTION_TIMEOUT,
    )?;
    Ok(())
}

/// One named key or a shortcut such as Control+A: the browser turns it into
/// real key events the page trusts, the modifiers held down around the key.
fn key_event_with(app: &AppHandle, combo: &str, fast: bool) -> Result<()> {
    for event in key_events(combo) {
        cdp(app, "Input.dispatchKeyEvent", &event, ACTION_TIMEOUT)?;
    }
    std::thread::sleep(Duration::from_millis(if fast { 18 } else { 30 }));
    Ok(())
}

/// DevTools modifier bits: Alt 1, Control 2, Meta 4, Shift 8.
const MODIFIERS: [(&str, &str, u64, u64); 4] = [
    ("Alt", "AltLeft", 18, 1),
    ("Control", "ControlLeft", 17, 2),
    ("Meta", "MetaLeft", 91, 4),
    ("Shift", "ShiftLeft", 16, 8),
];
/// Held down, these make a key a command: it types nothing.
const COMMAND_BITS: u64 = 1 | 2 | 4;

/// "Control+Shift+T" as modifier bits and the key. A lone or trailing "+" is
/// the plus key itself, and a name with no modifier in front stays whole.
pub(crate) fn split_shortcut(combo: &str) -> (u64, String) {
    let text = combo.trim();
    let (head, key) = match text.strip_suffix("++") {
        Some(head) => (head, "+"),
        None => match text.rsplit_once('+') {
            Some((head, key)) if !head.is_empty() && !key.is_empty() => (head, key),
            _ => return (0, text.to_string()),
        },
    };
    let mut bits = 0;
    for part in head.split('+') {
        bits |= match part.trim().to_ascii_lowercase().as_str() {
            "alt" | "option" => 1,
            "ctrl" | "control" => 2,
            "meta" | "cmd" | "command" | "win" | "windows" | "super" => 4,
            "shift" => 8,
            _ => return (0, text.to_string()),
        };
    }
    (bits, key.to_string())
}

/// Every Input.dispatchKeyEvent one press of `combo` sends: its modifiers
/// down, the key down and up, the modifiers up in reverse.
pub(crate) fn key_events(combo: &str) -> Vec<Value> {
    let (bits, key) = split_shortcut(combo);
    let held: Vec<_> = MODIFIERS.iter().filter(|m| bits & m.3 != 0).collect();
    let modifier = |kind: &str, m: &(&str, &str, u64, u64), down: u64| {
        json!({
            "type": kind,
            "key": m.0,
            "code": m.1,
            "windowsVirtualKeyCode": m.2,
            "nativeVirtualKeyCode": m.2,
            "modifiers": down
        })
    };
    let mut events = Vec::new();
    let mut down = 0;
    for m in &held {
        down |= m.3;
        events.push(modifier("rawKeyDown", m, down));
    }
    // Under a modifier a letter's case comes from Shift alone: Control+A is
    // "a", Control+Shift+A is "A".
    let key = if bits != 0 && key.len() == 1 && key.chars().all(|c| c.is_ascii_alphabetic()) {
        if bits & 8 != 0 {
            key.to_ascii_uppercase()
        } else {
            key.to_ascii_lowercase()
        }
    } else {
        key
    };
    let (key, code, windows_key, text) = key_descriptor(&key);
    let common = json!({
        "key": key,
        "code": code,
        "windowsVirtualKeyCode": windows_key,
        "nativeVirtualKeyCode": windows_key,
        "modifiers": bits
    });
    let mut press = common.clone();
    press["type"] = json!("rawKeyDown");
    if let Some(text) = text.filter(|_| bits & COMMAND_BITS == 0) {
        press["text"] = json!(text);
    }
    events.push(press);
    let mut up = common;
    up["type"] = json!("keyUp");
    events.push(up);
    for m in held.iter().rev() {
        down &= !m.3;
        events.push(modifier("keyUp", m, down));
    }
    events
}

fn single_char(text: &str) -> Option<char> {
    let mut chars = text.chars();
    let first = chars.next()?;
    chars.next().is_none().then_some(first)
}

/// The US keyboard key a printed character sits on: (virtual key, DOM code).
fn character_key(char: char) -> Option<(u64, &'static str)> {
    let keys: [(char, char, u64, &str); 11] = [
        (';', ':', 186, "Semicolon"),
        ('=', '+', 187, "Equal"),
        (',', '<', 188, "Comma"),
        ('-', '_', 189, "Minus"),
        ('.', '>', 190, "Period"),
        ('/', '?', 191, "Slash"),
        ('`', '~', 192, "Backquote"),
        ('[', '{', 219, "BracketLeft"),
        ('\\', '|', 220, "Backslash"),
        (']', '}', 221, "BracketRight"),
        ('\'', '"', 222, "Quote"),
    ];
    if let Some((_, _, vk, code)) = keys.iter().find(|(plain, shifted, _, _)| *plain == char || *shifted == char) {
        return Some((*vk, code));
    }
    // The shifted digits row: ")!@#$%^&*(" are Shift+0 to Shift+9.
    const DIGIT_CODES: [&str; 10] = ["Digit0", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"];
    ")!@#$%^&*(".chars().position(|shifted| shifted == char).map(|digit| (48 + digit as u64, DIGIT_CODES[digit]))
}

/// The DOM key, DOM code, virtual key and typed character for the keys pages
/// care about. The key and the code differ for the space bar: a page reads
/// `e.key === " "`, while `"Space"` is only its `code`, so both travel here
/// together - a page that checks for a space never sees one otherwise.
fn key_descriptor(key: &str) -> (String, String, u64, Option<String>) {
    // Named keys, then other things a key gets called ("enter", "Esc", "PgDn").
    // One character is always itself: "f" is not F1.
    let named: [(&str, u64); 14] = [
        ("Enter", 13),
        ("Escape", 27),
        ("Tab", 9),
        ("Backspace", 8),
        ("Delete", 46),
        ("Insert", 45),
        ("ArrowUp", 38),
        ("ArrowDown", 40),
        ("ArrowLeft", 37),
        ("ArrowRight", 39),
        ("Home", 36),
        ("End", 35),
        ("PageUp", 33),
        ("PageDown", 34),
    ];
    let aliases: [(&str, &str); 13] = [
        ("return", "Enter"),
        ("esc", "Escape"),
        ("del", "Delete"),
        ("ins", "Insert"),
        ("up", "ArrowUp"),
        ("down", "ArrowDown"),
        ("left", "ArrowLeft"),
        ("right", "ArrowRight"),
        ("pgup", "PageUp"),
        ("pgdn", "PageDown"),
        ("pagedn", "PageDown"),
        ("space", "Space"),
        ("spacebar", "Space"),
    ];
    let mut name = key.to_string();
    if key.chars().count() > 1 {
        let lower = key.to_ascii_lowercase();
        if let Some((_, real)) = aliases.iter().find(|(alias, _)| *alias == lower) {
            name = real.to_string();
        } else if let Some((real, _)) = named.iter().find(|(real, _)| real.to_ascii_lowercase() == lower) {
            name = real.to_string();
        } else if let Some(n) = lower.strip_prefix('f').and_then(|n| n.parse::<u64>().ok()).filter(|n| (1..=12).contains(n)) {
            name = format!("F{n}");
        }
    }
    if let Some((real, vk)) = named.iter().find(|(real, _)| *real == name) {
        // The named keys type nothing themselves; Enter's line break is the page's doing.
        return (real.to_string(), real.to_string(), *vk, None);
    }
    if let Some(n) = name.strip_prefix('F').and_then(|n| n.parse::<u64>().ok()).filter(|n| (1..=12).contains(n)) {
        return (name.clone(), name, 111 + n, None);
    }
    // Space carries its character so the press types what a person pressing the bar types.
    if name == "Space" || name == " " {
        return (" ".to_string(), "Space".to_string(), 32, Some(" ".to_string()));
    }
    if let Some(char) = single_char(&name) {
        let typed = Some(name.clone());
        if char.is_ascii_alphabetic() {
            let upper = char.to_ascii_uppercase();
            return (name, format!("Key{upper}"), upper as u64, typed);
        }
        if char.is_ascii_digit() {
            return (name, format!("Digit{char}"), char as u64, typed);
        }
        // A character's own code is not its key: "." is 46, Delete's virtual key,
        // so a pressed full stop deleted the next letter. Punctuation sits on its
        // US keyboard key; a character no key prints (é, 日) borrows none.
        let (vk, code) = character_key(char).unwrap_or((0, ""));
        return (name, code.to_string(), vk, typed);
    }
    (key.to_string(), key.to_string(), 0, None)
}

fn viewport_center(app: &AppHandle) -> Result<(f64, f64)> {
    let value = evaluate(
        app,
        "(function () { return { x: innerWidth / 2, y: innerHeight / 2 }; })()",
    )?;
    let x = value.get("x").and_then(Value::as_f64).unwrap_or(400.0);
    let y = value.get("y").and_then(Value::as_f64).unwrap_or(300.0);
    Ok((x, y))
}

fn round(value: f64) -> i64 {
    value.round() as i64
}

fn shorten(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    let cut: String = value.chars().take(max).collect();
    format!("{cut}...")
}

fn named_target(args: &Value) -> bool {
    ["selector", "name"].iter().any(|key| {
        args.get(*key)
            .and_then(Value::as_str)
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false)
    })
}

/// Ask the page to find a click/type target and give back its centre. `byText`
/// is off for typing, where `text` is the content to enter, not a label.
fn resolve_target(app: &AppHandle, args: &Value, by_text: bool) -> Result<Value> {
    let allowed = json!({
        "selector": if by_text || named_target(args) { args.get("selector").cloned().unwrap_or(Value::Null) } else { Value::Null },
        "name": if by_text || named_target(args) { args.get("name").cloned().unwrap_or(Value::Null) } else { Value::Null },
        "text": if by_text { args.get("text").cloned().unwrap_or(Value::Null) } else { Value::Null },
        "x": args.get("x").cloned().unwrap_or(Value::Null),
        "y": args.get("y").cloned().unwrap_or(Value::Null),
        "forScroll": args.get("forScroll").and_then(Value::as_bool).unwrap_or(false)
    });
    let script = format!(
        "({})({})",
        RESOLVE_TARGET_FN,
        serde_json::to_string(&allowed).unwrap_or_else(|_| "{}".to_string())
    );
    evaluate(app, &script)
}

// ----- Overlay ---------------------------------------------------------------

/// Move the injected pointer to a point, showing the outline with it.
fn overlay_move(app: &AppHandle, point: Option<(f64, f64)>, click: bool) -> Result<()> {
    let place = match point {
        Some((x, y)) => format!("{x}, {y}"),
        None => String::new(),
    };
    // The page's own size rides back, so the spot can be placed on a picture.
    let script = format!(
        "(function () {{ ({})({}); return [window.innerWidth, window.innerHeight]; }})()",
        OVERLAY_FN,
        json!({ "show": true, "point": place, "click": click, "look": cu_look() })
    );
    let size = evaluate(app, &script)?;
    OVERLAY.store(true, Ordering::SeqCst);
    if let Some((x, y)) = point {
        let _ = app.emit(
            POINTER_EVENT,
            json!({ "x": x, "y": y, "click": click, "width": size.get(0), "height": size.get(1) }),
        );
    }
    Ok(())
}

/// Take the overlay off the page, or put it back after a capture.
pub fn overlay_visible(app: &AppHandle, visible: bool) -> Result<()> {
    let show = visible && ACTIVE.load(Ordering::SeqCst);
    let script = format!("({})({})", OVERLAY_FN, json!({ "show": show, "look": cu_look() }));
    evaluate(app, &script)?;
    OVERLAY.store(show, Ordering::SeqCst);
    Ok(())
}

fn capture_view(app: &AppHandle, capture: impl FnOnce() -> Result<String>) -> Result<String> {
    let had_overlay = OVERLAY.load(Ordering::SeqCst);
    if had_overlay && is_active(app) {
        let _ = evaluate(
            app,
            &format!("({})({})", OVERLAY_FN, json!({ "show": false, "capture": true })),
        );
    }
    let result = capture();
    if had_overlay && is_active(app) {
        let _ = evaluate(
            app,
            &format!("({})({})", OVERLAY_FN, json!({ "show": true, "capture": true })),
        );
    }
    result
}

/// The child view's pixels as a base64 PNG, taken through its own DevTools
/// protocol endpoint, so the image is the page and nothing else. The injected
/// pointer and outline are hidden first and put back afterwards.
pub fn capture_png(app: &AppHandle) -> Result<String> {
    capture_view(app, || page_png(app))
}

/// Capture the child view directly as JPEG (`quality 1..=100`) on Windows so screenshots
/// avoid PNG decoding + JPEG re-encoding; falls back to `capture_png` elsewhere.
pub fn capture_jpeg(app: &AppHandle, quality: u8) -> Result<String> {
    #[cfg(target_os = "windows")]
    {
        return capture_view(app, || page_jpeg(app, quality));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = quality;
        capture_png(app)
    }
}

#[cfg(target_os = "windows")]
fn cdp_capture(app: &AppHandle, params: Value, mime: &str) -> Result<String> {
    let reply = cdp(app, "Page.captureScreenshot", &params, CAPTURE_TIMEOUT)?;
    let data = reply
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("the browser pane returned an empty screenshot"))?;
    Ok(format!("data:{mime};base64,{data}"))
}

#[cfg(target_os = "windows")]
fn page_png(app: &AppHandle) -> Result<String> {
    cdp_capture(
        app,
        json!({ "format": "png", "captureBeyondViewport": false }),
        "image/png",
    )
}

#[cfg(target_os = "windows")]
fn page_jpeg(app: &AppHandle, quality: u8) -> Result<String> {
    cdp_capture(
        app,
        json!({
            "format": "jpeg",
            "quality": quality.clamp(1, 100),
            "captureBeyondViewport": false
        }),
        "image/jpeg",
    )
}

/// Linux and macOS take the pane's page through its own renderer instead.
#[cfg(not(target_os = "windows"))]
fn page_png(app: &AppHandle) -> Result<String> {
    let view = app
        .get_webview(LABEL)
        .ok_or_else(|| anyhow!("the browser pane is not open"))?;
    crate::webview_shot::png_data_url(&view, CAPTURE_TIMEOUT)
}

// ----- The preview window as the phone sees it -------------------------------

/// A rectangle of the app window, in its own CSS pixels.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The app page's visible size, in its own CSS pixels. The capture's own size
/// over this ratio is how the window's pixels and the caller's pixels line up.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewSize {
    pub width: f64,
    pub height: f64,
}

/// One frame of the preview window for the phone's live view.
///
/// The window's own chrome - its tab strip, the toolbar row, a side chat's
/// transcript - is painted by the app's own page, so that part is captured from
/// the app's webview. A page inside the pane is a browser view of its own that
/// floats above the app and shows up in no capture of it, so it is taken from
/// the pane's protocol endpoint and painted back over the stage it occupies.
///
/// The app's webview is captured whole and the panel is cropped out of it here.
/// A plain full-frame capture is what every other screen path already uses;
/// asking the protocol for a clip rectangle instead was the one trick a second
/// monitor could break.
pub async fn preview_shot(
    app: &AppHandle,
    rect: ShotRect,
    stage: Option<ShotRect>,
    viewport: ViewSize,
    max_width: u32,
) -> Result<crate::screen::ScreenFrame> {
    let base = crate::browser::capture_png(app).await?;
    // Whatever the pane's page could not give - a closed view, a slow answer -
    // still leaves the window itself, so one missing piece never blanks the
    // whole frame.
    let page = match stage {
        Some(_) => capture_png(app).ok(),
        None => None,
    };
    let (data, width, height) = tauri::async_runtime::spawn_blocking(move || {
        compose(
            &base,
            page.as_deref(),
            &rect,
            &viewport,
            stage.as_ref(),
            max_width,
        )
    })
    .await
    .map_err(|error| anyhow!("the preview window frame could not be built: {error}"))??;
    Ok(crate::screen::ScreenFrame {
        source: "app:preview".to_string(),
        label: "Preview window".to_string(),
        width,
        height,
        data,
    })
}

/// Crop the panel out of the window capture, paint the pane's pixels back over
/// the stage it occupies, shrink the whole thing to the width the phone asked
/// for, and encode one JPEG.
fn compose(
    base: &str,
    page: Option<&str>,
    rect: &ShotRect,
    viewport: &ViewSize,
    stage: Option<&ShotRect>,
    max_width: u32,
) -> Result<(String, u32, u32)> {
    let full = decode_data_url(base)?;
    // The capture is the whole viewport at the display's own density, so the
    // two sizes together say how the caller's CSS pixels map onto the image.
    let density = if viewport.width > 0.0 && viewport.height > 0.0 {
        f64::from(full.width()) / viewport.width
    } else {
        1.0
    };
    let mut canvas = crop(&full, rect, density);
    if let (Some(page), Some(stage)) = (page, stage) {
        if let Ok(pixels) = decode_data_url(page) {
            let width = ((stage.width * density).round() as u32).max(1);
            let height = ((stage.height * density).round() as u32).max(1);
            let fitted = image::imageops::resize(&pixels, width, height, FilterType::Triangle);
            let x = ((stage.x - rect.x) * density).round() as i64;
            let y = ((stage.y - rect.y) * density).round() as i64;
            image::imageops::overlay(&mut canvas, &fitted, x, y);
        }
    }
    let canvas = if max_width > 0 && canvas.width() > max_width {
        let height =
            (f64::from(canvas.height()) * f64::from(max_width) / f64::from(canvas.width()))
                .round()
                .max(1.0) as u32;
        image::imageops::resize(&canvas, max_width, height, FilterType::Triangle)
    } else {
        canvas
    };
    let (width, height) = (canvas.width(), canvas.height());
    let mut bytes: Vec<u8> = Vec::new();
    canvas
        .write_with_encoder(JpegEncoder::new_with_quality(&mut bytes, 68))
        .map_err(|error| anyhow!("the preview window frame could not be encoded: {error}"))?;
    Ok((
        format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ),
        width,
        height,
    ))
}

/// The part of a full-window capture the panel occupies. The bounds are
/// clamped so a panel measured half off the window still yields a picture
/// instead of an empty or oversized crop.
pub(crate) fn crop(source: &image::RgbImage, rect: &ShotRect, density: f64) -> image::RgbImage {
    let (source_width, source_height) = (source.width(), source.height());
    let left = (rect.x * density).floor().clamp(0.0, f64::from(source_width)) as u32;
    let top = (rect.y * density).floor().clamp(0.0, f64::from(source_height)) as u32;
    let width = ((rect.width * density).round().max(1.0) as u32)
        .min(source_width.saturating_sub(left).max(1));
    let height = ((rect.height * density).round().max(1.0) as u32)
        .min(source_height.saturating_sub(top).max(1));
    image::imageops::crop_imm(source, left, top, width, height).to_image()
}

/// A `data:image/...;base64,...` URL as plain RGB pixels.
pub(crate) fn decode_data_url(url: &str) -> Result<image::RgbImage> {
    let payload = url.split_once(',').map(|(_, data)| data).unwrap_or(url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|error| anyhow!("a captured image was unreadable: {error}"))?;
    let image = image::load_from_memory(&bytes)
        .map_err(|error| anyhow!("a captured image could not be decoded: {error}"))?;
    Ok(image.to_rgb8())
}


#[cfg(target_os = "windows")]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Locate the element a click/type/drag names and answer with its centre. The
/// same rules as the pane's own element list: selector, then name, then text.
/// Raw x/y answer with the point itself, so a click lands exactly where it was
/// asked for even when something else covers that spot - canvas games draw
/// inside one big element, and aiming by element centre would miss.
const RESOLVE_TARGET_FN: &str = r##"(function (args) {
    function selectorFor(el) {
        var id = el.getAttribute("id");
        if (id && /^[A-Za-z][\w:.-]*$/.test(id)) return "#" + id;
        var name = el.getAttribute("name");
        if (name) return el.tagName.toLowerCase() + "[name=\"" + name.replace(/"/g, "\\\"") + "\"]";
        var parts = [];
        var node = el;
        while (node && node.tagName && node.tagName.toLowerCase() !== "html" && parts.length < 5) {
            var tag = node.tagName.toLowerCase();
            var parent = node.parentElement;
            if (parent) {
                var twins = Array.prototype.filter.call(parent.children, function (child) { return child.tagName === node.tagName; });
                if (twins.length > 1) tag += ":nth-of-type(" + (twins.indexOf(node) + 1) + ")";
            }
            parts.unshift(tag);
            var nodeId = node.getAttribute && node.getAttribute("id");
            if (nodeId && /^[A-Za-z][\w:.-]*$/.test(nodeId)) { parts[0] = "#" + nodeId; break; }
            node = parent;
        }
        return parts.join(" > ");
    }
    function labelOf(el) {
        return String(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    }
    function byText(wanted, forScroll) {
        var unseen = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
        function words(el) { return String(el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase(); }
        // Down from the body, only into children that still hold the words, so
        // a long page stays cheap; where no child holds them, that element does.
        var exact = [], loose = [];
        var stack = document.body ? [document.body] : [];
        while (stack.length) {
            var el = stack.pop();
            var deeper = false;
            for (var i = 0; i < el.children.length; i++) {
                var child = el.children[i];
                if (unseen[child.tagName]) continue;
                if (words(child).indexOf(wanted) >= 0) { stack.push(child); deeper = true; }
            }
            if (el === document.body) continue;
            if (words(el) === wanted) exact.push(el);
            else if (!deeper) loose.push(el);
        }
        function shownFirst(list) {
            var shown = list.filter(function (el) { return el.getClientRects().length > 0; });
            return shown.length ? shown : list;
        }
        // Scrolling goes to the words in the page itself - a heading that holds
        // them - before any menu or link that names them.
        var menu = "a, button, nav, header, footer, [role='navigation'], [role='button']";
        function inPage(list) { return list.filter(function (el) { return !el.closest(menu); }); }
        var tiers = forScroll
            ? [inPage(shownFirst(exact)), inPage(shownFirst(loose)), shownFirst(exact), shownFirst(loose)]
            : [shownFirst(exact), shownFirst(loose)];
        var pool = null;
        for (var t = 0; t < tiers.length && !pool; t++) if (tiers[t].length) pool = tiers[t];
        if (!pool) return null;
        // For a scroll, a heading first, then the closest wording; then the
        // most specific; between equals, the first on the page.
        function heading(el) { return el.closest("h1, h2, h3, h4, h5, h6") ? 1 : 0; }
        pool.sort(function (a, b) {
            return (forScroll ? (heading(b) - heading(a)) || (words(a).length - words(b).length) : 0)
                || (a.querySelectorAll("*").length - b.querySelectorAll("*").length)
                || (a.compareDocumentPosition(b) & 4 ? -1 : 1);
        });
        var best = pool[0];
        if (forScroll) return best;
        return best.closest("button, a, summary, [role='button'], [role='tab'], [role='switch'], [role='checkbox'], [role='menuitem'], input, select, textarea") || best;
    }
    var beforeTheme = document.documentElement ? (document.documentElement.getAttribute("data-theme") || "") : "";
    var el = null;
    if (args.selector) {
        try { el = document.querySelector(String(args.selector)); }
        catch (error) { return { error: "\"" + args.selector + "\" is not a valid CSS selector" }; }
    }
    if (!el && args.name) {
        try {
            el = document.querySelector("[name=\"" + String(args.name).replace(/"/g, "\\\"") + "\"]")
                || document.getElementById(String(args.name));
        } catch (error) { el = null; }
    }
    if (!el && args.text) el = byText(String(args.text).trim().replace(/\s+/g, " ").toLowerCase(), args.forScroll === true);
    var hasPoint = typeof args.x === "number" && typeof args.y === "number"
        && isFinite(args.x) && isFinite(args.y);
    if (!el && hasPoint) {
        // Coordinates mean the exact spot, not the middle of whatever sits
        // there: an overlay or caption on top would otherwise drag every
        // click to its own centre and canvas aiming could never work.
        var at = document.elementFromPoint(args.x, args.y);
        return {
            selector: at ? selectorFor(at) : "",
            label: at ? labelOf(at) : "",
            tag: at ? at.tagName.toLowerCase() : "point",
            x: args.x,
            y: args.y,
            editable: false,
            theme: beforeTheme
        };
    }
    if (!el) return { error: "nothing matched; call browser_read first and click by the selector it lists, or give text or x/y" };
    try { el.scrollIntoView({ block: "center", inline: "center" }); } catch (error) { /* fixed elements refuse; that is fine */ }
    var rect = el.getBoundingClientRect();
    var tag = el.tagName.toLowerCase();
    var type = el.getAttribute("type");
    return {
        selector: selectorFor(el),
        label: labelOf(el),
        tag: tag === "input" && type ? "input[" + type + "]" : tag,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        editable: tag === "input" || tag === "textarea" || el.isContentEditable === true,
        theme: beforeTheme
    };
})"##;

const POST_CLICK_STATE_FN: &str = r##"(function (args) {
    var out = {};
    var el = null;
    if (args.selector) {
        try { el = document.querySelector(String(args.selector)); } catch (e) { el = null; }
    }
    if (el) {
        var label = String(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (label && label !== args.beforeLabel) out.labelAfter = label;
        var expanded = el.getAttribute("aria-expanded");
        if (expanded === "true" || expanded === "false") out.expanded = expanded === "true";
        var pressed = el.getAttribute("aria-pressed");
        if (pressed === "true" || pressed === "false") out.pressed = pressed === "true";
        var checked = el.getAttribute("aria-checked");
        if (checked === "true" || checked === "false") {
            out.checked = checked === "true";
        } else if (el.tagName && el.tagName.toLowerCase() === "input" && (el.type === "checkbox" || el.type === "radio")) {
            out.checked = Boolean(el.checked);
        }
        if (el.tagName && el.tagName.toLowerCase() === "summary") {
            var details = el.closest("details");
            if (details) out.open = Boolean(details.open);
        }
    }
    var theme = document.documentElement ? (document.documentElement.getAttribute("data-theme") || "") : "";
    if (theme && theme !== args.beforeTheme) out.theme = theme;
    return out;
})"##;

/// What `browser_read` reports: the page's own words and every control with a
/// selector and a real centre point, plus the viewport size for coordinate work.
fn read_script(max: u64) -> String {
    format!(
        r#"({})({})"#,
        READ_FN,
        max
    )
}

/// Runs before each page's own scripts: keeps the page's JavaScript errors,
/// rejected promises, console.error calls and files that failed to load, so
/// the AI can see what broke - the view it has is the page's text, never the
/// developer console. The newest 50 are kept; a new page starts a new list.
/// Drops the bogus jumps Chromium sometimes reports while the pointer is
/// locked. WebView2 on Windows hands a game one mousemove now and then whose
/// movement is hundreds of pixels the mouse never travelled - right after the
/// lock, and on a scaled display - so a mouse-look camera snaps to the sky or
/// the floor (Oct 13: a third-person game in the pane, a ~90 degree snap every
/// few seconds). Such a jump comes out of nowhere among small moves, while a
/// real flick builds up over a few frames; only the first kind is dropped,
/// before any listener of the page sees it. Pages without pointer lock are
/// never touched.
pub const POINTER_GUARD_SCRIPT: &str = r##"(function () {
    if (window.__hmPointerGuard) return;
    window.__hmPointerGuard = true;
    // The last two moves let through while the pointer is locked.
    var recent = [0, 0];
    function reset() { recent = [0, 0]; }
    document.addEventListener("pointerlockchange", reset, true);
    function guard(event) {
        if (!document.pointerLockElement) return;
        var size = Math.max(Math.abs(event.movementX || 0), Math.abs(event.movementY || 0));
        var before = Math.max(recent[0], recent[1], 20);
        // A jump out of nowhere: far too big, and many times what came just
        // before. A real flick builds up over a few frames instead.
        if (size > 250 && size > before * 6) {
            event.stopImmediatePropagation();
            return;
        }
        recent = [recent[1], size];
    }
    window.addEventListener("mousemove", guard, true);
    window.addEventListener("pointermove", guard, true);
})();"##;

pub const PAGE_ERRORS_SCRIPT: &str = r##"(function () {
    if (window.__hmErrors) return;
    var list = window.__hmErrors = [];
    function push(kind, message) {
        try {
            if (list.length >= 50) list.shift();
            list.push({ kind: kind, message: String(message).slice(0, 600) });
        } catch (e) { /* recording must never break the page */ }
    }
    window.addEventListener("error", function (event) {
        var target = event.target;
        if (target && target !== window && (target.src || target.href)) {
            push("load", "failed to load " + (target.src || target.href));
            return;
        }
        var where = event.filename ? " at " + String(event.filename).split("/").pop() + ":" + event.lineno + ":" + event.colno : "";
        var stack = event.error && event.error.stack ? "\n" + String(event.error.stack).split("\n").slice(0, 4).join("\n") : "";
        push("error", (event.message || "Error") + where + stack);
    }, true);
    window.addEventListener("unhandledrejection", function (event) {
        var reason = event.reason;
        push("promise", (reason && (reason.stack || reason.message)) || String(reason));
    });
    var original = console.error;
    console.error = function () {
        try {
            push("console", Array.prototype.map.call(arguments, function (value) {
                try {
                    if (value instanceof Error) return value.stack || value.message;
                    return typeof value === "object" ? JSON.stringify(value) : String(value);
                } catch (e) { return String(value); }
            }).join(" "));
        } catch (e) { /* keep going */ }
        return original.apply(console, arguments);
    };
})();"##;

const READ_FN: &str = r##"(function (max) {
    function selectorFor(el) {
        var id = el.getAttribute("id");
        if (id && /^[A-Za-z][\w:.-]*$/.test(id)) return "#" + id;
        var name = el.getAttribute("name");
        if (name) return el.tagName.toLowerCase() + "[name=\"" + name.replace(/"/g, "\\\"") + "\"]";
        var parts = [];
        var node = el;
        while (node && node.tagName && node.tagName.toLowerCase() !== "html" && parts.length < 5) {
            var tag = node.tagName.toLowerCase();
            var parent = node.parentElement;
            if (parent) {
                var twins = Array.prototype.filter.call(parent.children, function (child) { return child.tagName === node.tagName; });
                if (twins.length > 1) tag += ":nth-of-type(" + (twins.indexOf(node) + 1) + ")";
            }
            parts.unshift(tag);
            var nodeId = node.getAttribute && node.getAttribute("id");
            if (nodeId && /^[A-Za-z][\w:.-]*$/.test(nodeId)) { parts[0] = "#" + nodeId; break; }
            node = parent;
        }
        return parts.join(" > ");
    }
    var text = String(document.body ? document.body.innerText : "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (text.length > 6000) text = text.slice(0, 6000) + "\n...(truncated)";
    var selector = "a[href], button, input, select, textarea, summary, [role='button'], [role='link'], [role='tab'], [role='switch'], [role='checkbox'], [role='menuitem'], [onclick], [contenteditable='true'], [tabindex]:not([tabindex='-1'])";
    var nodes = document.querySelectorAll(selector);
    var elements = [];
    for (var i = 0; i < nodes.length && elements.length < max; i++) {
        var el = nodes[i];
        try {
            var rect = el.getBoundingClientRect();
            var style = getComputedStyle(el);
            var label = String(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
            var tag = el.tagName.toLowerCase();
            var entry = {
                selector: selectorFor(el),
                tag: tag === "input" ? "input[" + (el.getAttribute("type") || "text") + "]" : tag,
                label: label,
                visible: rect.width > 1 && rect.height > 1 && style.visibility !== "hidden" && style.display !== "none",
                x: Math.round(rect.left + rect.width / 2),
                y: Math.round(rect.top + rect.height / 2)
            };
            var name = el.getAttribute("name");
            if (name) entry.name = name;
            if (typeof el.value === "string" && el.value) entry.value = el.value.slice(0, 60);
            if (el.disabled) entry.disabled = true;
            var expanded = el.getAttribute("aria-expanded");
            if (expanded === "true" || expanded === "false") entry.expanded = expanded === "true";
            var pressed = el.getAttribute("aria-pressed");
            if (pressed === "true" || pressed === "false") entry.pressed = pressed === "true";
            var checked = el.getAttribute("aria-checked");
            if (checked === "true" || checked === "false") {
                entry.checked = checked === "true";
            } else if (tag === "input" && (el.getAttribute("type") === "checkbox" || el.getAttribute("type") === "radio")) {
                entry.checked = Boolean(el.checked);
            }
            if (tag === "summary") {
                var details = el.closest("details");
                if (details) entry.open = Boolean(details.open);
            }
            if (tag === "input" && el.getAttribute("type") === "file") {
                // The one control a click cannot fill: name the tool that can.
                entry.note = "attach files with browser_upload";
            }
            elements.push(entry);
        } catch (error) { /* a detached node is not worth reporting */ }
    }
    return {
        url: location.href,
        path: "",
        title: document.title,
        text: text,
        elements: elements,
        viewport: { width: innerWidth, height: innerHeight },
        // What broke on this page since it loaded (see PAGE_ERRORS_SCRIPT).
        pageErrors: window.__hmErrors ? window.__hmErrors.slice(-20) : [],
        pageErrorsNote: window.__hmErrors ? (window.__hmErrors.length ? "Errors this page raised since it loaded - fix them, then reload with browser_open and read again." : "No page errors since this page loaded.") : "Page errors are not recorded on this page.",
        hint: "Pass an element's selector to browser_click or browser_type; text and x/y also work for clicking, and x/y reach canvas content. Files reach a file input through browser_upload, which takes the paths on this PC."
    };
})"##;

/// The oversized white pointer (3x a native cursor, so the user can follow it)
/// and the soft outline, injected into whatever page is showing so the
/// decorations live with the page - inside the browser view, not behind it. `show: false` takes them away; `keep: true` re-shows them where
/// they already were after a screenshot.
const OVERLAY_FN: &str = r##"(function (args) {
    var ID = "__horma_cu";
    var root = document.documentElement;
    function ensure() {
        if (!document.getElementById(ID + "_style")) {
            var style = document.createElement("style");
            style.id = ID + "_style";
            // The ring marks a click; the vignette closes in from the edges
            // when the agent takes the page and then breathes while it works -
            // the same sign the desktop frame shows when it takes the PC.
            style.textContent =
                "@keyframes " + ID + "_ring{from{transform:scale(.35);opacity:.9}to{transform:scale(2.8);opacity:0}}" +
                "@keyframes " + ID + "_in{from{opacity:0;transform:scale(1.12)}to{opacity:1;transform:scale(1)}}" +
                "@keyframes " + ID + "_breathe{0%,100%{opacity:1}50%{opacity:.86}}" +
                "@property --" + ID + "_turn{syntax:'<angle>';inherits:false;initial-value:0deg}" +
                "@keyframes " + ID + "_spin{to{--" + ID + "_turn:360deg}}" +
                "@media (prefers-reduced-motion: reduce){#" + ID + "_glow,#" + ID + "_line{animation:none!important}}";
            root.appendChild(style);
        }
        if (!document.getElementById(ID + "_cursor")) {
            var cursor = document.createElement("div");
            cursor.id = ID + "_cursor";
            cursor.style.cssText = "position:fixed;left:0;top:0;width:66px;height:66px;z-index:2147483647;pointer-events:none;transition:transform .15s ease-out;will-change:transform;transform:translate(-90px,-90px)";
            // The pointer is built with DOM calls rather than an HTML string:
            // a page that enforces Trusted Types rejects HTML-string
            // assignment, and the overlay is injected before every action, so
            // that refusal would fail the whole computer-use call.
            var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("width", "66");
            svg.setAttribute("height", "66");
            svg.setAttribute("viewBox", "0 0 24 24");
            var arrow = document.createElementNS("http://www.w3.org/2000/svg", "path");
            arrow.setAttribute("d", "M5 3l14 8-6 1.3L9.7 19z");
            arrow.setAttribute("fill", "#ffffff");
            arrow.setAttribute("stroke", "#282828");
            arrow.setAttribute("stroke-width", "1.8");
            arrow.setAttribute("stroke-linejoin", "round");
            svg.appendChild(arrow);
            cursor.appendChild(svg);
            root.appendChild(cursor);

            var glow = document.createElement("div");
            glow.id = ID + "_glow";
            glow.style.cssText = "position:fixed;inset:0;z-index:2147483646;pointer-events:none;display:none;will-change:transform,opacity";
            root.appendChild(glow);

            var ring = document.createElement("div");
            ring.id = ID + "_ring";
            ring.style.cssText = "position:fixed;width:60px;height:60px;margin:-30px 0 0 -30px;border-radius:50%;border:6px solid rgba(255,255,255,.9);z-index:2147483647;pointer-events:none;display:none";
            root.appendChild(ring);
        }
        if (!document.getElementById(ID + "_line")) {
            // The coloured looks' gradient line, turning slowly around the edge.
            var line = document.createElement("div");
            line.id = ID + "_line";
            line.style.cssText = "position:fixed;inset:0;padding:3px;z-index:2147483646;pointer-events:none;display:none;" +
                "-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;" +
                "animation:" + ID + "_spin 6s linear infinite";
            root.appendChild(line);
        }
    }
    function hide() {
        var line = document.getElementById(ID + "_line");
        if (line) line.style.display = "none";
        var glow = document.getElementById(ID + "_glow");
        if (glow) glow.style.display = "none";
        var cursor = document.getElementById(ID + "_cursor");
        if (cursor) cursor.style.display = "none";
        var ring = document.getElementById(ID + "_ring");
        if (ring) ring.style.display = "none";
    }
    // A screenshot only blinks the overlay out of the picture: it keeps its
    // place and its animation, so the vignette does not replay every step.
    if (args.capture) {
        ["_glow", "_line", "_cursor", "_ring"].forEach(function (part) {
            var node = document.getElementById(ID + part);
            if (node) node.style.visibility = args.show === false ? "hidden" : "";
        });
        return true;
    }
    if (args.show === false) { if (document.getElementById(ID + "_cursor")) hide(); return true; }
    if (!document.body && !document.documentElement) return false;
    ensure();
    var cursor = document.getElementById(ID + "_cursor");
    var glow = document.getElementById(ID + "_glow");
    cursor.style.display = "block";
    // A tenth of the page's short side, within bounds, so a phone-sized
    // preview and a wide one read alike.
    var edge = Math.round(Math.min(110, Math.max(28, Math.min(window.innerWidth, window.innerHeight) * 0.09)));
    // FABLE 5 drives in orange, GPT-6 Astra and GPT-6 Sol in green: a bright
    // edge fading through a deeper shade into the page, as on the desktop
    // frame. Any other model keeps the dark edge.
    var looks = {
        fable: { edge: "255,150,70", deep: "232,100,40", far: "90,30,6",
            line: "#ff9b57,#ffd29a,#e8834a,#ff6a3d,#ffb27a,#ff9b57", glow: "rgba(255,140,70,.85)" },
        astra: { edge: "80,235,170", deep: "16,170,110", far: "4,60,40",
            line: "#3ddc97,#b9ffe0,#10b981,#34d3c4,#7af0b8,#3ddc97", glow: "rgba(61,220,151,.85)" }
    };
    var look = looks[args.look] || null;
    var line = document.getElementById(ID + "_line");
    if (look) {
        glow.style.boxShadow =
            "inset 0 0 " + Math.round(edge * .35) + "px " + Math.round(edge * .1) + "px rgba(" + look.edge + ",.95)," +
            "inset 0 0 " + Math.round(edge * .8) + "px " + Math.round(edge * .45) + "px rgba(" + look.deep + ",.75)," +
            "inset 0 0 " + edge + "px " + edge + "px rgba(" + look.far + ",.6)";
        line.style.background = "conic-gradient(from var(--" + ID + "_turn)," + look.line + ")";
        line.style.filter = "drop-shadow(0 0 5px " + look.glow + ")";
        line.style.display = "block";
    } else {
        glow.style.boxShadow = "inset 0 0 " + edge + "px " + edge + "px rgba(0,0,0,.92)";
        line.style.display = "none";
    }
    if (glow.style.display !== "block") {
        // Taking the page over: play the close-in, then settle into the breath.
        glow.style.display = "block";
        glow.style.animation = "none";
        void glow.offsetWidth;
        glow.style.animation = ID + "_in .9s cubic-bezier(.22,.61,.36,1) both, " + ID + "_breathe 4.2s ease-in-out .9s infinite";
    }
    if (args.point) {
        var xy = String(args.point).split(",");
        cursor.style.transform = "translate(" + xy[0].trim() + "px," + xy[1].trim() + "px)";
    }
    if (args.click) {
        var ring = document.getElementById(ID + "_ring");
        var xy2 = String(args.point || "").split(",");
        if (xy2.length === 2) {
            ring.style.left = xy2[0].trim() + "px";
            ring.style.top = xy2[1].trim() + "px";
            ring.style.display = "block";
            ring.style.animation = "none";
            void ring.offsetWidth;
            ring.style.animation = ID + "_ring .5s ease-out forwards";
        }
    }
    return true;
})"##;

/// The design-mode picker: a hover highlight, a small code chip, and clicks
/// that select. A plain click picks one element, or the whole batch when the
/// clicked element is part of one; shift-click adds elements to a batch, each
/// with a numbered mark, so several features can be described in a single
/// request. Everything lives in the page, so it also works on sites the pane's
/// own DOM could never reach. Injection is idempotent; `on: false` removes it,
/// and the hide/restore pair is used while a picked element's own screenshot is
/// taken. Built with DOM calls because Trusted-Types pages reject HTML-string
/// writes.
const DESIGN_FN: &str = r##"(function (args) {
    var KEY = "__horma_design";
    var MARK_CSS = "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;box-sizing:border-box;z-index:2147483647;border:2px solid #e8641e;background:rgba(232,100,30,.08);border-radius:8px;box-shadow:0 0 0 4px rgba(232,100,30,.2)";
    var BADGE_CSS = "position:absolute;left:-10px;top:-10px;width:20px;height:20px;border-radius:50%;background:#e8641e;color:#fff;font:700 11px/20px system-ui,Segoe UI,sans-serif;text-align:center;box-sizing:border-box;box-shadow:0 2px 6px rgba(0,0,0,.25)";

    /// A plain-language name for an element ("“Order now” button",
    /// "Search bar"). Mirrors design-source.ts friendlyName - keep them in step.
    function friendlyName(el) {
        var tag = el.tagName ? el.tagName.toLowerCase() : "";
        var attr = function (name) { return String(el.getAttribute && el.getAttribute(name) || "").toLowerCase(); };
        var role = attr("role");
        var cls = attr("class");
        var hints = attr("type") + " " + attr("placeholder") + " " + attr("name") + " " + attr("id") + " " + cls + " " + role;
        var kind;
        if (/search/.test(hints) && /^(input|form|div|label)$/.test(tag)) kind = "search bar";
        else if (tag === "button" || role === "button" || (tag === "a" && /\b(btn|button|cta)\b/.test(cls))) kind = "button";
        else if (tag === "a") kind = "link";
        else if (tag === "h1") kind = "main heading";
        else if (/^h[2-6]$/.test(tag)) kind = "heading";
        else if (tag === "img" || tag === "picture") kind = "image";
        else if (tag === "svg" || tag === "i") kind = "icon";
        else if (tag === "video") kind = "video";
        else if (tag === "input" || tag === "textarea" || tag === "select") kind = "field";
        else if (tag === "nav" || role === "navigation") kind = "navigation bar";
        else if (tag === "header") kind = "header";
        else if (tag === "footer") kind = "footer";
        else if (tag === "form") kind = "form";
        else if (tag === "ul" || tag === "ol") kind = "list";
        else if (tag === "li") kind = "list item";
        else if (tag === "table") kind = "table";
        else if (tag === "p" || tag === "label") kind = "text";
        else if (/^(section|article|main|aside)$/.test(tag)) kind = "section";
        else kind = (el.childElementCount || 0) > 1 ? "section" : "text";
        var container = /^(section|navigation bar|header|footer|list|table|form|search bar)$/.test(kind);
        var words = String((el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("alt") || el.getAttribute("title"))) || el.textContent || "").replace(/\s+/g, " ").trim();
        var label = kind.charAt(0).toUpperCase() + kind.slice(1);
        if (container || !words) return label;
        var short = words.length > 28 ? words.slice(0, 26).replace(/\s+$/, "") + "…" : words;
        return "“" + short + "” " + kind;
    }

    function selectorFor(el) {
        var id = el.getAttribute("id");
        if (id && /^[A-Za-z][\w:.-]*$/.test(id)) return "#" + id;
        var name = el.getAttribute("name");
        if (name) return el.tagName.toLowerCase() + "[name=\"" + name.replace(/"/g, "\\\"") + "\"]";
        var parts = [];
        var node = el;
        while (node && node.tagName && node.tagName.toLowerCase() !== "html" && parts.length < 5) {
            var tag = node.tagName.toLowerCase();
            var parent = node.parentElement;
            if (parent) {
                var twins = Array.prototype.filter.call(parent.children, function (child) { return child.tagName === node.tagName; });
                if (twins.length > 1) tag += ":nth-of-type(" + (twins.indexOf(node) + 1) + ")";
            }
            parts.unshift(tag);
            var nodeId = node.getAttribute && node.getAttribute("id");
            if (nodeId && /^[A-Za-z][\w:.-]*$/.test(nodeId)) { parts[0] = "#" + nodeId; break; }
            node = parent;
        }
        return parts.join(" > ");
    }
    function labelOf(el) {
        return String(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    }
    function snippetOf(el) {
        var html = "";
        try { html = new XMLSerializer().serializeToString(el); } catch (error) { html = ""; }
        html = String(html).replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, "").replace(/\s+/g, " ").trim();
        return html.length > 700 ? html.slice(0, 700) + "..." : html;
    }
    function measure(el) {
        var rect = el.getBoundingClientRect();
        return {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            pageX: Math.round(rect.left + window.scrollX),
            pageY: Math.round(rect.top + window.scrollY)
        };
    }
    /// "src/components/SearchBar.tsx:42"-style tail of a bundler path.
    function shortPath(path) {
        path = String(path).replace(/\\/g, "/").replace(/^\/@fs\//, "/").split("?")[0];
        var src = path.lastIndexOf("/src/");
        return src >= 0 ? path.slice(src + 1) : path.split("/").slice(-3).join("/");
    }
    /// Where the element comes from in the project's code, from the dev-build
    /// metadata React, Vue and Svelte leave on their DOM nodes; "" when unknown
    /// (a production build, or plain HTML). Read-only and never throws.
    function sourceOf(el) {
        try {
            for (var node = el, up = 0; node && up < 8; node = node.parentElement, up++) {
                var keys = Object.keys(node);
                for (var i = 0; i < keys.length; i++) {
                    if (keys[i].indexOf("__reactFiber$") !== 0) continue;
                    // React 18 and older: the JSX line itself. React 19: the nearest component's name.
                    var name = "";
                    for (var fiber = node[keys[i]], hops = 0; fiber && hops < 40; fiber = fiber._debugOwner || fiber.return, hops++) {
                        var at = fiber._debugSource;
                        if (at && at.fileName) return shortPath(at.fileName) + (at.lineNumber ? ":" + at.lineNumber : "");
                        var type = fiber.type;
                        if (!name && type && typeof type !== "string") name = type.displayName || type.name || "";
                    }
                    if (name) return "React component <" + name + ">";
                }
                var vue = node.__vueParentComponent;
                if (vue && vue.type) {
                    if (vue.type.__file) return shortPath(vue.type.__file);
                    if (vue.type.name) return "Vue component <" + vue.type.name + ">";
                }
                var svelte = node.__svelte_meta;
                if (svelte && svelte.loc && svelte.loc.file) return shortPath(svelte.loc.file);
            }
        } catch (error) {}
        return "";
    }
    function snapshot(el) {
        var rect = measure(el);
        return {
            selector: selectorFor(el),
            tag: el.tagName ? el.tagName.toLowerCase() : "element",
            label: labelOf(el),
            html: snippetOf(el),
            source: sourceOf(el),
            name: friendlyName(el),
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            pageX: rect.pageX,
            pageY: rect.pageY
        };
    }
    /// Only the geometry can have moved since an element was picked (scrolls),
    /// so a re-read refreshes the mark without re-serializing its markup.
    function remeasure(entry) {
        if (!entry.el || !entry.el.isConnected) return false;
        var rect = measure(entry.el);
        entry.snap.x = rect.x;
        entry.snap.y = rect.y;
        entry.snap.width = rect.width;
        entry.snap.height = rect.height;
        entry.snap.pageX = rect.pageX;
        entry.snap.pageY = rect.pageY;
        return true;
    }
    function indexOf(current, el) {
        for (var i = 0; i < current.sel.length; i++) {
            if (current.sel[i].el === el) return i;
        }
        return -1;
    }
    function ensure() {
        var current = window[KEY];
        if (current && current.root && current.root.isConnected) return current;
        // The page replaced the body: rebuild the overlay, and take the old
        // listeners out through the refs kept on the state so none ever stack.
        if (current) detach(current);
        var root = document.createElement("div");
        var layer = document.createElement("div");
        var box = document.createElement("div");
        // A solid orange outline that glides from element to element.
        box.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;display:none;pointer-events:none;box-sizing:border-box;z-index:2147483647;border:2px solid #e8641e;background:rgba(232,100,30,.07);border-radius:8px;transition:left .12s ease,top .12s ease,width .12s ease,height .12s ease";
        // A small orange name tag: what the element is, in plain words.
        var chip = document.createElement("div");
        chip.style.cssText = "position:fixed;left:0;top:0;display:none;pointer-events:none;z-index:2147483647;max-width:min(320px,90vw);padding:3px 9px;border-radius:7px;background:#e8641e;color:#fff;font:600 11.5px/1.5 system-ui,Segoe UI,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 12px rgba(0,0,0,.25)";
        // The Design mode bar: always on while the picker is armed.
        var status = document.createElement("div");
        status.style.cssText = "position:fixed;top:10px;left:50%;transform:translateX(-50%);display:none;pointer-events:none;z-index:2147483647;padding:6px 14px;border-radius:999px;background:rgba(34,24,15,.94);color:#f6efe6;font:12px/1.5 system-ui,Segoe UI,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);white-space:nowrap";
        root.appendChild(layer);
        root.appendChild(box);
        root.appendChild(chip);
        root.appendChild(status);
        (document.body || document.documentElement).appendChild(root);
        current = window[KEY] = { root: root, layer: layer, box: box, chip: chip, status: status, hover: null, picked: null, sel: [], armed: false, handlers: null };
        return current;
    }
    function place(node, snap) {
        node.style.left = (snap.pageX - window.scrollX) + "px";
        node.style.top = (snap.pageY - window.scrollY) + "px";
        node.style.width = snap.width + "px";
        node.style.height = snap.height + "px";
    }
    function selected(current, el) {
        return indexOf(current, el) >= 0;
    }
    function paint(current) {
        while (current.layer.firstChild) current.layer.removeChild(current.layer.firstChild);
        for (var i = 0; i < current.sel.length; i++) {
            var entry = current.sel[i];
            if (entry.snap.width < 1 || entry.snap.height < 1) continue;
            var mark = document.createElement("div");
            mark.style.cssText = MARK_CSS;
            place(mark, entry.snap);
            var badge = document.createElement("div");
            badge.style.cssText = BADGE_CSS;
            badge.textContent = String(i + 1);
            mark.appendChild(badge);
            current.layer.appendChild(mark);
        }
        var hover = current.hover;
        var over = hover && hover.el ? selected(current, hover.el) : false;
        if (hover && !over && hover.snap.width >= 1 && hover.snap.height >= 1) {
            current.box.style.display = "block";
            place(current.box, hover.snap);
        } else {
            current.box.style.display = "none";
        }
        if (!hover) {
            current.chip.style.display = "none";
        } else {
            // The name tag sits just above the element (below it near the top edge).
            current.chip.style.display = "block";
            var file = hover.snap.source ? "  \u00b7  " + String(hover.snap.source).split("/").pop() : "";
            current.chip.textContent = (hover.snap.name || hover.snap.selector) + (over ? "  \u2713" : "") + file;
            var left = hover.snap.pageX - window.scrollX;
            var top = hover.snap.pageY - window.scrollY;
            current.chip.style.left = Math.min(Math.max(8, left - 2), Math.max(8, window.innerWidth - 328)) + "px";
            current.chip.style.bottom = "auto";
            current.chip.style.top = (top > 34 ? top - 28 : Math.min(window.innerHeight - 30, top + hover.snap.height + 6)) + "px";
        }
        current.status.style.display = "block";
        current.status.textContent = current.sel.length > 0
            ? "\u25cf Design mode \u00b7 " + current.sel.length + " selected \u00b7 Shift+click to add or remove \u00b7 click a selected one to describe the change"
            : "\u25cf Design mode \u00b7 hover to see \u00b7 click to pick \u00b7 Shift+click for more";
    }
    function hideAll(current) {
        current.box.style.display = "none";
        current.chip.style.display = "none";
        current.status.style.display = "none";
        while (current.layer.firstChild) current.layer.removeChild(current.layer.firstChild);
    }
    function onMove(event) {
        var current = ensure();
        var el = event.target;
        if (!el || !el.tagName || current.root.contains(el)) return;
        current.hover = { el: el, snap: snapshot(el) };
        paint(current);
    }
    /// The marks follow the page as it scrolls, not the viewport.
    function onScroll() {
        var current = window[KEY];
        if (!current) return;
        paint(current);
    }
    function onDown(event) {
        var current = window[KEY];
        if (!current || current.root.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
    }
    function onClick(event) {
        var current = ensure();
        var el = event.target;
        if (!el || !el.tagName || current.root.contains(el)) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        var index = indexOf(current, el);
        if (event.shiftKey) {
            var snap = snapshot(el);
            if (index >= 0) current.sel.splice(index, 1);
            else current.sel.push({ el: el, snap: snap });
            current.hover = { el: el, snap: snap };
            paint(current);
            return;
        }
        // A plain click on one of the selected elements describes the whole
        // batch; anywhere else it starts a fresh single selection.
        var batch = [];
        if (index >= 0) {
            for (var i = 0; i < current.sel.length; i++) {
                if (current.sel[i].el === el) batch.push(snapshot(el));
                else if (remeasure(current.sel[i])) batch.push(current.sel[i].snap);
            }
        } else {
            batch.push(snapshot(el));
        }
        current.picked = batch;
        // Where the deciding click landed, in this page's own pixels, so the
        // app can open its request box right under the pointer.
        current.pickedAt = { x: event.clientX, y: event.clientY, vw: window.innerWidth };
        current.sel = [];
        current.hover = null;
        paint(current);
    }
    function onLeave() {
        var current = window[KEY];
        if (!current) return;
        current.hover = null;
        if (current.sel.length > 0) paint(current);
        else hideAll(current);
    }
    function detach(current) {
        if (!current) return;
        if (!current.handlers) { current.armed = false; return; }
        document.removeEventListener("mousemove", current.handlers.move, true);
        document.removeEventListener("mousedown", current.handlers.down, true);
        document.removeEventListener("click", current.handlers.click, true);
        document.removeEventListener("mouseleave", current.handlers.leave, true);
        document.removeEventListener("scroll", current.handlers.scroll, true);
        current.handlers = null;
        current.armed = false;
    }
    function arm(current) {
        if (current.armed && current.handlers) return;
        detach(current);
        current.handlers = { move: onMove, down: onDown, click: onClick, leave: onLeave, scroll: onScroll };
        current.armed = true;
        document.addEventListener("mousemove", current.handlers.move, true);
        document.addEventListener("mousedown", current.handlers.down, true);
        document.addEventListener("click", current.handlers.click, true);
        document.addEventListener("mouseleave", current.handlers.leave, true);
        document.addEventListener("scroll", current.handlers.scroll, true);
    }
    if (args.on === false) {
        var going = window[KEY];
        if (going) {
            detach(going);
            going.root.remove();
            try { delete window[KEY]; } catch (error) { window[KEY] = null; }
        }
        return { on: false };
    }
    if (args.hide) {
        var hiding = window[KEY];
        if (hiding) hideAll(hiding);
        return { hidden: true };
    }
    if (args.restore) {
        var restoring = window[KEY];
        if (restoring) paint(restoring);
        return { restored: true };
    }
    var current = ensure();
    arm(current);
    current.report = function () {
        var report = { hover: current.hover ? current.hover.snap : null, picked: current.picked, at: current.pickedAt || null };
        current.picked = null;
        current.pickedAt = null;
        return report;
    };
    return { on: true };
})
"##;

