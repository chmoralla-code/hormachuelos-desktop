//! Full-potential computer use on a Wayland desktop (GNOME 48+, KDE Plasma 6):
//! the hands desktop_x11.rs gets from the X server, here from the desktop's
//! own portals - the same doors screen sharing and remote-help tools use.
//!
//! - Pointer and keys: one RemoteDesktop session with a ScreenCast attached,
//!   so an absolute move can name the screen it lands on. The desktop asks
//!   the user once; the restore token it hands back, kept in the app's data
//!   folder, makes later starts silent until the user takes it back.
//! - The stop: a GlobalShortcuts binding (Shift+Esc unless the user picks
//!   another in the desktop's dialog). Wayland lets no app hear keys it is not
//!   focused on, and a bound shortcut is taken away from every other app,
//!   which is why it is not plain Esc. No binding, no control.
//! - Pictures stay with xcap, which already uses the Screenshot portal here.
//! - No window list, focus by name or frame: portals give none of them
//!   (docs/superpowers/specs/2026-11-17-wayland-computer-control-design.md).
//!
//! desktop_x11.rs hands its calls here when `wayland_session()` says so.

use super::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Condvar};
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{DeserializeDict, OwnedObjectPath, OwnedValue, Type, Value};

const DESKTOP: &str = "org.freedesktop.portal.Desktop";
const PORTAL: &str = "/org/freedesktop/portal/desktop";
const REMOTE: &str = "org.freedesktop.portal.RemoteDesktop";
const CAST: &str = "org.freedesktop.portal.ScreenCast";
const SHORTCUTS: &str = "org.freedesktop.portal.GlobalShortcuts";
/// The name portals know this app by; a .desktop file must carry it.
const APP_ID: &str = "com.chmoralla.hormachuelos";
const STOP_ID: &str = "stop-computer-use";
const STOP_TRIGGER: &str = "SHIFT+Escape";
/// The same key in words, until the desktop says how it words it.
const STOP_NAME: &str = "Shift+Esc";
/// A dialog waits on a person.
const ASK: Duration = Duration::from_secs(300);
const KEYBOARD_AND_POINTER: u32 = 1 | 2;
const MONITORS: u32 = 1;
const UNTIL_REVOKED: u32 = 2;
// Linux input event codes (linux/input-event-codes.h).
const BTN_LEFT: i32 = 0x110;
const BTN_RIGHT: i32 = 0x111;
const BTN_MIDDLE: i32 = 0x112;

const NOT_ASKED: &str = "full computer control on this Wayland desktop starts when you turn \
    full potential on in Settings: the desktop then asks you two questions, once.";
const CONNECTING: &str = "connecting to the desktop's remote control. If the desktop is \
    showing a question, answer it.";
const NO_BUS: &str = "the desktop's message bus did not answer, so computer control cannot start.";
const NO_STOP_PORTAL: &str = "full computer control on Wayland needs GNOME 48 or newer, or KDE \
    Plasma 6: older desktops give no app a key that stops it from anywhere, and without one \
    the AI is never handed the controls. Update the desktop, or log out and pick the Xorg \
    session at the login screen.";
const NO_REMOTE_PORTAL: &str = "this desktop does not offer remote control to apps (its \
    \"xdg-desktop-portal\" package for GNOME or KDE is missing or too old), so the AI cannot \
    use the mouse and keyboard here.";
const STOP_DECLINED: &str = "the stop shortcut was not added, so the AI is not given the \
    controls: without a key that stops it from anywhere it would not be safe. Turn full \
    potential on again and press Add when the desktop asks.";
const REMOTE_DECLINED: &str = "the desktop's question about your screen and remote control \
    was declined, so the AI cannot use the mouse and keyboard. Turn full potential on again, \
    allow it, and tick \"remember\" so it is asked only once.";
const UNANSWERED: &str = "the desktop's question was not answered in time. Turn full \
    potential on again when you are at the computer.";
const ENDED: &str = "the desktop ended remote control (its Stop button, or the permission was \
    taken back). Turn full potential on again in Settings to reconnect.";
const STOP_LOST: &str = "the desktop's shortcut service went away, so there is no stop key \
    and the AI was taken off the controls. Turn full potential on again in Settings.";
const STOP_UNSET: &str = "the stop shortcut has no key (another shortcut may already use \
    Shift+Esc), so the AI is not given the controls. Give \"Stop computer use\" a key in the \
    desktop's keyboard shortcut settings, then turn full potential on again in Settings.";

