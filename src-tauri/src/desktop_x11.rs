//! Full-potential computer use on a Linux X11 desktop: the hands the Windows
//! build gets from SendInput and the window calls, here from the X server.
//!
//! Pointer and keys go through XTest, which the server treats like a real
//! device, so every app sees ordinary input. Windows are read and moved
//! through the window manager's standard properties (EWMH:
//! `_NET_CLIENT_LIST_STACKING`, `_NET_ACTIVE_WINDOW`, `_NET_WM_STATE`), which
//! every common desktop keeps - Cinnamon, Xfce, MATE, KDE and GNOME on Xorg.
//! A Wayland session lets no app move the pointer or type into another
//! through X, so there the calls go to desktop_wayland.rs, which asks the
//! desktop's own portals instead.
//!
//! desktop.rs declares this file as its `win` module, so the shared code calls
//! the same functions on both systems; a "hwnd" here is an X window id.

use super::*;
use std::collections::HashMap;
use std::sync::OnceLock;
use xcb::{x, xfixes, xinput, xtest, Xid, XidNew};

#[path = "desktop_wayland.rs"]
mod wayland;

// Core event codes XTest replays (X11 protocol, section "Events").
const KEY_PRESS: u8 = 2;
const KEY_RELEASE: u8 = 3;
const BUTTON_PRESS: u8 = 4;
const BUTTON_RELEASE: u8 = 5;
const MOTION_NOTIFY: u8 = 6;

const XK_ESCAPE: u32 = 0xff1b;
const XK_SHIFT_L: u32 = 0xffe1;

struct Display {
    conn: xcb::Connection,
    root: x::Window,
    screen: i32,
    min_keycode: u8,
    max_keycode: u8,
    xfixes: bool,
    atoms: Mutex<HashMap<&'static str, x::Atom>>,
}

static DISPLAY: OnceLock<std::result::Result<Display, String>> = OnceLock::new();

fn x_err<E: std::fmt::Debug>(error: E) -> anyhow::Error {
    anyhow::anyhow!("the X server refused that ({error:?})")
}

/// Why this session cannot be driven, in words the user can act on; None
/// when it can.
pub(super) fn unavailable_reason() -> Option<String> {
    if wayland_session() {
        return wayland::unavailable_reason();
    }
    display().err().map(|error| error.to_string())
}

pub(super) fn wayland_session() -> bool {
    std::env::var("XDG_SESSION_TYPE").is_ok_and(|kind| kind.eq_ignore_ascii_case("wayland"))
        || std::env::var_os("WAYLAND_DISPLAY").is_some_and(|name| !name.is_empty())
}

/// Ask a Wayland desktop for the stop shortcut and remote control (its own
/// dialogs); an X desktop has nothing to ask.
pub(super) fn ask_permissions() {
    if wayland_session() {
        wayland::ask_permissions();
    }
}

/// Full potential turned off: a Wayland desktop's session and shortcut go.
pub(super) fn release() {
    if wayland_session() {
        wayland::release();
    }
}

/// What marks the screen when it is not the frame (Wayland: the desktop's sign).
pub(super) fn control_sign() -> Option<String> {
    wayland_session().then(|| wayland::SIGN.to_string())
}

/// The key that stops a run when it is not plain Esc (Wayland's shortcut).
pub(super) fn stop_key() -> Option<String> {
    wayland_session().then(wayland::stop_key)
}

/// How to stop a run when it is not plain Esc (Wayland's bound shortcut).
pub(super) fn stop_note() -> Option<String> {
    wayland_session().then(wayland::stop_note).flatten()
}

fn open() -> std::result::Result<Display, String> {
    // Pointer and keys go through the portals there (desktop_wayland.rs);
    // what is left on X - the window list and the frame - has no Wayland
    // counterpart yet.
    if wayland_session() {
        return Err("on this Wayland desktop the AI cannot list, switch or resize windows: look \
                    at the screen and click instead (Alt+Tab switches windows)."
            .into());
    }
    let (conn, screen) = xcb::Connection::connect_with_extensions(
        None,
        &[xcb::Extension::Test],
        &[xcb::Extension::XFixes],
    )
    .map_err(|error| {
        format!("the X display could not be reached for computer control ({error:?})")
    })?;
    let setup = conn.get_setup();
    let root = setup
        .roots()
        .nth(screen.max(0) as usize)
        .map(|screen| screen.root())
        .ok_or("the X display has no screen")?;
    let (min_keycode, max_keycode) = (setup.min_keycode(), setup.max_keycode());
    // XFixes answers nothing until the client has said which version it speaks.
    let xfixes = conn.active_extensions().any(|ext| ext == xcb::Extension::XFixes)
        && conn
            .wait_for_reply(conn.send_request(&xfixes::QueryVersion {
                client_major_version: 4,
                client_minor_version: 0,
            }))
            .is_ok();
    Ok(Display {
        conn,
        root,
        screen,
        min_keycode,
        max_keycode,
        xfixes,
        atoms: Mutex::new(HashMap::new()),
    })
}

fn display() -> Result<&'static Display> {
    match DISPLAY.get_or_init(open) {
        Ok(display) => Ok(display),
        Err(reason) => bail!("{reason}"),
    }
}

