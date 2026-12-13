use crate::attachments::Attachment;
use crate::config::Settings;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::usage::{ServerWindow, UsageEntry};

/// How many handed-over messages one run may hold at once. A person can send
/// a few while the model works; past this, the chat's own queue is the better
/// place, so the extra messages wait there and go out as their own run.
const STEER_LIMIT: usize = 20;

/// One message the user sent into a run that was already working. The run's
/// loop picks these up between steps, so the next model call reads them the
/// way it reads any other user turn.
#[derive(Debug, Clone)]
pub struct SteerMessage {
    /// The frontend's id for its queued message, echoed back when the steer is
    /// picked up so the queue row can move into the transcript.
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
}

#[derive(Default)]
pub struct AppState {
    pub project_root: Mutex<Option<PathBuf>>,
    pub settings: Mutex<Settings>,
    pub cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Messages handed to live runs, keyed by session, drained by the loop.
    pub steers: Mutex<HashMap<String, Vec<SteerMessage>>>,
    pub active_run: Mutex<Option<String>>,
    pub active_pid: Mutex<Option<u32>>,
    /// Token usage per model call, kept in memory and flushed to disk.
    pub usage: Mutex<Vec<UsageEntry>>,
    /// The account (user id) `usage` belongs to: one ledger per account, so a
    /// different login never inherits the previous account's numbers. None
    /// means signed out.
    pub account: Mutex<Option<String>>,
    /// The account's own windows, as the website computed them: every PC on
    /// the account added together, with the 5-hour cap riding along whenever
    /// that client has it switched on. When they are here they are what the
    /// app shows and stops at, so the numbers on the account page and in the
    /// app are one and the same. None means the account has not answered yet,
    /// and the app falls back to its own weekly tally until it does.
    pub server_window: Mutex<Option<ServerWindow>>,
    pub runtime_keys: Mutex<HashMap<String, String>>,
    pub backup_route: Mutex<Option<BackupRoute>>,
    pub alias_routes: Mutex<HashMap<String, AliasRoute>>,
}

/// One house name's own provider, model and key, as the dashboard set it.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasRoute {
    pub alias_id: String,
    pub provider: String,
    pub model: String,
    pub key: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BackupRoute {
    pub provider: String,
    pub model: String,
    pub key: String,
    pub primary_full: bool,
}

impl AppState {
    /// The account key for `provider`, when one has been fetched.
    pub fn runtime_key_for(&self, provider: &str) -> Option<String> {
        self.runtime_keys.lock().unwrap().get(provider).cloned()
    }

    /// Adopt (or clear, with `None`) the account key for one provider.
    pub fn set_runtime_key(&self, provider: &str, key: Option<&str>) {
        let provider = provider.trim();
        let mut keys = self.runtime_keys.lock().unwrap();
        match key.map(str::trim).filter(|value| !value.is_empty()) {
            Some(key) => {
                keys.insert(provider.to_string(), key.to_string());
            }
            None => {
                keys.remove(provider);
            }
        }
    }

    pub fn cancel_for(&self, session_id: &str) -> Arc<AtomicBool> {
        self.cancel_flags
            .lock()
            .unwrap()
            .entry(session_id.to_string())
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .clone()
    }

    /// A run for this chat is in flight (its flag is removed when it ends)
    /// and has not been asked to stop.
    pub fn is_running(&self, session_id: &str) -> bool {
        self.cancel_flags
            .lock()
            .unwrap()
            .get(session_id)
            .is_some_and(|flag| !flag.load(std::sync::atomic::Ordering::SeqCst))
    }

    /// Any chat has a run in flight.
    pub fn any_running(&self) -> bool {
        self.cancel_flags
            .lock()
            .unwrap()
            .values()
            .any(|flag| !flag.load(std::sync::atomic::Ordering::SeqCst))
    }

    pub fn stop_all(&self) {
        for flag in self.cancel_flags.lock().unwrap().values() {
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// Stop just one chat's run. Returns whether a run was waiting on that
    /// session; unknown ids are ignored rather than stopping everyone.
    pub fn stop_session(&self, session_id: &str) -> bool {
        match self.cancel_flags.lock().unwrap().get(session_id) {
            Some(flag) => {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    pub fn root(&self) -> Option<PathBuf> {
        self.project_root.lock().unwrap().clone()
    }

    /// Hand a message to a run that is already working. False when nothing is
    /// waiting on this session (or when the run already holds its fill), in
    /// which case the caller keeps the message in the chat's own queue.
    ///
    /// The liveness check and the push happen under the same lock as the run's
    /// own shutdown, so a message can never land in a map nobody will read.
    pub fn push_steer(&self, session_id: &str, message: SteerMessage) -> bool {
        let flags = self.cancel_flags.lock().unwrap();
        if !flags.contains_key(session_id) {
            return false;
        }
        let mut pending = self.steers.lock().unwrap();
        let queue = pending.entry(session_id.to_string()).or_default();
        if queue.len() >= STEER_LIMIT {
            return false;
        }
        queue.push(message);
        true
    }

    /// Everything waiting for this session, taken in one go: the run's loop
    /// owns them now, and reads them at its next step.
    pub fn take_steers(&self, session_id: &str) -> Vec<SteerMessage> {
        self.steers
            .lock()
            .unwrap()
            .remove(session_id)
            .unwrap_or_default()
    }

    /// Whether a message is waiting to join this run: a reply still being
    /// written is cut short for it, so it does not wait for the whole answer.
    pub fn has_steers(&self, session_id: &str) -> bool {
        self.steers
            .lock()
            .unwrap()
            .get(session_id)
            .is_some_and(|queue| !queue.is_empty())
    }

    /// Close a run and hand back the messages it never got to read. Removing
    /// the flag in the same breath is what makes the hand-back complete: any
    /// steer arriving after this is refused, so it stays in the chat's queue
    /// and goes out as its own run instead of waiting for a loop that ended.
    pub fn end_run_steers(&self, session_id: &str) -> Vec<SteerMessage> {
        let mut flags = self.cancel_flags.lock().unwrap();
        let pending = self
            .steers
            .lock()
            .unwrap()
            .remove(session_id)
            .unwrap_or_default();
        flags.remove(session_id);
        pending
    }

    /// No project open: chats go back to the plain workspace folder.
    pub fn clear_root(&self) {
        *self.project_root.lock().unwrap() = None;
    }

    pub fn set_root(&self, root: PathBuf) {
        *self.project_root.lock().unwrap() = Some(root);
    }
}