/// A screen the session streams, placed on the desk.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stream {
    node: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

struct Remote {
    proxy: Proxy<'static>,
    session: OwnedObjectPath,
    streams: Vec<Stream>,
}

struct State {
    remote: Option<Remote>,
    /// The bound stop, as the desktop words it ("Shift+Esc"), and the session
    /// that holds it.
    stop: Option<(String, Connection, OwnedObjectPath)>,
    problem: Option<String>,
    connecting: bool,
    tried: bool,
}

static STATE: Mutex<State> = Mutex::new(State {
    remote: None,
    stop: None,
    problem: None,
    connecting: false,
    tried: false,
});
/// Presses of the stop shortcut (and sessions the desktop ended), for
/// `watch_escape` to wake on.
static STOPS: (Mutex<u64>, Condvar) = (Mutex::new(0), Condvar::new());
/// Where the app last put the pointer: Wayland never says where it is.
static AT: Mutex<(f64, f64)> = Mutex::new((0.0, 0.0));

pub(super) fn unavailable_reason() -> Option<String> {
    let mut state = STATE.lock().unwrap();
    if state.remote.is_some() && state.stop.is_some() {
        return None;
    }
    if state.connecting {
        return Some(CONNECTING.into());
    }
    // A user who turned control on before left a token: reconnect on its own
    // thread, never the caller's, because the desktop may show a dialog.
    if !state.tried && token_path().exists() {
        state.tried = true;
        state.connecting = true;
        std::thread::spawn(connect);
        return Some(CONNECTING.into());
    }
    Some(state.problem.clone().unwrap_or_else(|| NOT_ASKED.into()))
}

/// Ask the desktop for the stop shortcut and for remote control, waiting on
/// the user's answers. Called when the user turns full potential on.
pub(super) fn ask_permissions() {
    {
        let mut state = STATE.lock().unwrap();
        if state.connecting || (state.remote.is_some() && state.stop.is_some()) {
            return;
        }
        state.connecting = true;
        state.tried = true;
    }
    connect();
}

/// Full potential turned off: the session ends (the desktop's "being
/// controlled" sign goes), the shortcut is handed back to other apps, and the
/// token is forgotten so the next start does not reconnect.
pub(super) fn release() {
    let (remote, stop) = {
        let mut state = STATE.lock().unwrap();
        state.tried = false;
        state.problem = None;
        (state.remote.take(), state.stop.take())
    };
    if let Some(remote) = remote {
        close(remote.proxy.connection(), &remote.session);
    }
    if let Some((_, conn, session)) = stop {
        close(&conn, &session);
    }
    let _ = std::fs::remove_file(token_path());
}

/// What marks the screen while the AI has control: the desktop's own
/// remote-control sign, since a Wayland app cannot draw the frame over others.
/// The session lives while full potential is on, and so does the sign.
pub(super) const SIGN: &str =
    "Your desktop's remote-control sign (in the top bar or the tray) shows while full potential is on";

/// The key that stops a run here: the desktop's own words for it once bound,
/// the one suggested to it until then.
pub(super) fn stop_key() -> String {
    STATE.lock().unwrap().stop.as_ref().map_or_else(|| STOP_NAME.into(), |(key, _, _)| key.clone())
}

/// What stops a run here, for the message that says control is on.
pub(super) fn stop_note() -> Option<String> {
    STATE.lock().unwrap().stop.as_ref().map(|(key, _, _)| {
        format!(
            "Full potential is on. On this desktop, press {key} to stop the AI at once: Esc \
             alone does not stop it here."
        )
    })
}

fn connect() {
    let outcome = connect_steps();
    let mut state = STATE.lock().unwrap();
    state.connecting = false;
    if let Err(error) = outcome {
        state.problem = Some(error.to_string());
    }
}

fn connect_steps() -> Result<()> {
    let conn = portal_connection()?;
    portals_present(&conn)?;
    // The stop first: control is never live without it.
    if STATE.lock().unwrap().stop.is_none() {
        let (sent, bound) = mpsc::channel();
        std::thread::Builder::new()
            .name("wayland-stop".into())
            .spawn(move || watch_stop(sent))?;
        let stop = bound.recv().unwrap_or_else(|_| Err(anyhow::anyhow!(STOP_LOST)))?;
        STATE.lock().unwrap().stop = Some(stop);
    }
    let remote = start_remote(&conn)?;
    let mut state = STATE.lock().unwrap();
    state.remote = Some(remote);
    state.problem = None;
    Ok(())
}