fn atom(d: &Display, name: &'static str) -> x::Atom {
    if let Some(found) = d.atoms.lock().unwrap().get(name) {
        return *found;
    }
    let found = d
        .conn
        .wait_for_reply(d.conn.send_request(&x::InternAtom {
            only_if_exists: false,
            name: name.as_bytes(),
        }))
        .map(|reply| reply.atom())
        .unwrap_or(x::ATOM_NONE);
    d.atoms.lock().unwrap().insert(name, found);
    found
}

/// An X window from the id the shared code carries. Any number is a valid id
/// to send; one that names no window only earns an error reply.
fn window(id: isize) -> x::Window {
    x::Window::new(id as u32)
}

fn property(d: &Display, of: x::Window, name: &'static str, length: u32) -> Option<x::GetPropertyReply> {
    let property = atom(d, name);
    if property == x::ATOM_NONE {
        return None;
    }
    d.conn
        .wait_for_reply(d.conn.send_request(&x::GetProperty {
            delete: false,
            window: of,
            property,
            r#type: x::ATOM_ANY,
            long_offset: 0,
            long_length: length,
        }))
        .ok()
        .filter(|reply| reply.r#type() != x::ATOM_NONE)
}

fn cardinals(d: &Display, of: x::Window, name: &'static str) -> Vec<u32> {
    property(d, of, name, 64)
        .filter(|reply| reply.format() == 32)
        .map(|reply| reply.value::<u32>().to_vec())
        .unwrap_or_default()
}

fn atoms_of(d: &Display, of: x::Window, name: &'static str) -> Vec<x::Atom> {
    property(d, of, name, 64)
        .filter(|reply| reply.format() == 32)
        .map(|reply| reply.value::<x::Atom>().to_vec())
        .unwrap_or_default()
}

fn text_of(d: &Display, of: x::Window, name: &'static str) -> String {
    property(d, of, name, 1024)
        .filter(|reply| reply.format() == 8)
        .map(|reply| String::from_utf8_lossy(reply.value::<u8>()).trim().to_string())
        .unwrap_or_default()
}

// ── input ──────────────────────────────────────────────────────────────────

fn fake(kind: u8, detail: u8, x: i16, y: i16) -> Result<()> {
    let d = display()?;
    let cookie = d.conn.send_request_checked(&xtest::FakeInput {
        r#type: kind,
        detail,
        time: x::CURRENT_TIME,
        root: d.root,
        root_x: x,
        root_y: y,
        deviceid: 0,
    });
    d.conn.check_request(cookie).map_err(x_err)?;
    *LAST_INJECT.lock().unwrap() = Some(std::time::Instant::now());
    Ok(())
}

fn clamp16(value: f64) -> i16 {
    value.round().clamp(i16::MIN as f64, i16::MAX as f64) as i16
}

/// Move the real pointer to a desk pixel. X counts the desk in true pixels
/// from the top-left of the whole screen, the same pixels xcap captures.
pub(super) fn move_to(x: f64, y: f64) -> Result<()> {
    if wayland_session() {
        return wayland::move_to(x, y);
    }
    fake(MOTION_NOTIFY, 0, clamp16(x), clamp16(y))
}

pub(super) fn button_event(button: Button, down: bool) -> Result<()> {
    if wayland_session() {
        return wayland::button_event(button, down);
    }
    let number = match button {
        Button::Left => 1,
        Button::Middle => 2,
        Button::Right => 3,
    };
    fake(if down { BUTTON_PRESS } else { BUTTON_RELEASE }, number, 0, 0)
}

/// One wheel notch per press of the wheel's button: X has no wheel of its own,
/// a turn is buttons 4 (up), 5 (down), 6 (left) and 7 (right). Positive turns
/// down or right, as the tool promises.
pub(super) fn wheel_event(notches: i32, horizontal: bool) -> Result<()> {
    if wayland_session() {
        return wayland::wheel_event(notches, horizontal);
    }
    let number = match (horizontal, notches < 0) {
        (false, true) => 4,
        (false, false) => 5,
        (true, true) => 6,
        (true, false) => 7,
    };
    for _ in 0..notches.unsigned_abs().max(1) {
        fake(BUTTON_PRESS, number, 0, 0)?;
        fake(BUTTON_RELEASE, number, 0, 0)?;
    }
    Ok(())
}

/// The keyboard's current layout: for each keycode, the keysyms it types,
/// plain first and with Shift second.
struct Keymap {
    first: u8,
    per: usize,
    syms: Vec<u32>,
}

impl Keymap {
    fn read(d: &Display) -> Result<Keymap> {
        let reply = d
            .conn
            .wait_for_reply(d.conn.send_request(&x::GetKeyboardMapping {
                first_keycode: d.min_keycode,
                count: d.max_keycode - d.min_keycode + 1,
            }))
            .map_err(x_err)?;
        Ok(Keymap {
            first: d.min_keycode,
            per: reply.keysyms_per_keycode().max(1) as usize,
            syms: reply.keysyms().to_vec(),
        })
    }

    /// The key that types `sym`, and whether Shift must be held for it.
    fn find(&self, sym: u32) -> Option<(u8, bool)> {
        for level in 0..self.per.min(2) {
            for (index, chunk) in self.syms.chunks(self.per).enumerate() {
                if chunk.get(level) == Some(&sym) {
                    return Some((self.first + index as u8, level == 1));
                }
            }
        }
        None
    }

    /// A keycode with nothing on it, to lend to a character no key types.
    fn spare(&self) -> Option<u8> {
        self.syms
            .chunks(self.per)
            .enumerate()
            .rev()
            .find(|(_, chunk)| chunk.iter().all(|sym| *sym == 0))
            .map(|(index, _)| self.first + index as u8)
    }
}

/// The keysym a Windows virtual key stands for. The shared code speaks in
/// Windows key numbers ("ctrl+s" is 0xA2 and 0x53); this is the one place they
/// become X's names for the same keys.
pub(super) fn keysym_for_vk(vk: u16) -> Option<u32> {
    Some(match vk {
        0x08 => 0xff08, // BackSpace
        0x09 => 0xff09, // Tab
        0x0D => 0xff0d, // Return
        0x13 => 0xff13, // Pause
        0x14 => 0xffe5, // Caps_Lock
        0x1B => XK_ESCAPE,
        0x20 => 0x0020, // space
        0x21 => 0xff55, // Prior (page up)
        0x22 => 0xff56, // Next (page down)
        0x23 => 0xff57, // End
        0x24 => 0xff50, // Home
        0x25 => 0xff51, // Left
        0x26 => 0xff52, // Up
        0x27 => 0xff53, // Right
        0x28 => 0xff54, // Down
        0x2C => 0xff61, // Print
        0x2D => 0xff63, // Insert
        0x2E => 0xffff, // Delete
        0x30..=0x39 => vk as u32,
        0x41..=0x5A => vk as u32 + 0x20, // the lowercase letter
        0x5B => 0xffeb, // Super_L
        0x5C => 0xffec, // Super_R
        0x5D => 0xff67, // Menu
        0x6F => 0xffaf, // KP_Divide
        0x70..=0x7B => 0xffbe + (vk as u32 - 0x70), // F1-F12
        0x90 => 0xff7f, // Num_Lock
        0xA0 => XK_SHIFT_L,
        0xA1 => 0xffe2, // Shift_R
        0xA2 => 0xffe3, // Control_L
        0xA3 => 0xffe4, // Control_R
        0xA4 => 0xffe9, // Alt_L
        0xA5 => 0xffea, // Alt_R
        _ => return OEM_KEYS.iter().find(|(key, _)| *key == vk).map(|(_, ch)| *ch as u32),
    })
}

/// The punctuation keys, by the numbers Windows gives them on a US layout.
const OEM_KEYS: [(u16, char); 11] = [
    (0xBA, ';'),
    (0xBB, '='),
    (0xBC, ','),
    (0xBD, '-'),
    (0xBE, '.'),
    (0xBF, '/'),
    (0xC0, '`'),
    (0xDB, '['),
    (0xDC, '\\'),
    (0xDD, ']'),
    (0xDE, '\''),
];

/// The Windows key number for a character in a shortcut ("ctrl+s", "ctrl+/").
pub(super) fn vk_for_char(ch: char) -> Option<u16> {
    match ch {
        'a'..='z' => Some(ch.to_ascii_uppercase() as u16),
        'A'..='Z' | '0'..='9' | ' ' => Some(ch as u16),
        _ => OEM_KEYS.iter().find(|(_, key)| *key == ch).map(|(vk, _)| *vk),
    }
}

pub(super) fn key_event(vk: u16, extended: bool, down: bool) -> Result<()> {
    if wayland_session() {
        return wayland::key_event(vk, extended, down);
    }
    let d = display()?;
    let sym = keysym_for_vk(vk).ok_or_else(|| anyhow::anyhow!("no key for {vk:#x} on this keyboard"))?;
    let keymap = Keymap::read(d)?;
    let found = keymap.find(sym).or_else(|| {
        // Many layouts put AltGr where the right Alt was.
        (sym == 0xffea).then(|| keymap.find(0xfe03)).flatten()
    });
    let (code, _) = found.ok_or_else(|| anyhow::anyhow!("this keyboard layout has no key for {vk:#x}"))?;
    fake(if down { KEY_PRESS } else { KEY_RELEASE }, code, 0, 0)
}

/// The keysym X uses for a character: Latin-1 is its own number, everything
/// else is Unicode with the 0x0100_0000 flag.
fn char_keysym(ch: char) -> u32 {
    let code = ch as u32;
    if (0x20..=0x7e).contains(&code) || (0xa0..=0xff).contains(&code) {
        code
    } else {
        0x0100_0000 | code
    }
}

/// Type a run of characters. A character the layout has a key for is that
/// key (with Shift when it needs it); anything else - accents the layout
/// lacks, other alphabets, emoji - borrows a key nobody uses for the moment,
/// the way xdotool does, and the key is handed back empty afterwards.
pub(super) fn unicode_text(units: &[u16]) -> Result<()> {
    if wayland_session() {
        return wayland::unicode_text(units);
    }
    let d = display()?;
    let keymap = Keymap::read(d)?;
    let shift = keymap.find(XK_SHIFT_L).map(|(code, _)| code);
    let mut lent: Option<u8> = None;
    let outcome = (|| -> Result<()> {
        for ch in char::decode_utf16(units.iter().copied()).filter_map(|ch| ch.ok()) {
            let sym = char_keysym(ch);
            let (code, shifted) = match keymap.find(sym) {
                Some(found) => found,
                None => {
                    let spare = match lent.or_else(|| keymap.spare()) {
                        Some(spare) => spare,
                        None => bail!("no free key to type '{ch}' with"),
                    };
                    let syms = vec![sym; keymap.per];
                    let cookie = d.conn.send_request_checked(&x::ChangeKeyboardMapping {
                        keycode_count: 1,
                        first_keycode: spare,
                        keysyms_per_keycode: keymap.per as u8,
                        keysyms: &syms,
                    });
                    d.conn.check_request(cookie).map_err(x_err)?;
                    lent = Some(spare);
                    // The app reads the new mapping when it hears of it; a key
                    // sent before that would still type the old character.
                    std::thread::sleep(Duration::from_millis(12));
                    (spare, false)
                }
            };
            let shift = if shifted { shift } else { None };
            if let Some(shift) = shift {
                fake(KEY_PRESS, shift, 0, 0)?;
            }
            // Shift comes back up whatever happens to the key itself.
            let typed = fake(KEY_PRESS, code, 0, 0).and_then(|_| fake(KEY_RELEASE, code, 0, 0));
            if let Some(shift) = shift {
                fake(KEY_RELEASE, shift, 0, 0)?;
            }
            typed?;
        }
        Ok(())
    })();
    if let Some(spare) = lent {
        // Long enough for the last borrowed character to be read before the
        // key goes back to typing nothing.
        std::thread::sleep(Duration::from_millis(30));
        let empty = vec![0u32; keymap.per];
        let _ = d.conn.send_and_check_request(&x::ChangeKeyboardMapping {
            keycode_count: 1,
            first_keycode: spare,
            keysyms_per_keycode: keymap.per as u8,
            keysyms: &empty,
        });
    }
    outcome
}

pub(super) fn cursor_pos() -> (i32, i32) {
    if wayland_session() {
        return wayland::cursor_pos();
    }
    let Ok(d) = display() else {
        return (0, 0);
    };
    d.conn
        .wait_for_reply(d.conn.send_request(&x::QueryPointer { window: d.root }))
        .map(|reply| (reply.root_x() as i32, reply.root_y() as i32))
        .unwrap_or((0, 0))
}

/// Keys currently held down by a call that has not finished. A stop or a
/// takeover releases every one of them.
pub(super) fn pressed_keys() -> Vec<u16> {
    let mut held = HELD.lock().unwrap();
    std::mem::take(&mut held.keys)
}

/// Hide the real pointer while the frame draws the software's own. XFixes
/// keeps the pointer hidden only while this connection lives, so a crash can
/// never leave the user without one.
pub(super) fn hide_cursor() -> bool {
    let Ok(d) = display() else {
        return false;
    };
    d.xfixes
        && d.conn
            .send_and_check_request(&xfixes::HideCursor { window: d.root })
            .is_ok()
}

pub(super) fn restore_cursor() {
    if let Ok(d) = display() {
        if d.xfixes {
            let _ = d.conn.send_and_check_request(&xfixes::ShowCursor { window: d.root });
        }
    }
}

/// Empty the frame's input area at the X server, so every click falls through
/// to the window under it. GTK's own click-through request does not hold on
/// X11: the frame went on catching every click the app made. False when no
/// frame is on the desk yet (the window manager lists it once it is mapped).
pub(super) fn pass_clicks_through() -> bool {
    let Ok(d) = display() else {
        return false;
    };
    let frames: Vec<x::Window> = stack(d)
        .into_iter()
        .filter(|window| window.frame())
        .map(|window| window.id)
        .collect();
    if !d.xfixes || frames.is_empty() {
        return false;
    }
    let region: xfixes::Region = d.conn.generate_id();
    if d.conn
        .send_and_check_request(&xfixes::CreateRegion { region, rectangles: &[] })
        .is_err()
    {
        return false;
    }
    for frame in frames {
        let _ = d.conn.send_and_check_request(&xfixes::SetWindowShapeRegion {
            dest: frame,
            dest_kind: xcb::shape::Sk::Input,
            x_offset: 0,
            y_offset: 0,
            region,
        });
    }
    let _ = d.conn.send_and_check_request(&xfixes::DestroyRegion { region });
    true
}

/// Whether a compositor draws the desktop. Without one an X window cannot be
/// see-through, and the frame would black out the whole screen.
pub(super) fn composited() -> bool {
    let Ok(d) = display() else {
        return false;
    };
    let name: &'static str = match d.screen {
        0 => "_NET_WM_CM_S0",
        1 => "_NET_WM_CM_S1",
        _ => return false,
    };
    let selection = atom(d, name);
    d.conn
        .wait_for_reply(d.conn.send_request(&x::GetSelectionOwner { selection }))
        .map(|reply| !reply.owner().is_none())
        .unwrap_or(false)
}

