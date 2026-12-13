//! How the Chat side looks around this PC: `list_folder` and `find_files`.
//!
//! Both only look; nothing here writes, moves or opens a file's contents. Both
//! touch the disk, and `find_files` can run for [`FIND_SECS`] seconds, so a
//! caller on an async task runs them on a blocking thread (`spawn_blocking`).
//!
//! Where the Chat side may not go is `chat_guard::blocked`'s call. It is asked
//! about the folder the model names first (a blocked one is refused), then
//! about every entry: a blocked entry is left out of a listing, a blocked
//! folder is not walked into, a blocked file is not found. Links are listed as
//! links and never followed, so a link cannot carry a walk out of the folder.
//!
//! shortcut: the four everyday folders are found as home plus their English
//! names (and the same under the `OneDrive` folder on Windows), not asked from
//! the system, so a PC with localized folder names is searched only where the
//! model names the folder; upgrade to the system's known folders if people hit
//! it. The 5 s clock is read between entries, so one huge or slow folder can
//! overrun it a little.

use crate::chat_guard::{blocked, Places};
use crate::tools::display_path;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use walkdir::{DirEntry, WalkDir};

pub const LIST_MAX: usize = 200;
pub const FIND_MAX: usize = 50;
/// How far below the searched folder a file may sit, counting the folder
/// itself as 0: a file at `folder/a/b/c/d/e/file` is at depth 6, one more
/// folder down is not searched.
pub const FIND_DEPTH: usize = 6;
pub const FIND_SECS: u64 = 5;

pub(crate) fn refused(why: &str) -> String {
    format!("{why} is blocked for safety; don't try another way.")
}

/// What is in `path`: `{"folder", "entries": [{"name", "kind", "size", "modified"}], "more"}`.
/// `kind` is "folder", "file" or "link"; `size` is bytes, for files only (null otherwise);
/// `modified` is an RFC 3339 UTC time or null. Folders come first, then everything else, each
/// group by name ignoring case. At most [`LIST_MAX`] entries; `more` is how many were left
/// out. Blocked entries are left out and not counted. A folder that is blocked, is not a
/// folder or cannot be read is an error of one plain sentence.
pub fn list_folder(path: &Path, places: &Places) -> Result<Value, String> {
    if let Some(why) = blocked(path, places) {
        return Err(refused(why));
    }
    let shown = display_path(path);
    if !path.is_dir() {
        return Err(if path.exists() { format!("{shown} is not a folder.") } else { format!("{shown} doesn't exist.") });
    }
    let read = std::fs::read_dir(path).map_err(|_| format!("{shown} can't be read."))?;
    // Each entry's kind comes with the listing itself, so sorting needs no second look at the disk.
    let mut found: Vec<(String, &'static str, PathBuf)> = read
        .flatten()
        .map(|entry| {
            let kind = match entry.file_type() {
                Ok(kind) if kind.is_symlink() => "link",
                Ok(kind) if kind.is_dir() => "folder",
                _ => "file",
            };
            (entry.file_name().to_string_lossy().into_owned(), kind, entry.path())
        })
        .collect();
    found.sort_by_cached_key(|(name, kind, _)| (*kind != "folder", name.to_lowercase(), name.clone()));
    let mut entries = Vec::new();
    let mut more = 0;
    for (name, kind, full) in found {
        // Every entry is judged, so `more` never counts one the model may not see.
        if blocked(&full, places).is_some() {
            continue;
        }
        if entries.len() == LIST_MAX {
            more += 1;
            continue;
        }
        let meta = std::fs::symlink_metadata(&full).ok();
        entries.push(json!({
            "name": name,
            "kind": kind,
            "size": if kind == "file" { meta.as_ref().map(|meta| meta.len()) } else { None },
            "modified": meta.and_then(|meta| meta.modified().ok()).and_then(iso_utc),
        }));
    }
    Ok(json!({ "folder": shown, "entries": entries, "more": more }))
}

/// The files whose name matches `name` ([`name_matches`]) in each of `folders`, newest first:
/// `{"matches": [{"path", "size", "modified"}], "more", "cut_short"}`. At most [`FIND_MAX`]
/// matches; `more` is how many were left out. `cut_short` is true when the [`FIND_SECS`] limit
/// stopped the walk before it finished, so there may be matches beyond what `more` counts.
/// Folders are searched to [`FIND_DEPTH`]; `.git`, `node_modules` and blocked folders are not
/// walked into. Entries that cannot be read are skipped. A folder that is blocked or is not a
/// folder is an error, and so is a stop through `cancel` ("Stopped.").
pub fn find_files(name: &str, folders: &[PathBuf], places: &Places, cancel: &AtomicBool) -> Result<Value, String> {
    find_until(name, folders, places, cancel, Instant::now() + Duration::from_secs(FIND_SECS))
}

fn find_until(name: &str, folders: &[PathBuf], places: &Places, cancel: &AtomicBool, deadline: Instant) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Give a file name, or part of one, to look for.".into());
    }
    if folders.is_empty() {
        return Err("There is no folder to search in.".into());
    }
    // Every folder is checked before the first walk, so a bad one fails at once, not after 5 s.
    for folder in folders {
        if let Some(why) = blocked(folder, places) {
            return Err(refused(why));
        }
        if !folder.is_dir() {
            return Err(format!("{} is not a folder.", display_path(folder)));
        }
    }
    let mut hits: Vec<(Option<SystemTime>, String, u64)> = Vec::new();
    let mut cut_short = false;
    // `follow_links` stays off: a link is never walked into.
    'folders: for folder in folders {
        let walk = WalkDir::new(folder).max_depth(FIND_DEPTH).into_iter().filter_entry(|entry| entry.depth() == 0 || !skipped_dir(entry, places));
        for entry in walk {
            if cancel.load(Ordering::Relaxed) {
                return Err("Stopped.".into());
            }
            if Instant::now() >= deadline {
                cut_short = true;
                break 'folders;
            }
            let Ok(entry) = entry else { continue };
            if !entry.file_type().is_file() || !name_matches(name, &entry.file_name().to_string_lossy()) || blocked(entry.path(), places).is_some() {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            hits.push((meta.modified().ok(), display_path(entry.path()), meta.len()));
        }
    }
    // Newest first, a file with no known time last; the path settles a tie, so a file reached
    // through two of the folders sits next to itself and is listed once.
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    hits.dedup_by(|a, b| a.1 == b.1);
    let more = hits.len().saturating_sub(FIND_MAX);
    hits.truncate(FIND_MAX);
    let matches: Vec<Value> = hits.into_iter().map(|(time, path, size)| json!({ "path": path, "size": size, "modified": time.and_then(iso_utc) })).collect();
    Ok(json!({ "matches": matches, "more": more, "cut_short": cut_short }))
}

