//! Computer use for the built-in browser window.
//!
//! The webview owns the browser pane, so the Rust side cannot reach into it
//! directly. A tool instead emits a `browser-request` event, the panel performs
//! the action against its own frame and answers through the `browser_result`
//! command, and the waiting tool continues with whatever the page reported.

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// How long one action may take before the tool gives up. Navigation to a slow
/// page is the long case; everything else answers in milliseconds.
pub const ACTION_TIMEOUT: Duration = Duration::from_secs(30);

/// Requests waiting for the browser window to answer.
///
/// A module-level registry keeps the tool context free of app state; only one
/// window can serve these requests anyway.
fn pending() -> &'static Mutex<HashMap<String, std::sync::mpsc::Sender<Value>>> {
    static PENDING: OnceLock<Mutex<HashMap<String, std::sync::mpsc::Sender<Value>>>> =
        OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Monotonic source for request ids.
fn next_id() -> String {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    format!("browser-{}", SEQ.fetch_add(1, Ordering::SeqCst))
}

/// Run one computer-use action inside the app's browser window.
pub fn request(
    app: &AppHandle,
    session: &str,
    action: &str,
    args: Value,
    cancel: &Arc<AtomicBool>,
) -> Result<Value> {
    request_within(app, session, action, args, cancel, ACTION_TIMEOUT)
}

/// Same as [`request`], with a caller-chosen deadline.
///
/// `session` names the chat asking: the pane works in that chat's own tab.
pub fn request_within(
    app: &AppHandle,
    session: &str,
    action: &str,
    args: Value,
    cancel: &Arc<AtomicBool>,
    timeout: Duration,
) -> Result<Value> {
    let id = next_id();
    let (tx, rx) = std::sync::mpsc::channel();
    pending().lock().unwrap().insert(id.clone(), tx);

    let payload = json!({ "id": id, "action": action, "args": args, "session": session });
    if let Err(error) = app.emit("browser-request", &payload) {
        pending().lock().unwrap().remove(&id);
        bail!("could not reach the browser window: {error}");
    }

    let deadline = Instant::now() + timeout;
    loop {
        if cancel.load(Ordering::SeqCst) {
            pending().lock().unwrap().remove(&id);
            bail!("cancelled");
        }
        match rx.recv_timeout(Duration::from_millis(150)) {
            Ok(value) => return Ok(value),
            Err(RecvTimeoutError::Disconnected) => {
                pending().lock().unwrap().remove(&id);
                bail!("the browser window did not answer");
            }
            Err(RecvTimeoutError::Timeout) => {
                if Instant::now() > deadline {
                    pending().lock().unwrap().remove(&id);
                    bail!("the browser window did not answer within {}s", timeout.as_secs());
                }
            }
        }
    }
}

/// Unwrap a panel answer into the tool result, turning a failure into an error
/// the model can read and act on.
pub fn unwrap_answer(answer: Value) -> Result<Value> {
    if answer.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        return Ok(answer.get("result").cloned().unwrap_or(Value::Null));
    }
    let message = answer
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("the browser action failed");
    bail!("{message}")
}

/// Resolve a waiting tool call from the `browser_result` command.
pub fn resolve(id: &str, answer: Value) {
    if let Some(sender) = pending().lock().unwrap().remove(id) {
        let _ = sender.send(answer);
    }
}

/// How long the window gets to hand back its pixels.
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);

/// Capture the app's own webview as a PNG data URL.
///
/// The pixels come from the app's renderer through the DevTools protocol, so
/// the image can never contain the desktop or another window. The panel crops
/// this down to the browser pane it owns.
#[cfg(target_os = "windows")]
pub async fn capture_png(app: &AppHandle) -> Result<String> {
    shot(app, json!({ "format": "png", "captureBeyondViewport": false })).await
}

/// Run one DevTools protocol screenshot against the app's own webview.
#[cfg(target_os = "windows")]
async fn shot(app: &AppHandle, params: Value) -> Result<String> {
    use std::sync::mpsc;
    use windows::core::PCWSTR;

    let window = app
        .get_webview("main")
        .ok_or_else(|| anyhow::anyhow!("the app window is not available"))?;

    let (tx, rx) = mpsc::channel::<Result<String>>();
    let reply = tx.clone();

    window
        .with_webview(move |platform| {
            use webview2_com::CallDevToolsProtocolMethodCompletedHandler;

            // This closure owns the UI thread while it runs, so it only starts
            // the capture. The answer arrives later through the handler.
            unsafe {
                let core = match platform.controller().CoreWebView2() {
                    Ok(core) => core,
                    Err(error) => {
                        let _ = reply.send(Err(anyhow::anyhow!(
                            "the browser window is not ready yet: {error}"
                        )));
                        return;
                    }
                };
                let params = params.to_string();
                let method = wide("Page.captureScreenshot");
                let payload = wide(&params);
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |outcome: windows::core::Result<()>, body: String| {
                        let answer = match outcome {
                            Ok(()) => png_from_cdp(&body),
                            Err(error) => Err(anyhow::anyhow!(
                                "the browser window could not be captured: {error}"
                            )),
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
                    let _ = tx.send(Err(anyhow::anyhow!(
                        "the browser window could not be captured: {error}"
                    )));
                }
            }
        })
        .map_err(|error| anyhow::anyhow!("could not reach the app window: {error}"))?;

    match rx.recv_timeout(CAPTURE_TIMEOUT) {
        Ok(answer) => answer,
        Err(_) => bail!("the browser window did not return a screenshot in time"),
    }
}

/// Linux and macOS: the same picture of the app's own webview, taken by its
/// renderer (WebKitGTK's snapshot, WKWebView's takeSnapshot).
#[cfg(not(target_os = "windows"))]
pub async fn capture_png(app: &AppHandle) -> Result<String> {
    let webview = app
        .get_webview("main")
        .ok_or_else(|| anyhow::anyhow!("the app window is not available"))?;
    crate::webview_shot::png_data_url(&webview, CAPTURE_TIMEOUT)
}

/// A NUL-terminated UTF-16 copy of `value`, for the Windows APIs.
#[cfg(target_os = "windows")]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Unwrap the DevTools protocol's screenshot reply into a data URL.
#[cfg(target_os = "windows")]
pub(crate) fn png_from_cdp(body: &str) -> Result<String> {
    let value: Value = serde_json::from_str(body)
        .map_err(|error| anyhow::anyhow!("the screenshot reply was unreadable: {error}"))?;
    let data = value
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("the browser window returned an empty screenshot"))?;
    Ok(format!("data:image/png;base64,{data}"))
}

