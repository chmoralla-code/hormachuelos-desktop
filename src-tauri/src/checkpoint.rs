use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

/// A file larger than this is not copied aside: undo leaves it as it is, and
/// the step that changed it says so.
pub const SNAPSHOT_LIMIT: u64 = 50 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileSnapshot {
    pub absolute_path: String,
    pub existed: bool,
    /// The text, inline: how journals written before blob files kept it.
    /// Still read, so an older journal on disk restores; no longer written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// The file's bytes as they were, in a file of its own beside the journal
    /// (see `blob_dir`): binary files restore too, and the JSON rewritten on
    /// every write stays small.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob: Option<String>,
    /// Set when this run moved `moved_from` to this path: undo moves it back,
    /// a folder included, without a copy of every file inside it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved_from: Option<String>,
}

impl FileSnapshot {
    /// Whether undo can put this path back the way it was.
    fn restorable(&self) -> bool {
        !self.existed || self.content.is_some() || self.blob.is_some() || self.moved_from.is_some()
    }
}

/// How a file was left by this run's own last write, delete or move: what a
/// finished run is checked against before it may call itself done.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WrittenFile {
    pub absolute_path: String,
    /// False when the run's last step removed or moved it away.
    pub present: bool,
    #[serde(default)]
    pub len: u64,
    #[serde(default)]
    pub hash: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct RunCheckpoint {
    pub session_id: String,
    pub snapshots: Vec<FileSnapshot>,
    #[serde(default)]
    pub written: Vec<WrittenFile>,
}

/// A session id becomes a file name, so it is held to the same shape thread
/// ids are: anything else could step outside the checkpoint folder.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn journal_path(dir: &Path, session_id: &str) -> Result<PathBuf> {
    if !valid_id(session_id) {
        bail!("invalid session id");
    }
    Ok(dir.join(format!("{session_id}.json")))
}

/// The folder beside a journal that holds its snapshots' bytes.
fn blob_dir(dir: &Path, session_id: &str) -> Result<PathBuf> {
    Ok(journal_path(dir, session_id)?.with_extension("blobs"))
}

/// Subagents of one run share its journal and write at the same time, so
/// every load-change-save of a journal, and every restore and clear, holds
/// this: unguarded, two steps each saved a journal missing the other's file.
fn journal_lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|held| held.into_inner())
}

/// Forget a run's journal. Called when a run starts, so the ledger only ever
/// holds what THIS run touched - kept across runs, a cancel would roll files
/// back to the state before a run that had already finished and been kept -
/// and again once a cancelled run's restore has been applied.
pub fn clear(dir: &Path, session_id: &str) -> Result<()> {
    let _lock = journal_lock();
    let path = journal_path(dir, session_id)?;
    if path.exists() {
        fs::remove_file(&path)?;
    }
    let blobs = blob_dir(dir, session_id)?;
    if blobs.exists() {
        fs::remove_dir_all(&blobs)?;
    }
    Ok(())
}

/// Keep how `path` is right now, so undo can put it back. A step that should
/// say when undo cannot calls `snapshot_before_paths` for the line to show.
pub fn snapshot_before_path(dir: &Path, session_id: &str, path: &Path) -> Result<()> {
    snapshot_before_paths(dir, session_id, &[path.to_path_buf()]).map(|_| ())
}

