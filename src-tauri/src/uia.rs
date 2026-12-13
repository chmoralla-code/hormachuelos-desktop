//! Named controls on any window, through Windows UI Automation (on Linux
//! through AT-SPI, in uia_linux.rs; on a Mac through Accessibility, in
//! uia_mac.rs).
//!
//! The screenshot loop is slow for one reason: every click costs a picture, a
//! trip to the model, and the model reading coordinates off pixels. Most of the
//! buttons, menus, tabs and fields on a Windows desktop already say what they
//! are through the accessibility tree, so this module asks the window instead
//! of looking at it: `list` returns the controls a window holds by name, role
//! and place, and `press` / `set_text` / `focus` act on one of them by name.
//!
//! Where the control supports it, pressing goes through its own automation
//! pattern (Invoke, Toggle, Select, Expand, the legacy default action), which
//! needs no pointer travel, no picture and no coordinate mapping - and works
//! on a window that sits behind another one. When a control offers none of
//! those, the caller gets its centre and presses it with the real mouse.
//!
//! Canvas apps, games and custom-drawn windows expose little or nothing here;
//! for those the screenshot path stays the way in.
//!
//! COM objects never leave the worker thread that made them: each call runs on
//! a short-lived thread of its own with a deadline, so a window that hangs its
//! accessibility tree (or a button whose Invoke opens a modal dialog and blocks
//! until it closes) can never hang the agent.

use anyhow::{bail, Result};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

thread_local! {
    /// On a worker thread: the flag its caller sets once it stops waiting.
    static GIVEN_UP: std::cell::RefCell<Option<Arc<AtomicBool>>> = const { std::cell::RefCell::new(None) };
}

/// Start a worker whose caller may stop waiting for it: the caller sets the
/// returned flag then, and `still_wanted` reads it on the worker.
fn spawn_worker(name: &str, job: impl FnOnce() + Send + 'static) -> Result<Arc<AtomicBool>> {
    let given_up = Arc::new(AtomicBool::new(false));
    let flag = given_up.clone();
    std::thread::Builder::new().name(name.into()).spawn(move || {
        GIVEN_UP.with(|cell| *cell.borrow_mut() = Some(flag));
        job();
    })?;
    Ok(given_up)
}

/// Checked on a worker right before it presses, fills or moves the focus: a
/// slow window must not have it act after its caller gave up (the model was
/// told to click by position instead) or after the stop key ended the run.
fn still_wanted() -> Result<()> {
    let given_up = GIVEN_UP.with(|cell| cell.borrow().as_ref().is_some_and(|flag| flag.load(Ordering::SeqCst)));
    if given_up || !crate::desktop::engaged() {
        bail!("stopped before acting: the run was stopped, or finding the control took too long");
    }
    Ok(())
}

/// How long listing a window's controls may take. A large browser page can
/// hold thousands of elements; past this the call gives up instead of hanging.
const LIST_DEADLINE: Duration = Duration::from_millis(5_000);
/// How long an action may run after its control was found. An Invoke that
/// opens a modal dialog does not return until the dialog closes, so running
/// past this means "it worked and something is now waiting on the user".
const ACT_DEADLINE: Duration = Duration::from_millis(1_500);

/// One control on a window, in desk pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Control {
    pub name: String,
    pub role: String,
    pub automation_id: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub enabled: bool,
}

impl Control {
    pub fn center(&self) -> (f64, f64) {
        (
            self.x as f64 + self.w as f64 / 2.0,
            self.y as f64 + self.h as f64 / 2.0,
        )
    }
}

/// What pressing a control came to.
#[derive(Clone, Debug, PartialEq)]
pub enum Pressed {
    /// Done through the control's own automation pattern, named by `how`.
    /// `pending` means the call was still running at the deadline - the usual
    /// sign of a modal dialog it opened.
    Done { how: &'static str, pending: bool },
    /// No pattern would do it: press it with the real mouse at its centre.
    NeedsMouse,
}

/// One step in a [`press_batch`] UI Automation click sequence.
#[derive(Clone, Debug, PartialEq)]
pub struct BatchPressStep {
    pub want: String,
    pub role: Option<String>,
}

/// Outcome of one step inside [`press_batch`].
#[derive(Clone, Debug, PartialEq)]
pub enum BatchPressOutcome {
    Done {
        control: Control,
        how: &'static str,
        pending: bool,
    },
    NeedsMouse {
        control: Control,
    },
}

/// Error returned when a [`press_batch`] step fails mid-sequence, preserving earlier steps.
#[derive(Debug)]
pub struct BatchStepError {
    pub completed: Vec<BatchPressOutcome>,
    pub step_index: usize,
    pub error: anyhow::Error,
}

/// Plain words for a UIA control type id.
pub fn role_name(id: i32) -> &'static str {
    match id {
        50000 => "button",
        50001 => "calendar",
        50002 => "checkbox",
        50003 => "combobox",
        50004 => "edit",
        50005 => "link",
        50006 => "image",
        50007 => "listitem",
        50008 => "list",
        50009 => "menu",
        50010 => "menubar",
        50011 => "menuitem",
        50012 => "progressbar",
        50013 => "radio",
        50014 => "scrollbar",
        50015 => "slider",
        50016 => "spinner",
        50017 => "statusbar",
        50018 => "tabs",
        50019 => "tab",
        50020 => "text",
        50021 => "toolbar",
        50022 => "tooltip",
        50023 => "tree",
        50024 => "treeitem",
        50025 => "custom",
        50026 => "group",
        50027 => "thumb",
        50028 => "grid",
        50029 => "dataitem",
        50030 => "document",
        50031 => "splitbutton",
        50032 => "window",
        50033 => "pane",
        50034 => "header",
        50035 => "headeritem",
        50036 => "table",
        50037 => "titlebar",
        50038 => "separator",
        50039 => "semanticzoom",
        50040 => "appbar",
        _ => "control",
    }
}

