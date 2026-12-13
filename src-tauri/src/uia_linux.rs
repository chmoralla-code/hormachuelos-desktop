//! Named controls on Linux, through the desktop's accessibility service
//! (AT-SPI) - the same tree a screen reader reads, over D-Bus.
//!
//! A window is found by its process and title: the app with that process on
//! the accessibility bus, then the frame with that title. Its controls come
//! back by name, role and place like UI Automation's on Windows, and pressing
//! goes through the control's own action (or its list's selection), so no
//! pointer travel or picture is needed. Places are read relative to the window
//! and moved onto the desk by the window's own corner, which is right for GTK
//! 3 and 4, Qt and browsers alike.
//!
//! An app that does not join the accessibility bus (some only do once a
//! screen reader asks, games and canvases never) answers with a plain way out:
//! look at the screen and click by position.

use super::*;
use dbus::arg::{prop_cast, PropMap};
use dbus::blocking::Connection;
use dbus::Path;

type Node = (String, Path<'static>);

const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
const COMPONENT: &str = "org.a11y.atspi.Component";
const ACTION: &str = "org.a11y.atspi.Action";
const EDITABLE_TEXT: &str = "org.a11y.atspi.EditableText";
const SELECTION: &str = "org.a11y.atspi.Selection";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
/// One call to one app. A hung app costs this, not the whole deadline.
const CALL: Duration = Duration::from_millis(800);
/// Places on the desk vs relative to the app's own window.
const SCREEN_COORDS: u32 = 0;
const WINDOW_COORDS: u32 = 1;
/// AT-SPI state bits (`AtspiStateType` in atspi-constants.h).
const CHECKED: u32 = 4;
const ENABLED: u32 = 8;
const EXPANDED: u32 = 10;
const PRESSED: u32 = 20;
const SENSITIVE: u32 = 24;
const SHOWING: u32 = 25;
/// A window with more than this is walked only this far: a huge list is the
/// first few hundred rows, not a hang.
const MAX_NODES: usize = 3000;
const MAX_CHILDREN: usize = 300;

const NO_SERVICE: &str = "named controls need the desktop's accessibility service (AT-SPI), \
    which did not answer: look at the screen and click by position instead";
const NOT_SHARED: &str = "that window's app does not share its controls (it may only do so once \
    accessibility is on, or it draws its own): use take_screenshot target \"screen\" and click \
    by x/y instead";

fn bus() -> Result<Connection> {
    let session = Connection::new_session().map_err(|_| anyhow::anyhow!(NO_SERVICE))?;
    let (address,): (String,) = session
        .with_proxy("org.a11y.Bus", "/org/a11y/bus", CALL)
        .method_call("org.a11y.Bus", "GetAddress", ())
        .map_err(|_| anyhow::anyhow!(NO_SERVICE))?;
    let mut channel =
        dbus::channel::Channel::open_private(&address).map_err(|_| anyhow::anyhow!(NO_SERVICE))?;
    channel.register().map_err(|_| anyhow::anyhow!(NO_SERVICE))?;
    Ok(Connection::from(channel))
}

fn call<R: dbus::arg::ReadAll, A: dbus::arg::AppendAll>(
    conn: &Connection,
    node: &Node,
    interface: &str,
    method: &str,
    args: A,
) -> std::result::Result<R, dbus::Error> {
    conn.with_proxy(node.0.as_str(), node.1.clone(), CALL)
        .method_call(interface, method, args)
}

fn children(conn: &Connection, node: &Node) -> Vec<Node> {
    call::<(Vec<Node>,), _>(conn, node, ACCESSIBLE, "GetChildren", ())
        .map(|(list,)| list)
        .unwrap_or_default()
}

fn name_of(conn: &Connection, node: &Node) -> String {
    call::<(dbus::arg::Variant<String>,), _>(conn, node, PROPERTIES, "Get", (ACCESSIBLE, "Name"))
        .map(|(name,)| name.0)
        .unwrap_or_default()
}

fn states(conn: &Connection, node: &Node) -> Vec<u32> {
    call::<(Vec<u32>,), _>(conn, node, ACCESSIBLE, "GetState", ())
        .map(|(words,)| words)
        .unwrap_or_default()
}

fn has(words: &[u32], bit: u32) -> bool {
    words
        .get((bit / 32) as usize)
        .is_some_and(|word| word & (1 << (bit % 32)) != 0)
}

/// The text of the label a field is "labelled by": GTK 3 leaves a field's own
/// name empty and names it only through its label.
fn label_of(conn: &Connection, node: &Node) -> String {
    const LABELLED_BY: u32 = 2;
    call::<(Vec<(u32, Vec<Node>)>,), _>(conn, node, ACCESSIBLE, "GetRelationSet", ())
        .ok()
        .and_then(|(relations,)| {
            relations
                .into_iter()
                .find(|(kind, _)| *kind == LABELLED_BY)
                .and_then(|(_, targets)| targets.into_iter().next())
        })
        .map(|label| name_of(conn, &label))
        .unwrap_or_default()
}

fn interfaces(conn: &Connection, node: &Node) -> Vec<String> {
    call::<(Vec<String>,), _>(conn, node, ACCESSIBLE, "GetInterfaces", ())
        .map(|(list,)| list)
        .unwrap_or_default()
}

/// AT-SPI's role names in the words the Windows side already uses, so the
/// model reads one vocabulary on every system. Anything else keeps its own.
pub(super) fn role_of(atspi: &str) -> String {
    let role = match atspi {
        "push button" | "toggle button" | "button" | "push button menu" => "button",
        "check box" => "checkbox",
        "radio button" => "radio",
        "combo box" => "combobox",
        "text" | "text box" | "entry" | "password text" | "editbar" => "edit",
        "spin button" => "spinner",
        "link" => "link",
        "menu item" | "check menu item" | "radio menu item" | "tearoff menu item" => "menuitem",
        "menu" => "menu",
        "menu bar" => "menubar",
        "page tab" => "tab",
        "page tab list" => "tabs",
        "list item" => "listitem",
        "list" | "list box" => "list",
        "tree item" => "treeitem",
        "tree" | "tree table" => "tree",
        "table cell" => "dataitem",
        "table" => "table",
        "table column header" | "column header" | "table row header" | "row header" => "headeritem",
        "slider" => "slider",
        "scroll bar" => "scrollbar",
        "progress bar" => "progressbar",
        "label" | "static" | "caption" | "heading" | "paragraph" => "text",
        "document web" | "document frame" | "document text" | "terminal" => "document",
        "image" | "icon" => "image",
        "tool bar" => "toolbar",
        "status bar" => "statusbar",
        "tool tip" => "tooltip",
        "separator" => "separator",
        "frame" | "window" | "dialog" | "alert" | "file chooser" => "window",
        "panel" | "filler" | "section" | "grouping" | "form" | "scroll pane" | "viewport"
        | "layered pane" | "root pane" | "split pane" | "internal frame" => "pane",
        other => other,
    };
    role.to_string()
}

pub(super) fn is_window_hung(hwnd: isize) -> bool {
    crate::desktop::is_window_hung(hwnd)
}

fn raw_role_of(conn: &Connection, node: &Node) -> String {
    call::<(String,), _>(conn, node, ACCESSIBLE, "GetRoleName", ())
        .map(|(role,)| role)
        .unwrap_or_default()
}

/// The main frame plus any showing sibling dialogs, pop-ups or menus on the
/// accessibility bus for this X window (pop-ups first, main frame last).
fn frames_for(conn: &Connection, hwnd: isize) -> Result<Vec<(Node, (i32, i32), u32)>> {
    let Some((pid, title, origin)) = crate::desktop::window_identity(hwnd) else {
        bail!("that window is gone");
    };
    let registry: Node = (
        "org.a11y.atspi.Registry".into(),
        Path::from("/org/a11y/atspi/accessible/root"),
    );
    let apps = children(conn, &registry);
    if apps.is_empty() {
        bail!(NO_SERVICE);
    }
    let daemon = conn.with_proxy("org.freedesktop.DBus", "/org/freedesktop/DBus", CALL);
    let me = std::process::id();
    let (mut mine, mut others) = (Vec::new(), Vec::new());
    for app in apps {
        let owner: std::result::Result<(u32,), _> =
            daemon.method_call("org.freedesktop.DBus", "GetConnectionUnixProcessID", (app.0.as_str(),));
        match owner.map(|(owner,)| owner) {
            // The software's own windows are never driven, whatever the title.
            Ok(owner) if owner == me => {}
            Ok(owner) if pid != 0 && owner == pid => mine.push(app),
            _ => others.push(app),
        }
    }
    let frames: Vec<(Node, String, String)> = mine
        .iter()
        .flat_map(|app| children(conn, app))
        .map(|frame| {
            let name = name_of(conn, &frame);
            let role = raw_role_of(conn, &frame);
            (frame, role, name)
        })
        .collect();
    let main_frame = frames
        .iter()
        .find(|(_, _, name)| name.trim() == title.trim())
        .map(|(frame, _, _)| frame.clone())
        .or_else(|| match frames.as_slice() {
            [(frame, _, _)] => Some(frame.clone()),
            _ => None,
        });
    if let Some(main) = main_frame {
        let mut out = Vec::new();
        for (frame, role, name) in frames {
            if frame == main {
                continue;
            }
            if is_linux_popup_window(&role, &name) && has(&states(conn, &frame), SHOWING) {
                out.push((frame, (0, 0), SCREEN_COORDS));
            }
        }
        out.push((main, origin, WINDOW_COORDS));
        return Ok(out);
    }
    if !title.trim().is_empty() {
        // Only a title no other window shares: with two, typing would go to
        // whichever came first, perhaps a password into the wrong app.
        let same: Vec<Node> = others
            .iter()
            .flat_map(|app| children(conn, app))
            .filter(|frame| name_of(conn, frame).trim() == title.trim())
            .take(2)
            .collect();
        if let [frame] = same.as_slice() {
            return Ok(vec![(frame.clone(), origin, WINDOW_COORDS)]);
        }
    }
    bail!(NOT_SHARED)
}

/// The main accessibility frame for this X window and its desk corner.
fn frame_for(conn: &Connection, hwnd: isize) -> Result<(Node, (i32, i32))> {
    let roots = frames_for(conn, hwnd)?;
    let (main, origin, _) = roots
        .into_iter()
        .last()
        .ok_or_else(|| anyhow::anyhow!(NOT_SHARED))?;
    Ok((main, origin))
}

/// A node as a control, placed on the desk from `coord_type` and `origin`;
/// None when it has no size on screen.
fn control_of(
    conn: &Connection,
    node: &Node,
    words: &[u32],
    props: &PropMap,
    (ox, oy): (i32, i32),
    coord_type: u32,
) -> Option<Control> {
    let role = call::<(String,), _>(conn, node, ACCESSIBLE, "GetRoleName", ())
        .map(|(role,)| role_of(&role))
        .unwrap_or_default();
    let ((x, y, w, h),) =
        call::<((i32, i32, i32, i32),), _>(conn, node, COMPONENT, "GetExtents", (coord_type,))
            .ok()?;
    if w <= 1 || h <= 1 {
        return None;
    }
    let mut name = prop_cast::<String>(props, "Name").cloned().unwrap_or_default();
    if name.trim().is_empty() && matches!(role.as_str(), "edit" | "combobox" | "spinner" | "slider") {
        name = label_of(conn, node);
    }
    Some(Control {
        name,
        role,
        automation_id: prop_cast::<String>(props, "AccessibleId").cloned().unwrap_or_default(),
        x: x + ox,
        y: y + oy,
        w,
        h,
        enabled: has(words, ENABLED) || has(words, SENSITIVE),
    })
}

fn read(conn: &Connection, node: &Node, origin: (i32, i32)) -> Option<Control> {
    let (props,) = call::<(PropMap,), _>(conn, node, PROPERTIES, "GetAll", (ACCESSIBLE,)).ok()?;
    control_of(conn, node, &states(conn, node), &props, origin, WINDOW_COORDS)
}

fn parent_of(conn: &Connection, node: &Node) -> Option<Node> {
    call::<(dbus::arg::Variant<Node>,), _>(conn, node, PROPERTIES, "Get", (ACCESSIBLE, "Parent"))
        .ok()
        .map(|(parent,)| parent.0)
        .filter(|parent| !is_null(parent))
}

/// AT-SPI's "nothing here".
fn is_null(node: &Node) -> bool {
    &*node.1 == "/org/a11y/atspi/null"
}

/// The deepest node under a desk point in this frame, then up to three levels
/// above it to the pressable control it is part of (a button's own label).
fn hit_one(conn: &Connection, frame: &Node, origin: (i32, i32), x: i32, y: i32) -> Option<Hit> {
    let at = (x - origin.0, y - origin.1, WINDOW_COORDS);
    let mut node = frame.clone();
    for _ in 0..40 {
        match call::<(Node,), _>(conn, &node, COMPONENT, "GetAccessibleAtPoint", at) {
            Ok((below,)) if !is_null(&below) && below != node => node = below,
            _ => break,
        }
    }
    if node == *frame {
        return None;
    }
    let first = read(conn, &node, origin)?;
    let mut control = Some(first.clone());
    for _ in 0..4 {
        if let Some(control) = control.filter(|control| pressable(&control.role)) {
            return Some(Hit { control, pressable: true });
        }
        match parent_of(conn, &node) {
            Some(parent) if parent != *frame => node = parent,
            _ => break,
        }
        control = read(conn, &node, origin);
    }
    Some(Hit { control: first, pressable: false })
}

/// Every control on a showing part of the frame and its active sibling pop-ups,
/// in document order, with the node it came from and the node above it.
fn gather(conn: &Connection, hwnd: isize) -> Result<Vec<(Node, Node, Control)>> {
    let roots = frames_for(conn, hwnd)?;
    let mut out = Vec::new();
    let mut visited = 0usize;
    for (frame, origin, coord_type) in roots {
        let mut pending: Vec<(Node, Node)> = children(conn, &frame)
            .into_iter()
            .rev()
            .map(|child| (child, frame.clone()))
            .collect();
        while let Some((node, parent)) = pending.pop() {
            visited += 1;
            if visited > MAX_NODES {
                break;
            }
            let words = states(conn, &node);
            if !has(&words, SHOWING) {
                continue;
            }
            let Ok((props,)) =
                call::<(PropMap,), _>(conn, &node, PROPERTIES, "GetAll", (ACCESSIBLE,))
            else {
                continue;
            };
            if let Some(control) = control_of(conn, &node, &words, &props, origin, coord_type) {
                out.push((node.clone(), parent.clone(), control));
            }
            if prop_cast::<i32>(&props, "ChildCount").copied().unwrap_or(0) > 0 {
                let below: Vec<Node> =
                    children(conn, &node).into_iter().take(MAX_CHILDREN).collect();
                pending.extend(below.into_iter().rev().map(|child| (child, node.clone())));
            }
        }
        if visited > MAX_NODES {
            break;
        }
    }
    Ok(out)
}

/// Press a control in the order a person's click means: list/tree/tab/radio
/// rows select first, toggle/expand states read back after acting, and file
/// rows do not fire "activate/open" on a single click.
fn press_node(conn: &Connection, node: &Node, parent: &Node, role: &str) -> Option<&'static str> {
    if matches!(role, "edit" | "document" | "spinner") {
        return None;
    }
    let select_in_parent = || -> Option<&'static str> {
        if interfaces(conn, parent).iter().any(|name| name == SELECTION) {
            if let Ok((index,)) = call::<(i32,), _>(conn, node, ACCESSIBLE, "GetIndexInParent", ())
            {
                if let Ok((true,)) =
                    call::<(bool,), _>(conn, parent, SELECTION, "SelectChild", (index,))
                {
                    return Some("selected");
                }
            }
        }
        None
    };
    if matches!(role, "listitem" | "treeitem" | "tab" | "radio") {
        if let Some(how) = select_in_parent() {
            return Some(how);
        }
    }
    let offered = interfaces(conn, node);
    if offered.iter().any(|name| name == ACTION) {
        let action = call::<(String,), _>(conn, node, ACTION, "GetName", (0i32,))
            .map(|(name,)| name.to_lowercase())
            .unwrap_or_default();
        let skip_row_open = matches!(role, "listitem" | "treeitem")
            && (action.contains("activate") || action.contains("open"));
        if !skip_row_open {
            if let Ok((true,)) = call::<(bool,), _>(conn, node, ACTION, "DoAction", (0i32,)) {
                return Some(if role == "checkbox" || action.contains("toggle") {
                    let after = states(conn, node);
                    if has(&after, CHECKED) || has(&after, PRESSED) {
                        "toggled on"
                    } else {
                        "toggled off"
                    }
                } else if action.contains("expand") || matches!(role, "combobox" | "menu") {
                    let after = states(conn, node);
                    if has(&after, EXPANDED) {
                        "expanded"
                    } else {
                        "collapsed"
                    }
                } else if action.contains("select") {
                    "selected"
                } else if role == "button" {
                    let after = states(conn, node);
                    if has(&after, CHECKED) || has(&after, PRESSED) {
                        "toggled on"
                    } else {
                        "invoked"
                    }
                } else {
                    "invoked"
                });
            }
        }
    }
    if !matches!(role, "listitem" | "treeitem" | "tab" | "radio") {
        return select_in_parent();
    }
    None
}

