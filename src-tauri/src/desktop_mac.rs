//! Full-potential computer use on macOS: the hands the Windows build gets from
//! SendInput and the window calls, here from Quartz and the Accessibility API.
//!
//! Pointer, wheel and keys are Quartz events posted at the HID level, so every
//! app sees ordinary input. Windows are read from the window server's own list
//! (CGWindowList) and moved through Accessibility (AXUIElement): raise,
//! un-minimize, zoom. Two permissions gate all of it, and macOS asks the user
//! for each once: Accessibility (posting input, moving windows, hearing
//! Escape) and Screen Recording (pictures of the screen, other apps' window
//! titles). `unavailable_reason` says which one is missing.
//!
//! Coordinates are macOS "points" from the top-left of the main display - the
//! same space the screen list (xcap) reports - so a point read off a look is
//! the point the pointer lands on, on Retina screens too.
//!
//! The frame is the same see-through page as elsewhere (tauri's
//! macos-private-api makes the window clear), lifted above the menu bar and
//! the Dock by `raise_frame`. The real pointer stays: macOS lets only the
//! front app hide it, so the page rings it instead of drawing its own.
//!
//! desktop.rs declares this file as its `win` module, so the shared code calls
//! the same functions on every system; a "hwnd" here is a CGWindowID. Named
//! controls (uia_mac.rs) borrow the Accessibility helpers marked pub(crate).

use super::*;
use std::ffi::c_void;

// ── Core Foundation, Quartz and Accessibility, by hand ──────────────────────

pub(crate) type CFTypeRef = *const c_void;
type CFIndex = isize;
type CGEventRef = *mut c_void;
type AXError = i32;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct CGPoint {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct CGSize {
    pub(crate) width: f64,
    pub(crate) height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

type TapCallback = extern "C" fn(*mut c_void, u32, CGEventRef, *mut c_void) -> CGEventRef;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: CFTypeRef;
    static kCFBooleanFalse: CFTypeRef;
    static kCFRunLoopCommonModes: CFTypeRef;
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;
    fn CFRelease(cf: CFTypeRef);
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFGetTypeID(cf: CFTypeRef) -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFArrayGetCount(array: CFTypeRef) -> CFIndex;
    fn CFArrayGetValueAtIndex(array: CFTypeRef, index: CFIndex) -> CFTypeRef;
    fn CFDictionaryGetValue(dict: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: CFIndex,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFTypeRef;
    fn CFNumberGetValue(number: CFTypeRef, kind: CFIndex, value: *mut c_void) -> u8;
    fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    fn CFStringCreateWithBytes(
        allocator: CFTypeRef,
        bytes: *const u8,
        length: CFIndex,
        encoding: u32,
        external: u8,
    ) -> CFTypeRef;
    fn CFStringGetLength(string: CFTypeRef) -> CFIndex;
    fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: u32) -> CFIndex;
    fn CFStringGetCString(string: CFTypeRef, buffer: *mut u8, size: CFIndex, encoding: u32) -> u8;
    fn CFMachPortCreateRunLoopSource(allocator: CFTypeRef, port: *mut c_void, order: CFIndex) -> *mut c_void;
    fn CFRunLoopGetCurrent() -> *mut c_void;
    fn CFRunLoopAddSource(run_loop: *mut c_void, source: *mut c_void, mode: CFTypeRef);
    fn CFRunLoopRun();
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    static kCGWindowNumber: CFTypeRef;
    static kCGWindowOwnerPID: CFTypeRef;
    static kCGWindowOwnerName: CFTypeRef;
    static kCGWindowName: CFTypeRef;
    static kCGWindowBounds: CFTypeRef;
    static kCGWindowLayer: CFTypeRef;
    static kCGWindowIsOnscreen: CFTypeRef;
    static kCGWindowAlpha: CFTypeRef;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFTypeRef;
    fn CGRectMakeWithDictionaryRepresentation(dict: CFTypeRef, rect: *mut CGRect) -> bool;
    fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGEventCreate(source: *mut c_void) -> CGEventRef;
    fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    fn CGEventCreateMouseEvent(source: *mut c_void, kind: u32, at: CGPoint, button: u32) -> CGEventRef;
    fn CGEventCreateKeyboardEvent(source: *mut c_void, key: u16, down: bool) -> CGEventRef;
    fn CGEventCreateScrollWheelEvent2(
        source: *mut c_void,
        units: u32,
        wheels: u32,
        wheel1: i32,
        wheel2: i32,
        wheel3: i32,
    ) -> CGEventRef;
    fn CGEventKeyboardSetUnicodeString(event: CGEventRef, length: usize, text: *const u16);
    fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    fn CGEventSetFlags(event: CGEventRef, flags: u64);
    fn CGEventPost(tap: u32, event: CGEventRef);
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events: u64,
        callback: TapCallback,
        user: *mut c_void,
    ) -> *mut c_void;
    fn CGEventTapEnable(tap: *mut c_void, enable: bool);
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: CFTypeRef;
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementCreateSystemWide() -> CFTypeRef;
    fn AXUIElementCopyAttributeValue(element: CFTypeRef, name: CFTypeRef, value: *mut CFTypeRef) -> AXError;
    fn AXUIElementSetAttributeValue(element: CFTypeRef, name: CFTypeRef, value: CFTypeRef) -> AXError;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFTypeRef) -> AXError;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> AXError;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> AXError;
    // Private but stable since 10.x, and what every window tool uses: the
    // window server's id for an Accessibility window.
    fn _AXUIElementGetWindow(element: CFTypeRef, id: *mut u32) -> AXError;
}

const UTF8: u32 = 0x0800_0100;
const NUMBER_SINT64: CFIndex = 4;
const NUMBER_FLOAT64: CFIndex = 6;

const LIST_ALL: u32 = 0;
const LIST_ON_SCREEN: u32 = 1;
const LIST_INCLUDING_WINDOW: u32 = 8;
const LIST_NO_DESKTOP: u32 = 16;