/// Roles a person clicks: between two controls with the same name, these win.
fn pressable(role: &str) -> bool {
    matches!(
        role,
        "button"
            | "splitbutton"
            | "link"
            | "menuitem"
            | "tab"
            | "listitem"
            | "treeitem"
            | "checkbox"
            | "radio"
            | "combobox"
            | "dataitem"
            | "headeritem"
    )
}

/// What sits under one screen point: the pressable control it belongs to (a
/// link's text belongs to its link), or the bare element when nothing above it
/// is pressable.
#[derive(Clone, Debug)]
pub struct Hit {
    pub control: Control,
    pub pressable: bool,
}

/// Roles where any point inside is a deliberate place to click - a caret in a
/// field, a spot on a slider - so a click there is never moved.
pub fn takes_any_point(role: &str) -> bool {
    matches!(role, "edit" | "combobox" | "slider" | "spinner" | "scrollbar" | "thumb")
}

/// How long the look under a click may take before the click goes ahead as aimed.
const HIT_DEADLINE: Duration = Duration::from_millis(700);

/// Roles that take typing.
fn typeable(role: &str) -> bool {
    matches!(role, "edit" | "combobox" | "document")
}

/// Whether a control is worth listing. Unnamed layout containers are noise
/// that would drown the handful of controls the model is looking for.
pub fn worth_listing(control: &Control) -> bool {
    if control.w <= 1 || control.h <= 1 {
        return false;
    }
    let named = !control.name.trim().is_empty();
    match control.role.as_str() {
        "pane" | "group" | "custom" | "separator" | "thumb" | "scrollbar" | "image"
        | "titlebar" | "window" | "menubar" | "toolbar" | "statusbar" | "list" | "tree"
        | "tabs" | "table" | "grid" | "header" => named && control.role != "separator",
        "text" => named,
        "edit" | "combobox" | "checkbox" | "radio" | "slider" | "spinner" | "document" => true,
        _ => named || !control.automation_id.is_empty(),
    }
}

/// How well a control answers to a name the model gave, 0 for not at all.
///
/// Names are matched the way a person says them: case does not matter, the
/// whole name beats its start, a whole word beats a fragment, and the id a
/// developer gave the control counts too. `role` narrows the field when given.
pub fn score(control: &Control, want: &str, role: Option<&str>, for_typing: bool) -> i32 {
    let want = want.trim().to_lowercase();
    if want.is_empty() {
        return 0;
    }
    if let Some(role) = role.map(|text| text.trim().to_lowercase()).filter(|text| !text.is_empty()) {
        if control.role != role && !control.role.contains(&role) {
            return 0;
        }
    }
    let name = control.name.trim().to_lowercase();
    let id = control.automation_id.trim().to_lowercase();
    let whole_word = name
        .split(|ch: char| !ch.is_alphanumeric())
        .any(|word| !word.is_empty() && word == want);
    let mut score = if name == want {
        100
    } else if !id.is_empty() && id == want {
        95
    } else if name.starts_with(&want) {
        80
    } else if whole_word {
        72
    } else if name.contains(&want) {
        60
    } else if !id.is_empty() && id.contains(&want) {
        40
    } else {
        0
    };
    if score == 0 {
        return 0;
    }
    if for_typing {
        if typeable(&control.role) {
            score += 12;
        }
    } else if matches!(
        control.role.as_str(),
        "button"
            | "menuitem"
            | "checkbox"
            | "radio"
            | "tab"
            | "link"
            | "combobox"
            | "splitbutton"
    ) {
        score += if role.is_none() { 12 } else { 8 };
    } else if pressable(&control.role) {
        score += 8;
    }
    if !control.enabled {
        score -= 30;
    }
    score.max(1)
}

/// The best control for a name, or None. Ties go to the one listed first,
/// which is document order: top of the window before bottom.
pub fn best<'a>(
    controls: &'a [Control],
    want: &str,
    role: Option<&str>,
    for_typing: bool,
) -> Option<(usize, &'a Control)> {
    let mut top: Option<(i32, usize)> = None;
    for (index, control) in controls.iter().enumerate() {
        let points = score(control, want, role, for_typing);
        if points > 0 && top.map(|(best, _)| points > best).unwrap_or(true) {
            top = Some((points, index));
        }
    }
    top.map(|(_, index)| (index, &controls[index]))
}

/// A short, readable line per control: what the model reads instead of a
/// picture.
pub fn describe(control: &Control) -> String {
    let mut line = format!("{} \"{}\"", control.role, control.name.trim());
    if control.name.trim().is_empty() && !control.automation_id.is_empty() {
        line = format!("{} (id {})", control.role, control.automation_id);
    }
    if !control.enabled {
        line.push_str(" [disabled]");
    }
    line
}

pub fn no_match(want: &str, controls: &[Control]) -> anyhow::Error {
    no_match_for(want, None, controls)
}

pub fn no_match_for(want: &str, role: Option<&str>, controls: &[Control]) -> anyhow::Error {
    if let Some(wanted_role) = role.map(str::trim).filter(|text| !text.is_empty()) {
        if let Some((_, other)) = best(controls, want, None, false) {
            return anyhow::anyhow!(
                "no control named \"{want}\" with role \"{wanted_role}\" in that window - found \"{}\" with role \"{}\". Omit role or pass role: \"{}\".",
                other.name.trim(),
                other.role,
                other.role
            );
        }
    }
    let sample = controls
        .iter()
        .filter(|control| worth_listing(control) && !control.name.trim().is_empty())
        .take(12)
        .map(|control| format!("\"{}\"", control.name.trim()))
        .collect::<Vec<_>>()
        .join(", ");
    if sample.is_empty() {
        anyhow::anyhow!(
            "no control named \"{want}\" - this window exposes no named controls (a canvas, game \
             or custom-drawn app). Use take_screenshot target \"screen\" and click by x/y instead."
        )
    } else {
        anyhow::anyhow!(
            "no control named \"{want}\" in that window. Some it does have: {sample}. Call \
             desktop_find to see them all, or look with take_screenshot."
        )
    }
}