// ── windows ────────────────────────────────────────────────────────────────

/// What a window is, read once per call.
struct Seen {
    id: x::Window,
    rect: Rect,
    pid: u32,
    title: String,
    hidden: bool,
    off_desk: bool,
    maximized: bool,
    skip_taskbar: bool,
    kind_normal: bool,
}

impl Seen {
    fn on_screen(&self) -> bool {
        !self.hidden && !self.off_desk && self.rect.w > 0 && self.rect.h > 0
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.rect.x as f64
            && y >= self.rect.y as f64
            && x < (self.rect.x + self.rect.w as i32) as f64
            && y < (self.rect.y + self.rect.h as i32) as f64
    }

    fn own(&self) -> bool {
        self.pid == std::process::id()
    }

    /// The takeover frame: one of ours, and click-through, so never what a
    /// point is "on".
    fn frame(&self) -> bool {
        self.own() && self.title.contains("computer use")
    }
}

fn title_of(d: &Display, of: x::Window) -> String {
    let title = text_of(d, of, "_NET_WM_NAME");
    if title.is_empty() {
        text_of(d, of, "WM_NAME")
    } else {
        title
    }
}

/// A window's place on the desk, frame included - what a person points at.
fn rect_of(d: &Display, of: x::Window) -> Option<Rect> {
    let geometry = d
        .conn
        .wait_for_reply(d.conn.send_request(&x::GetGeometry {
            drawable: x::Drawable::Window(of),
        }))
        .ok()?;
    let origin = d
        .conn
        .wait_for_reply(d.conn.send_request(&x::TranslateCoordinates {
            src_window: of,
            dst_window: d.root,
            src_x: 0,
            src_y: 0,
        }))
        .ok()?;
    let extents = cardinals(d, of, "_NET_FRAME_EXTENTS");
    let [left, right, top, bottom] = match extents.as_slice() {
        [left, right, top, bottom, ..] => [*left as i32, *right as i32, *top as i32, *bottom as i32],
        _ => [0; 4],
    };
    Some(Rect {
        x: origin.dst_x() as i32 - left,
        y: origin.dst_y() as i32 - top,
        w: (geometry.width() as i32 + left + right).max(0) as u32,
        h: (geometry.height() as i32 + top + bottom).max(0) as u32,
    })
}