const HID_TAP: u32 = 0;
const SESSION_TAP: u32 = 1;

const MOUSE_MOVED: u32 = 5;
const KEY_DOWN: u32 = 10;
const TAP_DISABLED_TIMEOUT: u32 = 0xFFFF_FFFE;
const TAP_DISABLED_INPUT: u32 = 0xFFFF_FFFF;

const FIELD_CLICK_STATE: u32 = 1;
const FIELD_BUTTON_NUMBER: u32 = 3;
const FIELD_KEYCODE: u32 = 9;
const FIELD_USER_DATA: u32 = 42;

/// Carried by every event this module posts, so the Escape watch never takes
/// the app's own Escape for the user's.
const OURS: i64 = 0x484F_524D; // "HORM"

const FLAG_SHIFT: u64 = 0x0002_0000;
const FLAG_CONTROL: u64 = 0x0004_0000;
const FLAG_OPTION: u64 = 0x0008_0000;
const FLAG_COMMAND: u64 = 0x0010_0000;

const KVK_ESCAPE: i64 = 0x35;

/// A Core Foundation object this code owns, released when dropped.
pub(crate) struct Owned(pub(crate) CFTypeRef);

impl Owned {
    pub(crate) fn new(object: CFTypeRef) -> Option<Self> {
        (!object.is_null()).then_some(Self(object))
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

pub(crate) fn cf_string(text: &str) -> Owned {
    Owned(unsafe {
        CFStringCreateWithBytes(std::ptr::null(), text.as_ptr(), text.len() as CFIndex, UTF8, 0)
    })
}

pub(crate) fn string_of(value: CFTypeRef) -> String {
    if value.is_null() || unsafe { CFGetTypeID(value) != CFStringGetTypeID() } {
        return String::new();
    }
    let size = unsafe { CFStringGetMaximumSizeForEncoding(CFStringGetLength(value), UTF8) } + 1;
    let mut buffer = vec![0u8; size.max(1) as usize];
    if unsafe { CFStringGetCString(value, buffer.as_mut_ptr(), size, UTF8) } == 0 {
        return String::new();
    }
    let end = buffer.iter().position(|byte| *byte == 0).unwrap_or(buffer.len());
    String::from_utf8_lossy(&buffer[..end]).into_owned()
}

pub(crate) fn int_of(value: CFTypeRef) -> Option<i64> {
    let mut out: i64 = 0;
    (!value.is_null() && unsafe { CFNumberGetValue(value, NUMBER_SINT64, &mut out as *mut i64 as *mut c_void) } != 0)
        .then_some(out)
}

fn float_of(value: CFTypeRef) -> Option<f64> {
    let mut out: f64 = 0.0;
    (!value.is_null() && unsafe { CFNumberGetValue(value, NUMBER_FLOAT64, &mut out as *mut f64 as *mut c_void) } != 0)
        .then_some(out)
}

pub(crate) fn ax_bool(value: CFTypeRef) -> Option<bool> {
    (!value.is_null() && unsafe { CFGetTypeID(value) == CFBooleanGetTypeID() })
        .then(|| unsafe { CFBooleanGetValue(value) != 0 })
}

pub(crate) fn bool_of(value: CFTypeRef) -> bool {
    ax_bool(value).unwrap_or(false)
}

// ── permissions ────────────────────────────────────────────────────────────

fn accessibility() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

fn screen_recording() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// Why this Mac cannot be driven yet, in words the user can act on; None when
/// it can.
pub(super) fn unavailable_reason() -> Option<String> {
    let missing: Vec<&str> = [
        (!accessibility()).then_some("Accessibility (to move the pointer, click and type)"),
        (!screen_recording()).then_some("Screen Recording (to see the screen)"),
    ]
    .into_iter()
    .flatten()
    .collect();
    if missing.is_empty() {
        return None;
    }
    Some(format!(
        "macOS has not given HORMACHUELOS {} yet. Open System Settings > Privacy & Security, turn \
         HORMACHUELOS on under {}, then quit HORMACHUELOS, open it again and turn full computer \
         control on once more (macOS applies Screen Recording only to a fresh start). If \
         HORMACHUELOS is already on there, it was allowed for an earlier version: select it, \
         remove it with the minus button and turn it on again.",
        missing.join(" and "),
        if missing.len() == 2 { "both" } else { "it" },
    ))
}

/// Ask macOS for both permissions: each shows its own system prompt once, and
/// the Accessibility one opens the right page of System Settings.
pub(super) fn ask_permissions() {
    if !accessibility() {
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            if let Some(options) = Owned::new(CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            )) {
                AXIsProcessTrustedWithOptions(options.0);
            }
        }
    }
    if !screen_recording() {
        unsafe {
            CGRequestScreenCaptureAccess();
        }
    }
}

// ── the window server's list ───────────────────────────────────────────────

#[derive(Clone, Debug)]
struct Info {
    id: u32,
    pid: i32,
    owner: String,
    title: String,
    rect: Rect,
    layer: i64,
    on_screen: bool,
    alpha: f64,
}

impl Info {
    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.rect.x as f64
            && y >= self.rect.y as f64
            && x < (self.rect.x + self.rect.w as i32) as f64
            && y < (self.rect.y + self.rect.h as i32) as f64
    }

    fn own(&self) -> bool {
        self.pid as u32 == std::process::id()
    }

    /// An ordinary app window: the normal layer, drawn, and big enough to be
    /// one (apps keep tiny invisible helper windows on the same layer).
    fn normal(&self) -> bool {
        self.layer == 0 && self.alpha > 0.0 && self.rect.w >= 60 && self.rect.h >= 40
    }
}