#[derive(Default)]
struct HwndBusyState {
    active: usize,
    wedged: bool,
    cooldown_until: Option<Instant>,
}

static BUSY_HWNDS: LazyLock<Mutex<HashMap<isize, HwndBusyState>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

const WEDGED_COOLDOWN: Duration = Duration::from_secs(10);

fn acquire_hwnd_slot_in(
    map: &mut HashMap<isize, HwndBusyState>,
    hwnd: isize,
    hung: bool,
    now: Instant,
) -> Result<()> {
    if hung {
        bail!(
            "that window is not responding; use take_screenshot target \"screen\" and click by x/y instead."
        );
    }
    if let Some(state) = map.get(&hwnd) {
        let in_cooldown = state.cooldown_until.is_some_and(|until| now < until);
        if (state.wedged && state.active > 0) || in_cooldown {
            bail!(
                "that window's control list previously timed out and is still busy — skipping duplicate UIA scan to keep it from freezing; use take_screenshot target \"screen\" and click by x/y instead."
            );
        }
    }
    let state = map.entry(hwnd).or_default();
    state.active += 1;
    Ok(())
}

fn mark_hwnd_wedged_in(map: &mut HashMap<isize, HwndBusyState>, hwnd: isize, now: Instant) {
    let state = map.entry(hwnd).or_default();
    state.wedged = true;
    state.cooldown_until = Some(now + WEDGED_COOLDOWN);
}

fn release_hwnd_slot_in(
    map: &mut HashMap<isize, HwndBusyState>,
    hwnd: isize,
    timed_out: bool,
    now: Instant,
) {
    let remove = if let Some(entry) = map.get_mut(&hwnd) {
        entry.active = entry.active.saturating_sub(1);
        if entry.active == 0 && !timed_out {
            entry.wedged = false;
        }
        entry.active == 0
            && !entry.wedged
            && entry
                .cooldown_until
                .is_none_or(|until| now >= until)
    } else {
        false
    };
    if remove {
        map.remove(&hwnd);
    }
}

struct HwndWorkerSlot {
    hwnd: isize,
    timed_out: Arc<AtomicBool>,
}

impl Drop for HwndWorkerSlot {
    fn drop(&mut self) {
        let mut map = BUSY_HWNDS.lock().unwrap();
        release_hwnd_slot_in(
            &mut map,
            self.hwnd,
            self.timed_out.load(Ordering::SeqCst),
            Instant::now(),
        );
    }
}

fn acquire_hwnd_slot(hwnd: isize) -> Result<(HwndWorkerSlot, Arc<AtomicBool>)> {
    let hung = imp::is_window_hung(hwnd);
    let mut map = BUSY_HWNDS.lock().unwrap();
    acquire_hwnd_slot_in(&mut map, hwnd, hung, Instant::now())?;
    let timed_out = Arc::new(AtomicBool::new(false));
    Ok((
        HwndWorkerSlot {
            hwnd,
            timed_out: timed_out.clone(),
        },
        timed_out,
    ))
}

fn mark_hwnd_wedged(hwnd: isize, timed_out: &AtomicBool) {
    timed_out.store(true, Ordering::SeqCst);
    let mut map = BUSY_HWNDS.lock().unwrap();
    mark_hwnd_wedged_in(&mut map, hwnd, Instant::now());
}