fn grab_focus(conn: &Connection, node: &Node) -> bool {
    matches!(call::<(bool,), _>(conn, node, COMPONENT, "GrabFocus", ()), Ok((true,)))
}

fn on_worker<R: Send + 'static>(
    deadline: Duration,
    job: impl FnOnce() -> Result<R> + Send + 'static,
) -> Result<R> {
    let (tx, rx) = mpsc::channel();
    let given_up = spawn_worker("atspi", move || {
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
    on_worker_for("atspi", hwnd, LIST_DEADLINE, move || {
        Ok(gather(&bus()?, hwnd)?.into_iter().map(|(_, _, control)| control).collect())
    })
}

pub fn hits(points: Vec<(i32, i32)>) -> Result<Vec<Option<Hit>>> {
    on_worker(HIT_DEADLINE, move || {
        let conn = bus()?;
        // Nearby points mostly share a window: find its frame once.
        let mut frames: HashMap<isize, Option<(Node, (i32, i32))>> = HashMap::new();
        Ok(points
            .into_iter()
            .map(|(x, y)| {
                let hwnd = crate::desktop::window_at(x, y)?;
                let (frame, origin) = frames
                    .entry(hwnd)
                    .or_insert_with(|| frame_for(&conn, hwnd).ok())
                    .clone()?;
                hit_one(&conn, &frame, origin, x, y)
            })
            .collect())
    })
}

pub fn press(hwnd: isize, want: String, role: Option<String>) -> Result<(Control, Pressed)> {
    let (slot, timed_out) = acquire_hwnd_slot(hwnd)?;
    // As on Windows: the control as soon as it is found, then how the press
    // went. An action that opens a modal dialog may not answer until it closes.
    let (found_tx, found_rx) = mpsc::channel::<Control>();
    let (done_tx, done_rx) = mpsc::channel::<Result<Pressed>>();
    let given_up = spawn_worker("atspi-press", move || {
        let _slot = slot;
        let outcome = (|| -> Result<Pressed> {
            let conn = bus()?;
            let all = gather(&conn, hwnd)?;
            let controls: Vec<Control> = all.iter().map(|(_, _, c)| c.clone()).collect();
            let Some((index, control)) = best(&controls, &want, role.as_deref(), false) else {
                return Err(no_match_for(&want, role.as_deref(), &controls));
            };
            let role_found = control.role.clone();
            let _ = found_tx.send(control.clone());
            still_wanted()?;
            let (node, parent, _) = &all[index];
            Ok(match press_node(&conn, node, parent, &role_found) {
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

/// Press a run of named controls on one window using a single worker and cached AT-SPI walks.
pub fn press_batch(
    hwnd: isize,
    steps: Vec<BatchPressStep>,
    cancel: Arc<AtomicBool>,
) -> std::result::Result<Vec<BatchPressOutcome>, BatchStepError> {
    run_press_batch(
        "atspi-batch",
        hwnd,
        steps,
        cancel,
        bus,
        |conn, target| {
            Ok(gather(conn, target)?
                .into_iter()
                .map(|(node, parent, control)| ((node, parent), control))
                .collect())
        },
        |conn, (node, parent), role| press_node(conn, node, parent, role),
    )
}

pub fn set_text(hwnd: isize, want: String, role: Option<String>, text: String) -> Result<(Control, bool)> {
    on_worker_for("atspi", hwnd, LIST_DEADLINE, move || {
        let conn = bus()?;
        let all = gather(&conn, hwnd)?;
        let controls: Vec<Control> = all.iter().map(|(_, _, c)| c.clone()).collect();
        let Some((index, control)) = best(&controls, &want, role.as_deref(), true) else {
            return Err(no_match_for(&want, role.as_deref(), &controls));
        };
        let node = &all[index].0;
        still_wanted()?;
        grab_focus(&conn, node);
        // Only plain fields are set whole; a document is typed into at its caret.
        let settable = matches!(control.role.as_str(), "edit" | "combobox");
        if settable && interfaces(&conn, node).iter().any(|name| name == EDITABLE_TEXT) {
            if let Ok((true,)) = call::<(bool,), _>(&conn, node, EDITABLE_TEXT, "SetTextContents", (text.as_str(),)) {
                return Ok((control.clone(), true));
            }
        }
        Ok((control.clone(), false))
    })
}

pub fn focus(hwnd: isize, want: String, role: Option<String>) -> Result<Control> {
    on_worker_for("atspi", hwnd, LIST_DEADLINE, move || {
        let conn = bus()?;
        let all = gather(&conn, hwnd)?;
        let controls: Vec<Control> = all.iter().map(|(_, _, c)| c.clone()).collect();
        let Some((index, control)) = best(&controls, &want, role.as_deref(), true) else {
            return Err(no_match_for(&want, role.as_deref(), &controls));
        };
        still_wanted()?;
        if !grab_focus(&conn, &all[index].0) {
            bail!("\"{}\" would not take the keyboard focus: click it instead", control.name.trim());
        }
        Ok(control.clone())
    })
}

