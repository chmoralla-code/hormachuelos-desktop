//! Turns at the shared hands of computer use, one chat at a time.
//!
//! Several chats can run at once, but some of what computer use drives exists
//! only once: the real mouse and keyboard, and the pane's browser view that
//! every website is shown in. Two chats driving either at the same time click
//! into each other's work. So each of those is a lease: the first chat to
//! reach for it holds it while it works, and another chat that needs it waits
//! its turn - its step keeps running - instead of cutting in.
//!
//! A lease is handed on when its chat's run ends, or when the chat has not used
//! it for `IDLE`, so a chat that has moved on to reading or writing never keeps
//! the others waiting. A chat waits at most `MAX_WAIT`, and a stopped chat
//! stops waiting at once.

use anyhow::{bail, Result};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The shared things a chat takes turns at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// The pane's browser: its one real browser view, and the tab on show.
    Browser,
    /// The PC itself: the real pointer, the keyboard and the screen.
    Desktop,
    /// The user's own Chrome: each chat has its own tab there, but only one
    /// can be in front, and a screenshot brings its tab to the front.
    Chrome,
}

impl Kind {
    fn index(self) -> usize {
        match self {
            Kind::Browser => 0,
            Kind::Desktop => 1,
            Kind::Chrome => 2,
        }
    }

    fn noun(self) -> &'static str {
        match self {
            Kind::Browser => "the browser pane",
            Kind::Desktop => "this PC's mouse and keyboard",
            Kind::Chrome => "the user's Chrome",
        }
    }
}

/// A chat unused for this long lets the next one have its turn.
pub const IDLE: Duration = Duration::from_secs(20);

/// The longest a chat waits for its turn before its step gives up.
pub const MAX_WAIT: Duration = Duration::from_secs(300);

#[derive(Clone, Debug)]
struct Holder {
    session: String,
    last_used: Instant,
    /// An action is running right now: never idle, however long it takes.
    busy: bool,
}

static LEASES: Mutex<[Option<Holder>; 3]> = Mutex::new([None, None, None]);

/// One action's hold on a turn. While it lives the turn is busy, so a slow
/// action (a page that takes half a minute to load) never loses it midway;
/// dropping it - the action finished, or failed - starts the idle clock.
#[derive(Debug)]
pub struct Turn {
    kind: Kind,
    session: String,
    /// The chat now holds a turn it did not hold a moment ago - the one
    /// before it finished or went idle, or nobody had it.
    pub fresh: bool,
    /// How long the chat waited for it.
    pub waited: Duration,
}

impl Drop for Turn {
    fn drop(&mut self) {
        let mut leases = LEASES.lock().unwrap();
        if let Some(holder) = leases[self.kind.index()].as_mut() {
            if holder.session == self.session {
                holder.busy = false;
                holder.last_used = Instant::now();
            }
        }
    }
}

/// Take `session`'s turn at `kind` now, if it can be had.
fn try_take(kind: Kind, session: &str, now: Instant, idle: Duration) -> Option<bool> {
    let mut leases = LEASES.lock().unwrap();
    let slot = &mut leases[kind.index()];
    match slot {
        Some(holder) if holder.session == session => {
            holder.last_used = now;
            holder.busy = true;
            Some(false)
        }
        Some(holder) if holder.busy || now.duration_since(holder.last_used) < idle => None,
        _ => {
            *slot = Some(Holder { session: session.to_string(), last_used: now, busy: true });
            Some(true)
        }
    }
}

/// Wait for `session`'s turn at `kind`, and hold it.
///
/// Called before every action on the shared thing, which also keeps the turn
/// fresh while the chat is busy with it.
pub fn acquire(kind: Kind, session: &str, cancel: &Arc<AtomicBool>) -> Result<Turn> {
    acquire_within(kind, session, cancel, MAX_WAIT, IDLE)
}

fn acquire_within(
    kind: Kind,
    session: &str,
    cancel: &Arc<AtomicBool>,
    max_wait: Duration,
    idle: Duration,
) -> Result<Turn> {
    let started = Instant::now();
    loop {
        if let Some(fresh) = try_take(kind, session, Instant::now(), idle) {
            return Ok(Turn {
                kind,
                session: session.to_string(),
                fresh,
                waited: started.elapsed(),
            });
        }
        if cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        if started.elapsed() >= max_wait {
            bail!(
                "another chat has been using {} for over {} minutes, so this step did not \
                 run. Carry on with work that does not need it, or tell the user it is busy \
                 and try again later.",
                kind.noun(),
                max_wait.as_secs() / 60
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Whether a chat other than `session` holds `kind` and is still using it.
pub fn held_by_other(kind: Kind, session: &str) -> bool {
    let leases = LEASES.lock().unwrap();
    matches!(
        &leases[kind.index()],
        Some(holder) if holder.session != session && (holder.busy || holder.last_used.elapsed() < IDLE)
    )
}

/// Hand back every turn `session` holds: its run is over.
pub fn release_all(session: &str) {
    let mut leases = LEASES.lock().unwrap();
    for slot in leases.iter_mut() {
        if slot.as_ref().is_some_and(|holder| holder.session == session) {
            *slot = None;
        }
    }
}