/// The window server's windows, front to back for those on screen.
fn infos(option: u32, relative_to: u32) -> Vec<Info> {
    let Some(list) = Owned::new(unsafe { CGWindowListCopyWindowInfo(option, relative_to) }) else {
        return Vec::new();
    };
    let count = unsafe { CFArrayGetCount(list.0) };
    let mut out = Vec::with_capacity(count.max(0) as usize);
    for index in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(list.0, index) };
        let get = |key: CFTypeRef| unsafe { CFDictionaryGetValue(dict, key) };
        let mut bounds = CGRect::default();
        let placed = unsafe {
            let raw = get(kCGWindowBounds);
            !raw.is_null() && CGRectMakeWithDictionaryRepresentation(raw, &mut bounds)
        };
        if !placed {
            continue;
        }
        unsafe {
            out.push(Info {
                id: int_of(get(kCGWindowNumber)).unwrap_or(0) as u32,
                pid: int_of(get(kCGWindowOwnerPID)).unwrap_or(0) as i32,
                owner: string_of(get(kCGWindowOwnerName)),
                title: string_of(get(kCGWindowName)),
                rect: Rect {
                    x: bounds.origin.x.round() as i32,
                    y: bounds.origin.y.round() as i32,
                    w: bounds.size.width.max(0.0).round() as u32,
                    h: bounds.size.height.max(0.0).round() as u32,
                },
                layer: int_of(get(kCGWindowLayer)).unwrap_or(0),
                on_screen: bool_of(get(kCGWindowIsOnscreen)),
                alpha: float_of(get(kCGWindowAlpha)).unwrap_or(1.0),
            });
        }
    }
    out
}

fn on_screen() -> Vec<Info> {
    infos(LIST_ON_SCREEN | LIST_NO_DESKTOP, 0)
}

fn info_of(hwnd: isize) -> Option<Info> {
    let id = hwnd as u32;
    infos(LIST_INCLUDING_WINDOW, id).into_iter().find(|info| info.id == id)
}

/// The screens' rectangles, in the same points as the windows.
fn display_rects() -> Vec<Rect> {
    let mut ids = [0u32; 16];
    let mut count = 0u32;
    if unsafe { CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) } != 0 {
        return Vec::new();
    }
    ids[..count.min(16) as usize]
        .iter()
        .map(|id| {
            let bounds = unsafe { CGDisplayBounds(*id) };
            Rect {
                x: bounds.origin.x.round() as i32,
                y: bounds.origin.y.round() as i32,
                w: bounds.size.width.max(0.0).round() as u32,
                h: bounds.size.height.max(0.0).round() as u32,
            }
        })
        .collect()
}

/// Filling its screen, give or take the menu bar and the Dock.
fn fills_screen(rect: &Rect) -> bool {
    let middle = (rect.x + rect.w as i32 / 2, rect.y + rect.h as i32 / 2);
    display_rects().iter().any(|screen| {
        middle.0 >= screen.x
            && middle.1 >= screen.y
            && middle.0 < screen.x + screen.w as i32
            && middle.1 < screen.y + screen.h as i32
            && rect.w as f64 >= screen.w as f64 * 0.97
            && rect.h as f64 >= screen.h as f64 * 0.85
    })
}

/// The app the keyboard belongs to.
fn front_pid() -> Option<i32> {
    let system = Owned::new(unsafe { AXUIElementCreateSystemWide() })?;
    let name = cf_string("AXFocusedApplication");
    let mut app: CFTypeRef = std::ptr::null();
    unsafe {
        AXUIElementSetMessagingTimeout(system.0, 0.5);
        if AXUIElementCopyAttributeValue(system.0, name.0, &mut app) != 0 {
            return on_screen().into_iter().find(Info::normal).map(|info| info.pid);
        }
    }
    let app = Owned::new(app)?;
    let mut pid = 0;
    (unsafe { AXUIElementGetPid(app.0, &mut pid) } == 0).then_some(pid)
}

/// The front window of the front app.
fn front_window() -> Option<Info> {
    let pid = front_pid()?;
    on_screen().into_iter().find(|info| info.pid == pid && info.normal())
}

fn display_title(info: &Info) -> String {
    if info.title.trim().is_empty() {
        info.owner.clone()
    } else {
        info.title.clone()
    }
}

pub(super) fn foreground() -> Option<(isize, String, String)> {
    let front = front_window()?;
    Some((front.id as isize, display_title(&front), front.owner.clone()))
}

/// Every window the agent could use, front of the pile first, then the ones
/// that are minimized, hidden or on another Space.
pub(super) fn windows() -> Vec<WindowEntry> {
    let front = front_window().map(|info| info.id);
    let all = infos(LIST_ALL | LIST_NO_DESKTOP, 0);
    let shown: Vec<&Info> = all.iter().filter(|info| info.on_screen && info.normal()).collect();
    let mut list = Vec::new();
    for info in all.iter().filter(|info| info.normal()) {
        // A window off screen with no title is one of an app's spare windows,
        // not one a person would name.
        if !info.on_screen && info.title.trim().is_empty() {
            continue;
        }
        let title = display_title(info);
        if title.trim().is_empty() {
            continue;
        }
        let middle = (
            (info.rect.x + info.rect.w as i32 / 2) as f64,
            (info.rect.y + info.rect.h as i32 / 2) as f64,
        );
        let covered = info.on_screen
            && shown
                .iter()
                .take_while(|above| above.id != info.id)
                .any(|above| !above.own() && above.contains(middle.0, middle.1));
        list.push(WindowEntry {
            hwnd: info.id as isize,
            title,
            app: info.owner.clone(),
            own: info.own(),
            x: info.rect.x,
            y: info.rect.y,
            w: info.rect.w,
            h: info.rect.h,
            minimized: !info.on_screen,
            maximized: fills_screen(&info.rect),
            focused: front == Some(info.id),
            covered_by_other: covered,
        });
    }
    list
}

pub(super) fn window_rect(hwnd: isize) -> Option<Rect> {
    info_of(hwnd).map(|info| info.rect)
}

/// A window's process, title and top-left corner, for named controls.
pub(super) fn identity(hwnd: isize) -> Option<(u32, String, (i32, i32))> {
    info_of(hwnd).map(|info| (info.pid as u32, info.title, (info.rect.x, info.rect.y)))
}

