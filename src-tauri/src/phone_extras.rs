//! Phone control's extras: plain-text clipboard both ways, and a file from the
//! phone saved into Downloads. The webview (src/phone-control-extras.ts) does
//! the talking; these only run while a phone session holds the computer.
//!
//! The clipboard is read and written here, not in the webview: the webview's
//! clipboard needs the app's window in front, and while a phone steers the
//! computer some other window usually is.

use std::io::Write;
use std::path::{Path, PathBuf};

use crate::attachments;
use crate::phone_control::holding;

/// Clipboard text either way, in characters.
const MAX_CLIP: usize = 20_000;
/// A sent file: the phone's own attachment limit.
const MAX_FILE: usize = 20 * 1024 * 1024;

fn require_session() -> Result<(), String> {
    if holding() {
        Ok(())
    } else {
        Err("Phone control is not on.".to_string())
    }
}

#[tauri::command]
pub async fn phone_clip_set(text: String) -> Result<(), String> {
    require_session()?;
    let text: String = text.chars().take(MAX_CLIP).collect();
    tauri::async_runtime::spawn_blocking(move || set_text(&text))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn phone_clip_get() -> Result<String, String> {
    require_session()?;
    tauri::async_runtime::spawn_blocking(get_text)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn phone_save_download(
    app: tauri::AppHandle,
    name: String,
    data_base64: String,
) -> Result<String, String> {
    require_session()?;
    use tauri::Manager;
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| "This computer has no Downloads folder.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = attachments::base64_decode(&data_base64).map_err(|error| error.to_string())?;
        if bytes.len() > MAX_FILE {
            return Err("That file is bigger than 20 MB.".to_string());
        }
        let path = save_into(&dir, &name, &bytes)
            .map_err(|error| format!("The file could not be saved in Downloads: {error}"))?;
        Ok(path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Write `bytes` into `dir` under a cleaned-up `name`, never over an existing
/// file: a taken name gets " 2", " 3", ... like attachments do.
pub(crate) fn save_into(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let name = attachments::safe_name(name);
    // create_new closes the gap between "that name is free" and the write.
    for _ in 0..3 {
        let path = attachments::unique_path(dir, &name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(bytes)?;
                return Ok(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "no free name"))
}

// ── the clipboard ───────────────────────────────────────────────────────────

#[cfg(target_os = "windows")]
mod win {
    use std::ffi::c_void;

    pub const CF_UNICODETEXT: u32 = 13;
    pub const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        pub fn OpenClipboard(owner: *mut c_void) -> i32;
        pub fn CloseClipboard() -> i32;
        pub fn EmptyClipboard() -> i32;
        pub fn SetClipboardData(format: u32, data: *mut c_void) -> *mut c_void;
        pub fn GetClipboardData(format: u32) -> *mut c_void;
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        pub fn GlobalLock(memory: *mut c_void) -> *mut c_void;
        pub fn GlobalUnlock(memory: *mut c_void) -> i32;
        pub fn GlobalFree(memory: *mut c_void) -> *mut c_void;
        pub fn GlobalSize(memory: *mut c_void) -> usize;
    }

    /// Another app may hold the clipboard for a moment; try for about half a second.
    pub fn open() -> Result<(), String> {
        for _ in 0..25 {
            if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        Err("Another app is holding the clipboard. Try again.".to_string())
    }
}

#[cfg(target_os = "windows")]
fn set_text(text: &str) -> Result<(), String> {
    use win::*;
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    open()?;
    let result = unsafe {
        EmptyClipboard();
        let memory = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2);
        if memory.is_null() {
            Err("Out of memory.".to_string())
        } else {
            let target = GlobalLock(memory) as *mut u16;
            if target.is_null() {
                GlobalFree(memory);
                Err("Out of memory.".to_string())
            } else {
                std::ptr::copy_nonoverlapping(wide.as_ptr(), target, wide.len());
                GlobalUnlock(memory);
                // On success the clipboard owns the memory; on failure it is still ours.
                if SetClipboardData(CF_UNICODETEXT, memory).is_null() {
                    GlobalFree(memory);
                    Err("Windows did not take the text.".to_string())
                } else {
                    Ok(())
                }
            }
        }
    };
    unsafe { CloseClipboard() };
    result
}

#[cfg(target_os = "windows")]
fn get_text() -> Result<String, String> {
    use win::*;
    open()?;
    let text = unsafe {
        let memory = GetClipboardData(CF_UNICODETEXT);
        let source = if memory.is_null() { std::ptr::null() } else { GlobalLock(memory) as *const u16 };
        if source.is_null() {
            String::new()
        } else {
            // Bounded by the block's size, in case the text lacks its closing zero.
            let most = GlobalSize(memory) / 2;
            let length = (0..most).take_while(|&at| *source.add(at) != 0).count();
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(source, length));
            GlobalUnlock(memory);
            text
        }
    };
    unsafe { CloseClipboard() };
    Ok(text)
}

/// The clipboard tools each system has: pbcopy/pbpaste on a Mac, wl-clipboard
/// on Wayland, xclip on X11.
#[cfg(not(target_os = "windows"))]
fn tool(write: bool) -> (&'static str, Vec<&'static str>, &'static str) {
    if cfg!(target_os = "macos") {
        return (if write { "pbcopy" } else { "pbpaste" }, vec![], "");
    }
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        if write {
            ("wl-copy", vec!["--type", "text/plain;charset=utf-8"], "wl-clipboard")
        } else {
            ("wl-paste", vec!["--no-newline", "--type", "text/plain"], "wl-clipboard")
        }
    } else if write {
        ("xclip", vec!["-selection", "clipboard", "-i"], "xclip")
    } else {
        ("xclip", vec!["-selection", "clipboard", "-o"], "xclip")
    }
}

#[cfg(not(target_os = "windows"))]
fn missing(program: &str, package: &str) -> String {
    if package.is_empty() {
        format!("{program} did not run.")
    } else {
        format!("The clipboard needs {program}: install it with `sudo apt install {package}`.")
    }
}

#[cfg(not(target_os = "windows"))]
fn set_text(text: &str) -> Result<(), String> {
    use std::process::{Command, Stdio};
    let (program, args, package) = tool(true);
    // pbcopy reads bytes in the locale's encoding; without UTF-8 accents turn to junk.
    let mut child = Command::new(program)
        .args(&args)
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| missing(program, package))?;
    if let Some(mut input) = child.stdin.take() {
        input.write_all(text.as_bytes()).map_err(|error| error.to_string())?;
    }
    // xclip and wl-copy stay behind to serve the text; the one waited on here returns.
    let status = child.wait().map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program} could not set the clipboard."))
    }
}

#[cfg(not(target_os = "windows"))]
fn get_text() -> Result<String, String> {
    use std::process::{Command, Stdio};
    let (program, args, package) = tool(false);
    let output = Command::new(program)
        .args(&args)
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| missing(program, package))?;
    // An empty clipboard makes wl-paste and xclip exit with an error: that is just "no text".
    Ok(if output.status.success() { String::from_utf8_lossy(&output.stdout).into_owned() } else { String::new() })
}