// ── portal plumbing ──────────────────────────────────────────────────────

/// A session-bus connection the portals know by this app's name. The name
/// (xdg-desktop-portal 1.19+) must come before any other portal call; older
/// portals go by the process's systemd scope instead.
fn portal_connection() -> Result<Connection> {
    let conn = Connection::session().map_err(|_| anyhow::anyhow!(NO_BUS))?;
    let _ = Proxy::new(&conn, DESKTOP, PORTAL, "org.freedesktop.host.portal.Registry")
        .and_then(|registry| registry.call_method("Register", &(APP_ID, none())));
    Ok(conn)
}

fn none() -> HashMap<&'static str, Value<'static>> {
    HashMap::new()
}

fn version(conn: &Connection, interface: &'static str) -> u32 {
    Proxy::new(conn, DESKTOP, PORTAL, interface)
        .and_then(|portal| portal.get_property::<u32>("version"))
        .unwrap_or(0)
}

fn portals_present(conn: &Connection) -> Result<()> {
    if version(conn, SHORTCUTS) == 0 {
        bail!(NO_STOP_PORTAL);
    }
    let devices = Proxy::new(conn, DESKTOP, PORTAL, REMOTE)
        .and_then(|portal| portal.get_property::<u32>("AvailableDeviceTypes"))
        .unwrap_or(0);
    if version(conn, CAST) == 0 || devices & KEYBOARD_AND_POINTER != KEYBOARD_AND_POINTER {
        bail!(NO_REMOTE_PORTAL);
    }
    Ok(())
}

/// A request token, unique on this process's connections.
fn token() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!("horma{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

/// The connection's bus name the way portal object paths spell it.
fn sender(conn: &Connection) -> String {
    conn.unique_name()
        .map(|name| name.trim_start_matches(':').replace('.', "_"))
        .unwrap_or_default()
}

/// Call a portal method that answers later through a Request object, and
/// wait for the answer: 0 is yes, 1 is the user's no.
fn request<T>(
    conn: &Connection,
    declined: &str,
    call: impl FnOnce(&str) -> zbus::Result<zbus::Message>,
) -> Result<T>
where
    T: for<'d> serde::Deserialize<'d> + Type,
{
    let handle = token();
    let path = format!("{PORTAL}/request/{}/{handle}", sender(conn));
    let request = Proxy::new(conn, DESKTOP, path, "org.freedesktop.portal.Request")?;
    // Listen before asking: the answer can arrive before the call returns.
    let mut answers = request.receive_signal("Response")?;
    call(&handle)?;
    let (sent, answer) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = sent.send(answers.next());
    });
    let message = match answer.recv_timeout(ASK) {
        Ok(Some(message)) => message,
        Ok(None) => bail!(NO_BUS),
        // shortcut: the unanswered dialog stays up; call Request.Close on it if that confuses people.
        Err(_) => bail!(UNANSWERED),
    };
    let (code, results): (u32, T) = message.body().deserialize()?;
    match code {
        0 => Ok(results),
        1 => bail!("{declined}"),
        _ => bail!("the desktop could not finish that question ({code}). {declined}"),
    }
}

/// A new portal session. Its path is built from the token, as the spec says,
/// so the reply's own spelling of it (string or path) never matters.
fn create_session(conn: &Connection, interface: &'static str, declined: &str) -> Result<OwnedObjectPath> {
    let portal = Proxy::new(conn, DESKTOP, PORTAL, interface)?;
    let name = token();
    let session = OwnedObjectPath::try_from(format!("{PORTAL}/session/{}/{name}", sender(conn)))?;
    let _: HashMap<String, OwnedValue> = request(conn, declined, |handle| {
        let mut options = none();
        options.insert("handle_token", Value::from(handle.to_string()));
        options.insert("session_handle_token", Value::from(name.clone()));
        portal.call_method("CreateSession", &options)
    })?;
    Ok(session)
}

fn close(conn: &Connection, session: &OwnedObjectPath) {
    let _ = Proxy::new(conn, DESKTOP, session.as_str(), "org.freedesktop.portal.Session")
        .and_then(|session| session.call_method("Close", &()));
}

