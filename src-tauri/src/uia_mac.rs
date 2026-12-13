//! Named controls on a Mac, through the Accessibility API - the same tree
//! VoiceOver reads.
//!
//! A window is the app's Accessibility window with the window server's id (the
//! "hwnd" here). Its controls come back by name, role and place like UI
//! Automation's on Windows, in the same words, and pressing goes through the
//! control's own action (AXPress, or selecting a row), so it needs no pointer
//! travel or picture. Places are screen points already, the desk's own units.
//!
//! Each element is read in one round trip (all its attributes at once): a big
//! window is thousands of elements, and one trip per attribute would be slow.
//! Chromium and Electron apps build their tree only once a client asks for it
//! (AXManualAccessibility), which this does; a game or a canvas answers with
//! nothing, and the caller falls back to looking and clicking by position.

use super::*;
use crate::desktop::win::{
    ax_app, ax_bool, ax_copy, ax_do, ax_set, ax_window, ax_window_id, cf_string, int_of,
    string_of, CFTypeRef, CGPoint, CGSize, Owned,
};
use std::ffi::c_void;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: CFTypeRef;
    static kCFTypeArrayCallBacks: c_void;
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFEqual(cf1: CFTypeRef, cf2: CFTypeRef) -> u8;
    fn CFGetTypeID(cf: CFTypeRef) -> usize;
    fn CFArrayGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    fn CFArrayCreate(allocator: CFTypeRef, values: *const CFTypeRef, count: isize, callbacks: *const c_void) -> CFTypeRef;
    fn CFArrayGetCount(array: CFTypeRef) -> isize;
    fn CFArrayGetValueAtIndex(array: CFTypeRef, index: isize) -> CFTypeRef;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> CFTypeRef;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXUIElementCopyMultipleAttributeValues(
        element: CFTypeRef,
        attributes: CFTypeRef,
        options: u32,
        values: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementCopyElementAtPosition(application: CFTypeRef, x: f32, y: f32, element: *mut CFTypeRef) -> i32;
    fn AXValueGetTypeID() -> usize;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> u8;
}

/// What is read off every element, in this order.
const ATTRIBUTES: [&str; 11] = [
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXIdentifier",
    "AXPosition",
    "AXSize",
    "AXEnabled",
    "AXChildren",
    "AXPlaceholderValue",
];
const ROLE: usize = 0;
const SUBROLE: usize = 1;
const TITLE: usize = 2;
const DESCRIPTION: usize = 3;
const VALUE: usize = 4;
const IDENTIFIER: usize = 5;
const POSITION: usize = 6;
const SIZE: usize = 7;
const ENABLED: usize = 8;
const CHILDREN: usize = 9;
const PLACEHOLDER: usize = 10;

const CG_POINT: u32 = 1; // kAXValueCGPointType
const CG_SIZE: u32 = 2; // kAXValueCGSizeType

/// A window with more than this is walked only this far: a huge list is the
/// first few hundred rows, not a hang.
const MAX_NODES: usize = 3000;
const MAX_CHILDREN: isize = 300;

const NOT_SHARED: &str = "that window's app does not share its controls (games and apps that draw \
    their own never do): use take_screenshot target \"screen\" and click by x/y instead";

/// The Mac's role names in the words the Windows side already uses, so the
/// model reads one vocabulary on every system. Anything else keeps its own.
pub(super) fn role_of(ax: &str, subrole: &str, parent: &str) -> String {
    let role = match ax {
        _ if subrole == "AXTabButton" => "tab",
        "AXRadioButton" if parent == "AXTabGroup" => "tab",
        "AXButton" | "AXMenuButton" | "AXDisclosureTriangle" | "AXColorWell" => "button",
        "AXCheckBox" => "checkbox",
        "AXRadioButton" => "radio",
        "AXPopUpButton" | "AXComboBox" => "combobox",
        "AXTextField" | "AXTextArea" | "AXDateField" | "AXTimeField" => "edit",
        "AXIncrementor" | "AXStepper" => "spinner",
        "AXLink" => "link",
        "AXMenuItem" | "AXMenuBarItem" => "menuitem",
        "AXMenu" => "menu",
        "AXMenuBar" => "menubar",
        "AXTabGroup" => "tabs",
        "AXRow" if parent == "AXOutline" => "treeitem",
        "AXRow" => "listitem",
        "AXCell" => "dataitem",
        "AXList" => "list",
        "AXOutline" => "tree",
        "AXTable" | "AXBrowser" => "table",
        "AXGrid" => "grid",
        "AXSlider" => "slider",
        "AXScrollBar" => "scrollbar",
        "AXValueIndicator" => "thumb",
        "AXProgressIndicator" | "AXBusyIndicator" | "AXLevelIndicator" => "progressbar",
        "AXStaticText" | "AXHeading" => "text",
        "AXWebArea" => "document",
        "AXImage" => "image",
        "AXToolbar" => "toolbar",
        "AXSplitter" => "separator",
        "AXHelpTag" => "tooltip",
        "AXColumn" => "header",
        "AXWindow" | "AXSheet" | "AXDrawer" => "window",
        "AXGroup" | "AXSplitGroup" | "AXScrollArea" | "AXLayoutArea" | "AXLayoutItem" | "AXRadioGroup"
        | "AXUnknown" => "pane",
        other => return other.trim_start_matches("AX").to_lowercase(),
    };
    role.to_string()
}

