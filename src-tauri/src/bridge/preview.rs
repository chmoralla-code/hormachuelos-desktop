
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

/// The app, for the panel. Set by `bridge_run`.
pub(crate) static APP: OnceLock<AppHandle> = OnceLock::new();
/// One panel action at a time, whichever chat asks: input sequences never interleave.
static DRIVE: Mutex<()> = Mutex::new(());
/// Which Bridge chat currently owns the panel (set when it calls `open_preview`),
/// so another chat or background task cannot drive the user's open tab uninvited.
static OWNER: Mutex<Option<String>> = Mutex::new(None);

const NOT_OPEN: &str = "Nothing is open in the side panel for this chat. Call open_preview with the page's address first.";
const BAD_URL: &str = "Give a full http:// or https:// address.";

/// Release panel ownership when a Bridge session stops or closes.
pub(crate) fn release(chat: &str) {
    let mut guard = OWNER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.as_deref() == Some(chat) {
        *guard = None;
    }
}

fn owns_panel(chat: &str) -> bool {
    let active = super::sessions()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains_key(chat);
    if !active {
        return false;
    }
    OWNER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_deref() == Some(chat)
}

/// Match `now` against `target` at an origin/port boundary so `http://localhost:5173`
/// never matches `http://localhost:51730`.
fn url_matches(now: &str, target: &str) -> bool {
    let base = target.trim_end_matches('/');
    let Some(rest) = now.strip_prefix(base) else {
        return false;
    };
    rest.is_empty() || matches!(rest.as_bytes().first(), Some(b'/' | b'?' | b'#'))
}

fn mime_of(payload: &str) -> &'static str {
    let head = payload.split(',').next().unwrap_or("").to_ascii_lowercase();
    if head.contains("image/png") {
        "image/png"
    } else if head.contains("image/webp") {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": required }
    })
}

fn shot() -> Value {
    json!({ "type": "boolean", "description": "Also attach a fresh screenshot of the panel after the action" })
}

/// The panel tools as `tools/list` shows them.
pub(crate) fn tools() -> Vec<Value> {
    let target = |verb: &str| {
        json!({
            "selector": { "type": "string", "description": format!("CSS selector of the element to {verb}, from preview_read") },
            "text": { "type": "string", "description": format!("Visible text of the element to {verb}") },
            "x": { "type": "number", "description": "Viewport x when aiming by position" },
            "y": { "type": "number", "description": "Viewport y when aiming by position" },
            "screenshot": shot()
        })
    };
    let mut click = target("click");
    click["clicks"] = json!({ "type": "number", "description": "1 (default) to 3, e.g. 2 for a double click" });
    click["button"] = json!({ "type": "string", "enum": ["left", "right", "middle"] });
    vec![
        tool(
            "open_preview",
            "Open a web page in the HORMACHUELOS app's side panel, next to this chat, where the user sees it. Use this to \
             show a website or dev server you started (for example http://localhost:5173) or any page the user asks to \
             open, instead of launching a separate browser. The other preview_ tools then work on that page.",
            json!({ "url": { "type": "string", "description": "The http or https address to open." } }),
            &["url"],
        ),
        tool(
            "preview_screenshot",
            "See the page in the side panel exactly as it is now (scroll position, typed values, animations). Use it to \
             check how your work looks.",
            json!({}),
            &[],
        ),
        tool(
            "preview_read",
            "List what is on the side panel's page as text: url, title, visible text, each interactive element with a \
             selector for preview_click or preview_type, and pageErrors (JavaScript errors, failed promises, \
             console.error calls, failed file loads since it loaded). Read before clicking, and after trying the page \
             to see what broke.",
            json!({ "max": { "type": "number", "description": "Most interactive elements to list (default 120)" } }),
            &[],
        ),
        tool(
            "preview_click",
            "Click in the side panel's page. The user sees the pointer move there. Prefer a selector from preview_read; \
             text also works; x/y click that exact spot (canvas content).",
            click,
            &[],
        ),
        tool(
            "preview_type",
            "Type into the side panel's page: into the field a selector names, or into whatever has focus.",
            json!({
                "text": { "type": "string", "description": "Text to type" },
                "selector": { "type": "string", "description": "Field to focus first" },
                "submit": { "type": "boolean", "description": "Press Enter after typing" },
                "screenshot": shot()
            }),
            &["text"],
        ),
        tool(
            "preview_press",
            "Press a key or shortcut in the side panel's page, e.g. Enter, Tab, Escape, ArrowDown or Control+A.",
            json!({ "key": { "type": "string", "description": "Key name, or a shortcut joined with +" }, "screenshot": shot() }),
            &["key"],
        ),
        tool(
            "preview_scroll",
            "Scroll the side panel's page: bring the part with some text or a selector to the middle, or scroll dy pixels.",
            json!({
                "text": { "type": "string", "description": "Words the part to show contains" },
                "selector": { "type": "string", "description": "CSS selector of the part to show" },
                "dy": { "type": "number", "description": "Pixels down when no text or selector (negative scrolls up; default 400)" },
                "screenshot": shot()
            }),
            &[],
        ),
        tool("preview_hover", "Move the pointer over an element in the side panel's page without clicking (menus, tooltips).", target("hover"), &[]),
    ]
}