// ── the stop shortcut ────────────────────────────────────────────────────

#[derive(DeserializeDict, Type)]
#[zvariant(signature = "dict")]
struct Bound {
    shortcuts: Option<Vec<(String, ShortcutInfo)>>,
}

#[derive(DeserializeDict, Type)]
#[zvariant(signature = "dict")]
struct ShortcutInfo {
    trigger_description: Option<String>,
}

/// Bind the stop on its own connection, report how the desktop words it,
/// then wake `watch_escape` on every press for as long as the app runs.
fn watch_stop(report: mpsc::Sender<Result<(String, Connection, OwnedObjectPath)>>) {
    let bound = (|| -> Result<_> {
        let conn = portal_connection()?;
        let presses = Proxy::new(&conn, DESKTOP, PORTAL, SHORTCUTS)?.receive_signal("Activated")?;
        let session = create_session(&conn, SHORTCUTS, STOP_DECLINED)?;
        let portal = Proxy::new(&conn, DESKTOP, PORTAL, SHORTCUTS)?;
        let reply: Bound = request(&conn, STOP_DECLINED, |handle| {
            let mut wanted = none();
            wanted.insert("description", Value::from("Stop computer use"));
            wanted.insert("preferred_trigger", Value::from(STOP_TRIGGER));
            let mut options = none();
            options.insert("handle_token", Value::from(handle.to_string()));
            portal.call_method("BindShortcuts", &(&session, vec![(STOP_ID, wanted)], "", options))
        })?;
        let key = reply
            .shortcuts
            .unwrap_or_default()
            .into_iter()
            .find(|(id, _)| id == STOP_ID)
            .map(|(_, info)| info.trigger_description.unwrap_or_default())
            .ok_or_else(|| anyhow::anyhow!(STOP_DECLINED))?;
        // No key means no stop: never hand over the controls on a promise.
        if key.trim().is_empty() {
            bail!(STOP_UNSET);
        }
        let changes = Proxy::new(&conn, DESKTOP, PORTAL, SHORTCUTS)?.receive_signal("ShortcutsChanged")?;
        Ok((presses, changes, conn, session, key))
    })();
    let (presses, changes, conn, session, key) = match bound {
        Ok(bound) => bound,
        Err(error) => {
            let _ = report.send(Err(error));
            return;
        }
    };
    let _ = report.send(Ok((key, conn.clone(), session.clone())));
    // The user can take the key away later in the desktop's settings: then
    // the run stops and the controls go, as when the service goes away.
    let ours = session.clone();
    std::thread::spawn(move || {
        for message in changes {
            let Ok((from, shortcuts)) =
                message.body().deserialize::<(OwnedObjectPath, Vec<(String, ShortcutInfo)>)>()
            else {
                continue;
            };
            let unset = shortcuts.into_iter().any(|(id, info)| {
                id == STOP_ID && info.trigger_description.unwrap_or_default().trim().is_empty()
            });
            if from == ours && unset {
                let mut state = STATE.lock().unwrap();
                state.stop = None;
                state.remote = None;
                state.problem = Some(STOP_UNSET.into());
                drop(state);
                press_stop();
            }
        }
    });
    for message in presses {
        let Ok((from, id, _, _)) =
            message.body().deserialize::<(OwnedObjectPath, String, u64, HashMap<String, OwnedValue>)>()
        else {
            continue;
        };
        if from == session && id == STOP_ID {
            press_stop();
        }
    }
    // The portal went away: no stop, so no control either.
    let mut state = STATE.lock().unwrap();
    state.stop = None;
    state.remote = None;
    state.problem = Some(STOP_LOST.into());
    drop(conn);
}

fn press_stop() {
    let (count, woken) = &STOPS;
    *count.lock().unwrap() += 1;
    woken.notify_all();
}

/// inputwatch's thread: call `on_escape` for every press of the stop
/// shortcut. Injected keys never reach here unless they are the shortcut
/// itself, and the shortcut is not a key the AI has reason to press.
pub(super) fn watch_escape(on_escape: impl Fn()) {
    let (count, woken) = &STOPS;
    let mut seen = *count.lock().unwrap();
    loop {
        let mut now = count.lock().unwrap();
        while *now == seen {
            now = woken.wait(now).unwrap();
        }
        seen = *now;
        drop(now);
        on_escape();
    }
}

// ── remote control ───────────────────────────────────────────────────────