fn seen(d: &Display, id: x::Window, desk: Option<u32>) -> Option<Seen> {
    let rect = rect_of(d, id)?;
    let state = atoms_of(d, id, "_NET_WM_STATE");
    let has = |name: &'static str| state.contains(&atom(d, name));
    let kinds = atoms_of(d, id, "_NET_WM_WINDOW_TYPE");
    let normal = [
        atom(d, "_NET_WM_WINDOW_TYPE_NORMAL"),
        atom(d, "_NET_WM_WINDOW_TYPE_DIALOG"),
    ];
    let on_desk = cardinals(d, id, "_NET_WM_DESKTOP").first().copied();
    Some(Seen {
        id,
        rect,
        pid: cardinals(d, id, "_NET_WM_PID").first().copied().unwrap_or(0),
        title: title_of(d, id),
        hidden: has("_NET_WM_STATE_HIDDEN"),
        off_desk: matches!((on_desk, desk), (Some(on), Some(now)) if on != now && on != 0xFFFF_FFFF),
        maximized: has("_NET_WM_STATE_MAXIMIZED_VERT") && has("_NET_WM_STATE_MAXIMIZED_HORZ"),
        skip_taskbar: has("_NET_WM_STATE_SKIP_TASKBAR"),
        kind_normal: kinds.is_empty() || kinds.iter().any(|kind| normal.contains(kind)),
    })
}