/// A folder the walk does not enter: `.git`, `node_modules` or a place the guard blocks.
fn skipped_dir(entry: &DirEntry, places: &Places) -> bool {
    entry.file_type().is_dir()
        && (entry.file_name().eq_ignore_ascii_case(".git") || entry.file_name().eq_ignore_ascii_case("node_modules") || blocked(entry.path(), places).is_some())
}

/// `file_name` matches `pattern`, ignoring case. Plain text matches anywhere in the name
/// ("report" finds "Q3 REPORT.pdf"). A `*` stands for any run of characters, and the pattern
/// still matches anywhere in the name, as if it began and ended with a `*`: "q*final" finds
/// "Q3-final.docx", and "*.pdf" finds "a.PDF" (and "a.pdf.bak", a cost of not anchoring).
pub fn name_matches(pattern: &str, file_name: &str) -> bool {
    let (pattern, name) = (pattern.to_lowercase(), file_name.to_lowercase());
    let mut rest = name.as_str();
    // Each piece between stars is found after the one before it.
    for piece in pattern.split('*').filter(|piece| !piece.is_empty()) {
        match rest.find(piece) {
            Some(at) => rest = &rest[at + piece.len()..],
            None => return false,
        }
    }
    true
}

/// Desktop, Documents, Downloads and Pictures under the home folder and, on Windows, under the
/// `OneDrive` folder (OneDrive moves them there); only those that exist, each once.
pub fn default_folders() -> Vec<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    let onedrive = if cfg!(windows) { std::env::var_os("OneDrive").map(PathBuf::from) } else { None };
    everyday_folders(home.as_deref(), onedrive.as_deref())
}

fn everyday_folders(home: Option<&Path>, onedrive: Option<&Path>) -> Vec<PathBuf> {
    let mut folders = Vec::new();
    // Where each folder really is, so two spellings of one folder are searched once.
    let mut real_ones: Vec<PathBuf> = Vec::new();
    for base in [home, onedrive].into_iter().flatten() {
        for name in ["Desktop", "Documents", "Downloads", "Pictures"] {
            let folder = base.join(name);
            let Ok(real) = std::fs::canonicalize(&folder) else { continue };
            if real.is_dir() && !real_ones.contains(&real) {
                real_ones.push(real);
                folders.push(folder);
            }
        }
    }
    folders
}

/// `time` as an RFC 3339 UTC time, like "2026-11-20T14:03:09Z"; None before 1970.
fn iso_utc(time: SystemTime) -> Option<String> {
    let secs = time.duration_since(UNIX_EPOCH).ok()?.as_secs();
    let (days, rest) = ((secs / 86_400) as i64, secs % 86_400);
    // Days since 1970-01-01 to a calendar date (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let (era, day_of_era) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    Some(format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60))
}