/// The topmost ordinary window under a point.
fn under(x: f64, y: f64) -> Option<Info> {
    on_screen().into_iter().find(|info| info.normal() && info.contains(x, y))
}

pub(super) fn own_window_at(x: f64, y: f64) -> bool {
    under(x, y).is_some_and(|info| info.own())
}

pub(super) fn top_window_at(x: f64, y: f64) -> Option<isize> {
    under(x, y).filter(|info| !info.own()).map(|info| info.id as isize)
}

pub(super) fn own_window_focused() -> bool {
    front_pid().is_some_and(|pid| pid as u32 == std::process::id())
}

// ── moving windows (Accessibility) ─────────────────────────────────────────

pub(crate) fn ax_copy(element: CFTypeRef, name: &str) -> Option<Owned> {
    let name = cf_string(name);
    let mut value: CFTypeRef = std::ptr::null();
    let error = unsafe { AXUIElementCopyAttributeValue(element, name.0, &mut value) };
    if error != 0 {
        return None;
    }
    Owned::new(value)
}

pub(crate) fn ax_set(element: CFTypeRef, name: &str, value: CFTypeRef) -> bool {
    let name = cf_string(name);
    unsafe { AXUIElementSetAttributeValue(element, name.0, value) == 0 }
}

pub(crate) fn ax_do(element: CFTypeRef, action: &str) -> bool {
    let action = cf_string(action);
    unsafe { AXUIElementPerformAction(element, action.0) == 0 }
}

pub(crate) fn ax_app(pid: i32) -> Option<Owned> {
    let app = Owned::new(unsafe { AXUIElementCreateApplication(pid) })?;
    unsafe {
        AXUIElementSetMessagingTimeout(app.0, 0.8);
    }
    Some(app)
}

/// The Accessibility window that is window-server window `id`.
pub(crate) fn ax_window(app: &Owned, id: u32) -> Option<Owned> {
    let windows = ax_copy(app.0, "AXWindows")?;
    let count = unsafe { CFArrayGetCount(windows.0) };
    for index in 0..count {
        let window = unsafe { CFArrayGetValueAtIndex(windows.0, index) };
        let mut found = 0u32;
        if unsafe { _AXUIElementGetWindow(window, &mut found) } == 0 && found == id {
            // The array holds the only reference; take one of our own.
            return Owned::new(unsafe { CFRetain(window) });
        }
    }
    None
}

pub(crate) fn ax_window_id(element: CFTypeRef) -> Option<u32> {
    let mut found = 0u32;
    (unsafe { _AXUIElementGetWindow(element, &mut found) } == 0 && found != 0).then_some(found)
}

/// True when the app does not answer a quick Accessibility probe within
/// 0.5 s - macOS's spinning-beachball equivalent of "Not Responding".
pub(crate) fn not_responding(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    let Some(app) = Owned::new(unsafe { AXUIElementCreateApplication(pid) }) else {
        return false;
    };
    unsafe {
        AXUIElementSetMessagingTimeout(app.0, 0.5);
    }
    let name = cf_string("AXRole");
    let mut value: CFTypeRef = std::ptr::null();
    let started = std::time::Instant::now();
    let err = unsafe { AXUIElementCopyAttributeValue(app.0, name.0, &mut value) };
    if err == 0 {
        let _ = Owned::new(value);
        return false;
    }
    started.elapsed() >= Duration::from_millis(450)
}

pub(super) fn is_window_hung(hwnd: isize) -> bool {
    info_of(hwnd).is_some_and(|info| not_responding(info.pid))
}

fn wait_until(limit_ms: u64, mut done: impl FnMut() -> bool) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_millis(limit_ms);
    loop {
        if done() {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

pub(super) fn unminimize(hwnd: isize) -> bool {
    let Some(info) = info_of(hwnd) else {
        return false;
    };
    if not_responding(info.pid) || info.on_screen {
        return false;
    }
    let Some(app) = ax_app(info.pid) else {
        return false;
    };
    unsafe {
        ax_set(app.0, "AXHidden", kCFBooleanFalse);
    }
    if let Some(window) = ax_window(&app, info.id) {
        unsafe {
            ax_set(window.0, "AXMinimized", kCFBooleanFalse);
        }
    }
    wait_until(600, || info_of(hwnd).is_some_and(|info| info.on_screen));
    true
}

pub(super) fn is_maximized(hwnd: isize) -> bool {
    info_of(hwnd).is_some_and(|info| fills_screen(&info.rect))
}

/// Zoom a window to fill its screen (the green button's plain click), the
/// state that makes driving an app fast. Returns whether it ended up so.
pub(super) fn maximize(hwnd: isize) -> bool {
    if is_maximized(hwnd) {
        return true;
    }
    let Some(info) = info_of(hwnd) else {
        return false;
    };
    if not_responding(info.pid) {
        return false;
    }
    if !info.on_screen {
        unminimize(hwnd);
    }
    let pressed = ax_app(info.pid)
        .and_then(|app| ax_window(&app, info.id))
        .and_then(|window| ax_copy(window.0, "AXZoomButton"))
        .is_some_and(|button| ax_do(button.0, "AXPress"));
    pressed && wait_until(600, || is_maximized(hwnd))
}

pub(super) fn bring_to_front(hwnd: isize) -> Result<()> {
    let Some(info) = info_of(hwnd) else {
        bail!("that window is gone");
    };
    if not_responding(info.pid) {
        bail!(
            "\"{}\" is not responding, so nothing was sent to it. Wait a few seconds and try \
             again; if it stays frozen, tell the user instead of driving it.",
            display_title(&info)
        );
    }
    if front_window().is_some_and(|front| front.id == info.id) {
        return Ok(());
    }
    let Some(app) = ax_app(info.pid) else {
        bail!("macOS would not let the app reach \"{}\"", info.owner);
    };
    unsafe {
        ax_set(app.0, "AXHidden", kCFBooleanFalse);
        ax_set(app.0, "AXFrontmost", kCFBooleanTrue);
    }
    if let Some(window) = ax_window(&app, info.id) {
        unsafe {
            ax_set(window.0, "AXMinimized", kCFBooleanFalse);
            ax_set(window.0, "AXMain", kCFBooleanTrue);
        }
        ax_do(window.0, "AXRaise");
    }
    if wait_until(500, || front_window().is_some_and(|front| front.id == info.id)) {
        return Ok(());
    }
    // The app is in front even when another of its windows leads.
    if front_pid() == Some(info.pid) {
        return Ok(());
    }
    bail!(
        "macOS would not bring \"{}\" to the front. Look at the screen it is on and click it once \
         instead.",
        display_title(&info)
    )
}

// ── opening things ─────────────────────────────────────────────────────────

/// The app bundle a name means: "chrome" finds Google Chrome.app. An exact
/// name wins over a whole word, and a word over a fragment.
fn app_bundle(want: &str) -> Option<std::path::PathBuf> {
    let want = want.trim().trim_end_matches(".app").to_lowercase();
    let mut dirs: Vec<std::path::PathBuf> = [
        "/Applications",
        "/Applications/Utilities",
        "/System/Applications",
        "/System/Applications/Utilities",
        "/System/Library/CoreServices",
    ]
    .iter()
    .map(std::path::PathBuf::from)
    .collect();
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(std::path::Path::new(&home).join("Applications"));
    }
    let mut best: Option<(u8, std::path::PathBuf)> = None;
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("app") {
                continue;
            }
            let name = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("")
                .to_lowercase();
            let score = if name == want {
                3
            } else if name.split_whitespace().any(|word| word == want) {
                2
            } else if name.contains(&want) {
                1
            } else {
                0
            };
            if score > best.as_ref().map(|(top, _)| *top).unwrap_or(0) {
                best = Some((score, path));
            }
        }
    }
    best.map(|(_, path)| path)
}

