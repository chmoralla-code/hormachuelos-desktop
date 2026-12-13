//! The browser pane's driving on Linux (WebKitGTK) and macOS (WKWebView).
//!
//! On Windows the pane is driven through WebView2's DevTools protocol. An
//! embedded WebKit view has no such endpoint, so here the few protocol calls
//! the pane makes are carried out another way, with the answers it expects:
//! - Runtime.evaluate: WebKit's own script call (`webview_js`).
//! - Input.dispatchMouseEvent / dispatchKeyEvent / insertText: page events
//!   sent by INPUT_FN, plus what a browser does by itself after real input and
//!   does not do after a script's events: focus and the caret on a press, the
//!   text a key types, Enter submitting a form, Tab moving focus, the wheel and
//!   the arrow keys scrolling, Backspace and Delete deleting.
//! - Page.captureScreenshot: the renderer's own snapshot (`webview_shot`).
//! - Emulation.*: nothing to do; the view is already the device's size.
//!
//! Script events are not trusted input (`isTrusted` is false), so a page that
//! insists on real input - pointer lock, fullscreen, a popup, a site that
//! checks - does not respond to them, and a cross-origin frame is out of reach.
//!
//! As on Windows, Escape pressed by a person in the page hands it to them:
//! ESCAPE_WATCH_SCRIPT notes it, and the next action is refused.

use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use base64::Engine;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::pane;

/// The most file data handed to a page in one upload: the files travel into
/// the page inside a script, so a larger one would stall it.
const MAX_UPLOAD_BYTES: usize = 20 * 1024 * 1024;

/// Carry out one DevTools protocol call the pane makes, with the reply shape
/// the protocol would give.
pub fn call(app: &AppHandle, method: &str, params: &Value, timeout: Duration) -> Result<Value> {
    let view = view(app)?;
    match method {
        "Runtime.evaluate" => {
            if params.get("returnByValue").and_then(Value::as_bool) != Some(true) {
                bail!("a handle to a page object is not available on this system");
            }
            let script = params.get("expression").and_then(Value::as_str).unwrap_or_default();
            Ok(match crate::webview_js::evaluate(&view, script, timeout)? {
                Ok(value) => json!({ "result": { "value": value } }),
                Err(thrown) => json!({ "exceptionDetails": { "text": thrown } }),
            })
        }
        "Input.dispatchMouseEvent" => input(app, &view, json!({ "mouse": params }), timeout),
        "Input.dispatchKeyEvent" => input(app, &view, json!({ "key": params }), timeout),
        "Input.insertText" => input(app, &view, json!({ "text": params.get("text") }), timeout),
        "Page.captureScreenshot" => screenshot(&view, params, timeout),
        emulation if emulation.starts_with("Emulation.") => Ok(json!({})),
        other => bail!("the browser pane cannot do {other} on this system"),
    }
}

fn view(app: &AppHandle) -> Result<tauri::Webview> {
    app.get_webview(pane::LABEL)
        .ok_or_else(|| anyhow!("the browser pane is not open"))
}

/// A script's value, with what it threw as an error.
fn page(view: &tauri::Webview, script: &str, timeout: Duration) -> Result<Value> {
    crate::webview_js::evaluate(view, script, timeout)?.map_err(|thrown| anyhow!("{thrown}"))
}

/// One input step. A person who pressed Escape in the page since the last
/// step has taken it over: the step is not sent and the run is parked.
fn input(app: &AppHandle, view: &tauri::Webview, mut args: Value, timeout: Duration) -> Result<Value> {
    let answer = page(view, &format!("({INPUT_FN})({args})"), timeout)?;
    if answer.get("person").and_then(Value::as_bool) != Some(true) {
        return Ok(json!({}));
    }
    if pane::claim_takeover() {
        pane::announce_takeover(app);
        bail!(
            "the user pressed Escape in the browser pane and took it over, so that action was not sent. Tell them what you were about to do and wait for their go-ahead - they can hand the page back by pressing Resume in the pane or sending you a message"
        );
    }
    // Design mode: the user is inspecting the page, which is not a takeover.
    args["ignorePerson"] = json!(true);
    page(view, &format!("({INPUT_FN})({args})"), timeout)?;
    Ok(json!({}))
}

