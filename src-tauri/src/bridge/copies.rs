//! Separate copy: a Bridge chat can work in its own copy of the project, so
//! two agents (or a Compare twin) never overwrite each other or the user's own
//! edits. When the chat is done, "Keep changes" applies what changed to the
//! real project and the copy is removed; "Discard" just removes it.
//!
//! The copy is made the way Build battle makes its sides (`battle.rs`): the
//! project as it is now - committed work, uncommitted changes and new files -
//! snapshotted as one commit through a throwaway index, checked out as a git
//! worktree. Small ignored files (`.env`, local settings) come along, within a
//! budget: a project's ignored media or caches can run to gigabytes, and the
//! agent can rebuild what it needs. Copies live in the app's data folder,
//! never inside the project.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::battle::{git, git_env, git_raw, snapshot, LEFT_BEHIND};

/// The ignored files a copy brings along: each this small, and no more than
/// this many or this much in all.
const IGNORED_MAX_FILE: u64 = 5 * 1024 * 1024;
const IGNORED_MAX_TOTAL: u64 = 100 * 1024 * 1024;
const IGNORED_MAX_FILES: usize = 2000;
/// Deep project paths pass Windows' old 260-character limit inside the copy.
const LONG_PATHS: &str = "core.longpaths=true";

#[derive(Serialize, Deserialize)]
struct CopyFile {
    project: PathBuf,
    base: String,
    /// The project's folder inside its repo ("app/"), empty at the repo's top.
    #[serde(default)]
    prefix: String,
    /// Worktree directory name under `<home>/<chat>/` (unique per chat).
    #[serde(default)]
    worktree: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopyInfo {
    /// The project's folder inside the copy: where the agent works.
    path: String,
    /// Files that differ from the project as it was when the copy was made.
    changed: usize,
}

fn repo_lock(root: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let canon = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut map = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    map.entry(canon).or_default().clone()
}

fn copies_home() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("HOME")).ok_or("no app data folder")?;
    Ok(Path::new(&base).join("HORMACHUELOS").join("bridge-copies"))
}

