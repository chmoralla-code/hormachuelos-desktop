//! The desk's hands for the owner's phone: "Let my phone control this computer".
//!
//! The webview (src/phone-control.ts) owns the session - the switch, the
//! encrypted line, the timers, the history. This module is only the hands it
//! drives, plus the parts that must not depend on the webview being quick:
//! the banner and frame on every screen, the hold that keeps the AI's desktop
//! tools out, and a real Escape at the computer ending the session at once.
//!
//! A phone tap lands exactly where it was tapped. None of the AI's rules apply
//! here: no snapping to nearby controls, and the app's own windows are not off
//! limits - the person holding the phone owns this computer.
//!
//! Every event goes out through the same primitives as the AI's (desktop.rs),
//! so each carries the app's input tag and the real-Escape and real-mouse
//! watchers (inputwatch.rs) never mistake the phone for the person at the desk.

use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::desktop::{self, Button};

/// A phone session holds the computer: the frame shows the phone's banner and
/// the AI's desktop tools refuse. Read lock-free by the input watchers.
static HOLD: AtomicBool = AtomicBool::new(false);
/// The banner text while a session is live.
static BANNER: Mutex<Option<String>> = Mutex::new(None);
static INPUT: Mutex<()> = Mutex::new(());

const MAX_TEXT: usize = 500;
const MAX_NOTCHES: i64 = 15;

pub fn holding() -> bool {
    HOLD.load(Ordering::SeqCst)
}

/// What the frame page shows while a phone holds the computer.
pub fn banner() -> Option<String> {
    BANNER.lock().unwrap().clone()
}

fn banner_for(device_name: &str) -> String {
    // A device name is the phone's own label; keep the banner one line.
    let name: String = device_name
        .chars()
        .filter(|ch| !ch.is_control())
        .take(40)
        .collect();
    let name = name.trim();
    if name.is_empty() {
        "Your phone is controlling this computer. Press Esc to stop.".to_string()
    } else {
        format!("Your phone ({name}) is controlling this computer. Press Esc to stop.")
    }
}

/// End the session from this side: let go of everything, take the banner
/// down, stop watching. Safe to call any number of times.
pub fn end(app: &tauri::AppHandle) {
    let was = HOLD.swap(false, Ordering::SeqCst);
    *BANNER.lock().unwrap() = None;
    desktop::release_all();
    crate::inputwatch::phone_changed();
    if was {
        desktop::show_phone_frame(app, false);
    }
}

/// A real Escape at the computer: the person at the desk always wins, so the
/// hands come off here first and the webview is told afterwards.
pub fn escape(app: &tauri::AppHandle) {
    if !holding() {
        return;
    }
    end(app);
    use tauri::Emitter;
    let _ = app.emit("phone-control-escape", ());
}