/// The page's pixels; with a `clip` (page coordinates, CSS pixels) only that part.
fn screenshot(view: &tauri::Webview, params: &Value, timeout: Duration) -> Result<Value> {
    let url = crate::webview_shot::png_data_url(view, timeout)?;
    let Some(clip) = params.get("clip") else {
        return Ok(json!({ "data": url.split_once(',').map(|(_, data)| data).unwrap_or_default() }));
    };
    let place = page(view, "({ width: innerWidth, x: scrollX, y: scrollY })", timeout)?;
    let number = |value: &Value, key: &str| value.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    let full = pane::decode_data_url(&url)?;
    let css_width = number(&place, "width");
    let density = if css_width > 0.0 { f64::from(full.width()) / css_width } else { 1.0 };
    let rect = pane::ShotRect {
        x: number(clip, "x") - number(&place, "x"),
        y: number(clip, "y") - number(&place, "y"),
        width: number(clip, "width"),
        height: number(clip, "height"),
    };
    let part = pane::crop(&full, &rect, density);
    let mut png = std::io::Cursor::new(Vec::new());
    part.write_to(&mut png, image::ImageFormat::Png)?;
    Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(png.into_inner()) }))
}

/// Hold the pane's view at the stage's spot (logical pixels from the app page's
/// top-left). Tauri packs a child view into the window's vertical box, under
/// the app's page, and ignores its bounds on Linux: the app squeezed into the
/// top part, the pane's page a full-width strip below. The first call moves the
/// view into a GTK overlay around the app's page, which asks where it goes on
/// every layout; a size request would not do, as WebKit's view asks for its
/// page's whole width and runs to the window's edge.
#[cfg(target_os = "linux")]
pub fn float(view: &tauri::Webview, x: f64, y: f64, width: f64, height: f64) -> std::result::Result<(), String> {
    use gtk::prelude::*;
    thread_local! {
        static SPOT: std::cell::Cell<(i32, i32, i32, i32)> = const { std::cell::Cell::new((0, 0, 1, 1)) };
    }

    let spot = (
        x.round().max(0.0) as i32,
        y.round().max(0.0) as i32,
        width.round().max(1.0) as i32,
        height.round().max(1.0) as i32,
    );
    view.with_webview(move |platform| {
        SPOT.with(|cell| cell.set(spot));
        let pane: gtk::Widget = platform.inner().upcast();
        let Some(parent) = pane.parent() else { return };
        if let Ok(vbox) = parent.downcast::<gtk::Box>() {
            let children = vbox.children();
            let overlay = children
                .iter()
                .find_map(|child| child.clone().downcast::<gtk::Overlay>().ok())
                .unwrap_or_else(|| {
                    let overlay = gtk::Overlay::new();
                    if let Some(page) = children.iter().find(|child| **child != pane && child.is::<webkit2gtk::WebView>()) {
                        vbox.remove(page);
                        overlay.add(page);
                    }
                    // The pane's view is the only child laid over the page.
                    overlay.connect_get_child_position(|_, _| {
                        let (x, y, width, height) = SPOT.with(|cell| cell.get());
                        Some(gtk::gdk::Rectangle::new(x, y, width, height))
                    });
                    vbox.pack_start(&overlay, true, true, 0);
                    overlay.show();
                    overlay
                });
            vbox.remove(&pane);
            overlay.add_overlay(&pane);
        }
        pane.queue_resize();
    })
    .map_err(|error| error.to_string())
}

/// Put files from this computer into the file input `upload` found
/// (`window.__horma_file_input`), as if they had been chosen by hand.
pub fn set_files(app: &AppHandle, files: &[String], timeout: Duration) -> Result<()> {
    let mut total = 0;
    let mut list = Vec::new();
    for file in files {
        let path = std::path::Path::new(file);
        let bytes = std::fs::read(path).map_err(|error| anyhow!("could not read {file}: {error}"))?;
        total += bytes.len();
        if total > MAX_UPLOAD_BYTES {
            bail!("these files are over 20 MB in all, more than the browser pane can hand a page on this system; attach fewer or smaller files");
        }
        list.push(json!({
            "name": path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_else(|| file.clone()),
            "type": crate::attachments::mime_for(path),
            "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
        }));
    }
    let answer = page(&view(app)?, &format!("({SET_FILES_FN})({})", Value::Array(list)), timeout)?;
    if answer.get("ok").and_then(Value::as_bool) != Some(true) {
        bail!(
            "{}",
            answer.get("why").and_then(Value::as_str).unwrap_or("the page's file input went away before the files could be set")
        );
    }
    Ok(())
}