#[derive(DeserializeDict, Type)]
#[zvariant(signature = "dict")]
struct Started {
    devices: Option<u32>,
    streams: Option<Vec<(u32, StreamPlace)>>,
    restore_token: Option<String>,
}

#[derive(DeserializeDict, Type)]
#[zvariant(signature = "dict")]
struct StreamPlace {
    position: Option<(i32, i32)>,
    size: Option<(i32, i32)>,
}

fn token_path() -> std::path::PathBuf {
    crate::control::data_dir().join("wayland-remote-token")
}

/// Keep the desktop's new token (each one works once), readable by the user
/// alone: it lets this app back in without asking.
fn save_token(token: &str) {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let path = token_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let saved = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&path)
        .and_then(|mut file| file.write_all(token.as_bytes()));
    if saved.is_err() {
        crate::startup_log("wayland: the remote-control token was not saved; the desktop asks again next start");
    }
}

fn start_remote(conn: &Connection) -> Result<Remote> {
    let session = create_session(conn, REMOTE, REMOTE_DECLINED)?;
    let remote = Proxy::new(conn, DESKTOP, PORTAL, REMOTE)?;
    let cast = Proxy::new(conn, DESKTOP, PORTAL, CAST)?;
    let saved = std::fs::read_to_string(token_path())
        .map(|text| text.trim().to_string())
        .unwrap_or_default();
    let _: HashMap<String, OwnedValue> = request(conn, REMOTE_DECLINED, |handle| {
        let mut options = none();
        options.insert("handle_token", Value::from(handle.to_string()));
        options.insert("types", Value::from(KEYBOARD_AND_POINTER));
        options.insert("persist_mode", Value::from(UNTIL_REVOKED));
        if !saved.is_empty() {
            options.insert("restore_token", Value::from(saved.clone()));
        }
        remote.call_method("SelectDevices", &(&session, options))
    })?;
    let _: HashMap<String, OwnedValue> = request(conn, REMOTE_DECLINED, |handle| {
        let mut options = none();
        options.insert("handle_token", Value::from(handle.to_string()));
        options.insert("types", Value::from(MONITORS));
        options.insert("multiple", Value::from(true));
        cast.call_method("SelectSources", &(&session, options))
    })?;
    let started: Started = request(conn, REMOTE_DECLINED, |handle| {
        let mut options = none();
        options.insert("handle_token", Value::from(handle.to_string()));
        remote.call_method("Start", &(&session, "", options))
    })?;
    if let Some(token) = &started.restore_token {
        save_token(token);
    }
    let streams = streams_of(started.streams.unwrap_or_default());
    if started.devices.unwrap_or(0) & KEYBOARD_AND_POINTER != KEYBOARD_AND_POINTER || streams.is_empty() {
        close(conn, &session);
        bail!(REMOTE_DECLINED);
    }
    Ok(Remote {
        proxy: remote,
        session,
        streams,
    })
}

fn streams_of(list: Vec<(u32, StreamPlace)>) -> Vec<Stream> {
    list.into_iter()
        .map(|(node, place)| {
            let (x, y) = place.position.unwrap_or((0, 0));
            let (w, h) = place.size.unwrap_or((0, 0));
            Stream { node, x, y, w, h }
        })
        .collect()
}

/// The stream a desk point is on, and the point in that stream's own
/// coordinates. A point off every screen goes to the nearest one, clamped
/// onto it. shortcut: desk pixels are taken as the streams' units, true at
/// 100% scaling only; scaled screens need the stream sizes (design, part 2).
fn aim(streams: &[Stream], x: f64, y: f64) -> Option<(u32, f64, f64)> {
    let inside = |s: &&Stream| {
        x >= s.x as f64 && y >= s.y as f64 && x < (s.x + s.w) as f64 && y < (s.y + s.h) as f64
    };
    let away = |s: &Stream| {
        let dx = (s.x as f64 - x).max(x - (s.x + s.w) as f64).max(0.0);
        let dy = (s.y as f64 - y).max(y - (s.y + s.h) as f64).max(0.0);
        dx * dx + dy * dy
    };
    // Just off an edge is a near miss; farther is a screen the user did not
    // share, and clicking the nearest edge would click something not aimed at.
    const NEAR: f64 = 64.0 * 64.0;
    let screen = streams.iter().find(inside).or_else(|| {
        streams
            .iter()
            .filter(|s| s.w <= 0 || s.h <= 0 || away(s) <= NEAR)
            .min_by(|a, b| away(*a).total_cmp(&away(*b)))
    })?;
    // A stream that did not say its size takes the point as it is.
    let fit = |value: f64, size: i32| {
        if size > 0 {
            value.clamp(0.0, (size - 1) as f64)
        } else {
            value
        }
    };
    Some((screen.node, fit(x - screen.x as f64, screen.w), fit(y - screen.y as f64, screen.h)))
}