fn open_with(args: &[&str]) -> Result<()> {
    let status = std::process::Command::new("open")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|error| anyhow::anyhow!("could not run open: {error}"))?;
    if !status.success() {
        bail!("macOS could not open {}", args.last().copied().unwrap_or(""));
    }
    Ok(())
}

/// Open an app, a file, a folder or a web address the way a person would: the
/// name alone is enough ("safari", "chrome", a path, an https link). Whether it
/// comes up zoomed is settled once its window appears.
pub(super) fn shell_open(target: &str, _maximize: bool, new_window: bool) -> Result<()> {
    let expanded = match target.strip_prefix("~/") {
        Some(rest) => std::env::var("HOME")
            .map(|home| format!("{home}/{rest}"))
            .unwrap_or_else(|_| target.to_string()),
        None => target.to_string(),
    };
    if target.contains("://") || std::path::Path::new(&expanded).exists() {
        return open_with(&[&expanded]);
    }
    if let Some(bundle) = app_bundle(target) {
        let path = bundle.to_string_lossy();
        return if new_window {
            open_with(&["-n", "-a", &path])
        } else {
            open_with(&["-a", &path])
        };
    }
    // Last, the name as macOS itself knows apps (Launch Services).
    let launched = if new_window {
        open_with(&["-n", "-a", target])
    } else {
        open_with(&["-a", target])
    };
    if launched.is_ok() {
        return Ok(());
    }
    bail!(
        "nothing called \"{target}\" was found to open: no app by that name and no such file. \
         Check the name, or give the full path."
    )
}

// ── input ──────────────────────────────────────────────────────────────────

fn post(event: CGEventRef) -> Result<()> {
    if event.is_null() {
        bail!("macOS refused to make that input event (is Accessibility on for HORMACHUELOS?)");
    }
    unsafe {
        CGEventSetIntegerValueField(event, FIELD_USER_DATA, OURS);
        CGEventPost(HID_TAP, event);
        CFRelease(event as CFTypeRef);
    }
    *LAST_INJECT.lock().unwrap() = Some(std::time::Instant::now());
    Ok(())
}

pub(super) fn cursor_pos() -> (i32, i32) {
    let event = unsafe { CGEventCreate(std::ptr::null_mut()) };
    if event.is_null() {
        return (0, 0);
    }
    let at = unsafe { CGEventGetLocation(event) };
    unsafe { CFRelease(event as CFTypeRef) };
    (at.x.round() as i32, at.y.round() as i32)
}

fn cursor_point() -> CGPoint {
    let event = unsafe { CGEventCreate(std::ptr::null_mut()) };
    if event.is_null() {
        return CGPoint::default();
    }
    let at = unsafe { CGEventGetLocation(event) };
    unsafe { CFRelease(event as CFTypeRef) };
    at
}

/// (down, up, dragged) event types and the Quartz number of a button.
fn button_codes(button: Button) -> (u32, u32, u32, u32) {
    match button {
        Button::Left => (1, 2, 6, 0),
        Button::Right => (3, 4, 7, 1),
        Button::Middle => (25, 26, 27, 2),
    }
}

/// Move the real pointer to a desk point. While a button is held this is a
/// drag, which apps only follow when the event says so.
pub(super) fn move_to(x: f64, y: f64) -> Result<()> {
    let held = HELD.lock().unwrap().buttons.first().copied();
    let (kind, button) = match held {
        Some(button) => {
            let (_, _, dragged, number) = button_codes(button);
            (dragged, number)
        }
        None => (MOUSE_MOVED, 0),
    };
    post(unsafe { CGEventCreateMouseEvent(std::ptr::null_mut(), kind, CGPoint { x, y }, button) })
}

/// The last press, so a second one in quick succession on the same spot is a
/// double click: macOS apps read the click count off the event itself.
static LAST_PRESS: Mutex<Option<(std::time::Instant, u32, CGPoint, i64)>> = Mutex::new(None);