fn of_type(value: CFTypeRef, type_id: usize) -> bool {
    !value.is_null() && unsafe { CFGetTypeID(value) } == type_id
}

fn ax_value<T: Default>(value: CFTypeRef, kind: u32) -> Option<T> {
    if !of_type(value, unsafe { AXValueGetTypeID() }) {
        return None;
    }
    let mut out = T::default();
    (unsafe { AXValueGetValue(value, kind, &mut out as *mut T as *mut c_void) } != 0).then_some(out)
}

/// The text of the label a field names itself by, when it has no name of its own.
fn label_of(element: CFTypeRef) -> String {
    let Some(label) = ax_copy(element, "AXTitleUIElement") else {
        return String::new();
    };
    ax_copy(label.0, "AXValue")
        .map(|value| string_of(value.0))
        .filter(|text| !text.trim().is_empty())
        .or_else(|| ax_copy(label.0, "AXTitle").map(|title| string_of(title.0)))
        .unwrap_or_default()
}

/// One element, read.
struct Read {
    control: Control,
    ax_role: String,
    children: Vec<Owned>,
}

/// Reads elements, holding the list of attribute names it asks each one for.
struct Reader(Owned);

impl Reader {
    fn new() -> Result<Self> {
        let names: Vec<Owned> = ATTRIBUTES.iter().map(|name| cf_string(name)).collect();
        let raw: Vec<CFTypeRef> = names.iter().map(|name| name.0).collect();
        // The array keeps its own reference to each name.
        let array = unsafe {
            CFArrayCreate(std::ptr::null(), raw.as_ptr(), raw.len() as isize, &kCFTypeArrayCallBacks)
        };
        Owned::new(array).map(Self).ok_or_else(|| anyhow::anyhow!(NOT_SHARED))
    }

    /// One element's name, role, place and (when asked) children, in one trip.
    fn read(&self, element: CFTypeRef, parent_role: &str, with_children: bool) -> Option<Read> {
        let mut values: CFTypeRef = std::ptr::null();
        if unsafe { AXUIElementCopyMultipleAttributeValues(element, self.0 .0, 0, &mut values) } != 0 {
            return None;
        }
        let values = Owned::new(values)?;
        if unsafe { CFArrayGetCount(values.0) } < ATTRIBUTES.len() as isize {
            return None;
        }
        let get = |index: usize| unsafe { CFArrayGetValueAtIndex(values.0, index as isize) };
        let ax_role = string_of(get(ROLE));
        let role = role_of(&ax_role, &string_of(get(SUBROLE)), parent_role);
        let mut name = string_of(get(TITLE));
        if name.trim().is_empty() {
            name = string_of(get(DESCRIPTION));
        }
        if name.trim().is_empty() && role == "text" {
            name = string_of(get(VALUE));
        }
        if name.trim().is_empty() && matches!(role.as_str(), "edit" | "combobox" | "spinner" | "slider") {
            name = label_of(element);
            if name.trim().is_empty() {
                name = string_of(get(PLACEHOLDER));
            }
        }
        let origin: CGPoint = ax_value(get(POSITION), CG_POINT).unwrap_or_default();
        let size: CGSize = ax_value(get(SIZE), CG_SIZE).unwrap_or_default();
        let enabled = get(ENABLED);
        let enabled = !of_type(enabled, unsafe { CFBooleanGetTypeID() })
            || unsafe { CFBooleanGetValue(enabled) } != 0;
        let mut children = Vec::new();
        let list = get(CHILDREN);
        if with_children && of_type(list, unsafe { CFArrayGetTypeID() }) {
            let count = unsafe { CFArrayGetCount(list) }.min(MAX_CHILDREN);
            for index in 0..count {
                // The list holds the only reference; take one of our own.
                let child = unsafe { CFRetain(CFArrayGetValueAtIndex(list, index)) };
                children.extend(Owned::new(child));
            }
        }
        Some(Read {
            control: Control {
                name,
                role,
                automation_id: string_of(get(IDENTIFIER)),
                x: origin.x.round() as i32,
                y: origin.y.round() as i32,
                w: size.width.round() as i32,
                h: size.height.round() as i32,
                enabled,
            },
            ax_role,
            children,
        })
    }
}