/// Notes Escape pressed by a person (a trusted event) in any frame that can
/// reach the top page. Script-sent keys are never trusted, so the AI's own
/// Escape never counts.
pub const ESCAPE_WATCH_SCRIPT: &str = r##"(function () {
    if (window.__horma_escape_watch) return;
    window.__horma_escape_watch = true;
    window.addEventListener("keydown", function (event) {
        if (!event.isTrusted || event.key !== "Escape") return;
        try { window.top.__horma_escape_at = Date.now(); } catch (e) { window.__horma_escape_at = Date.now(); }
    }, true);
})()"##;

/// Fills `window.__horma_file_input` with `files` ({ name, type, data in base64 })
/// and tells the page, as a hand-picked choice would.
const SET_FILES_FN: &str = r##"(function (files) {
    var input = window.__horma_file_input;
    if (!input || !input.isConnected) return { ok: false, why: "the page's file input went away before the files could be set" };
    var chosen = new DataTransfer();
    files.forEach(function (file) {
        var text = atob(file.data);
        var bytes = new Uint8Array(text.length);
        for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
        chosen.items.add(new File([bytes], file.name, { type: file.type }));
    });
    input.files = chosen.files;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
})"##;

/// One input step, in the DevTools protocol's own terms: `{ mouse }` is an
/// Input.dispatchMouseEvent, `{ key }` an Input.dispatchKeyEvent, `{ text }`
/// an Input.insertText. Answers `{ person: true }`, sending nothing, when a
/// person pressed Escape since the last step.
pub const INPUT_FN: &str = r##"(function (args) {
    var now = Date.now();
    if (!args.ignorePerson && (window.__horma_escape_at || 0) > (window.__horma_drive_at || 0)) {
        window.__horma_drive_at = now;
        return { person: true };
    }
    window.__horma_drive_at = now;

    var FOCUSABLE = "a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable]:not([contenteditable=false])";
    var TEXT_INPUT = /^(text|search|url|tel|password|email|number)$/;

    function mods(bits) {
        bits = bits || 0;
        return { altKey: !!(bits & 1), ctrlKey: !!(bits & 2), metaKey: !!(bits & 4), shiftKey: !!(bits & 8) };
    }
    function fire(el, type, kind, init) {
        var win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        var Make = win[kind] || win.Event;
        return el.dispatchEvent(new Make(type, Object.assign({ bubbles: true, cancelable: true, composed: true, view: win }, init)));
    }
    // The element and its ancestors, through shadow roots.
    function chainOf(node) {
        var list = [];
        while (node) {
            list.push(node);
            var up = node.parentNode;
            node = up && up.nodeType === 11 ? up.host : node.parentElement;
        }
        return list;
    }
    // The element under a point of the page's viewport, looking into open
    // shadow roots and same-origin frames, with the point in its own frame.
    function at(x, y) {
        var el = document.elementFromPoint(x, y);
        while (el) {
            if (el.shadowRoot) {
                var inner = el.shadowRoot.elementFromPoint(x, y);
                if (inner && inner !== el) { el = inner; continue; }
            }
            if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
                var sub = null;
                try { sub = el.contentDocument; } catch (e) {}
                if (sub) {
                    var box = el.getBoundingClientRect();
                    var hit = sub.elementFromPoint(x - box.left - el.clientLeft, y - box.top - el.clientTop);
                    if (hit) { x -= box.left + el.clientLeft; y -= box.top + el.clientTop; el = hit; continue; }
                }
            }
            break;
        }
        return { el: el || document.body, x: x, y: y };
    }
    // The focused element, inside shadow roots and same-origin frames.
    function focused() {
        var el = document.activeElement || document.body;
        for (;;) {
            if (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
            if (el && (el.tagName === "IFRAME" || el.tagName === "FRAME")) {
                var sub = null;
                try { sub = el.contentDocument; } catch (e) {}
                if (sub) { el = sub.activeElement || sub.body; continue; }
            }
            return el || document.body;
        }
    }
    function editable(el) {
        if (!el || el.disabled || el.readOnly) return false;
        if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
        return el.tagName === "INPUT" && TEXT_INPUT.test(el.type || "text");
    }
    // Text in at the caret, the way typing puts it there: the page hears
    // beforeinput and input, and frameworks that track the value see it change.
    function insert(el, text) {
        if (!editable(el)) return false;
        var done = false;
        try { done = el.ownerDocument.execCommand("insertText", false, text); } catch (e) {}
        if (done || el.isContentEditable) return true;
        try {
            el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
        } catch (e) {
            el.value += text;
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
        return true;
    }
    function scrollFrom(el, dx, dy) {
        for (var node = el; node && node.nodeType === 1; node = node.parentElement) {
            var doc = node.ownerDocument;
            if (node === doc.body || node === doc.documentElement) break;
            var style = doc.defaultView.getComputedStyle(node);
            var down = dy > 0 ? node.scrollTop + node.clientHeight < node.scrollHeight - 1 : dy < 0 && node.scrollTop > 0;
            var right = dx > 0 ? node.scrollLeft + node.clientWidth < node.scrollWidth - 1 : dx < 0 && node.scrollLeft > 0;
            if ((down && /(auto|scroll|overlay)/.test(style.overflowY)) || (right && /(auto|scroll|overlay)/.test(style.overflowX))) {
                node.scrollBy(dx, dy);
                return;
            }
        }
        ((el.ownerDocument && el.ownerDocument.defaultView) || window).scrollBy(dx, dy);
    }
    // A press focuses what it lands on, with the caret where a click puts it.
    function focusAt(el, x, y) {
        var doc = el.ownerDocument;
        var target = el.closest ? el.closest(FOCUSABLE) : null;
        if (!target || target.disabled) {
            if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement.blur) doc.activeElement.blur();
            return;
        }
        if (doc.activeElement !== target) target.focus({ preventScroll: true });
        if (target.isContentEditable && doc.caretRangeFromPoint) {
            var range = doc.caretRangeFromPoint(x, y);
            if (range) { var sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(range); }
        } else if (editable(target)) {
            try { var end = target.value.length; target.setSelectionRange(end, end); } catch (e) {}
        }
    }

    if (args.mouse) {
        var p = args.mouse;
        var spot = at(p.x, p.y), el = spot.el;
        var button = { middle: 1, right: 2 }[p.button] || 0;
        var base = Object.assign({
            clientX: spot.x, clientY: spot.y, screenX: p.x, screenY: p.y,
            button: button, buttons: p.buttons || 0, detail: p.clickCount || 0
        }, mods(p.modifiers));
        var pointer = typeof PointerEvent === "function" ? Object.assign({ pointerId: 1, pointerType: "mouse", isPrimary: true }, base) : null;
        if (p.type === "mouseMoved") {
            var last = window.__horma_hover;
            if (last !== el) {
                var from = last && last.isConnected ? chainOf(last) : [], to = chainOf(el);
                if (from.length) {
                    if (pointer) fire(last, "pointerout", "PointerEvent", Object.assign({ relatedTarget: el }, pointer));
                    fire(last, "mouseout", "MouseEvent", Object.assign({ relatedTarget: el }, base));
                    from.filter(function (node) { return to.indexOf(node) < 0; }).forEach(function (node) {
                        if (pointer) fire(node, "pointerleave", "PointerEvent", Object.assign({ bubbles: false }, pointer));
                        fire(node, "mouseleave", "MouseEvent", Object.assign({ bubbles: false }, base));
                    });
                }
                if (pointer) fire(el, "pointerover", "PointerEvent", Object.assign({ relatedTarget: last || null }, pointer));
                fire(el, "mouseover", "MouseEvent", Object.assign({ relatedTarget: last || null }, base));
                to.filter(function (node) { return from.indexOf(node) < 0; }).reverse().forEach(function (node) {
                    if (pointer) fire(node, "pointerenter", "PointerEvent", Object.assign({ bubbles: false }, pointer));
                    fire(node, "mouseenter", "MouseEvent", Object.assign({ bubbles: false }, base));
                });
                window.__horma_hover = el;
            }
            if (pointer) fire(el, "pointermove", "PointerEvent", pointer);
            fire(el, "mousemove", "MouseEvent", base);
        } else if (p.type === "mousePressed") {
            // A cancelled pointerdown keeps the mouse events away, as in a browser.
            var go = pointer ? fire(el, "pointerdown", "PointerEvent", pointer) : true;
            if (go && fire(el, "mousedown", "MouseEvent", base) && button === 0) focusAt(el, spot.x, spot.y);
            if (button === 2) fire(el, "contextmenu", "MouseEvent", base);
            window.__horma_down = el;
        } else if (p.type === "mouseReleased") {
            var pressed = window.__horma_down;
            window.__horma_down = null;
            if (pointer) fire(el, "pointerup", "PointerEvent", pointer);
            fire(el, "mouseup", "MouseEvent", base);
            // The click goes to what the press and the release share.
            var target = el;
            if (pressed && pressed.isConnected) {
                var shared = chainOf(pressed);
                target = chainOf(el).filter(function (node) { return shared.indexOf(node) >= 0; })[0] || el;
            }
            if (button === 0) {
                fire(target, "click", "MouseEvent", base);
                if (base.detail === 2) fire(target, "dblclick", "MouseEvent", base);
            } else {
                fire(target, "auxclick", "MouseEvent", base);
            }
        } else if (p.type === "mouseWheel") {
            var dx = p.deltaX || 0, dy = p.deltaY || 0;
            if (fire(el, "wheel", "WheelEvent", Object.assign({ deltaX: dx, deltaY: dy, deltaMode: 0 }, base))) scrollFrom(el, dx, dy);
        }
        return { sent: true };
    }

    if (args.key) {
        var k = args.key, el = focused(), doc = el.ownerDocument, bits = k.modifiers || 0;
        var code = k.windowsVirtualKeyCode || 0;
        var init = Object.assign({ key: k.key || "", code: k.code || "" }, mods(bits));
        // Constructed key events carry no keyCode; older pages still read it.
        var send = function (type, legacy) {
            var win = doc.defaultView || window;
            var event = new win.KeyboardEvent(type, Object.assign({ bubbles: true, cancelable: true, composed: true, view: win }, init));
            try {
                Object.defineProperty(event, "keyCode", { get: function () { return legacy; } });
                Object.defineProperty(event, "which", { get: function () { return legacy; } });
                if (type === "keypress") Object.defineProperty(event, "charCode", { get: function () { return legacy; } });
            } catch (e) {}
            return el.dispatchEvent(event);
        };
        if (k.type === "keyUp") { send("keyup", code); return { sent: true }; }
        if (!send("keydown", code)) return { sent: true };
        var name = k.key, shift = !!(bits & 8), page = (doc.defaultView || window).innerHeight * 0.85;
        if (bits & 6) {
            var letter = (name || "").toLowerCase();
            if (letter === "a") doc.execCommand("selectAll");
            else if (letter === "z") doc.execCommand(shift ? "redo" : "undo");
            else if (letter === "y") doc.execCommand("redo");
            return { sent: true };
        }
        if (k.text) {
            if (!send("keypress", k.text.charCodeAt(0))) return { sent: true };
            if (insert(el, k.text)) return { sent: true };
            if (k.text === " ") {
                if (/^(BUTTON|SUMMARY)$/.test(el.tagName) || (el.tagName === "INPUT" && /^(checkbox|radio|button|submit|reset)$/.test(el.type))) el.click();
                else scrollFrom(el, 0, shift ? -page : page);
            }
            return { sent: true };
        }
        if (name === "Enter") {
            if (!send("keypress", 13)) return { sent: true };
            if (el.tagName === "TEXTAREA") insert(el, "\n");
            else if (el.isContentEditable) doc.execCommand("insertParagraph");
            else if (el.tagName === "INPUT" && el.form) {
                // Implicit submission: the form's default button, or the form itself.
                var submitter = el.form.querySelector("button:not([type]),button[type=submit],input[type=submit],input[type=image]");
                if (submitter) { if (!submitter.disabled) submitter.click(); }
                else if (el.form.requestSubmit) el.form.requestSubmit();
                else el.form.submit();
            } else if (/^(A|BUTTON|SUMMARY)$/.test(el.tagName)) el.click();
        } else if (name === "Tab") {
            var list = Array.prototype.filter.call(doc.querySelectorAll(FOCUSABLE), function (node) {
                return !node.disabled && node.tabIndex >= 0 && node.type !== "hidden" && node.getClientRects().length > 0;
            });
            var index = list.indexOf(el);
            var next = list.length ? list[index < 0 ? (shift ? list.length - 1 : 0) : (index + (shift ? -1 : 1) + list.length) % list.length] : null;
            if (next) {
                next.focus();
                if (editable(next) && next.select) try { next.select(); } catch (e) {}
            }
        } else if (name === "Backspace" || name === "Delete") {
            if (editable(el)) doc.execCommand(name === "Backspace" ? "delete" : "forwardDelete");
        } else if (/^Arrow/.test(name)) {
            var back = name === "ArrowLeft" || name === "ArrowUp", line = name === "ArrowUp" || name === "ArrowDown";
            if (el.tagName === "SELECT" && line) {
                var choice = el.selectedIndex + (back ? -1 : 1);
                if (choice >= 0 && choice < el.options.length) {
                    el.selectedIndex = choice;
                    el.dispatchEvent(new Event("input", { bubbles: true }));
                    el.dispatchEvent(new Event("change", { bubbles: true }));
                }
            } else if (editable(el) && !el.isContentEditable && !line) {
                var at2 = back ? Math.max(0, el.selectionStart - 1) : Math.min(el.value.length, el.selectionEnd + 1);
                try { el.setSelectionRange(at2, at2); } catch (e) {}
            } else if (editable(el)) {
                var sel = doc.getSelection();
                if (sel && sel.modify) sel.modify(shift ? "extend" : "move", back ? "backward" : "forward", line ? "line" : "character");
            } else {
                scrollFrom(el, line ? 0 : (back ? -40 : 40), line ? (back ? -40 : 40) : 0);
            }
        } else if (!editable(el) && (name === "PageDown" || name === "PageUp")) {
            scrollFrom(el, 0, name === "PageUp" ? -page : page);
        } else if (editable(el) && (name === "Home" || name === "End")) {
            // To the start or end of the line; with Shift, selecting the way there.
            var forward = name === "End";
            if (!el.isContentEditable && el.setSelectionRange) {
                var anchor = forward ? el.selectionStart : el.selectionEnd, edge = forward ? el.value.length : 0;
                if (el.tagName === "TEXTAREA") {
                    var at3 = forward ? el.selectionEnd : el.selectionStart;
                    edge = forward ? (el.value.indexOf("\n", at3) < 0 ? el.value.length : el.value.indexOf("\n", at3)) : el.value.lastIndexOf("\n", at3 - 1) + 1;
                }
                try {
                    if (shift) el.setSelectionRange(Math.min(anchor, edge), Math.max(anchor, edge), forward ? "forward" : "backward");
                    else el.setSelectionRange(edge, edge);
                } catch (e) {}
            } else {
                var sel2 = doc.getSelection();
                if (sel2 && sel2.modify) sel2.modify(shift ? "extend" : "move", forward ? "forward" : "backward", "lineboundary");
            }
        } else if (!editable(el) && (name === "Home" || name === "End")) {
            var win = doc.defaultView || window;
            win.scrollTo(win.scrollX, name === "Home" ? 0 : doc.documentElement.scrollHeight);
        }
        return { sent: true };
    }

    if (typeof args.text === "string") {
        insert(focused(), args.text);
        return { sent: true };
    }
    return { sent: false };
})"##;

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use crate::webview_js::tests::{page, run_here};

    const FORM: &str = r##"<body style="margin:0">
        <input id="a" style="position:absolute;left:10px;top:10px;width:200px;height:30px">
        <textarea id="t" style="position:absolute;left:10px;top:60px;width:200px;height:60px"></textarea>
        <form id="f" style="position:absolute;left:10px;top:140px" onsubmit="window.sent = (window.sent || 0) + 1; return false">
            <input id="q" style="width:200px;height:30px"><button id="go">Go</button>
        </form>
        <div id="box" style="position:absolute;left:300px;top:10px;width:200px;height:100px;overflow:auto"><div style="height:1000px"></div></div>
        <a id="link" href="#done" style="position:absolute;left:300px;top:150px;width:80px;height:30px;display:block">link</a>
        <select id="s" style="position:absolute;left:300px;top:200px"><option>one</option><option>two</option></select>
        <div id="log" style="position:absolute;left:300px;top:260px;width:100px;height:40px"></div>
        <script>
            window.seen = [];
            document.addEventListener("keydown", function (e) { window.lastKeyCode = e.keyCode; });
            ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "mouseover", "mouseenter"].forEach(function (type) {
                document.getElementById("log").addEventListener(type, function (e) { seen.push(type + (type === "click" ? e.detail : "")); });
            });
        </script>
    </body>"##;

    fn step(view: &webkit2gtk::WebView, args: Value) -> Value {
        run_here(view, &format!("({INPUT_FN})({args})")).expect("the step ran")
    }
    fn click(view: &webkit2gtk::WebView, x: f64, y: f64, count: u64) {
        step(view, json!({ "mouse": { "type": "mouseMoved", "x": x, "y": y, "button": "none" } }));
        for n in 1..=count {
            step(view, json!({ "mouse": { "type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": n } }));
            step(view, json!({ "mouse": { "type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": n } }));
        }
    }
    fn key(view: &webkit2gtk::WebView, name: &str) {
        for event in crate::pane::key_events(name) {
            step(view, json!({ "key": event }));
        }
    }
    fn eval(view: &webkit2gtk::WebView, script: &str) -> Value {
        run_here(view, script).expect("the script ran")
    }

    /// The pane's input in a real WebKitGTK page. On Linux, alone (GTK stays on
    /// the first thread that starts it): `cargo test --lib -- --exact
    /// pane_webkit::tests::script_input_drives_a_webkitgtk_page_like_a_person --include-ignored`.
    #[test]
    #[ignore = "needs a Linux desktop session"]
    fn script_input_drives_a_webkitgtk_page_like_a_person() {
        let (_window, view) = page(FORM);

        // A press focuses the field; text goes in at the caret; Backspace deletes.
        click(&view, 50.0, 25.0, 1);
        assert_eq!(eval(&view, "document.activeElement.id"), json!("a"));
        step(&view, json!({ "text": "hello" }));
        key(&view, "Backspace");
        assert_eq!(eval(&view, "document.getElementById('a').value"), json!("hell"));
        // A typed character comes with its keys.
        key(&view, "o");
        assert_eq!(eval(&view, "document.getElementById('a').value"), json!("hello"));
        // Home and End move the caret to the field's ends; a full stop is typed,
        // not taken for Delete (its character code is Delete's key).
        key(&view, "Home");
        key(&view, ".");
        key(&view, "End");
        key(&view, "!");
        assert_eq!(eval(&view, "document.getElementById('a').value"), json!(".hello!"));
        assert_eq!(eval(&view, "window.lastKeyCode"), json!(49));

        // Tab moves on to the next field.
        key(&view, "Tab");
        assert_eq!(eval(&view, "document.activeElement.id"), json!("t"));

        // Enter in a form's field submits the form through its button.
        click(&view, 50.0, 155.0, 1);
        step(&view, json!({ "text": "x" }));
        key(&view, "Enter");
        assert_eq!(eval(&view, "window.sent"), json!(1));

        // The wheel scrolls the box under the pointer.
        step(&view, json!({ "mouse": { "type": "mouseWheel", "x": 350.0, "y": 50.0, "deltaX": 0, "deltaY": 200 } }));
        assert_eq!(eval(&view, "document.getElementById('box').scrollTop"), json!(200));

        // A link follows its address.
        click(&view, 320.0, 160.0, 1);
        assert_eq!(eval(&view, "location.hash"), json!("#done"));

        // The arrow keys pick another option in a focused select.
        eval(&view, "document.getElementById('s').focus()");
        key(&view, "ArrowDown");
        assert_eq!(eval(&view, "document.getElementById('s').value"), json!("two"));

        // A double click arrives in a browser's order.
        click(&view, 320.0, 270.0, 2);
        assert_eq!(
            eval(&view, "seen.join(',')"),
            json!("mouseover,mouseenter,pointerdown,mousedown,pointerup,mouseup,click1,pointerdown,mousedown,pointerup,mouseup,click2,dblclick")
        );

        // Escape from a person parks the drive once; the next step goes through.
        eval(&view, "window.__horma_escape_at = Date.now() + 60000; 0");
        assert_eq!(step(&view, json!({ "text": "z" })), json!({ "person": true }));
        eval(&view, "window.__horma_escape_at = 0; 0");
        assert_eq!(step(&view, json!({ "text": "z" })), json!({ "sent": true }));
    }
}
