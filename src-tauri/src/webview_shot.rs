//! A picture of one of the app's own webviews on Linux and macOS.
//!
//! Windows takes it through WebView2's DevTools protocol (`browser.rs`,
//! `pane.rs`). Here the webview's own renderer takes it - WebKitGTK's
//! snapshot on Linux, WKWebView's takeSnapshot on macOS - so, as on Windows,
//! the picture holds the page and never the desktop or another window.

#[cfg(not(target_os = "windows"))]
use std::{sync::mpsc, time::Duration};

use anyhow::{anyhow, Result};
#[cfg(not(target_os = "windows"))]
use base64::Engine;

/// What a webview hands back: raw pixels (Linux) or a finished PNG (macOS).
/// Each system builds only one of the two.
#[allow(dead_code)]
enum Picture {
    Rgba { width: u32, height: u32, pixels: Vec<u8> },
    Png(Vec<u8>),
}

/// The webview's visible pixels as a PNG data URL. Waits up to `timeout`; do
/// not call it on the main thread, which is where the picture is taken.
#[cfg(not(target_os = "windows"))]
pub fn png_data_url(webview: &tauri::Webview, timeout: Duration) -> Result<String> {
    let (tx, rx) = mpsc::channel::<Result<Picture>>();
    webview
        .with_webview(move |platform| start(platform, tx))
        .map_err(|error| anyhow!("could not reach the window: {error}"))?;
    let picture = rx
        .recv_timeout(timeout)
        .map_err(|_| anyhow!("the window did not return a picture in time"))??;
    Ok(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png_of(picture)?)
    ))
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn png_of(picture: Picture) -> Result<Vec<u8>> {
    match picture {
        Picture::Png(png) => Ok(png),
        Picture::Rgba { width, height, pixels } => {
            let image = image::RgbaImage::from_raw(width, height, pixels)
                .ok_or_else(|| anyhow!("the picture's size did not match its pixels"))?;
            let mut png = std::io::Cursor::new(Vec::new());
            image.write_to(&mut png, image::ImageFormat::Png)?;
            Ok(png.into_inner())
        }
    }
}

// ----- Linux: WebKitGTK -------------------------------------------------------

#[cfg(target_os = "linux")]
fn start(platform: tauri::webview::PlatformWebview, tx: mpsc::Sender<Result<Picture>>) {
    snapshot(&platform.inner(), tx);
}

/// Ask WebKitGTK for the visible part of `view`; the answer arrives on the
/// GTK main loop, which this runs on.
#[cfg(target_os = "linux")]
fn snapshot(view: &webkit2gtk::WebView, tx: mpsc::Sender<Result<Picture>>) {
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
    view.snapshot(
        SnapshotRegion::Visible,
        SnapshotOptions::NONE,
        None::<&gtk::gio::Cancellable>,
        move |result| {
            let picture = result
                .map_err(|error| anyhow!("the window could not be captured: {error}"))
                .and_then(rgba_of);
            let _ = tx.send(picture);
        },
    );
}

#[cfg(target_os = "linux")]
fn rgba_of(surface: gtk::cairo::Surface) -> Result<Picture> {
    use gtk::cairo::{Format, ImageSurface};
    let image = ImageSurface::try_from(surface).map_err(|_| anyhow!("the window's picture was not an image"))?;
    let opaque = match image.format() {
        Format::ARgb32 => false,
        Format::Rgb24 => true,
        other => anyhow::bail!("the window's picture has an unexpected format ({other:?})"),
    };
    let (width, height, stride) = (image.width() as usize, image.height() as usize, image.stride() as usize);
    let mut pixels = Vec::with_capacity(width * height * 4);
    image
        .with_data(|bytes| {
            for row in bytes.chunks(stride).take(height) {
                for pixel in row[..width * 4].chunks_exact(4) {
                    pixels.extend(rgba_pixel(pixel, opaque));
                }
            }
        })
        .map_err(|error| anyhow!("the window's picture could not be read: {error}"))?;
    Ok(Picture::Rgba { width: width as u32, height: height as u32, pixels })
}

/// One cairo pixel as RGBA. Cairo keeps a pixel as a native-endian 0xAARRGGBB
/// word - bytes B, G, R, A on the little-endian machines Linux runs on - with
/// the colour premultiplied by alpha. `opaque` (RGB24) leaves the A byte unset.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn rgba_pixel(bgra: &[u8], opaque: bool) -> [u8; 4] {
    let alpha = if opaque { 255 } else { bgra[3] };
    if alpha == 0 {
        return [0, 0, 0, 0];
    }
    let straight = |channel: u8| ((u32::from(channel) * 255 + u32::from(alpha) / 2) / u32::from(alpha)).min(255) as u8;
    [straight(bgra[2]), straight(bgra[1]), straight(bgra[0]), alpha]
}

// ----- macOS: WKWebView -------------------------------------------------------

#[cfg(target_os = "macos")]
fn start(platform: tauri::webview::PlatformWebview, tx: mpsc::Sender<Result<Picture>>) {
    use objc2_app_kit::NSImage;
    use objc2_foundation::NSError;
    use objc2_web_kit::WKWebView;

    // SAFETY: on macOS the platform view is the WKWebView, and this closure
    // runs on the main thread, where WebKit wants to be called.
    let view = unsafe { &*(platform.inner() as *const WKWebView) };
    // The handler is a Fn block; the sender goes out once.
    let tx = std::cell::RefCell::new(Some(tx));
    let done = block2::RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        if let Some(tx) = tx.borrow_mut().take() {
            // SAFETY: WebKit hands over a valid image or a valid error (or null).
            let _ = tx.send(unsafe { png_of_snapshot(image.as_ref(), error.as_ref()) });
        }
    });
    unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &done) };
}

#[cfg(target_os = "macos")]
unsafe fn png_of_snapshot(
    image: Option<&objc2_app_kit::NSImage>,
    error: Option<&objc2_foundation::NSError>,
) -> Result<Picture> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep};
    use objc2_foundation::NSDictionary;

    let image = image.ok_or_else(|| {
        let why = error.map(|error| error.localizedDescription().to_string()).unwrap_or_default();
        anyhow!("the window could not be captured: {why}")
    })?;
    let tiff = image.TIFFRepresentation().ok_or_else(|| anyhow!("the window's picture was empty"))?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&tiff).ok_or_else(|| anyhow!("the window's picture was unreadable"))?;
    let png = bitmap
        .representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
        .ok_or_else(|| anyhow!("the window's picture could not be saved as PNG"))?;
    Ok(Picture::Png(png.to_vec()))
}