/// One input call into the live session. A refused call means the desktop
/// ended it (its Stop button, or the permission taken back), and that ends
/// the run too.
fn notify(call: impl FnOnce(&Remote) -> zbus::Result<zbus::Message>) -> Result<()> {
    let mut state = STATE.lock().unwrap();
    let Some(remote) = state.remote.as_ref() else {
        bail!("{}", state.problem.clone().unwrap_or_else(|| NOT_ASKED.into()));
    };
    if call(remote).is_ok() {
        *LAST_INJECT.lock().unwrap() = Some(std::time::Instant::now());
        return Ok(());
    }
    state.remote = None;
    state.problem = Some(ENDED.into());
    drop(state);
    press_stop();
    bail!(ENDED)
}

pub(super) fn move_to(x: f64, y: f64) -> Result<()> {
    // Checked first: a refused input call in `notify` ends the whole session.
    if let Some(remote) = STATE.lock().unwrap().remote.as_ref() {
        if aim(&remote.streams, x, y).is_none() {
            bail!(
                "({x:.0}, {y:.0}) is on no screen shared with the desktop's remote control, so \
                 it cannot be reached. Aim inside a shared screen."
            );
        }
    }
    notify(|remote| {
        let (node, sx, sy) = aim(&remote.streams, x, y)
            .ok_or_else(|| zbus::Error::Failure("no screen to aim at".into()))?;
        remote
            .proxy
            .call_method("NotifyPointerMotionAbsolute", &(&remote.session, none(), node, sx, sy))
    })?;
    *AT.lock().unwrap() = (x, y);
    Ok(())
}

pub(super) fn button_event(button: Button, down: bool) -> Result<()> {
    let code = match button {
        Button::Left => BTN_LEFT,
        Button::Middle => BTN_MIDDLE,
        Button::Right => BTN_RIGHT,
    };
    notify(|remote| {
        remote
            .proxy
            .call_method("NotifyPointerButton", &(&remote.session, none(), code, down as u32))
    })
}

/// Positive turns down or right, as on X11 (libinput's own direction).
pub(super) fn wheel_event(notches: i32, horizontal: bool) -> Result<()> {
    let steps = if notches == 0 { 1 } else { notches };
    notify(|remote| {
        remote.proxy.call_method(
            "NotifyPointerAxisDiscrete",
            &(&remote.session, none(), horizontal as u32, steps),
        )
    })
}

fn keysym(sym: u32, down: bool) -> Result<()> {
    notify(|remote| {
        remote
            .proxy
            .call_method("NotifyKeyboardKeysym", &(&remote.session, none(), sym as i32, down as u32))
    })
}

pub(super) fn key_event(vk: u16, _extended: bool, down: bool) -> Result<()> {
    let sym = keysym_for_vk(vk).ok_or_else(|| anyhow::anyhow!("no key for {vk:#x} on this keyboard"))?;
    keysym(sym, down)
}

/// The keysym typing a character sends: line breaks and tabs are their keys.
fn text_keysym(ch: char) -> u32 {
    match ch {
        '\n' => 0xff0d,
        '\t' => 0xff09,
        _ => char_keysym(ch),
    }
}

/// Each character is its keysym, pressed and let go; the desktop finds the
/// key (and Shift) on the current layout. A character the layout lacks is
/// dropped by GNOME and KDE alike, and neither says so (design, part 1).
pub(super) fn unicode_text(units: &[u16]) -> Result<()> {
    for ch in char::decode_utf16(units.iter().copied()).filter_map(|ch| ch.ok()) {
        if ch == '\r' {
            continue;
        }
        let sym = text_keysym(ch);
        keysym(sym, true)?;
        keysym(sym, false)?;
    }
    Ok(())
}

pub(super) fn cursor_pos() -> (i32, i32) {
    let (x, y) = *AT.lock().unwrap();
    (x.round() as i32, y.round() as i32)
}