/// Every managed window, top of the pile first.
fn stack(d: &Display) -> Vec<Seen> {
    let mut ids: Vec<x::Window> = property(d, d.root, "_NET_CLIENT_LIST_STACKING", 4096)
        .or_else(|| property(d, d.root, "_NET_CLIENT_LIST", 4096))
        .filter(|reply| reply.format() == 32)
        .map(|reply| reply.value::<x::Window>().to_vec())
        .unwrap_or_default();
    ids.reverse();
    let desk = cardinals(d, d.root, "_NET_CURRENT_DESKTOP").first().copied();
    ids.into_iter().filter_map(|id| seen(d, id, desk)).collect()
}

fn active(d: &Display) -> Option<x::Window> {
    property(d, d.root, "_NET_ACTIVE_WINDOW", 1)
        .filter(|reply| reply.format() == 32)
        .and_then(|reply| reply.value::<x::Window>().first().copied())
        .filter(|id| !id.is_none())
}

/// The program behind a window ("firefox"), for naming and matching.
fn process_name(d: &Display, of: x::Window, pid: u32) -> String {
    if pid != 0 {
        if let Ok(path) = std::fs::read_link(format!("/proc/{pid}/exe")) {
            if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                return name.to_string();
            }
        }
        if let Ok(comm) = std::fs::read_to_string(format!("/proc/{pid}/comm")) {
            return comm.trim().to_string();
        }
    }
    // WM_CLASS is "instance\0Class\0": the class names the app.
    let class = text_of(d, of, "WM_CLASS");
    class.split('\0').filter(|part| !part.is_empty()).last().unwrap_or("").to_string()
}