/// Keep how each path is right now, under one journal save however many there
/// are. Only the first snapshot of a path in a run counts: it is the state
/// before the run. Returns a line for the step's result naming any file undo
/// cannot put back - one too large, or unreadable, to copy aside.
pub fn snapshot_before_paths(dir: &Path, session_id: &str, paths: &[PathBuf]) -> Result<Option<String>> {
    let _lock = journal_lock();
    fs::create_dir_all(dir)?;
    let mut journal = load_from(dir, session_id)?;
    let blobs = blob_dir(dir, session_id)?;
    let mut lost: Vec<String> = Vec::new();
    for path in paths {
        let key = path.to_string_lossy().into_owned();
        // A move record is an action, not the path's earlier state.
        let earlier = journal
            .snapshots
            .iter()
            .find(|s| s.absolute_path == key && s.moved_from.is_none());
        let snapshot = match earlier {
            Some(earlier) => earlier.clone(),
            None => {
                let index = journal.snapshots.len();
                let taken = take_snapshot(path, &blobs, index)?;
                journal.snapshots.push(taken.clone());
                taken
            }
        };
        if !snapshot.restorable() {
            lost.push(crate::tools::display_path(path));
        }
    }
    save_to(dir, &journal)?;
    Ok((!lost.is_empty()).then(|| {
        format!(
            "Undo cannot put back {}: no copy was kept (larger than {} MB, or it could not be read).",
            lost.join(", "),
            SNAPSHOT_LIMIT / (1024 * 1024)
        )
    }))
}

fn take_snapshot(path: &Path, blobs: &Path, index: usize) -> Result<FileSnapshot> {
    let mut snapshot = FileSnapshot {
        absolute_path: path.to_string_lossy().into_owned(),
        existed: path.exists(),
        content: None,
        blob: None,
        moved_from: None,
    };
    let fits = fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() <= SNAPSHOT_LIMIT);
    // A file that is too large or unreadable still exists; it stays recorded
    // as present without bytes, so a restore can never delete what it cannot
    // re-create.
    if fits {
        if let Ok(bytes) = fs::read(path) {
            fs::create_dir_all(blobs)?;
            let name = format!("{index}.bin");
            fs::write(blobs.join(&name), bytes)?;
            snapshot.blob = Some(name);
        }
    }
    Ok(snapshot)
}

/// Note that this run is about to move `from` to `to`, so undo moves it back.
/// One record covers a whole folder; nothing inside it is copied.
pub fn record_move(dir: &Path, session_id: &str, from: &Path, to: &Path) -> Result<()> {
    let _lock = journal_lock();
    fs::create_dir_all(dir)?;
    let mut journal = load_from(dir, session_id)?;
    journal.snapshots.push(FileSnapshot {
        absolute_path: to.to_string_lossy().into_owned(),
        existed: false,
        content: None,
        blob: None,
        moved_from: Some(from.to_string_lossy().into_owned()),
    });
    save_to(dir, &journal)
}

/// A snapshot's bytes as they were before the run, when it kept them.
fn before_bytes(snapshot: &FileSnapshot, blobs: &Path) -> Option<Vec<u8>> {
    match (&snapshot.blob, &snapshot.content) {
        (Some(name), _) => fs::read(blobs.join(name)).ok(),
        (None, Some(text)) => Some(text.as_bytes().to_vec()),
        (None, None) => None,
    }
}