pub(super) fn button_event(button: Button, down: bool) -> Result<()> {
    let (press, release, _, number) = button_codes(button);
    let at = cursor_point();
    let count = {
        let mut last = LAST_PRESS.lock().unwrap();
        if down {
            let count = match *last {
                Some((when, which, spot, count))
                    if which == number
                        && when.elapsed() < Duration::from_millis(450)
                        && (spot.x - at.x).abs() < 5.0
                        && (spot.y - at.y).abs() < 5.0 =>
                {
                    count + 1
                }
                _ => 1,
            };
            *last = Some((std::time::Instant::now(), number, at, count));
            count
        } else {
            last.map(|(_, _, _, count)| count).unwrap_or(1)
        }
    };
    let event = unsafe {
        CGEventCreateMouseEvent(std::ptr::null_mut(), if down { press } else { release }, at, number)
    };
    if !event.is_null() {
        unsafe {
            CGEventSetIntegerValueField(event, FIELD_CLICK_STATE, count);
            CGEventSetIntegerValueField(event, FIELD_BUTTON_NUMBER, number as i64);
        }
    }
    post(event)
}

/// One wheel notch is three lines, as on Windows. Positive turns down or
/// right, as the tool promises; Quartz counts the other way.
pub(super) fn wheel_event(notches: i32, horizontal: bool) -> Result<()> {
    let step = if notches < 0 { 3 } else { -3 };
    for _ in 0..notches.unsigned_abs().max(1) {
        let (vertical, sideways) = if horizontal { (0, step) } else { (step, 0) };
        post(unsafe {
            CGEventCreateScrollWheelEvent2(std::ptr::null_mut(), 1, 2, vertical, sideways, 0)
        })?;
        std::thread::sleep(Duration::from_millis(12));
    }
    Ok(())
}

/// The modifiers this module holds down right now, stamped on every key event
/// so a shortcut's letter carries them whatever the system made of the
/// separate modifier events.
static MODIFIERS: Mutex<u64> = Mutex::new(0);

fn modifier_flag(vk: u16) -> u64 {
    match vk {
        0xA0 | 0xA1 => FLAG_SHIFT,
        0xA2 | 0xA3 => FLAG_CONTROL,
        0xA4 | 0xA5 => FLAG_OPTION,
        0x5B | 0x5C => FLAG_COMMAND,
        _ => 0,
    }
}

/// The Windows key numbers of the punctuation keys, with what they type on a
/// US keyboard.
const PUNCTUATION: [(u16, char); 11] = [
    (0xBA, ';'),
    (0xBB, '='),
    (0xBC, ','),
    (0xBD, '-'),
    (0xBE, '.'),
    (0xBF, '/'),
    (0xC0, '`'),
    (0xDB, '['),
    (0xDC, '\\'),
    (0xDD, ']'),
    (0xDE, '\''),
];

/// The Mac key number (kVK_*) for a Windows virtual key. The shared code
/// speaks in Windows key numbers ("ctrl+s" is 0xA2 and 0x53); this is the one
/// place they become the Mac's. A letter, digit or punctuation key is the key
/// that types that character in the user's own layout - on a French keyboard
/// cmd+a must not land on the key a US keyboard calls A, which types q there
/// and makes cmd+q - and the US position when the layout has no such key.
/// With cmd held the layout is read as cmd reads it: "Dvorak - QWERTY Command"
/// style layouts switch to QWERTY then.
pub(super) fn keycode_for_vk(vk: u16, with_cmd: bool) -> Option<u16> {
    let typed = match vk {
        0x30..=0x39 | 0x41..=0x5A => Some((vk as u8 as char).to_ascii_lowercase()),
        _ => PUNCTUATION.iter().find(|(key, _)| *key == vk).map(|(_, ch)| *ch),
    };
    typed
        .and_then(|ch| layout_key(ch, with_cmd))
        .or_else(|| us_keycode(vk))
}

/// The US layout's key numbers, which is where macOS's own kVK_* names sit.
fn us_keycode(vk: u16) -> Option<u16> {
    const LETTERS: [u16; 26] = [
        0x00, 0x0B, 0x08, 0x02, 0x0E, 0x03, 0x05, 0x04, 0x22, 0x26, 0x28, 0x25, 0x2E, 0x2D, 0x1F,
        0x23, 0x0C, 0x0F, 0x01, 0x11, 0x20, 0x09, 0x0D, 0x07, 0x10, 0x06,
    ];
    const DIGITS: [u16; 10] = [0x1D, 0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1A, 0x1C, 0x19];
    const F_KEYS: [u16; 12] = [
        0x7A, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6D, 0x67, 0x6F,
    ];
    Some(match vk {
        0x08 => 0x33, // Delete (backspace)
        0x09 => 0x30, // Tab
        0x0D => 0x24, // Return
        0x14 => 0x39, // Caps Lock
        0x1B => 0x35, // Escape
        0x20 => 0x31, // Space
        0x21 => 0x74, // Page Up
        0x22 => 0x79, // Page Down
        0x23 => 0x77, // End
        0x24 => 0x73, // Home
        0x25 => 0x7B, // Left
        0x26 => 0x7E, // Up
        0x27 => 0x7C, // Right
        0x28 => 0x7D, // Down
        0x2D => 0x72, // Help, where a Mac keyboard had Insert
        0x2E => 0x75, // Forward Delete
        0x30..=0x39 => DIGITS[(vk - 0x30) as usize],
        0x41..=0x5A => LETTERS[(vk - 0x41) as usize],
        0x5B => 0x37, // Command
        0x5C => 0x36, // right Command
        0x6F => 0x4B, // keypad divide
        0x70..=0x7B => F_KEYS[(vk - 0x70) as usize],
        0xA0 => 0x38, // Shift
        0xA1 => 0x3C, // right Shift
        0xA2 => 0x3B, // Control
        0xA3 => 0x3E, // right Control
        0xA4 => 0x3A, // Option
        0xA5 => 0x3D, // right Option
        0xBA => 0x29, // ;
        0xBB => 0x18, // =
        0xBC => 0x2B, // ,
        0xBD => 0x1B, // -
        0xBE => 0x2F, // .
        0xBF => 0x2C, // /
        0xC0 => 0x32, // `
        0xDB => 0x21, // [
        0xDC => 0x2A, // \
        0xDD => 0x1E, // ]
        0xDE => 0x27, // '
        _ => return None,
    })
}