pub(super) fn is_window_hung(hwnd: isize) -> bool {
    crate::desktop::is_window_hung(hwnd)
}

fn push_unique_root(roots: &mut Vec<Owned>, candidate: Owned) {
    if candidate.0.is_null() {
        return;
    }
    if roots
        .iter()
        .any(|existing| unsafe { CFEqual(existing.0, candidate.0) } != 0)
    {
        return;
    }
    roots.push(candidate);
}

fn ax_array_children(element: CFTypeRef, attr: &str, cap: isize) -> Vec<Owned> {
    let Some(list) = ax_copy(element, attr) else {
        return Vec::new();
    };
    if !of_type(list.0, unsafe { CFArrayGetTypeID() }) {
        return Vec::new();
    }
    let count = unsafe { CFArrayGetCount(list.0) }.min(cap);
    let mut out = Vec::with_capacity(count.max(0) as usize);
    for index in 0..count {
        let item = unsafe { CFRetain(CFArrayGetValueAtIndex(list.0, index)) };
        out.extend(Owned::new(item));
    }
    out
}

/// The window's open pop-ups, sheets and active menu-bar drop-downs (first,
/// since they are what the user just opened), followed by the main window.
fn roots_for(hwnd: isize) -> Result<Vec<Owned>> {
    let Some((pid, _, _)) = crate::desktop::window_identity(hwnd) else {
        bail!("that window is gone");
    };
    let app = ax_app(pid as i32).ok_or_else(|| anyhow::anyhow!(NOT_SHARED))?;
    // Chromium and Electron build their tree only for a client that asks.
    ax_set(app.0, "AXManualAccessibility", unsafe { kCFBooleanTrue });
    let main = ax_window(&app, hwnd as u32).ok_or_else(|| anyhow::anyhow!(NOT_SHARED))?;
    let mut roots = Vec::new();

    if let Some(menubar) = ax_copy(app.0, "AXMenuBar") {
        for bar_item in ax_array_children(menubar.0, "AXChildren", 20) {
            for sub in ax_array_children(bar_item.0, "AXChildren", 8) {
                let role = ax_copy(sub.0, "AXRole")
                    .map(|value| string_of(value.0))
                    .unwrap_or_default();
                if role == "AXMenu" && !ax_array_children(sub.0, "AXChildren", 1).is_empty() {
                    push_unique_root(&mut roots, sub);
                }
            }
        }
    }
    for sheet in ax_array_children(main.0, "AXSheets", 16) {
        push_unique_root(&mut roots, sheet);
    }
    for win in ax_array_children(app.0, "AXWindows", 32) {
        if ax_window_id(win.0) == Some(hwnd as u32) || unsafe { CFEqual(win.0, main.0) } != 0 {
            continue;
        }
        let role = ax_copy(win.0, "AXRole")
            .map(|value| string_of(value.0))
            .unwrap_or_default();
        let subrole = ax_copy(win.0, "AXSubrole")
            .map(|value| string_of(value.0))
            .unwrap_or_default();
        if is_mac_popup_window(&role, &subrole) {
            push_unique_root(&mut roots, win);
        }
    }
    push_unique_root(&mut roots, main);
    Ok(roots)
}

/// Every control under the window and its active pop-ups, using a shared `Reader`.
fn gather_with(reader: &Reader, hwnd: isize) -> Result<Vec<(Owned, Control)>> {
    let roots = roots_for(hwnd)?;
    let total_roots = roots.len();
    let mut out = Vec::new();
    let mut visited = 0usize;
    let mut main_read_ok = false;

    for (idx, root) in roots.into_iter().enumerate() {
        let is_main = idx + 1 == total_roots;
        let Some(top) = reader.read(root.0, "", true) else {
            continue;
        };
        if is_main {
            main_read_ok = true;
        }
        let mut pending: Vec<(Owned, String)> = top
            .children
            .into_iter()
            .rev()
            .map(|child| (child, top.ax_role.clone()))
            .collect();
        while let Some((element, parent_role)) = pending.pop() {
            visited += 1;
            if visited > MAX_NODES {
                break;
            }
            let Some(read) = reader.read(element.0, &parent_role, true) else {
                continue;
            };
            pending.extend(
                read.children
                    .into_iter()
                    .rev()
                    .map(|child| (child, read.ax_role.clone())),
            );
            if read.control.w > 1 && read.control.h > 1 {
                out.push((element, read.control));
            }
        }
        if visited > MAX_NODES {
            break;
        }
    }

    if !main_read_ok && out.is_empty() {
        bail!(NOT_SHARED);
    }
    Ok(out)
}