/// The topmost window under a point, the frame left out (it is click-through).
fn under(d: &Display, x: f64, y: f64) -> Option<Seen> {
    stack(d)
        .into_iter()
        .find(|window| window.on_screen() && !window.frame() && window.contains(x, y))
}

pub(super) fn own_window_at(x: f64, y: f64) -> bool {
    display()
        .ok()
        .and_then(|d| under(d, x, y))
        .is_some_and(|window| window.own())
}

pub(super) fn top_window_at(x: f64, y: f64) -> Option<isize> {
    let d = display().ok()?;
    under(d, x, y)
        .filter(|window| !window.own())
        .map(|window| window.id.resource_id() as isize)
}

pub(super) fn own_window_focused() -> bool {
    let Ok(d) = display() else {
        return false;
    };
    let Some(front) = active(d) else {
        return false;
    };
    seen(d, front, None).is_some_and(|window| window.own() && !window.frame())
}

pub(super) fn window_rect(hwnd: isize) -> Option<Rect> {
    rect_of(display().ok()?, window(hwnd))
}

/// What finding a window's controls needs: the process that drew it, its
/// title, and where its own area (inside the window manager's frame) starts.
pub(super) fn identity(hwnd: isize) -> Option<(u32, String, (i32, i32))> {
    let d = display().ok()?;
    let id = window(hwnd);
    let origin = d
        .conn
        .wait_for_reply(d.conn.send_request(&x::TranslateCoordinates {
            src_window: id,
            dst_window: d.root,
            src_x: 0,
            src_y: 0,
        }))
        .ok()?;
    let pid = cardinals(d, id, "_NET_WM_PID").first().copied().unwrap_or(0);
    Some((pid, title_of(d, id), (origin.dst_x() as i32, origin.dst_y() as i32)))
}

pub(super) fn foreground() -> Option<(isize, String, String)> {
    let d = display().ok()?;
    let front = active(d)?;
    let title = title_of(d, front);
    let pid = cardinals(d, front, "_NET_WM_PID").first().copied().unwrap_or(0);
    let app = process_name(d, front, pid);
    if title.is_empty() && app.is_empty() {
        return None;
    }
    Some((front.resource_id() as isize, title, app))
}

/// Every open window the agent could use: titled, an ordinary app window, on
/// the taskbar, not one of our own decorations. Top of the pile first.
pub(super) fn windows() -> Vec<WindowEntry> {
    let Ok(d) = display() else {
        return Vec::new();
    };
    let front = active(d);
    let all = stack(d);
    let mut list = Vec::new();
    for (index, window) in all.iter().enumerate() {
        if window.title.is_empty() || !window.kind_normal || window.skip_taskbar || window.frame() {
            continue;
        }
        if window.rect.w == 0 || window.rect.h == 0 {
            continue;
        }
        let middle = (
            (window.rect.x + window.rect.w as i32 / 2) as f64,
            (window.rect.y + window.rect.h as i32 / 2) as f64,
        );
        let covered = all[..index]
            .iter()
            .any(|above| above.on_screen() && !above.own() && above.contains(middle.0, middle.1));
        list.push(WindowEntry {
            hwnd: window.id.resource_id() as isize,
            title: window.title.clone(),
            app: process_name(d, window.id, window.pid),
            own: window.own(),
            x: window.rect.x,
            y: window.rect.y,
            w: window.rect.w,
            h: window.rect.h,
            // A window on another workspace is off the desk just like a
            // minimized one, and comes back the same way.
            minimized: window.hidden || window.off_desk,
            maximized: window.maximized,
            focused: front == Some(window.id),
            covered_by_other: covered,
        });
    }
    list
}

fn client_message(d: &Display, of: x::Window, name: &'static str, data: [u32; 5]) -> Result<()> {
    let event = x::ClientMessageEvent::new(of, atom(d, name), x::ClientMessageData::Data32(data));
    d.conn
        .send_and_check_request(&x::SendEvent {
            propagate: false,
            destination: x::SendEventDest::Window(d.root),
            event_mask: x::EventMask::SUBSTRUCTURE_NOTIFY | x::EventMask::SUBSTRUCTURE_REDIRECT,
            event: &event,
        })
        .map_err(x_err)
}

/// Ask the window manager to show a window in front, switching workspace and
/// un-minimizing as needed. Source 2 says a pager asked, which window managers
/// grant without their focus-stealing guard.
fn activate(d: &Display, of: x::Window) -> Result<()> {
    let current = active(d).map(|id| id.resource_id()).unwrap_or(0);
    client_message(d, of, "_NET_ACTIVE_WINDOW", [2, x::CURRENT_TIME, current, 0, 0])
}

