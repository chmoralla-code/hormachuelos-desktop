//! Running a script in one of the app's webviews on Linux and macOS, and
//! bringing its value home.
//!
//! Windows does this through WebView2's DevTools protocol (`pane.rs`). Here the
//! webview's own script call does it - WebKitGTK's evaluate_javascript on
//! Linux, WKWebView's evaluateJavaScript on macOS - in the page's own world,
//! so a script sees and sets the same `window` the page's code does.

use std::{sync::mpsc, time::Duration};

use anyhow::{anyhow, Result};
use serde_json::Value;

/// What one script run gives: its completion value as JSON (null for
/// `undefined` or a value JSON cannot hold), or the message of what it threw.
pub type Outcome = std::result::Result<Value, String>;

/// Run `script` and wait up to `timeout` for its value. The outer error means
/// the page could not be asked or did not answer; the inner one that the
/// script threw. Never call it on the main thread, which is where it runs.
pub fn evaluate(webview: &tauri::Webview, script: &str, timeout: Duration) -> Result<Outcome> {
    let (tx, rx) = mpsc::channel::<Outcome>();
    let script = script.to_string();
    webview
        .with_webview(move |platform| start(platform, script, tx))
        .map_err(|error| anyhow!("could not reach the page: {error}"))?;
    rx.recv_timeout(timeout)
        .map_err(|_| anyhow!("the page did not answer in time"))
}

// ----- Linux: WebKitGTK -------------------------------------------------------

#[cfg(target_os = "linux")]
fn start(platform: tauri::webview::PlatformWebview, script: String, tx: mpsc::Sender<Outcome>) {
    run(&platform.inner(), &script, tx);
}

/// Ask WebKitGTK to run `script`; the answer arrives on the GTK main loop.
#[cfg(target_os = "linux")]
fn run(view: &webkit2gtk::WebView, script: &str, tx: mpsc::Sender<Outcome>) {
    use webkit2gtk::WebViewExt;
    view.evaluate_javascript(script, None, None, None::<&gtk::gio::Cancellable>, move |result| {
        let _ = tx.send(result.map(|value| json_of(&value)).map_err(|error| error.message().to_string()));
    });
}

#[cfg(target_os = "linux")]
fn json_of(value: &javascriptcore::Value) -> Value {
    use javascriptcore::ValueExt;
    if value.is_undefined() {
        return Value::Null;
    }
    value
        .to_json(0)
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

/// Silence the webview (true) or let it be heard again (false). Runs on the
/// main thread, inside `with_webview`.
#[cfg(target_os = "linux")]
pub fn mute(platform: tauri::webview::PlatformWebview, muted: bool) {
    use webkit2gtk::WebViewExt;
    platform.inner().set_is_muted(muted);
}

// ----- macOS: WKWebView -------------------------------------------------------

#[cfg(target_os = "macos")]
fn start(platform: tauri::webview::PlatformWebview, script: String, tx: mpsc::Sender<Outcome>) {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::WKWebView;

    // SAFETY: on macOS the platform view is the WKWebView, and this closure
    // runs on the main thread, where WebKit wants to be called.
    let view = unsafe { &*(platform.inner() as *const WKWebView) };
    // The handler is a Fn block; the sender goes out once.
    let tx = std::cell::RefCell::new(Some(tx));
    let done = block2::RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
        if let Some(tx) = tx.borrow_mut().take() {
            // SAFETY: WebKit hands over a valid result or a valid error (or null).
            let _ = tx.send(unsafe { outcome_of(result.as_ref(), error.as_ref()) });
        }
    });
    unsafe { view.evaluateJavaScript_completionHandler(&NSString::from_str(&script), Some(&done)) };
}

/// WKWebView hands back Foundation objects (NSString, NSNumber, NSArray,
/// NSDictionary, NSNull); NSJSONSerialization writes exactly those as JSON.
#[cfg(target_os = "macos")]
unsafe fn outcome_of(
    result: Option<&objc2::runtime::AnyObject>,
    error: Option<&objc2_foundation::NSError>,
) -> Outcome {
    use objc2_foundation::{NSArray, NSJSONSerialization, NSJSONWritingOptions, NSString};

    if let Some(error) = error {
        // WKErrorJavaScriptResultTypeIsUnsupported: the script ran, but ended
        // on a value with no JSON form (undefined on older systems, a node).
        if error.code() == 5 {
            return Ok(Value::Null);
        }
        let thrown = error
            .userInfo()
            .objectForKey(&NSString::from_str("WKJavaScriptExceptionMessage"))
            .and_then(|message| message.downcast::<NSString>().ok())
            .map(|message| message.to_string());
        return Err(thrown.unwrap_or_else(|| error.localizedDescription().to_string()));
    }
    let Some(result) = result else {
        return Ok(Value::Null);
    };
    // Wrapped in an array, so a bare string or number is a valid JSON document too.
    let wrapped = NSArray::from_slice(&[result]);
    if !NSJSONSerialization::isValidJSONObject(&wrapped) {
        return Ok(Value::Null);
    }
    let Ok(data) = NSJSONSerialization::dataWithJSONObject_options_error(&wrapped, NSJSONWritingOptions::empty()) else {
        return Ok(Value::Null);
    };
    Ok(serde_json::from_slice::<Value>(&data.to_vec())
        .ok()
        .and_then(|mut list| list.get_mut(0).map(Value::take))
        .unwrap_or(Value::Null))
}

/// Whether the pane's page is suspended. Suspend and resume must come in
/// pairs, so only a change is passed on; a closed view forgets it.
#[cfg(target_os = "macos")]
static SUSPENDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The pane's view is gone: the next one starts playing, unsuspended.
#[cfg(target_os = "macos")]
pub fn forget_mute() {
    SUSPENDED.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Suspending playback stands in for muting: WKWebView has no public mute.
/// It came with macOS 12; on macOS 11 a hidden page keeps playing, as before.
#[cfg(target_os = "macos")]
pub fn mute(platform: tauri::webview::PlatformWebview, muted: bool) {
    use objc2::runtime::NSObjectProtocol;
    use objc2_web_kit::WKWebView;
    use std::sync::atomic::Ordering;

    // SAFETY: as in `start`.
    let view = unsafe { &*(platform.inner() as *const WKWebView) };
    if view.respondsToSelector(objc2::sel!(setAllMediaPlaybackSuspended:completionHandler:))
        && SUSPENDED.swap(muted, Ordering::SeqCst) != muted
    {
        unsafe { view.setAllMediaPlaybackSuspended_completionHandler(muted, None) };
    }
}