/// Every control in the window, in document order, with its element.
fn gather(hwnd: isize) -> Result<Vec<(Owned, Control)>> {
    let reader = Reader::new()?;
    gather_with(&reader, hwnd)
}

fn toggle_state(element: CFTypeRef) -> Option<&'static str> {
    let val = ax_copy(element, "AXValue")?;
    if let Some(on) = ax_bool(val.0) {
        return Some(if on { "toggled on" } else { "toggled off" });
    }
    match int_of(val.0) {
        Some(1) => Some("toggled on"),
        Some(0) => Some("toggled off"),
        Some(2) => Some("toggled"),
        _ => None,
    }
}

/// Press a control through its own action, or select it when it is a row.
fn press_element(element: CFTypeRef, role: &str) -> Option<&'static str> {
    if matches!(role, "edit" | "document" | "spinner") {
        return None;
    }
    if matches!(role, "listitem" | "treeitem" | "tab" | "radio")
        && ax_set(element, "AXSelected", unsafe { kCFBooleanTrue })
    {
        return Some("selected");
    }
    if ax_do(element, "AXPress") {
        return Some(match role {
            "checkbox" => toggle_state(element).unwrap_or("toggled"),
            "button" => toggle_state(element).unwrap_or("invoked"),
            "radio" | "tab" => "selected",
            "combobox" | "menu" => {
                match ax_copy(element, "AXExpanded").and_then(|value| ax_bool(value.0)) {
                    Some(true) => "expanded",
                    Some(false) => "collapsed",
                    None => "expanded",
                }
            }
            _ => "invoked",
        });
    }
    if !matches!(role, "listitem" | "treeitem" | "tab" | "radio")
        && ax_set(element, "AXSelected", unsafe { kCFBooleanTrue })
    {
        return Some("selected");
    }
    if !matches!(role, "listitem" | "treeitem") && ax_do(element, "AXOpen") {
        return Some("invoked");
    }
    None
}

fn grab_focus(element: CFTypeRef) -> bool {
    ax_set(element, "AXFocused", unsafe { kCFBooleanTrue })
}

fn on_worker<R: Send + 'static>(
    deadline: Duration,
    job: impl FnOnce() -> Result<R> + Send + 'static,
) -> Result<R> {
    let (tx, rx) = mpsc::channel();
    let given_up = spawn_worker("ax", move || {
        let _ = tx.send(job());
    })?;
    match rx.recv_timeout(deadline) {
        Ok(result) => result,
        Err(_) => {
            given_up.store(true, Ordering::SeqCst);
            bail!(
                "that window's control list did not answer in time - it may be busy or too \
                 large. Use take_screenshot target \"screen\" and click by x/y instead."
            )
        }
    }
}

pub fn list(hwnd: isize) -> Result<Vec<Control>> {
    on_worker_for("ax", hwnd, LIST_DEADLINE, move || {
        Ok(gather(hwnd)?.into_iter().map(|(_, control)| control).collect())
    })
}

/// The element under one point, climbing a few levels to the pressable
/// control it is part of.
fn hit_one(system: &Owned, reader: &Reader, x: i32, y: i32) -> Option<Hit> {
    let mut found: CFTypeRef = std::ptr::null();
    if unsafe { AXUIElementCopyElementAtPosition(system.0, x as f32, y as f32, &mut found) } != 0 {
        return None;
    }
    let mut current = Owned::new(found)?;
    let first = reader.read(current.0, "", false)?.control;
    for _ in 0..4 {
        let control = reader.read(current.0, "", false)?.control;
        if pressable(&control.role) && control.w > 1 && control.h > 1 {
            return Some(Hit { control, pressable: true });
        }
        match ax_copy(current.0, "AXParent") {
            Some(parent) => current = parent,
            None => break,
        }
    }
    Some(Hit { control: first, pressable: false })
}