/// The Windows key number for a character in a shortcut ("cmd+s", "cmd+/").
pub(super) fn vk_for_char(ch: char) -> Option<u16> {
    match ch {
        'a'..='z' => Some(ch.to_ascii_uppercase() as u16),
        'A'..='Z' | '0'..='9' | ' ' => Some(ch as u16),
        _ => PUNCTUATION.iter().find(|(_, key)| *key == ch).map(|(vk, _)| *vk),
    }
}

pub(super) fn key_event(vk: u16, _extended: bool, down: bool) -> Result<()> {
    let with_cmd = *MODIFIERS.lock().unwrap() & FLAG_COMMAND != 0;
    let code = keycode_for_vk(vk, with_cmd).ok_or_else(|| anyhow::anyhow!("no Mac key for {vk:#x}"))?;
    let flags = {
        let mut held = MODIFIERS.lock().unwrap();
        let flag = modifier_flag(vk);
        if down {
            *held |= flag;
        } else {
            *held &= !flag;
        }
        *held
    };
    let event = unsafe { CGEventCreateKeyboardEvent(std::ptr::null_mut(), code, down) };
    if !event.is_null() {
        unsafe { CGEventSetFlags(event, flags) };
    }
    post(event)
}

/// Type a run of characters, any alphabet or emoji, one character per key
/// event: macOS lets an event carry the text it types, whatever the layout.
pub(super) fn unicode_text(units: &[u16]) -> Result<()> {
    for ch in char::decode_utf16(units.iter().copied()).filter_map(|ch| ch.ok()) {
        let mut buffer = [0u16; 2];
        let text = ch.encode_utf16(&mut buffer);
        for down in [true, false] {
            let event = unsafe { CGEventCreateKeyboardEvent(std::ptr::null_mut(), 0, down) };
            if !event.is_null() {
                unsafe {
                    CGEventSetFlags(event, 0);
                    CGEventKeyboardSetUnicodeString(event, text.len(), text.as_ptr());
                }
            }
            post(event)?;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    Ok(())
}

/// Keys currently held down by a call that has not finished. A stop or a
/// takeover releases every one of them.
pub(super) fn pressed_keys() -> Vec<u16> {
    let mut held = HELD.lock().unwrap();
    std::mem::take(&mut held.keys)
}

/// No frame on a Mac yet, so the real pointer is the only one: never hidden.
pub(super) fn hide_cursor() -> bool {
    false
}

pub(super) fn restore_cursor() {}

// ── the user's keyboard layout ─────────────────────────────────────────────

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: CFTypeRef;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> CFTypeRef;
    fn TISGetInputSourceProperty(source: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        layout: *const c_void,
        key: u16,
        action: u16,
        modifiers: u32,
        keyboard: u32,
        options: u32,
        dead_keys: *mut u32,
        max: usize,
        length: *mut usize,
        text: *mut u16,
    ) -> i32;
    fn IsSecureEventInputEnabled() -> u8;
}

/// Secure input is on (a password field has the focus, or Terminal's Secure
/// Keyboard Entry): macOS then hides every key from the Esc watch.
pub(super) fn secure_input_on() -> bool {
    unsafe { IsSecureEventInputEnabled() != 0 }
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataGetBytePtr(data: CFTypeRef) -> *const u8;
}

extern "C" {
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(queue: *const c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
    fn pthread_main_np() -> i32;
}

/// Run `job` on the main thread and wait for it, half a second at most. The
/// text input services crash a process that asks them anything from another
/// thread on recent macOS.
fn on_main<T: Send + 'static>(job: fn() -> T) -> Option<T> {
    if unsafe { pthread_main_np() } != 0 {
        return Some(job());
    }
    struct Job<T> {
        job: fn() -> T,
        reply: std::sync::mpsc::Sender<T>,
    }
    extern "C" fn run<T>(context: *mut c_void) {
        let job = unsafe { Box::from_raw(context as *mut Job<T>) };
        let _ = job.reply.send((job.job)());
    }
    let (reply, answer) = std::sync::mpsc::channel();
    let context = Box::into_raw(Box::new(Job { job, reply })) as *mut c_void;
    unsafe { dispatch_async_f(&_dispatch_main_q as *const c_void, context, run::<T>) };
    answer.recv_timeout(Duration::from_millis(500)).ok()
}

/// Which key types which character, in the layout in use now.
type Keys = Vec<(char, u16)>;

/// What each key types alone, and what it types with cmd held: most layouts
/// read the same both ways, "Dvorak - QWERTY Command" ones switch to QWERTY.
fn read_layout() -> (Keys, Keys) {
    const DISPLAY: u16 = 3; // kUCKeyActionDisplay
    const NO_DEAD_KEYS: u32 = 1; // kUCKeyTranslateNoDeadKeysMask
    const CMD: u32 = 0x01; // cmdKey (0x100) >> 8, as UCKeyTranslate takes it
    let mut plain = Vec::new();
    let mut with_cmd = Vec::new();
    unsafe {
        let Some(source) = Owned::new(TISCopyCurrentKeyboardLayoutInputSource()) else {
            return (plain, with_cmd);
        };
        let data = TISGetInputSourceProperty(source.0, kTISPropertyUnicodeKeyLayoutData);
        if data.is_null() {
            return (plain, with_cmd);
        }
        let layout = CFDataGetBytePtr(data) as *const c_void;
        let keyboard = LMGetKbdType() as u32;
        for (modifiers, out) in [(0, &mut plain), (CMD, &mut with_cmd)] {
            for code in 0u16..0x80 {
                let mut dead_keys = 0u32;
                let mut length = 0usize;
                let mut text = [0u16; 4];
                let status = UCKeyTranslate(
                    layout,
                    code,
                    DISPLAY,
                    modifiers,
                    keyboard,
                    NO_DEAD_KEYS,
                    &mut dead_keys,
                    text.len(),
                    &mut length,
                    text.as_mut_ptr(),
                );
                if status != 0 || length != 1 {
                    continue;
                }
                if let Some(ch) = char::from_u32(text[0] as u32).and_then(|ch| ch.to_lowercase().next()) {
                    // The main block comes first; the keypad's digits only fill gaps.
                    if !out.iter().any(|(known, _)| *known == ch) {
                        out.push((ch, code));
                    }
                }
            }
        }
    }
    (plain, with_cmd)
}

static LAYOUT: Mutex<Option<(std::time::Instant, (Keys, Keys))>> = Mutex::new(None);

/// The key that types `ch` in the user's layout (as cmd reads it, when held),
/// read again every few seconds so a layout switched mid-run is followed.
fn layout_key(ch: char, with_cmd: bool) -> Option<u16> {
    let cached = LAYOUT
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(at, _)| at.elapsed() < Duration::from_secs(5))
        .map(|(_, keys)| keys.clone());
    let (plain, cmd) = cached.unwrap_or_else(|| {
        // A read that timed out is not cached: five seconds of US key places
        // could turn cmd+a into cmd+q on a French keyboard.
        let Some(keys) = on_main(read_layout) else {
            return Default::default();
        };
        *LAYOUT.lock().unwrap() = Some((std::time::Instant::now(), keys.clone()));
        keys
    });
    let keys = if with_cmd && !cmd.is_empty() { cmd } else { plain };
    keys.iter().find(|(known, _)| *known == ch).map(|(_, code)| *code)
}