/// FNV-1a: a stable fingerprint, so a file is compared by what is in it
/// without the journal holding a second copy of every file.
fn fingerprint(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Note how a file stands right after this run changed it. Called after every
/// successful write, edit, delete, move and copy; the latest call per file wins.
pub fn record_written(dir: &Path, session_id: &str, path: &Path) -> Result<()> {
    let _lock = journal_lock();
    fs::create_dir_all(dir)?;
    let mut journal = load_from(dir, session_id)?;
    let key = path.to_string_lossy().into_owned();
    let entry = match fs::read(path) {
        Ok(bytes) => WrittenFile {
            absolute_path: key.clone(),
            present: true,
            len: bytes.len() as u64,
            hash: fingerprint(&bytes),
        },
        Err(_) => WrittenFile {
            absolute_path: key.clone(),
            present: path.exists(),
            len: 0,
            hash: 0,
        },
    };
    journal.written.retain(|item| item.absolute_path != key);
    journal.written.push(entry);
    save_to(dir, &journal)
}

/// What a run's `done` check found.
#[derive(Debug, Default)]
pub struct Verification {
    /// Files this run changed and left in place.
    pub checked: usize,
    /// One plain line per file that is not the way the run left it.
    pub problems: Vec<String>,
}

/// Re-read every file this run changed and compare it with how the run left
/// it: a written file that is missing or has different content now, or a
/// deleted file that is back. `claimed` are paths the run's summary names; one
/// that does not exist - and that the run did not remove - is a problem too.
pub fn verify(dir: &Path, session_id: &str, root: Option<&Path>, claimed: &[String]) -> Result<Verification> {
    let journal = {
        let _lock = journal_lock();
        load_from(dir, session_id)?
    };
    let blobs = blob_dir(dir, session_id)?;
    let mut result = Verification::default();
    let claimed_keys: Vec<String> = claimed
        .iter()
        .filter_map(|raw| {
            let candidate = Path::new(raw);
            if candidate.is_absolute() {
                Some(candidate.to_path_buf())
            } else {
                root.map(|root| root.join(candidate))
            }
        })
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    for item in &journal.written {
        let path = Path::new(&item.absolute_path);
        let shown = shown_path(path, root);
        if item.present {
            if !path.exists() && cleaned_up(&journal, item, &claimed_keys) {
                continue;
            }
            result.checked += 1;
            match fs::read(path) {
                Err(_) if !path.exists() => result.problems.push(format!("{shown} - written in this run, but it is no longer on disk")),
                Err(_) => {}
                Ok(bytes) => {
                    // A later step may change a written file on purpose - a
                    // formatter, a build step - so only a file that is back to
                    // exactly how it was before this run counts as lost work.
                    let changed = bytes.len() as u64 != item.len || fingerprint(&bytes) != item.hash;
                    let before = || {
                        journal
                            .snapshots
                            .iter()
                            .find(|snapshot| snapshot.absolute_path == item.absolute_path && snapshot.moved_from.is_none())
                            .and_then(|snapshot| before_bytes(snapshot, &blobs))
                    };
                    if changed && before().is_some_and(|before| before == bytes) {
                        result.problems.push(format!(
                            "{shown} - back to how it was before this run: the change was lost or reverted by a later step"
                        ));
                    }
                }
            }
        } else if path.is_file() {
            result.problems.push(format!("{shown} - removed in this run, but it is back on disk"));
        }
    }
    for raw in claimed {
        let candidate = Path::new(raw);
        let path = if candidate.is_absolute() {
            candidate.to_path_buf()
        } else if let Some(root) = root {
            root.join(candidate)
        } else {
            continue;
        };
        let key = path.to_string_lossy().into_owned();
        let removed = journal.written.iter().any(|item| !item.present && item.absolute_path == key);
        if !removed && !path.exists() {
            result.problems.push(format!("{raw} - named in the summary, but no such file exists"));
        }
    }
    Ok(result)
}

/// Whether a written file that is gone was cleared away on purpose: the run
/// deleted it or a folder above it, or it was a file this run created itself
/// and the summary does not name it - a scratch script the run tidied up. Read
/// as lost work, a deleted `supabase/.temp` folder bounced `done` and the agent
/// wrote all 17 probe scripts back into the project (Oct 12). A file that was
/// there before the run, or one the summary names, still counts as missing.
fn cleaned_up(journal: &RunCheckpoint, item: &WrittenFile, claimed_keys: &[String]) -> bool {
    let path = Path::new(&item.absolute_path);
    let removed_with_folder = journal
        .written
        .iter()
        .any(|other| !other.present && path.starts_with(Path::new(&other.absolute_path)));
    if removed_with_folder {
        return true;
    }
    let existed_before = journal
        .snapshots
        .iter()
        .any(|snapshot| snapshot.absolute_path == item.absolute_path && snapshot.existed);
    !existed_before && !claimed_keys.contains(&item.absolute_path)
}

/// A path as the user would recognise it: relative to the project when inside it.
fn shown_path(path: &Path, root: Option<&Path>) -> String {
    root.and_then(|root| path.strip_prefix(root).ok())
        .map(|relative| relative.display().to_string())
        .unwrap_or_else(|| path.display().to_string())
}

/// File paths a summary names in `backticks` - the way a model names the files
/// it created - that look like real files: a name with an extension, no URL.
pub fn claimed_paths(summary: &str) -> Vec<String> {
    let mut found = Vec::new();
    for (index, part) in summary.split('`').enumerate() {
        if index % 2 == 0 {
            continue;
        }
        let token = part.trim().trim_start_matches("./").trim_start_matches(".\\");
        let looks_like_file = !token.is_empty()
            && !token.contains(char::is_whitespace)
            && !token.contains("://")
            && !token.contains('*')
            && !token.starts_with('-')
            && token.len() <= 200
            && Path::new(token)
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| (1..=6).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()))
            && (token.contains('/') || token.contains('\\'));
        if looks_like_file && !found.iter().any(|seen: &String| seen == token) {
            found.push(token.to_string());
        }
    }
    found
}