pub fn hits(points: Vec<(i32, i32)>) -> Result<Vec<Option<Hit>>> {
    on_worker(HIT_DEADLINE, move || {
        let system = Owned::new(unsafe { AXUIElementCreateSystemWide() })
            .ok_or_else(|| anyhow::anyhow!("no Accessibility here"))?;
        unsafe { AXUIElementSetMessagingTimeout(system.0, 0.3) };
        let reader = Reader::new()?;
        Ok(points.into_iter().map(|(x, y)| hit_one(&system, &reader, x, y)).collect())
    })
}

pub fn press(hwnd: isize, want: String, role: Option<String>) -> Result<(Control, Pressed)> {
    let (slot, timed_out) = acquire_hwnd_slot(hwnd)?;
    // As on Windows: the control as soon as it is found, then how the press
    // went. A press that opens a modal sheet may not answer until it closes.
    let (found_tx, found_rx) = mpsc::channel::<Control>();
    let (done_tx, done_rx) = mpsc::channel::<Result<Pressed>>();
    let given_up = spawn_worker("ax-press", move || {
        let _slot = slot;
        let outcome = (|| -> Result<Pressed> {
            let all = gather(hwnd)?;
            let controls: Vec<Control> = all.iter().map(|(_, c)| c.clone()).collect();
            let Some((index, control)) = best(&controls, &want, role.as_deref(), false) else {
                return Err(no_match_for(&want, role.as_deref(), &controls));
            };
            let role_found = control.role.clone();
            let _ = found_tx.send(control.clone());
            still_wanted()?;
            Ok(match press_element(all[index].0 .0, &role_found) {
                Some(how) => Pressed::Done { how, pending: false },
                None => Pressed::NeedsMouse,
            })
        })();
        let _ = done_tx.send(outcome);
    })?;
    let control = match found_rx.recv_timeout(LIST_DEADLINE) {
        Ok(control) => control,
        Err(_) => {
            given_up.store(true, Ordering::SeqCst);
            mark_hwnd_wedged(hwnd, &timed_out);
            return match done_rx.try_recv() {
                Ok(Err(error)) => Err(error),
                _ => bail!(
                    "that window's control list did not answer in time. Use \
                     take_screenshot target \"screen\" and click by x/y instead."
                ),
            };
        }
    };
    match done_rx.recv_timeout(ACT_DEADLINE) {
        Ok(Ok(pressed)) => Ok((control, pressed)),
        Ok(Err(error)) => Err(error),
        Err(_) => Ok((control, Pressed::Done { how: "invoked", pending: true })),
    }
}

/// Press a run of named controls on one window using a single worker and cached AX walks.
pub fn press_batch(
    hwnd: isize,
    steps: Vec<BatchPressStep>,
    cancel: Arc<AtomicBool>,
) -> std::result::Result<Vec<BatchPressOutcome>, BatchStepError> {
    run_press_batch(
        "ax-batch",
        hwnd,
        steps,
        cancel,
        Reader::new,
        |reader, target| gather_with(reader, target),
        |_, element, role| press_element(element.0, role),
    )
}

pub fn set_text(hwnd: isize, want: String, role: Option<String>, text: String) -> Result<(Control, bool)> {
    on_worker_for("ax", hwnd, LIST_DEADLINE, move || {
        let all = gather(hwnd)?;
        let controls: Vec<Control> = all.iter().map(|(_, c)| c.clone()).collect();
        let Some((index, control)) = best(&controls, &want, role.as_deref(), true) else {
            return Err(no_match_for(&want, role.as_deref(), &controls));
        };
        let element = all[index].0 .0;
        still_wanted()?;
        grab_focus(element);
        // Only plain fields are set whole; a document is typed into at its caret.
        if matches!(control.role.as_str(), "edit" | "combobox") && ax_set(element, "AXValue", cf_string(&text).0) {
            return Ok((control.clone(), true));
        }
        Ok((control.clone(), false))
    })
}

pub fn focus(hwnd: isize, want: String, role: Option<String>) -> Result<Control> {
    on_worker_for("ax", hwnd, LIST_DEADLINE, move || {
        let all = gather(hwnd)?;
        let controls: Vec<Control> = all.iter().map(|(_, c)| c.clone()).collect();
        let Some((index, control)) = best(&controls, &want, role.as_deref(), true) else {
            return Err(no_match_for(&want, role.as_deref(), &controls));
        };
        still_wanted()?;
        if !grab_focus(all[index].0 .0) {
            bail!("\"{}\" would not take the keyboard focus: click it instead", control.name.trim());
        }
        Ok(control.clone())
    })
}

