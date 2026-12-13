//! The window's title bar (the strip with minimise, maximise and close) in the
//! app's own colours, so it blends with the look and the theme colour.
//! Windows 11 draws it in any colour through DWM; Windows 10 ignores the
//! request and keeps its own bar. Other systems keep theirs.

/// "#rrggbb" -> Windows' COLORREF (0x00BBGGRR); None for anything else.
pub fn colorref(hex: &str) -> Option<u32> {
    let text = hex.trim().strip_prefix('#')?;
    if text.len() != 6 || !text.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let value = u32::from_str_radix(text, 16).ok()?;
    let (r, g, b) = (value >> 16 & 0xff, value >> 8 & 0xff, value & 0xff);
    Some(b << 16 | g << 8 | r)
}

#[cfg(windows)]
pub fn paint(window: &tauri::Window, background: &str, text: &str, dark: bool) {
    use std::ffi::c_void;
    use windows::core::BOOL;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        DWMWA_USE_IMMERSIVE_DARK_MODE,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let size = std::mem::size_of::<u32>() as u32;
    unsafe {
        // Dark mode first: it makes the minimise/maximise/close marks light.
        let on = BOOL::from(dark);
        let _ = DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &on as *const _ as *const c_void, size);
        if let Some(color) = colorref(background) {
            let _ = DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, &color as *const _ as *const c_void, size);
            let _ = DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, &color as *const _ as *const c_void, size);
        }
        if let Some(color) = colorref(text) {
            let _ = DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR, &color as *const _ as *const c_void, size);
        }
    }
}

#[cfg(not(windows))]
pub fn paint(_window: &tauri::Window, _background: &str, _text: &str, _dark: bool) {}