fn on_worker_for<R: Send + 'static>(
    worker_name: &'static str,
    hwnd: isize,
    deadline: Duration,
    job: impl FnOnce() -> Result<R> + Send + 'static,
) -> Result<R> {
    let (slot, timed_out) = acquire_hwnd_slot(hwnd)?;
    let (tx, rx) = mpsc::channel();
    let given_up = spawn_worker(worker_name, move || {
        let _slot = slot;
        let _ = tx.send(job());
    })?;
    match rx.recv_timeout(deadline) {
        Ok(result) => result,
        Err(_) => {
            given_up.store(true, Ordering::SeqCst);
            mark_hwnd_wedged(hwnd, &timed_out);
            bail!(
                "that window's control list did not answer in time - it may be busy or too \
                 large. Use take_screenshot target \"screen\" and click by x/y instead."
            )
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn is_mac_popup_window(role: &str, subrole: &str) -> bool {
    matches!(role, "AXPopover" | "AXSheet" | "AXMenu")
        || matches!(
            subrole,
            "AXDialog" | "AXSystemDialog" | "AXFloatingWindow" | "AXUnknown"
        )
}

#[cfg(any(target_os = "linux", test))]
fn is_linux_popup_window(role: &str, name: &str) -> bool {
    matches!(
        role,
        "dialog" | "alert" | "file chooser" | "menu" | "popup menu" | "window"
    ) || (role == "frame" && name.trim().is_empty())
}

fn still_wanted_with(is_engaged: &impl Fn() -> bool) -> Result<()> {
    let given_up = GIVEN_UP.with(|cell| {
        cell.borrow()
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::SeqCst))
    });
    if given_up || !is_engaged() {
        bail!("stopped before acting: the run was stopped, or finding the control took too long");
    }
    Ok(())
}

fn run_press_batch<S, E>(
    worker_name: &'static str,
    hwnd: isize,
    steps: Vec<BatchPressStep>,
    cancel: Arc<AtomicBool>,
    init: impl FnOnce() -> Result<S> + Send + 'static,
    gather_fn: impl Fn(&S, isize) -> Result<Vec<(E, Control)>> + Send + 'static,
    press_fn: impl Fn(&S, &E, &str) -> Option<&'static str> + Send + 'static,
) -> std::result::Result<Vec<BatchPressOutcome>, BatchStepError> {
    run_press_batch_with(
        worker_name,
        hwnd,
        steps,
        cancel,
        init,
        gather_fn,
        press_fn,
        crate::desktop::engaged,
    )
}

fn run_press_batch_with<S, E>(
    worker_name: &'static str,
    hwnd: isize,
    steps: Vec<BatchPressStep>,
    cancel: Arc<AtomicBool>,
    init: impl FnOnce() -> Result<S> + Send + 'static,
    gather_fn: impl Fn(&S, isize) -> Result<Vec<(E, Control)>> + Send + 'static,
    press_fn: impl Fn(&S, &E, &str) -> Option<&'static str> + Send + 'static,
    is_engaged: impl Fn() -> bool + Send + 'static,
) -> std::result::Result<Vec<BatchPressOutcome>, BatchStepError> {
    let total = steps.len();
    if total == 0 {
        return Ok(Vec::new());
    }
    let (slot, timed_out) = match acquire_hwnd_slot(hwnd) {
        Ok(pair) => pair,
        Err(error) => {
            return Err(BatchStepError {
                completed: Vec::new(),
                step_index: 0,
                error,
            });
        }
    };
    let (found_tx, found_rx) = mpsc::channel::<Result<Control>>();
    let (done_tx, done_rx) = mpsc::channel::<Result<Pressed>>();
    let worker_cancel = cancel.clone();
    let Ok(given_up) = spawn_worker(worker_name, move || {
        let _slot = slot;
        let state = match init() {
            Ok(s) => s,
            Err(err) => {
                let _ = found_tx.send(Err(err));
                return;
            }
        };
        let split = |items: Vec<(E, Control)>| {
            let mut els = Vec::with_capacity(items.len());
            let mut ctrls = Vec::with_capacity(items.len());
            for (el, ctrl) in items {
                els.push(el);
                ctrls.push(ctrl);
            }
            (els, ctrls)
        };
        let (mut elements, mut controls) = match gather_fn(&state, hwnd) {
            Ok(items) => split(items),
            Err(err) => {
                let _ = found_tx.send(Err(err));
                return;
            }
        };
        let check_cancel = || -> Result<()> {
            still_wanted_with(&is_engaged)?;
            if worker_cancel.load(Ordering::SeqCst) {
                bail!("cancelled");
            }
            Ok(())
        };
        for (idx, step) in steps.into_iter().enumerate() {
            if let Err(err) = check_cancel() {
                let _ = found_tx.send(Err(err));
                return;
            }
            let mut refreshed = false;
            let mut match_idx = best(&controls, &step.want, step.role.as_deref(), false).map(|(i, _)| i);
            if match_idx.is_none() {
                refreshed = true;
                if let Ok(items) = gather_fn(&state, hwnd) {
                    (elements, controls) = split(items);
                    match_idx =
                        best(&controls, &step.want, step.role.as_deref(), false).map(|(i, _)| i);
                }
            }
            if match_idx.is_none() {
                std::thread::sleep(Duration::from_millis(250));
                if let Err(err) = check_cancel() {
                    let _ = found_tx.send(Err(err));
                    return;
                }
                if let Ok(items) = gather_fn(&state, hwnd) {
                    (elements, controls) = split(items);
                    match_idx =
                        best(&controls, &step.want, step.role.as_deref(), false).map(|(i, _)| i);
                }
            }
            let Some(ctrl_idx) = match_idx else {
                let _ = found_tx.send(Err(no_match_for(&step.want, step.role.as_deref(), &controls)));
                return;
            };
            let control = controls[ctrl_idx].clone();
            let role_found = control.role.clone();
            let _ = found_tx.send(Ok(control));
            if let Err(err) = check_cancel() {
                let _ = done_tx.send(Err(err));
                return;
            }
            let mut pressed = press_fn(&state, &elements[ctrl_idx], &role_found);
            if pressed.is_none()
                && !refreshed
                && !matches!(role_found.as_str(), "edit" | "document" | "spinner")
            {
                if let Ok(items) = gather_fn(&state, hwnd) {
                    (elements, controls) = split(items);
                    if let Some((fresh_idx, fresh_ctrl)) =
                        best(&controls, &step.want, step.role.as_deref(), false)
                    {
                        let fresh_role = fresh_ctrl.role.clone();
                        pressed = press_fn(&state, &elements[fresh_idx], &fresh_role);
                    }
                }
            }
            match pressed {
                Some(how) => {
                    let _ = done_tx.send(Ok(Pressed::Done { how, pending: false }));
                    if idx + 1 < total {
                        // Brief pace keeps rapid consecutive invokes in order.
                        std::thread::sleep(Duration::from_millis(15));
                    }
                }
                None => {
                    let _ = done_tx.send(Ok(Pressed::NeedsMouse));
                    return;
                }
            }
        }
    }) else {
        return Err(BatchStepError {
            completed: Vec::new(),
            step_index: 0,
            error: anyhow::anyhow!("could not start UI automation worker"),
        });
    };

    let mut completed = Vec::with_capacity(total);
    for step_index in 0..total {
        if cancel.load(Ordering::SeqCst) {
            given_up.store(true, Ordering::SeqCst);
            return Err(BatchStepError {
                completed,
                step_index,
                error: anyhow::anyhow!("cancelled"),
            });
        }
        let control = match found_rx.recv_timeout(LIST_DEADLINE) {
            Ok(Ok(control)) => control,
            Ok(Err(error)) => {
                given_up.store(true, Ordering::SeqCst);
                return Err(BatchStepError {
                    completed,
                    step_index,
                    error,
                });
            }
            Err(_) => {
                given_up.store(true, Ordering::SeqCst);
                mark_hwnd_wedged(hwnd, &timed_out);
                let error = match done_rx.try_recv() {
                    Ok(Err(error)) => error,
                    _ => anyhow::anyhow!(
                        "that window's control list did not answer in time. Use \
                         take_screenshot target \"screen\" and click by x/y instead."
                    ),
                };
                return Err(BatchStepError {
                    completed,
                    step_index,
                    error,
                });
            }
        };
        match done_rx.recv_timeout(ACT_DEADLINE) {
            Ok(Ok(Pressed::Done { how, pending })) => {
                completed.push(BatchPressOutcome::Done {
                    control,
                    how,
                    pending,
                });
            }
            Ok(Ok(Pressed::NeedsMouse)) => {
                completed.push(BatchPressOutcome::NeedsMouse { control });
                break;
            }
            Ok(Err(error)) => {
                given_up.store(true, Ordering::SeqCst);
                return Err(BatchStepError {
                    completed,
                    step_index,
                    error,
                });
            }
            Err(_) => {
                given_up.store(true, Ordering::SeqCst);
                completed.push(BatchPressOutcome::Done {
                    control,
                    how: "invoked",
                    pending: true,
                });
                break;
            }
        }
    }
    Ok(completed)
}

// ── Windows ─────────────────────────────────────────────────────────────────

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::{Interface, BSTR};
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, ExpandCollapseState_Collapsed, ExpandCollapseState_PartiallyExpanded,
        IUIAutomation, IUIAutomationElement, IUIAutomationExpandCollapsePattern,
        IUIAutomationTreeWalker,
        IUIAutomationInvokePattern, IUIAutomationLegacyIAccessiblePattern,
        IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
        IUIAutomationValuePattern, ToggleState_Off, ToggleState_On, TreeScope_Children,
        UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ControlTypePropertyId,
        UIA_ExpandCollapsePatternId, UIA_InvokePatternId, UIA_IsEnabledPropertyId,
        UIA_IsOffscreenPropertyId, UIA_LegacyIAccessiblePatternId, UIA_NamePropertyId,
        UIA_PATTERN_ID, UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
    };

    pub(super) fn is_window_hung(hwnd: isize) -> bool {
        use windows::Win32::Foundation::{GetLastError, ERROR_TIMEOUT, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_NULL,
        };
        if hwnd == 0 {
            return false;
        }
        let answered = unsafe {
            SendMessageTimeoutW(
                HWND(hwnd as *mut core::ffi::c_void),
                WM_NULL,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                500,
                None,
            )
        };
        answered.0 == 0 && unsafe { GetLastError() } == ERROR_TIMEOUT
    }

    /// COM for one worker thread, released when the thread is done with it.
    struct ComScope(bool);

    impl ComScope {
        fn enter() -> Self {
            // S_FALSE ("already initialised") still needs its matching
            // uninitialise; a mode clash does not, and still leaves COM usable.
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            ComScope(hr.is_ok())
        }
    }

    impl Drop for ComScope {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    /// The window's pop-ups that live in top-level windows of their own: windows
    /// it owns, and the "PopupHost" a WinUI 3 app (the new Paint) puts every
    /// drop-down and flyout in. A walk of the main window alone never found
    /// "Solid fill" or a colour swatch (Nov 23 Paint test).
    fn popups_of(hwnd: isize) -> Vec<isize> {
        use windows::core::BOOL;
        use windows::Win32::Foundation::LPARAM;
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindow, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
            GW_OWNER,
        };
        struct Search {
            main: HWND,
            pid: u32,
            found: Vec<isize>,
        }
        unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
            let search = unsafe { &mut *(data.0 as *mut Search) };
            if window == search.main || !unsafe { IsWindowVisible(window) }.as_bool() {
                return BOOL(1);
            }
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
            if pid != search.pid {
                return BOOL(1);
            }
            let owned = unsafe { GetWindow(window, GW_OWNER) }.ok() == Some(search.main);
            let mut title = [0u16; 16];
            let length = unsafe { GetWindowTextW(window, &mut title) }.max(0) as usize;
            if owned || String::from_utf16_lossy(&title[..length]) == "PopupHost" {
                search.found.push(window.0 as isize);
            }
            BOOL(1)
        }
        let main = HWND(hwnd as *mut core::ffi::c_void);
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(main, Some(&mut pid)) };
        if pid == 0 {
            return Vec::new();
        }
        let mut search = Search { main, pid, found: Vec::new() };
        let _ = unsafe { EnumWindows(Some(visit), LPARAM(&mut search as *mut _ as isize)) };
        search
            .found
            .into_iter()
            .filter(|popup| !is_window_hung(*popup))
            .collect()
    }

    /// Every control under a window and its open pop-ups (pop-ups first: they
    /// are what the user just opened), each with the element it came from, using
    /// an existing `IUIAutomation` instance so a batch walks once inside a single COM session.
    fn gather_with(
        automation: &IUIAutomation,
        hwnd: isize,
    ) -> Result<Vec<(IUIAutomationElement, Control)>> {
        let mut out = Vec::new();
        for popup in popups_of(hwnd) {
            if let Ok(found) = walk(automation, popup) {
                out.extend(found);
            }
        }
        out.extend(walk(automation, hwnd)?);
        Ok(out)
    }

    /// Items read from one list, grid, tree or table. Paint's "Custom colors"
    /// grid hands out empty slots without end (Nov 30 probe: 15,000+ in 30 s).
    const LIST_ITEMS: usize = 300;

    /// Every control under one window, each with the element it came from.
    ///
    /// Walked one level at a time, never in one Descendants search: a single
    /// FindAll makes the app build the whole tree in one call on its UI thread,
    /// and Paint's endless colour grid then hangs Paint for good ("Not
    /// Responding" with Edit colors open, Nov 23 and 30). Lists are read item by
    /// item up to `LIST_ITEMS`, and the walk stops once its caller gave up.
    fn walk(
        automation: &IUIAutomation,
        hwnd: isize,
    ) -> Result<Vec<(IUIAutomationElement, Control)>> {
        unsafe {
            let root = automation.ElementFromHandle(HWND(hwnd as *mut core::ffi::c_void))?;
            let cache = automation.CreateCacheRequest()?;
            for property in [
                UIA_NamePropertyId,
                UIA_ControlTypePropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_AutomationIdPropertyId,
                UIA_IsOffscreenPropertyId,
            ] {
                cache.AddProperty(property)?;
            }
            let control_view = automation.ControlViewCondition()?;
            let walker = automation.ControlViewWalker()?;
            let given_up = || GIVEN_UP.with(|cell| cell.borrow().as_ref().is_some_and(|flag| flag.load(Ordering::SeqCst)));
            let mut found: Vec<IUIAutomationElement> = Vec::new();
            let mut pending = vec![(root, true)];
            while let Some((parent, is_root)) = pending.pop() {
                if given_up() {
                    break;
                }
                if !is_root {
                    found.push(parent.clone());
                }
                let kind = parent.CachedControlType().or_else(|_| parent.CurrentControlType()).map(|id| id.0).unwrap_or(0);
                let mut children = Vec::new();
                if matches!(kind, 50008 | 50023 | 50028 | 50036) {
                    // list, tree, data grid, table: may be virtualised without end
                    let mut next = walker.GetFirstChildElementBuildCache(&parent, &cache).ok();
                    while let Some(child) = next {
                        if children.len() >= LIST_ITEMS || given_up() {
                            break;
                        }
                        next = walker.GetNextSiblingElementBuildCache(&child, &cache).ok();
                        children.push(child);
                    }
                } else if let Ok(list) = parent.FindAllBuildCache(TreeScope_Children, &control_view, &cache) {
                    for index in 0..list.Length().unwrap_or(0) {
                        if let Ok(child) = list.GetElement(index) {
                            children.push(child);
                        }
                    }
                }
                // reversed so the stack pops them in tree order, as FindAll gave them
                for child in children.into_iter().rev() {
                    pending.push((child, false));
                }
            }
            let mut out = Vec::with_capacity(found.len());
            for element in found {
                if element
                    .CachedIsOffscreen()
                    .map(|flag| flag.as_bool())
                    .unwrap_or(false)
                {
                    continue;
                }
                let Ok(rect) = element.CachedBoundingRectangle() else {
                    continue;
                };
                let control = Control {
                    name: element
                        .CachedName()
                        .map(|text| text.to_string())
                        .unwrap_or_default(),
                    role: role_name(element.CachedControlType().map(|id| id.0).unwrap_or(0))
                        .to_string(),
                    automation_id: element
                        .CachedAutomationId()
                        .map(|text| text.to_string())
                        .unwrap_or_default(),
                    x: rect.left,
                    y: rect.top,
                    w: rect.right - rect.left,
                    h: rect.bottom - rect.top,
                    enabled: element
                        .CachedIsEnabled()
                        .map(|flag| flag.as_bool())
                        .unwrap_or(true),
                };
                if control.w <= 1 || control.h <= 1 {
                    continue;
                }
                out.push((element, control));
            }
            Ok(out)
        }
    }

    fn gather(hwnd: isize) -> Result<Vec<(IUIAutomationElement, Control)>> {
        let automation: IUIAutomation =
            unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }?;
        gather_with(&automation, hwnd)
    }

    fn pattern<T: Interface>(element: &IUIAutomationElement, id: UIA_PATTERN_ID) -> Option<T> {
        unsafe { element.GetCurrentPatternAs::<T>(id) }.ok()
    }

    /// Press a control through the first pattern it supports, in the order a
    /// person's click would mean: for item rows (`listitem`, `treeitem`, `tabitem`,
    /// `radio`), select first so clicking a file in Explorer selects it instead of
    /// invoking Open; otherwise invoke a button, toggle a checkbox/shape button
    /// (reporting on/off state), expand/collapse a dropdown, and avoid silent no-op
    /// legacy default actions on list/tree items by falling back to a real click.
    fn press_element(element: &IUIAutomationElement, role: &str) -> Option<&'static str> {
        unsafe {
            if matches!(role, "listitem" | "treeitem" | "tabitem" | "radio") {
                if let Some(select) =
                    pattern::<IUIAutomationSelectionItemPattern>(element, UIA_SelectionItemPatternId)
                {
                    if select.Select().is_ok() {
                        return Some("selected");
                    }
                }
            }
            if let Some(invoke) = pattern::<IUIAutomationInvokePattern>(element, UIA_InvokePatternId) {
                if invoke.Invoke().is_ok() {
                    return Some("invoked");
                }
            }
            if let Some(toggle) = pattern::<IUIAutomationTogglePattern>(element, UIA_TogglePatternId) {
                if toggle.Toggle().is_ok() {
                    return Some(match toggle.CurrentToggleState().ok() {
                        Some(state) if state == ToggleState_On => "toggled on",
                        Some(state) if state == ToggleState_Off => "toggled off",
                        _ => "toggled",
                    });
                }
            }
            if !matches!(role, "listitem" | "treeitem" | "tabitem" | "radio") {
                if let Some(select) =
                    pattern::<IUIAutomationSelectionItemPattern>(element, UIA_SelectionItemPatternId)
                {
                    if select.Select().is_ok() {
                        return Some("selected");
                    }
                }
            }
            if let Some(expand) =
                pattern::<IUIAutomationExpandCollapsePattern>(element, UIA_ExpandCollapsePatternId)
            {
                let state = expand.CurrentExpandCollapseState().ok();
                let opening = matches!(
                    state,
                    Some(ExpandCollapseState_Collapsed) | Some(ExpandCollapseState_PartiallyExpanded)
                );
                let done = if opening { expand.Expand() } else { expand.Collapse() };
                if done.is_ok() {
                    return Some(if opening { "expanded" } else { "collapsed" });
                }
            }
            if !matches!(role, "listitem" | "treeitem") {
                if let Some(legacy) = pattern::<IUIAutomationLegacyIAccessiblePattern>(
                    element,
                    UIA_LegacyIAccessiblePatternId,
                ) {
                    let has_action = legacy
                        .CurrentDefaultAction()
                        .map(|text| !text.is_empty())
                        .unwrap_or(false);
                    if has_action && legacy.DoDefaultAction().is_ok() {
                        return Some("default action");
                    }
                }
            }
            None
        }
    }

    /// Run `job` on a worker thread of its own, with COM up, and wait at most
    /// `deadline` for it.
    fn on_worker<R: Send + 'static>(
        deadline: Duration,
        job: impl FnOnce() -> Result<R> + Send + 'static,
    ) -> Result<R> {
        let (tx, rx) = mpsc::channel();
        let given_up = spawn_worker("uia", move || {
            let _com = ComScope::enter();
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

    fn on_worker_for<R: Send + 'static>(
        hwnd: isize,
        deadline: Duration,
        job: impl FnOnce() -> Result<R> + Send + 'static,
    ) -> Result<R> {
        super::on_worker_for("uia", hwnd, deadline, move || {
            let _com = ComScope::enter();
            job()
        })
    }

    /// One element's control, read live (a single element needs no cache).
    fn read(element: &IUIAutomationElement) -> Option<Control> {
        unsafe {
            let rect = element.CurrentBoundingRectangle().ok()?;
            Some(Control {
                name: element.CurrentName().map(|text| text.to_string()).unwrap_or_default(),
                role: role_name(element.CurrentControlType().map(|id| id.0).unwrap_or(0))
                    .to_string(),
                automation_id: element
                    .CurrentAutomationId()
                    .map(|text| text.to_string())
                    .unwrap_or_default(),
                x: rect.left,
                y: rect.top,
                w: rect.right - rect.left,
                h: rect.bottom - rect.top,
                enabled: element.CurrentIsEnabled().map(|flag| flag.as_bool()).unwrap_or(true),
            })
        }
    }

    /// The element under one point, climbing a few levels to the pressable
    /// control it is part of.
    fn hit_one(automation: &IUIAutomation, walker: &IUIAutomationTreeWalker, x: i32, y: i32) -> Option<Hit> {
        unsafe {
            let element = automation.ElementFromPoint(POINT { x, y }).ok()?;
            let first = read(&element)?;
            let mut current = element;
            for _ in 0..4 {
                let control = read(&current)?;
                if pressable(&control.role) && control.w > 1 && control.h > 1 {
                    return Some(Hit { control, pressable: true });
                }
                match walker.GetParentElement(&current) {
                    Ok(parent) => current = parent,
                    Err(_) => break,
                }
            }
            Some(Hit { control: first, pressable: false })
        }
    }

    pub fn hits(points: Vec<(i32, i32)>) -> Result<Vec<Option<Hit>>> {
        on_worker(HIT_DEADLINE, move || unsafe {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
            let walker = automation.ControlViewWalker()?;
            Ok(points
                .into_iter()
                .map(|(x, y)| hit_one(&automation, &walker, x, y))
                .collect())
        })
    }

    pub fn list(hwnd: isize) -> Result<Vec<Control>> {
        on_worker_for(hwnd, LIST_DEADLINE, move || {
            Ok(gather(hwnd)?.into_iter().map(|(_, control)| control).collect())
        })
    }

    pub fn press(hwnd: isize, want: String, role: Option<String>) -> Result<(Control, Pressed)> {
        let (slot, timed_out) = acquire_hwnd_slot(hwnd)?;
        // Two answers come back: the control as soon as it is found, then how
        // the press went. A press that outlives its deadline was still sent -
        // a button that opens a modal dialog blocks its Invoke until the
        // dialog closes - so a found control with no final answer is a success.
        let (found_tx, found_rx) = mpsc::channel::<Control>();
        let (done_tx, done_rx) = mpsc::channel::<Result<Pressed>>();
        let given_up = spawn_worker("uia-press", move || {
            let _slot = slot;
            let _com = ComScope::enter();
            let outcome = (|| -> Result<Pressed> {
                let all = gather(hwnd)?;
                let controls: Vec<Control> = all.iter().map(|(_, c)| c.clone()).collect();
                let Some((index, control)) = best(&controls, &want, role.as_deref(), false)
                else {
                    return Err(no_match_for(&want, role.as_deref(), &controls));
                };
                let role_found = control.role.clone();
                let _ = found_tx.send(control.clone());
                still_wanted()?;
                Ok(match press_element(&all[index].0, &role_found) {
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
                // No control came back: either the search failed (its error is
                // waiting) or the window did not answer at all.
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

    /// Fields drop in order: `automation` releases before `ComScope` calls `CoUninitialize`.
    struct WindowsBatch {
        automation: IUIAutomation,
        _com: ComScope,
    }

    /// Press a run of named controls on one window using a single worker, one COM initialization,
    /// and one cached UIA walk (re-gathering only if a dynamic control is missing or stale).
    pub fn press_batch(
        hwnd: isize,
        steps: Vec<BatchPressStep>,
        cancel: Arc<AtomicBool>,
    ) -> std::result::Result<Vec<BatchPressOutcome>, BatchStepError> {
        run_press_batch(
            "uia-batch",
            hwnd,
            steps,
            cancel,
            || {
                let com = ComScope::enter();
                let automation: IUIAutomation =
                    unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }?;
                Ok(WindowsBatch { automation, _com: com })
            },
            |state, target| gather_with(&state.automation, target),
            |_, el, role| press_element(el, role),
        )
    }

    pub fn set_text(
        hwnd: isize,
        want: String,
        role: Option<String>,
        text: String,
    ) -> Result<(Control, bool)> {
        on_worker_for(hwnd, LIST_DEADLINE, move || {
            let all = gather(hwnd)?;
            let controls: Vec<Control> = all.iter().map(|(_, c)| c.clone()).collect();
            let Some((index, control)) = best(&controls, &want, role.as_deref(), true) else {
                return Err(no_match_for(&want, role.as_deref(), &controls));
            };
            let element = &all[index].0;
            still_wanted()?;
            unsafe {
                let _ = element.SetFocus();
                // Only plain fields are set whole. A document (an editor, a
                // rich text box) is typed into at its caret instead: replacing
                // everything in it is never what "type this" means.
                let settable = matches!(control.role.as_str(), "edit" | "combobox");
                if let Some(value) = settable
                    .then(|| pattern::<IUIAutomationValuePattern>(element, UIA_ValuePatternId))
                    .flatten()
                {
                    let read_only = value
                        .CurrentIsReadOnly()
                        .map(|flag| flag.as_bool())
                        .unwrap_or(true);
                    if !read_only && value.SetValue(&BSTR::from(text.as_str())).is_ok() {
                        return Ok((control.clone(), true));
                    }
                }
            }
            Ok((control.clone(), false))
        })
    }

    pub fn focus(hwnd: isize, want: String, role: Option<String>) -> Result<Control> {
        on_worker_for(hwnd, LIST_DEADLINE, move || {
            let all = gather(hwnd)?;
            let controls: Vec<Control> = all.iter().map(|(_, c)| c.clone()).collect();
            let Some((index, control)) = best(&controls, &want, role.as_deref(), true) else {
                return Err(no_match_for(&want, role.as_deref(), &controls));
            };
            still_wanted()?;
            unsafe { all[index].0.SetFocus()? };
            Ok(control.clone())
        })
    }
}

#[cfg(target_os = "linux")]
#[path = "uia_linux.rs"]
mod imp;

#[cfg(target_os = "macos")]
#[path = "uia_mac.rs"]
mod imp;

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod imp {
    use super::*;

    pub(super) fn is_window_hung(_hwnd: isize) -> bool {
        false
    }
    pub fn list(_hwnd: isize) -> Result<Vec<Control>> {
        bail!("named controls are not available on this system: look at the screen and click by position instead")
    }
    pub fn hits(_points: Vec<(i32, i32)>) -> Result<Vec<Option<Hit>>> {
        bail!("named controls are not available on this system: look at the screen and click by position instead")
    }
    pub fn press(_hwnd: isize, _want: String, _role: Option<String>) -> Result<(Control, Pressed)> {
        bail!("named controls are not available on this system: look at the screen and click by position instead")
    }
    pub fn set_text(
        _hwnd: isize,
        _want: String,
        _role: Option<String>,
        _text: String,
    ) -> Result<(Control, bool)> {
        bail!("named controls are not available on this system: look at the screen and click by position instead")
    }
    pub fn focus(_hwnd: isize, _want: String, _role: Option<String>) -> Result<Control> {
        bail!("named controls are not available on this system: look at the screen and click by position instead")
    }
}

/// What sits under each of these screen points, in the same order; None where
/// nothing answers. One worker and one deadline for the lot.
pub fn hits(points: Vec<(i32, i32)>) -> Result<Vec<Option<Hit>>> {
    imp::hits(points)
}

/// Every control on a window worth naming, top to bottom.
pub fn list(hwnd: isize) -> Result<Vec<Control>> {
    Ok(imp::list(hwnd)?
        .into_iter()
        .filter(worth_listing)
        .collect())
}

/// A browser builds the accessibility tree of a page only once something asks
/// for it, so the first look inside a page often finds the toolbar and none of
/// the page. One short wait and one more try is what makes the first named
/// control in a page answer, instead of "no control named" and a screenshot.
fn retry_when_not_yet_named<T>(mut attempt: impl FnMut() -> Result<T>) -> Result<T> {
    match attempt() {
        Err(error) if error.to_string().starts_with("no control named") => {
            std::thread::sleep(std::time::Duration::from_millis(450));
            attempt()
        }
        other => other,
    }
}

/// Press the control that best answers to `want`.
pub fn press(hwnd: isize, want: &str, role: Option<&str>) -> Result<(Control, Pressed)> {
    retry_when_not_yet_named(|| imp::press(hwnd, want.to_string(), role.map(str::to_string)))
}

/// Press a consecutive sequence of named controls in one UIA pass when supported.
pub fn press_batch(
    hwnd: isize,
    steps: &[BatchPressStep],
    cancel: &Arc<AtomicBool>,
) -> std::result::Result<Vec<BatchPressOutcome>, BatchStepError> {
    if steps.is_empty() {
        return Ok(Vec::new());
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        imp::press_batch(hwnd, steps.to_vec(), cancel.clone())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let mut completed = Vec::with_capacity(steps.len());
        for (step_index, step) in steps.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                return Err(BatchStepError {
                    completed,
                    step_index,
                    error: anyhow::anyhow!("cancelled"),
                });
            }
            match press(hwnd, &step.want, step.role.as_deref()) {
                Ok((control, Pressed::Done { how, pending })) => {
                    completed.push(BatchPressOutcome::Done {
                        control,
                        how,
                        pending,
                    });
                }
                Ok((control, Pressed::NeedsMouse)) => {
                    completed.push(BatchPressOutcome::NeedsMouse { control });
                    break;
                }
                Err(error) => {
                    return Err(BatchStepError {
                        completed,
                        step_index,
                        error,
                    });
                }
            }
        }
        Ok(completed)
    }
}

/// Put `text` into the field that best answers to `want`. True when the field
/// took the text directly; false when it was only focused, so the caller types.
pub fn set_text(hwnd: isize, want: &str, role: Option<&str>, text: &str) -> Result<(Control, bool)> {
    retry_when_not_yet_named(|| {
        imp::set_text(hwnd, want.to_string(), role.map(str::to_string), text.to_string())
    })
}

/// Give keyboard focus to the control that best answers to `want`.
pub fn focus(hwnd: isize, want: &str, role: Option<&str>) -> Result<Control> {
    retry_when_not_yet_named(|| imp::focus(hwnd, want.to_string(), role.map(str::to_string)))
}

