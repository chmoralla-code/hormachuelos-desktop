//! Where a dropped or pasted file really is on disk.
//!
//! The app's page sees a dropped file only as bytes, and a dropped folder as
//! an empty file that fails to read ("NotFoundError"). On Windows the page can
//! hand those File objects to WebView2 (`postMessageWithAdditionalObjects`),
//! which knows their paths; this reads the paths and sends them back to the
//! page as a `dropped-paths` event, so a file is attached from disk and a
//! folder goes into the message as a path the model can open.

use serde::Serialize;
use std::path::Path;

/// The event the page waits for, carrying the token it posted.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub const EVENT: &str = "dropped-paths";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DroppedItem {
    pub path: String,
    pub folder: bool,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Clone, Debug, Serialize)]
pub struct DroppedPaths {
    pub token: String,
    pub items: Vec<DroppedItem>,
}

/// The token of a drop request (`{"hmDrop": "<token>"}`), or None for any
/// other web message (the app's own IPC is a plain string and never matches).
pub fn drop_token(message_json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(message_json).ok()?;
    let token = value.get("hmDrop")?.as_str()?.trim();
    (!token.is_empty() && token.len() <= 64).then(|| token.to_string())
}

/// Each path as the page should treat it: a folder or a file.
pub fn describe(paths: Vec<String>) -> Vec<DroppedItem> {
    paths
        .into_iter()
        .map(|path| {
            let folder = Path::new(&path).is_dir();
            DroppedItem { path, folder }
        })
        .collect()
}

/// Listen on the app's own page for drop requests. Windows only: other
/// systems' web views do not hand out the paths, and the page falls back to
/// reading the bytes there.
#[cfg(target_os = "windows")]
pub fn install(app: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::WebMessageReceivedEventHandler;
    use windows::core::{Interface, PWSTR};

    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let emitter = app.clone();
    let _ = main.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut json = PWSTR::null();
            args.WebMessageAsJson(&mut json)?;
            let Some(token) = drop_token(&take_pwstr(json)) else {
                return Ok(());
            };
            let mut paths = Vec::new();
            if let Ok(args) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
                if let Ok(objects) = args.AdditionalObjects() {
                    let mut count = 0u32;
                    let _ = objects.Count(&mut count);
                    for index in 0..count {
                        let Ok(object) = objects.GetValueAtIndex(index) else { continue };
                        let Ok(file) = object.cast::<ICoreWebView2File>() else { continue };
                        let mut path = PWSTR::null();
                        if file.Path(&mut path).is_ok() {
                            let path = take_pwstr(path);
                            if !path.is_empty() {
                                paths.push(path);
                            }
                        }
                    }
                }
            }
            let _ = emitter.emit(EVENT, DroppedPaths { token, items: describe(paths) });
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

#[cfg(not(target_os = "windows"))]
pub fn install(_app: &tauri::AppHandle) {}

/// The files and folders copied in Explorer (Ctrl+C), read off the clipboard's
/// file list. A paste hands the page those as nameless bytes it cannot place,
/// so the page asks for the real paths here instead. Empty when the clipboard
/// holds no copied files.
#[cfg(target_os = "windows")]
pub fn clipboard_paths() -> Vec<String> {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
    const CF_HDROP: u32 = 15;
    let mut paths = Vec::new();
    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP).is_err() || OpenClipboard(None).is_err() {
            return paths;
        }
        if let Ok(HANDLE(handle)) = GetClipboardData(CF_HDROP) {
            let drop = HDROP(handle);
            let count = DragQueryFileW(drop, u32::MAX, None);
            for index in 0..count {
                let length = DragQueryFileW(drop, index, None) as usize;
                let mut buffer = vec![0u16; length + 1];
                let written = DragQueryFileW(drop, index, Some(&mut buffer)) as usize;
                if written > 0 {
                    paths.push(String::from_utf16_lossy(&buffer[..written]));
                }
            }
        }
        let _ = CloseClipboard();
    }
    paths
}

#[cfg(not(target_os = "windows"))]
pub fn clipboard_paths() -> Vec<String> {
    Vec::new()
}

/// A string WebView2 allocated, read and freed.
#[cfg(target_os = "windows")]
unsafe fn take_pwstr(value: windows::core::PWSTR) -> String {
    if value.is_null() {
        return String::new();
    }
    let text = value.to_string().unwrap_or_default();
    windows::Win32::System::Com::CoTaskMemFree(Some(value.0 as *const _));
    text
}