pub fn load_from(dir: &Path, session_id: &str) -> Result<RunCheckpoint> {
    let path = journal_path(dir, session_id)?;
    if path.exists() {
        Ok(serde_json::from_str(&fs::read_to_string(&path)?)?)
    } else {
        Ok(RunCheckpoint {
            session_id: session_id.into(),
            snapshots: Vec::new(),
            written: Vec::new(),
        })
    }
}

pub fn save_to(dir: &Path, checkpoint: &RunCheckpoint) -> Result<()> {
    fs::create_dir_all(dir)?;
    let path = journal_path(dir, &checkpoint.session_id)?;
    crate::config::write_atomic(&path, &serde_json::to_vec_pretty(checkpoint)?)
}

/// Put every path the journal holds back the way it was, newest change first.
/// One file that cannot be put back - locked, say - never stops the others;
/// the error names each that failed, and the journal is left for the caller
/// to keep, so the restore can be tried again.
pub fn restore(dir: &Path, session_id: &str) -> Result<usize> {
    let _lock = journal_lock();
    fs::create_dir_all(dir)?;
    let checkpoint = load_from(dir, session_id)?;
    let blobs = blob_dir(dir, session_id)?;
    let mut restored = 0usize;
    let mut failed: Vec<String> = Vec::new();
    for snapshot in checkpoint.snapshots.iter().rev() {
        match restore_one(snapshot, &blobs) {
            Ok(true) => restored += 1,
            Ok(false) => {}
            Err(error) => failed.push(format!(
                "{} ({error})",
                crate::tools::display_path(Path::new(&snapshot.absolute_path))
            )),
        }
    }
    if !failed.is_empty() {
        bail!("{} file(s) could not be put back: {}", failed.len(), failed.join("; "));
    }
    Ok(restored)
}

/// Put one path back. False when there was nothing to do.
fn restore_one(snapshot: &FileSnapshot, blobs: &Path) -> Result<bool> {
    let path = Path::new(&snapshot.absolute_path);
    if let Some(from) = &snapshot.moved_from {
        let from = Path::new(from);
        if !path.exists() {
            return Ok(false);
        }
        if from.exists() {
            bail!("{} is in the way", crate::tools::display_path(from));
        }
        if let Some(parent) = from.parent() {
            fs::create_dir_all(parent)?;
        }
        // A file moved across drives cannot be renamed back; it is copied.
        if fs::rename(path, from).is_err() {
            if !path.is_file() {
                bail!("it could not be moved back to {}", crate::tools::display_path(from));
            }
            fs::copy(path, from)?;
            fs::remove_file(path)?;
        }
        return Ok(true);
    }
    if !snapshot.existed {
        // Only a file this run made is removed; a folder is left alone.
        if !path.is_file() {
            return Ok(false);
        }
        fs::remove_file(path)?;
        return Ok(true);
    }
    let bytes = match (&snapshot.blob, &snapshot.content) {
        (Some(name), _) => fs::read(blobs.join(name))?,
        (None, Some(text)) => text.as_bytes().to_vec(),
        // No copy was kept: the file is left as it is, never deleted.
        (None, None) => return Ok(false),
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, bytes)?;
    Ok(true)
}