/// Run one panel tool. None when `name` is not one of them.
pub(crate) fn call(chat: &str, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
    let action = match name {
        "open_preview" => return Some(open(chat, args["url"].as_str().unwrap_or(""))),
        "preview_screenshot" => "screenshot",
        "preview_read" => "read",
        "preview_click" => "click",
        "preview_type" => "type",
        "preview_press" => "press",
        "preview_scroll" => "scroll",
        "preview_hover" => "hover",
        _ => return None,
    };
    Some(drive(chat, action, args))
}

fn text(words: impl Into<String>) -> Value {
    json!({ "type": "text", "text": words.into() })
}

/// Only http and https addresses.
fn web_address(url: &str) -> Option<&str> {
    let url = url.trim();
    let web = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")).is_some_and(|rest| !rest.is_empty());
    (web && url.len() <= 2048 && !url.chars().any(char::is_control)).then_some(url)
}

/// Hand a page to the side panel, and wait a little for it to come up so the
/// next preview_ call finds it.
fn open(chat: &str, url: &str) -> Result<Vec<Value>, String> {
    let url = web_address(url).ok_or(BAD_URL)?;
    let app = APP.get().ok_or("The app's side panel is not ready.")?;
    let active_chat = super::sessions()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains_key(chat);
    if !active_chat {
        return Err("This chat is not active.".into());
    }
    let _turn = DRIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let before = crate::pane::current_url(app);
    let was_active = crate::pane::is_active(app);
    *OWNER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(chat.to_string());
    let _ = app.emit("bridge-open-preview", json!({ "sessionId": chat, "url": url }));
    let until = Instant::now() + Duration::from_secs(8);
    let mut ready = false;
    while Instant::now() < until {
        let active = crate::pane::is_active(app);
        let now = crate::pane::current_url(app);
        if active {
            if let Some(ref current) = now {
                if url_matches(current, url) || (!was_active && !current.is_empty()) || (before.as_deref() != Some(current.as_str()) && !current.is_empty()) {
                    ready = true;
                    break;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    if !ready && !crate::pane::is_active(app) {
        release(chat);
        return Err("The side panel did not open that page.".into());
    }
    Ok(vec![text(format!("Opened {url} in the app's side panel."))])
}

fn drive(chat: &str, action: &str, args: &Value) -> Result<Vec<Value>, String> {
    let app = APP.get().ok_or("The app's side panel is not ready.")?;
    let _turn = DRIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !owns_panel(chat) || !crate::pane::is_active(app) {
        return Err(NOT_OPEN.into());
    }
    let mut content = Vec::new();
    if action != "screenshot" {
        let mut result = crate::pane::act(app, chat, action, args).map_err(|error| error.to_string())?;
        // The pane's hint names the Code side's browser_ tools, which this agent does not have.
        if let Some(fields) = result.as_object_mut() {
            fields.remove("hint");
        }
        content.push(text(result.to_string()));
    }
    if action == "screenshot" || args["screenshot"].as_bool() == Some(true) {
        let payload = crate::pane::capture_jpeg(app, 68).map_err(|error| error.to_string())?;
        let mime = mime_of(&payload);
        let data = payload.rsplit(',').next().unwrap_or("").trim();
        if data.is_empty() {
            return Err("The side panel gave an empty picture.".into());
        }
        if action == "screenshot" {
            let url = crate::pane::current_url(app).unwrap_or_default();
            content.push(text(format!("The side panel's page now: {url}")));
        }
        content.push(json!({ "type": "image", "data": data, "mimeType": mime }));
    }
    Ok(content)
}