fn wait_until(limit_ms: u64, mut done: impl FnMut() -> bool) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_millis(limit_ms);
    loop {
        if done() {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn is_hidden(d: &Display, of: x::Window) -> bool {
    atoms_of(d, of, "_NET_WM_STATE").contains(&atom(d, "_NET_WM_STATE_HIDDEN"))
}

fn is_pid_stopped(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .map(|stat| super::proc_stat_stopped(&stat))
        .unwrap_or(false)
}

pub(super) fn is_window_hung(hwnd: isize) -> bool {
    let Ok(d) = display() else {
        return false;
    };
    let pid = cardinals(d, window(hwnd), "_NET_WM_PID")
        .first()
        .copied()
        .unwrap_or(0);
    is_pid_stopped(pid)
}

pub(super) fn unminimize(hwnd: isize) -> bool {
    if is_window_hung(hwnd) {
        return false;
    }
    let Ok(d) = display() else {
        return false;
    };
    let of = window(hwnd);
    if !is_hidden(d, of) {
        return false;
    }
    let _ = activate(d, of);
    wait_until(400, || !is_hidden(d, of));
    true
}

pub(super) fn is_maximized(hwnd: isize) -> bool {
    let Ok(d) = display() else {
        return false;
    };
    seen(d, window(hwnd), None).is_some_and(|window| window.maximized)
}

/// Fill the screen with a window: the state that makes driving an app fast.
/// Returns whether it ended up so, since a fixed-size window may refuse.
pub(super) fn maximize(hwnd: isize) -> bool {
    if is_window_hung(hwnd) {
        return false;
    }
    let Ok(d) = display() else {
        return false;
    };
    let of = window(hwnd);
    if is_hidden(d, of) {
        unminimize(hwnd);
    }
    let vert = atom(d, "_NET_WM_STATE_MAXIMIZED_VERT").resource_id();
    let horz = atom(d, "_NET_WM_STATE_MAXIMIZED_HORZ").resource_id();
    // 1 = add the states; 2 = asked by a pager.
    let _ = client_message(d, of, "_NET_WM_STATE", [1, vert, horz, 2, 0]);
    wait_until(500, || is_maximized(hwnd))
}

pub(super) fn bring_to_front(hwnd: isize) -> Result<()> {
    let d = display()?;
    let of = window(hwnd);
    if rect_of(d, of).is_none() {
        bail!("that window is gone");
    }
    if is_window_hung(hwnd) {
        bail!(
            "that window is not responding, so nothing was sent to it. Wait a few seconds and \
             try again; if it stays frozen, tell the user instead of driving it."
        );
    }
    if active(d) == Some(of) && !is_hidden(d, of) {
        return Ok(());
    }
    activate(d, of)?;
    if wait_until(400, || active(d) == Some(of)) {
        return Ok(());
    }
    // Some window managers want the window raised and focused by hand.
    let _ = d.conn.send_and_check_request(&x::ConfigureWindow {
        window: of,
        value_list: &[x::ConfigWindow::StackMode(x::StackMode::Above)],
    });
    let _ = d.conn.send_and_check_request(&x::SetInputFocus {
        revert_to: x::InputFocus::PointerRoot,
        focus: of,
        time: x::CURRENT_TIME,
    });
    if wait_until(200, || active(d) == Some(of)) {
        return Ok(());
    }
    bail!(
        "the window manager would not hand that window the front. Look at the screen it is on \
         and click it once instead."
    )
}

// ── opening things ─────────────────────────────────────────────────────────

fn detached(program: &str, args: &[&str]) -> Result<()> {
    use std::os::unix::process::CommandExt;
    std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        // Its own process group: the program outlives this app and a stop
        // signal meant for the app's tools never reaches it.
        .process_group(0)
        .spawn()
        .map(|_| ())
        .map_err(|error| anyhow::anyhow!("could not start {program}: {error}"))
}

fn on_path(program: &str) -> bool {
    if program.contains('/') {
        return false;
    }
    std::env::var_os("PATH").is_some_and(|paths| {
        std::env::split_paths(&paths).any(|dir| {
            let candidate = dir.join(program);
            std::fs::metadata(&candidate)
                .is_ok_and(|meta| meta.is_file() && std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0)
        })
    })
}

/// The app menu's entry a name means: "chrome" finds google-chrome.desktop by
/// its file or its Name. An exact name wins over a partial one.
fn desktop_entry(want: &str) -> Option<String> {
    let want = want.to_ascii_lowercase();
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    let home = std::env::var("XDG_DATA_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|_| std::env::var("HOME").map(|home| std::path::Path::new(&home).join(".local/share")));
    if let Ok(home) = home {
        dirs.push(home);
    }
    let system = std::env::var("XDG_DATA_DIRS").unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
    dirs.extend(std::env::split_paths(&system));
    dirs.push("/var/lib/flatpak/exports/share".into());
    let mut best: Option<(u8, String)> = None;
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir.join("applications")) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("desktop") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let mut name = String::new();
            let mut exec = String::new();
            let mut hidden = false;
            let mut in_entry = false;
            for line in text.lines() {
                let line = line.trim();
                if line.starts_with('[') {
                    in_entry = line == "[Desktop Entry]";
                    continue;
                }
                if !in_entry {
                    continue;
                }
                if let Some(value) = line.strip_prefix("Name=") {
                    name = value.to_ascii_lowercase();
                } else if let Some(value) = line.strip_prefix("Exec=") {
                    exec = value.to_string();
                } else if line == "NoDisplay=true" || line == "Hidden=true" || line.starts_with("Type=") && line != "Type=Application" {
                    hidden = true;
                }
            }
            if hidden || exec.is_empty() {
                continue;
            }
            let stem = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let score = if stem == want || name == want {
                3
            } else if stem.ends_with(&format!("-{want}")) || name.split_whitespace().any(|word| word == want) {
                2
            } else if stem.contains(&want) || name.contains(&want) {
                1
            } else {
                0
            };
            if score > best.as_ref().map(|(top, _)| *top).unwrap_or(0) {
                best = Some((score, exec));
            }
        }
    }
    // The Exec line's %u, %F and the like stand for files the menu would pass;
    // opening the app alone passes none.
    best.map(|(_, exec)| {
        exec.split_whitespace()
            .filter(|part| !(part.len() == 2 && part.starts_with('%')))
            .collect::<Vec<_>>()
            .join(" ")
    })
}