/// Chat ids are the app's own (uuid-like); anything else is refused, so the
/// page can never point a copy at an arbitrary folder.
fn valid_chat(chat: &str) -> bool {
    !chat.is_empty() && chat.len() <= 128 && chat.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn record_of(folder: &Path) -> Option<CopyFile> {
    std::fs::read(folder.join("copy.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok())
}

fn worktree_dir(folder: &Path, worktree: &str) -> PathBuf {
    let name = if worktree.is_empty() { "copy" } else { worktree };
    folder.join(name)
}

fn project_dir(folder: &Path, record: &CopyFile) -> PathBuf {
    let wt = worktree_dir(folder, &record.worktree);
    if record.prefix.is_empty() { wt } else { wt.join(&record.prefix) }
}

/// Whether `folder` can have a copy: inside a git repo with at least one commit.
fn can_copy(folder: &Path) -> bool {
    git(folder, &["rev-parse", "--verify", "HEAD"]).is_ok()
}

fn start_at(home: &Path, root: &Path, chat: &str) -> Result<CopyInfo, String> {
    if !valid_chat(chat) {
        return Err("unknown chat".into());
    }
    let _repo_guard = repo_lock(root);
    let _repo_lock = _repo_guard.lock().unwrap_or_else(|e| e.into_inner());
    let folder = home.join(chat);
    if record_of(&folder).is_some() {
        return status_at(home, chat);
    }
    let inside = git(root, &["rev-parse", "--is-inside-work-tree"])
        .map_err(|error| format!("A separate copy needs a git project. Ask the agent to run git init and make a first commit. ({error})"))?;
    if inside != "true" {
        return Err("A separate copy needs a git project. Ask the agent to run git init and make a first commit.".into());
    }
    let head = git(root, &["rev-parse", "HEAD"])
        .map_err(|_| "A separate copy needs at least one commit in this project.".to_string())?;
    let prefix = git(root, &["rev-parse", "--show-prefix"]).unwrap_or_default().trim_end_matches('/').to_string();
    std::fs::create_dir_all(&folder).map_err(|e| format!("could not make the copy's folder: {e}"))?;
    let worktree_name = format!("copy-{chat}");
    let wt_path = worktree_dir(&folder, &worktree_name);
    let record = CopyFile { project: root.to_path_buf(), base: String::new(), prefix: prefix.clone(), worktree: worktree_name };
    let dest_dir = project_dir(&folder, &record);
    let made = (|| {
        let base = snapshot(root, &head, &folder)?;
        git(
            root,
            &["-c", LONG_PATHS, "-c", "core.hooksPath=", "worktree", "add", "--detach", &wt_path.to_string_lossy(), &base],
        )?;
        let saved_record = CopyFile { base, ..record };
        let bytes = serde_json::to_vec(&saved_record).unwrap_or_default();
        crate::config::write_atomic(&folder.join("copy.json"), &bytes)
            .map_err(|e| format!("could not save the copy: {e}"))?;
        copy_some_ignored(root, &dest_dir);
        Ok::<(), String>(())
    })();
    if let Err(error) = made {
        let _ = cleanup(root, &folder, Some(&wt_path));
        return Err(format!("could not copy the project: {error}"));
    }
    Ok(CopyInfo { path: dest_dir.to_string_lossy().into_owned(), changed: 0 })
}

fn is_left_behind(name: &str) -> bool {
    LEFT_BEHIND.iter().any(|skip| skip.eq_ignore_ascii_case(name)) || name.eq_ignore_ascii_case(".git")
}

/// Copy the project's small ignored files into the copy, within the budget,
/// leaving out dependency and build folders. Best effort: a file that will not
/// copy is skipped.
fn copy_some_ignored(root: &Path, dest: &Path) {
    let Ok(listed) = git_raw(root, &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]) else {
        return;
    };
    let (mut total, mut count) = (0u64, 0usize);
    for entry in listed.split(|byte| *byte == 0).filter(|entry| !entry.is_empty()) {
        if count >= IGNORED_MAX_FILES || total >= IGNORED_MAX_TOTAL {
            break;
        }
        let relative = String::from_utf8_lossy(entry).trim_end_matches(['/', '\\']).to_string();
        if relative.split(['/', '\\']).any(is_left_behind) {
            continue;
        }
        copy_ignored_tree(&root.join(&relative), &dest.join(&relative), &mut total, &mut count);
    }
}

fn copy_ignored_tree(from: &Path, to: &Path, total: &mut u64, count: &mut usize) {
    if *count >= IGNORED_MAX_FILES || *total >= IGNORED_MAX_TOTAL {
        return;
    }
    let Ok(meta) = std::fs::symlink_metadata(from) else { return };
    if meta.is_dir() {
        let Ok(entries) = std::fs::read_dir(from) else { return };
        for entry in entries.flatten() {
            if *count >= IGNORED_MAX_FILES || *total >= IGNORED_MAX_TOTAL {
                break;
            }
            let name = entry.file_name();
            if is_left_behind(&name.to_string_lossy()) {
                continue;
            }
            copy_ignored_tree(&entry.path(), &to.join(name), total, count);
        }
    } else if meta.is_file() && meta.len() <= IGNORED_MAX_FILE && *total + meta.len() <= IGNORED_MAX_TOTAL {
        if let Some(parent) = to.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if std::fs::copy(from, to).is_ok() {
            *total += meta.len();
            *count += 1;
        }
    }
}

struct TempIndex(PathBuf);
impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Diff the worktree against `base` without mutating the worktree's live git index.
fn diff_in_temp_index(folder: &Path, record: &CopyFile, diff_args: &[&str]) -> Result<Vec<u8>, String> {
    let dir = project_dir(folder, record);
    let temp = TempIndex(folder.join(format!("status-idx-{}", std::thread::current().name().unwrap_or("0").replace(|c: char| !c.is_ascii_alphanumeric(), "_"))));
    let envs = [("GIT_INDEX_FILE", temp.0.as_os_str())];
    let run_idx = |args: &[&str]| git_env(&dir, args, &envs);
    run_idx(&["read-tree", &record.base])?;
    run_idx(&["-c", LONG_PATHS, "-c", "core.safecrlf=false", "add", "-A", ":/"])?;
    let mut full_args = vec![
        "-c",
        LONG_PATHS,
        "-c",
        "diff.noprefix=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "-c",
        "diff.relative=false",
        "-c",
        "color.ui=never",
        "diff",
        "--no-ext-diff",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--cached",
    ];
    full_args.extend_from_slice(diff_args);
    full_args.extend_from_slice(&[&record.base, "--", "."]);
    run_idx(&full_args)
}

/// The files the copy changed, inside the project's own folder (a subfolder
/// project ignores changes elsewhere in the repo).
fn changed_files(folder: &Path, record: &CopyFile) -> Result<Vec<String>, String> {
    let bytes = diff_in_temp_index(folder, record, &["--name-only"])?;
    let files = String::from_utf8_lossy(&bytes);
    Ok(files.lines().map(str::trim).filter(|line| !line.is_empty()).map(String::from).collect())
}

fn status_at(home: &Path, chat: &str) -> Result<CopyInfo, String> {
    if !valid_chat(chat) {
        return Err("unknown chat".into());
    }
    let folder = home.join(chat);
    let record = record_of(&folder).ok_or("this chat has no separate copy")?;
    let changed = changed_files(&folder, &record)?.len();
    Ok(CopyInfo { path: project_dir(&folder, &record).to_string_lossy().into_owned(), changed })
}

/// Apply the copy's changes to the real project, then remove the copy.
/// Returns how many files changed. On a clash nothing is applied and the copy stays.
fn keep_at(home: &Path, chat: &str) -> Result<usize, String> {
    if !valid_chat(chat) {
        return Err("unknown chat".into());
    }
    let folder = home.join(chat);
    let record = record_of(&folder).ok_or("this chat has no separate copy")?;
    let _repo_guard = repo_lock(&record.project);
    let _repo_lock = _repo_guard.lock().unwrap_or_else(|e| e.into_inner());
    let changed = changed_files(&folder, &record)?.len();
    if changed > 0 {
        let patch = diff_in_temp_index(&folder, &record, &["--binary"])?;
        let patch_file = folder.join("changes.patch");
        std::fs::write(&patch_file, patch).map_err(|e| format!("could not save the changes: {e}"))?;
        git(
            &record.project,
            &[
                "-c",
                LONG_PATHS,
                "-c",
                "core.safecrlf=false",
                "apply",
                "--binary",
                "--whitespace=nowarn",
                &patch_file.to_string_lossy(),
            ],
        )
        .map_err(|error| {
            format!("Your project changed in the same places, so the copy's changes could not be applied. The copy is kept. ({error})")
        })?;
    }
    let wt = worktree_dir(&folder, &record.worktree);
    cleanup(&record.project, &folder, Some(&wt))?;
    Ok(changed)
}

fn discard_at(home: &Path, chat: &str) -> Result<(), String> {
    if !valid_chat(chat) {
        return Err("unknown chat".into());
    }
    let folder = home.join(chat);
    match record_of(&folder) {
        Some(record) => {
            let _repo_guard = repo_lock(&record.project);
            let _repo_lock = _repo_guard.lock().unwrap_or_else(|e| e.into_inner());
            let wt = worktree_dir(&folder, &record.worktree);
            cleanup(&record.project, &folder, Some(&wt))
        }
        None => {
            if folder.exists() {
                std::fs::remove_dir_all(&folder).map_err(|e| format!("could not remove copy folder: {e}"))?;
            }
            Ok(())
        }
    }
}

fn cleanup(project: &Path, folder: &Path, explicit_wt: Option<&Path>) -> Result<(), String> {
    let default_wt = folder.join("copy");
    for wt in [explicit_wt, Some(default_wt.as_path())].into_iter().flatten() {
        if wt.exists() {
            let _ = git(project, &["-c", LONG_PATHS, "worktree", "remove", "--force", &wt.to_string_lossy()]);
        }
    }
    if project.is_dir() {
        let _ = git(project, &["worktree", "prune"]);
    }
    if folder.exists() {
        if let Err(err) = std::fs::remove_dir_all(folder) {
            if folder.join("copy.json").exists() || explicit_wt.is_some_and(|w| w.exists()) || default_wt.exists() {
                return Err(format!("could not remove the separate copy: {err}"));
            }
        }
    }
    Ok(())
}

fn refuse_while_busy(chat: &str, msg: &str) -> Result<(), String> {
    if super::active(chat) {
        return Err(msg.into());
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn bridge_copy_possible(folder: String) -> bool {
    blocking(move || Ok(can_copy(Path::new(&folder)))).await.unwrap_or(false)
}

#[tauri::command]
pub async fn bridge_copy_start(folder: String, chat: String) -> Result<CopyInfo, String> {
    blocking(move || start_at(&copies_home()?, Path::new(&folder), &chat)).await
}

#[tauri::command]
pub async fn bridge_copy_status(chat: String) -> Result<CopyInfo, String> {
    blocking(move || status_at(&copies_home()?, &chat)).await
}

#[tauri::command]
pub async fn bridge_copy_keep(chat: String) -> Result<usize, String> {
    blocking(move || {
        refuse_while_busy(&chat, "Wait for the agent to finish before keeping the changes.")?;
        // The agent's program runs inside the copy, which Windows will not
        // remove while it does: it is closed first. The next turn starts one
        // again - in the real folder, or (after a clash) back in the copy.
        super::close(&chat);
        keep_at(&copies_home()?, &chat)
    })
    .await
}

#[tauri::command]
pub async fn bridge_copy_discard(chat: String, force: Option<bool>) -> Result<(), String> {
    blocking(move || {
        if force != Some(true) {
            refuse_while_busy(&chat, "Wait for the agent to finish (or press Stop) before discarding the copy.")?;
        }
        super::close(&chat);
        discard_at(&copies_home()?, &chat)
    })
    .await
}

