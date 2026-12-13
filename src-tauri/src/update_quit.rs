//! Every copy closes before an update installs.
//!
//! The installer replaces hormachuelos.exe, and Windows refuses to overwrite a
//! program that is running. The copy that runs the update closes itself (the
//! updater plugin exits it), but with Full Control on there can be a second
//! copy running as administrator - and the installer, a normal-user process,
//! is not allowed to close that one. The file stays locked and the installer
//! stops at "Error opening file for writing ... hormachuelos.exe".
//!
//! So before installing, the updating copy leaves a note in the data folder
//! (`quit-for-update.json`) and waits for the others to go. Every copy watches
//! for that note and exits when a fresh one appears that it did not write. A
//! file works across the administrator boundary, where window messages and
//! process kills do not. A copy started after the note - the new version the
//! installer opens - ignores it.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

/// A note older than this is left over from an earlier update, not this one.
const NOTE_FRESH_MS: u64 = 120_000;
/// How long the updating copy waits for the others to close.
const WAIT_FOR_OTHERS: Duration = Duration::from_secs(15);

#[derive(Serialize, Deserialize)]
struct QuitNote {
    pid: u32,
    at_ms: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or(0)
}

fn note_path() -> std::path::PathBuf {
    crate::control::data_dir().join("quit-for-update.json")
}

/// Whether this copy should close for this note: fresh, written by another
/// copy, and written after this copy started (so the new version never obeys it).
fn should_quit(note: &QuitNote, now: u64, my_pid: u32, my_start: u64) -> bool {
    note.pid != my_pid && note.at_ms >= my_start && now.saturating_sub(note.at_ms) < NOTE_FRESH_MS
}

/// Watch for a quit note for the life of the app. Call once at startup.
pub fn watch(app: AppHandle) {
    let my_pid = std::process::id();
    let my_start = now_ms();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let Ok(text) = std::fs::read_to_string(note_path()) else {
            continue;
        };
        let Ok(note) = serde_json::from_str::<QuitNote>(&text) else {
            continue;
        };
        if should_quit(&note, now_ms(), my_pid, my_start) {
            crate::startup_log("update: another copy is installing an update - closing so it can replace the program");
            app.exit(0);
            return;
        }
    });
}

/// Other running copies of this program, by process id.
#[cfg(windows)]
fn other_copies() -> Vec<u32> {
    let me = std::process::id();
    let exe = std::env::current_exe()
        .ok()
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().to_string()))
        .unwrap_or_else(|| "hormachuelos.exe".to_string());
    let mut command = std::process::Command::new("tasklist");
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(output) = command
        .args(["/FI", &format!("IMAGENAME eq {exe}"), "/FO", "CSV", "/NH"])
        .output()
    else {
        return Vec::new();
    };
    // "hormachuelos.exe","30196","Console","1","45,100 K"
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.split("\",\"").nth(1).and_then(|pid| pid.trim_matches('"').parse::<u32>().ok()))
        .filter(|pid| *pid != me)
        .collect()
}

#[cfg(not(windows))]
fn other_copies() -> Vec<u32> {
    Vec::new()
}

/// Ask every other copy to close and wait until they have. Returns how many are
/// still running when the wait ends (0 means the installer can write freely).
pub fn close_other_copies() -> usize {
    let note = QuitNote { pid: std::process::id(), at_ms: now_ms() };
    let _ = std::fs::create_dir_all(crate::control::data_dir());
    if let Ok(text) = serde_json::to_string(&note) {
        let _ = std::fs::write(note_path(), text);
    }
    let started = std::time::Instant::now();
    loop {
        let left = other_copies();
        if left.is_empty() {
            return 0;
        }
        if started.elapsed() >= WAIT_FOR_OTHERS {
            crate::startup_log(&format!("update: {} other copy/copies still running", left.len()));
            return left.len();
        }
        std::thread::sleep(Duration::from_millis(400));
    }
}