/// Open a program, a file, a folder or a web address the way a person would:
/// the name alone is enough ("firefox", "files", a path, an https link).
/// Whether it comes up maximized is settled once its window appears.
pub(super) fn shell_open(target: &str, _maximize: bool, _new_window: bool) -> Result<()> {
    let expanded = match target.strip_prefix("~/") {
        Some(rest) => std::env::var("HOME").map(|home| format!("{home}/{rest}")).unwrap_or_else(|_| target.to_string()),
        None => target.to_string(),
    };
    if target.contains("://") || std::path::Path::new(&expanded).exists() {
        return detached("xdg-open", &[&expanded]);
    }
    // A program by its bare name only, as on Windows and the Mac: words after
    // it would make this a command line that skips run_command's checks.
    let program = target.trim();
    if program.split_whitespace().nth(1).is_some() {
        if target.split_whitespace().next().is_some_and(on_path) {
            bail!(
                "desktop_launch opens a program by its name, a file or a link, without options. \
                 To run a command line, use run_command."
            );
        }
    } else if on_path(program) {
        return detached(program, &[]);
    }
    if let Some(exec) = desktop_entry(target) {
        return detached("sh", &["-c", &exec]);
    }
    bail!(
        "nothing called \"{target}\" was found to open: no program by that name, no app in the \
         menu, and no such file. Check the name, or give the full path."
    )
}

// ── Escape, from anywhere ──────────────────────────────────────────────────

/// Watch every key the user presses, on its own connection, and call
/// `on_escape` for a real Escape. The app's own keys come from XTest's
/// virtual keyboard, so they are told apart by the device that sent them -
/// pressing Escape through a desktop tool never stops the run that asked.
pub(crate) fn watch_escape(on_escape: impl Fn()) {
    if wayland_session() {
        return wayland::watch_escape(on_escape);
    }
    let Ok((conn, screen)) =
        xcb::Connection::connect_with_extensions(None, &[xcb::Extension::Input], &[])
    else {
        crate::startup_log("input-watch: the X display could not be reached for Escape");
        return;
    };
    let ready = conn
        .wait_for_reply(conn.send_request(&xinput::XiQueryVersion {
            major_version: 2,
            minor_version: 2,
        }))
        .is_ok();
    if !ready {
        crate::startup_log("input-watch: this X server has no XInput 2, so Escape is not watched");
        return;
    }
    let Some(root) = conn.get_setup().roots().nth(screen.max(0) as usize).map(|s| s.root()) else {
        return;
    };
    let xtest: Vec<u16> = conn
        .wait_for_reply(conn.send_request(&xinput::XiQueryDevice {
            device: xinput::Device::All,
        }))
        .map(|reply| {
            reply
                .infos()
                .filter(|info| info.name().to_utf8().contains("XTEST"))
                .map(|info| info.device().id())
                .collect()
        })
        .unwrap_or_default();
    let escape: Vec<u32> = {
        let setup = conn.get_setup();
        let (first, last) = (setup.min_keycode(), setup.max_keycode());
        conn.wait_for_reply(conn.send_request(&x::GetKeyboardMapping {
            first_keycode: first,
            count: last - first + 1,
        }))
        .map(|reply| {
            let per = reply.keysyms_per_keycode().max(1) as usize;
            reply
                .keysyms()
                .chunks(per)
                .enumerate()
                .filter(|(_, syms)| syms.contains(&XK_ESCAPE))
                .map(|(index, _)| first as u32 + index as u32)
                .collect()
        })
        .unwrap_or_default()
    };
    let selected = conn.send_and_check_request(&xinput::XiSelectEvents {
        window: root,
        masks: &[xinput::EventMaskBuf::new(
            xinput::Device::AllMaster,
            &[xinput::XiEventMask::RAW_KEY_PRESS],
        )],
    });
    if selected.is_err() || escape.is_empty() {
        crate::startup_log("input-watch: Escape could not be watched on this X display");
        return;
    }
    if crate::startup_logging() {
        eprintln!("[input-watch] escape watched on X11 (keycodes {escape:?}, xtest {xtest:?})");
    }
    loop {
        match conn.wait_for_event() {
            Ok(xcb::Event::Input(xinput::Event::RawKeyPress(event))) => {
                let from_us = xtest.contains(&event.source().id());
                if escape.contains(&event.detail()) && !from_us {
                    on_escape();
                }
            }
            Ok(_) => {}
            Err(xcb::Error::Connection(_)) => {
                crate::startup_log("input-watch: the X display went away");
                return;
            }
            Err(_) => {}
        }
    }
}