#[tauri::command]
pub async fn phone_control_begin(app: tauri::AppHandle, device_name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !desktop::full_potential(&app) {
            return Err(
                "Turn on Computer use full potential on this computer first.".to_string(),
            );
        }
        // An AI run holding the wheel lets go now; its next step is refused.
        if desktop::engaged() {
            desktop::disengage(&app);
        }
        *BANNER.lock().unwrap() = Some(banner_for(&device_name));
        HOLD.store(true, Ordering::SeqCst);
        crate::inputwatch::ensure_started(&app);
        crate::inputwatch::phone_changed();
        desktop::show_phone_frame(&app, true);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn phone_control_end(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || end(&app))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn phone_input(app: tauri::AppHandle, source: String, event: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = INPUT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !holding() {
            return Err("Phone control is not on.".to_string());
        }
        if !desktop::full_potential(&app) {
            return Err("Computer use full potential is off on this computer.".to_string());
        }
        run_event(&source, &event).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn phone_lock_computer() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(lock_computer)
        .await
        .map_err(|error| error.to_string())?
}

// ── one event ───────────────────────────────────────────────────────────────

#[derive(Debug, PartialEq)]
enum Target {
    Monitor(u32),
    Window(isize),
}

/// The eye view's source ids, formed the way screen.rs lists them.
fn parse_source(source: &str) -> anyhow::Result<Target> {
    if let Some(rest) = source.strip_prefix("monitor:") {
        if let Ok(id) = rest.parse::<u32>() {
            return Ok(Target::Monitor(id));
        }
    }
    if let Some(rest) = source.strip_prefix("window:") {
        if let Ok(id) = rest.parse::<u32>() {
            if id != 0 {
                return Ok(Target::Window(id as isize));
            }
        }
    }
    anyhow::bail!("That screen or window is not known.")
}

/// A fraction across a rectangle, onto a desk pixel inside it. The far edge
/// maps to the last pixel, not one past it, so fx = 1 still lands on the
/// screen it was meant for.
fn map_fraction(rect: (i32, i32, u32, u32), fx: f64, fy: f64) -> (f64, f64) {
    let (x, y, w, h) = rect;
    let fx = if fx.is_finite() { fx.clamp(0.0, 1.0) } else { 0.5 };
    let fy = if fy.is_finite() { fy.clamp(0.0, 1.0) } else { 0.5 };
    let px = (x as f64 + fx * w as f64).min(x as f64 + (w.max(1) - 1) as f64);
    let py = (y as f64 + fy * h as f64).min(y as f64 + (h.max(1) - 1) as f64);
    (px.round(), py.round())
}

fn monitor_point(
    monitors: &[(u32, i32, i32, u32, u32)],
    id: u32,
    fx: f64,
    fy: f64,
) -> anyhow::Result<(f64, f64)> {
    let Some(&(_, x, y, w, h)) = monitors.iter().find(|monitor| monitor.0 == id) else {
        anyhow::bail!("That screen is not connected any more.");
    };
    Ok(map_fraction((x, y, w, h), fx, fy))
}

/// Where a tap lands right now. A window is re-read every time (it may have
/// moved) and brought forward first when `focus` asks, because keys and
/// clicks go to the window in front.
fn point_on(target: &Target, fx: f64, fy: f64, focus: bool) -> anyhow::Result<(f64, f64)> {
    match target {
        Target::Monitor(id) => monitor_point(&desktop::monitor_rects()?, *id, fx, fy),
        Target::Window(hwnd) => {
            if focus {
                desktop::focus_window(*hwnd)?;
            }
            let Some(rect) = desktop::window_rect_now(*hwnd) else {
                anyhow::bail!("That window is closed.");
            };
            Ok(map_fraction(rect, fx, fy))
        }
    }
}

fn number(event: &Value, key: &str) -> f64 {
    event.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn parse_button(event: &Value) -> anyhow::Result<Button> {
    match event.get("button").and_then(Value::as_str).unwrap_or("left") {
        "left" => Ok(Button::Left),
        "right" => Ok(Button::Right),
        "middle" => Ok(Button::Middle),
        other => anyhow::bail!("Unknown mouse button '{other}'."),
    }
}

fn phone_key(name: &str) -> anyhow::Result<u16> {
    let name = name.trim().to_ascii_lowercase();
    let mut chars = name.chars();
    if let (Some(ch), None) = (chars.next(), chars.next()) {
        if ch.is_ascii_lowercase() {
            return Ok(ch.to_ascii_uppercase() as u16);
        }
        if ch.is_ascii_digit() {
            return Ok(ch as u16);
        }
    }
    let known = matches!(
        name.as_str(),
        "ctrl" | "alt" | "shift" | "win" | "enter" | "tab" | "esc" | "backspace" | "delete"
            | "up" | "down" | "left" | "right" | "home" | "end" | "pageup" | "pagedown"
            | "space"
    ) || name
        .strip_prefix('f')
        .and_then(|rest| rest.parse::<u8>().ok())
        .is_some_and(|number| (1..=12).contains(&number));
    if !known {
        anyhow::bail!("Unknown key '{name}'.");
    }
    desktop::vk_named(&name)
}

fn chord(event: &Value) -> anyhow::Result<Vec<u16>> {
    let names = event
        .get("keys")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("No keys to press."))?;
    let mut keys = Vec::new();
    for name in names {
        let vk = phone_key(name.as_str().unwrap_or(""))?;
        if !keys.contains(&vk) {
            keys.push(vk);
        }
    }
    if keys.is_empty() || keys.len() > 5 {
        anyhow::bail!("A shortcut takes one to five keys.");
    }
    Ok(keys)
}

fn notches(event: &Value, key: &str) -> i32 {
    event
        .get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
        .map(|value| (value.round() as i64).clamp(-MAX_NOTCHES, MAX_NOTCHES) as i32)
        .unwrap_or(0)
}

/// A real Escape ends the session without waiting for an input already under
/// way (it must never block on one), so each press checks again just before it
/// lands: nothing may go down after the release.
fn still_holding() -> anyhow::Result<()> {
    if !holding() {
        anyhow::bail!("Phone control ended.");
    }
    Ok(())
}

fn run_event(source: &str, event: &Value) -> anyhow::Result<()> {
    let kind = event.get("kind").and_then(Value::as_str).unwrap_or("");
    // A release always lands, even when the window closed or the screen went
    // away mid-drag: a button left down would drag everything after it.
    if kind == "up" {
        let button = parse_button(event)?;
        let placed = parse_source(source)
            .and_then(|target| point_on(&target, number(event, "fx"), number(event, "fy"), false))
            .and_then(|(x, y)| desktop::move_pointer(x, y));
        desktop::mouse_button(button, false)?;
        return placed;
    }
    let target = parse_source(source)?;
    let never = AtomicBool::new(false);
    match kind {
        "click" => {
            let button = parse_button(event)?;
            let count = event.get("count").and_then(Value::as_u64).unwrap_or(1).clamp(1, 2);
            let (x, y) = point_on(&target, number(event, "fx"), number(event, "fy"), true)?;
            desktop::move_pointer(x, y)?;
            still_holding()?;
            for _ in 0..count {
                desktop::click_once(button)?;
            }
        }
        "down" => {
            let button = parse_button(event)?;
            let (x, y) = point_on(&target, number(event, "fx"), number(event, "fy"), true)?;
            desktop::move_pointer(x, y)?;
            still_holding()?;
            desktop::mouse_button(button, true)?;
        }
        "move" => {
            let (x, y) = point_on(&target, number(event, "fx"), number(event, "fy"), false)?;
            desktop::move_pointer(x, y)?;
        }
        "scroll" => {
            let (x, y) = point_on(&target, number(event, "fx"), number(event, "fy"), true)?;
            desktop::move_pointer(x, y)?;
            let (dy, dx) = (notches(event, "dy"), notches(event, "dx"));
            if dy != 0 {
                desktop::wheel(dy, false)?;
            }
            if dx != 0 {
                desktop::wheel(dx, true)?;
            }
        }
        "text" => {
            let text = event.get("text").and_then(Value::as_str).unwrap_or("");
            if text.chars().count() > MAX_TEXT {
                anyhow::bail!("That text is too long to send at once.");
            }
            if let Target::Window(hwnd) = target {
                desktop::focus_window(hwnd)?;
            }
            still_holding()?;
            desktop::type_text(text, &never)?;
        }
        "key" => {
            let keys = chord(event)?;
            if let Target::Window(hwnd) = target {
                desktop::focus_window(hwnd)?;
            }
            still_holding()?;
            desktop::press_keys(&keys, &never)?;
        }
        other => anyhow::bail!("Unknown phone input '{other}'."),
    }
    Ok(())
}

// ── locking ─────────────────────────────────────────────────────────────────

#[cfg(windows)]
fn lock_computer() -> Result<(), String> {
    #[link(name = "user32")]
    extern "system" {
        fn LockWorkStation() -> i32;
    }
    if unsafe { LockWorkStation() } != 0 {
        Ok(())
    } else {
        Err("Windows did not lock the computer.".to_string())
    }
}

#[cfg(target_os = "macos")]
fn lock_computer() -> Result<(), String> {
    // Ctrl+Cmd+Q is the Mac's own lock shortcut; the app already holds the
    // Accessibility permission that pressing it needs.
    let locked = std::process::Command::new("osascript")
        .args([
            "-e",
            "tell application \"System Events\" to keystroke \"q\" using {control down, command down}",
        ])
        .status()
        .is_ok_and(|status| status.success());
    if locked {
        Ok(())
    } else {
        Err("This Mac did not lock. Lock it at the computer.".to_string())
    }
}

#[cfg(target_os = "linux")]
fn lock_computer() -> Result<(), String> {
    let tries: [&[&str]; 3] = [
        &["loginctl", "lock-session"],
        &["xdg-screensaver", "lock"],
        &["gnome-screensaver-command", "--lock"],
    ];
    for command in tries {
        let ok = std::process::Command::new(command[0])
            .args(&command[1..])
            .status()
            .is_ok_and(|status| status.success());
        if ok {
            return Ok(());
        }
    }
    Err("This computer did not lock. Lock it at the computer.".to_string())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn lock_computer() -> Result<(), String> {
    Err("Locking is not available on this computer.".to_string())
}