// ── the frame window (AppKit) ──────────────────────────────────────────────

#[link(name = "objc")]
extern "C" {
    fn sel_registerName(name: *const std::ffi::c_char) -> *mut c_void;
    fn objc_msgSend();
}

/// Lift the frame over the menu bar, the Dock and full-screen apps, on every
/// Space, out of screen pictures, and never in the way of a click. `front`
/// also puts it on screen now. AppKit takes this from the main thread only.
pub(super) fn raise_frame(ns_window: usize, front: bool) {
    const SCREEN_SAVER_LEVEL: isize = 1000;
    // canJoinAllSpaces | stationary | ignoresCycle | fullScreenAuxiliary
    const EVERYWHERE: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8);
    const SHARING_NONE: usize = 0;
    let window = ns_window as *mut c_void;
    if window.is_null() {
        return;
    }
    unsafe {
        let raw = objc_msgSend as unsafe extern "C" fn();
        let send: extern "C" fn(*mut c_void, *mut c_void) = std::mem::transmute(raw);
        let send_int: extern "C" fn(*mut c_void, *mut c_void, isize) = std::mem::transmute(raw);
        let send_uint: extern "C" fn(*mut c_void, *mut c_void, usize) = std::mem::transmute(raw);
        let send_bool: extern "C" fn(*mut c_void, *mut c_void, bool) = std::mem::transmute(raw);
        let sel = |name: &[u8]| sel_registerName(name.as_ptr() as *const std::ffi::c_char);
        send_int(window, sel(b"setLevel:\0"), SCREEN_SAVER_LEVEL);
        send_uint(window, sel(b"setCollectionBehavior:\0"), EVERYWHERE);
        send_uint(window, sel(b"setSharingType:\0"), SHARING_NONE);
        send_bool(window, sel(b"setIgnoresMouseEvents:\0"), true);
        if front {
            send(window, sel(b"orderFrontRegardless\0"));
        }
    }
}

// ── Escape, from anywhere ──────────────────────────────────────────────────

static TAP: std::sync::atomic::AtomicPtr<c_void> = std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

extern "C" fn on_key(_proxy: *mut c_void, kind: u32, event: CGEventRef, user: *mut c_void) -> CGEventRef {
    if kind == TAP_DISABLED_TIMEOUT || kind == TAP_DISABLED_INPUT {
        // macOS switches a slow tap off; it goes straight back on.
        let tap = TAP.load(Ordering::SeqCst);
        if !tap.is_null() {
            unsafe { CGEventTapEnable(tap, true) };
        }
        return event;
    }
    if kind == KEY_DOWN && !event.is_null() && !user.is_null() {
        let (key, from) = unsafe {
            (
                CGEventGetIntegerValueField(event, FIELD_KEYCODE),
                CGEventGetIntegerValueField(event, FIELD_USER_DATA),
            )
        };
        if key == KVK_ESCAPE && from != OURS {
            let on_escape = unsafe { &*(user as *const Box<dyn Fn()>) };
            on_escape();
        }
    }
    event
}

/// Hear every Escape the user presses, anywhere, and call `on_escape` for it.
/// The app's own keys carry its mark, so pressing Escape through a desktop
/// tool never stops the run that asked. The tap needs Accessibility; until the
/// user grants it, the watch asks again every few seconds.
pub(crate) fn watch_escape(on_escape: impl Fn()) {
    let callback: Box<Box<dyn Fn() + '_>> = Box::new(Box::new(on_escape));
    let user = Box::into_raw(callback) as *mut c_void;
    let mut told = false;
    let tap = loop {
        // Listen-only taps need the separate Input Monitoring permission; a
        // tap that passes every event on untouched needs only Accessibility.
        let tap = unsafe { CGEventTapCreate(SESSION_TAP, 0, 0, 1u64 << KEY_DOWN, on_key, user) };
        if !tap.is_null() {
            break tap;
        }
        if !told {
            crate::startup_log("input-watch: Escape waits for Accessibility permission");
            told = true;
        }
        std::thread::sleep(Duration::from_secs(3));
    };
    TAP.store(tap, Ordering::SeqCst);
    unsafe {
        let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
    }
    crate::startup_log("input-watch: Escape watched on macOS");
    unsafe { CFRunLoopRun() };
    // The run loop only ends when the process does; free the callback anyway.
    TAP.store(std::ptr::null_mut(), Ordering::SeqCst);
    drop(unsafe { Box::from_raw(user as *mut Box<dyn Fn() + '_>) });
}

