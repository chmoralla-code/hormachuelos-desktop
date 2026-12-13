//! Build battle: two AIs build the same request at the same time, each in its
//! own copy of the open project, so they never overwrite each other. The user
//! compares the results side by side and keeps one: its changes are applied to
//! the real project and both copies are thrown away.
//!
//! The copies are git worktrees made from the project as it is right now:
//! committed work, uncommitted changes and new files, snapshotted as one commit
//! through a throwaway index so the project's own index is never touched.
//! Ignored files (`.env`, local settings) are copied in beside it, except the
//! dependency and build folders, which each side installs or builds itself.
//! The copies live in the app's data folder, never inside the project, so the
//! project's own status stays clean. A project opened as a subfolder of a repo
//! battles in that subfolder, and only changes inside it are kept.

use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

#[derive(Serialize, Deserialize)]
struct BattleFile {
    project: PathBuf,
    base: String,
    /// The project's folder inside its repo ("app/"), empty at the repo's top.
    #[serde(default)]
    prefix: String,
}

/// Ignored folders left out of the copies: installed packages and build
/// output, heavy to copy and rebuilt by the side that needs them.
pub(crate) const LEFT_BEHIND: &[&str] = &[
    "node_modules", ".venv", "venv", "__pycache__", "target", ".next", ".nuxt", ".svelte-kit",
    "dist", "build", ".turbo", ".cache", ".parcel-cache",
];

/// An ignored file larger than this is left out of the copies.
const LARGEST_COPIED: u64 = 50 * 1024 * 1024;

#[derive(Serialize, Debug)]
pub struct BattleInfo {
    id: String,
    a: String,
    b: String,
}

/// Run git in `dir`, hidden, and return its raw output; an error carries git's own message.
pub(crate) fn git_raw(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    git_env(dir, args, &[])
}

/// `git_raw` with extra environment variables.
pub(crate) fn git_env(dir: &Path, args: &[&str], envs: &[(&str, &std::ffi::OsStr)]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    command
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .envs(envs.iter().copied())
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = command.output().map_err(|e| format!("git is not available: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    git_raw(dir, args).map(|out| String::from_utf8_lossy(&out).trim().to_string())
}

/// Where the battles' copies live: the app's own data folder.
fn battles_home() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or("no app data folder")?;
    Ok(Path::new(&base).join("HORMACHUELOS").join("battles"))
}

/// Battle ids are the app's own ("b" + digits); anything else is refused, so a
/// page can never point a battle at an arbitrary folder.
fn valid_id(id: &str) -> bool {
    id.len() < 40 && id.starts_with('b') && id[1..].chars().all(|c| c.is_ascii_digit()) && id.len() > 1
}

struct TempIndex(PathBuf);
impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// The project as it is now - committed work, uncommitted changes and new files
/// git does not ignore - as one commit on top of `head`. It is built in a
/// throwaway index inside the battle's folder, so the project's own index and
/// status are never touched.
pub(crate) fn snapshot(root: &Path, head: &str, folder: &Path) -> Result<String, String> {
    let index = TempIndex(folder.join("index"));
    let who = std::ffi::OsStr::new("HORMACHUELOS");
    let mail = std::ffi::OsStr::new("battle@hormachuelos.local");
    let envs = [
        ("GIT_INDEX_FILE", index.0.as_os_str()),
        ("GIT_AUTHOR_NAME", who),
        ("GIT_AUTHOR_EMAIL", mail),
        ("GIT_COMMITTER_NAME", who),
        ("GIT_COMMITTER_EMAIL", mail),
    ];
    let run = |args: &[&str]| git_env(root, args, &envs).map(|out| String::from_utf8_lossy(&out).trim().to_string());
    run(&["read-tree", head])?;
    run(&["-c", "core.longpaths=true", "-c", "core.safecrlf=false", "add", "-A", ":/"])?;
    let tree = run(&["write-tree"])?;
    run(&[
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.longpaths=true",
        "commit-tree",
        "--no-gpg-sign",
        &tree,
        "-p",
        head,
        "-m",
        "Build battle starting point",
    ])
}

/// Copy the project's ignored files into a side, leaving out dependency and
/// build folders and anything over `LARGEST_COPIED`. Best effort: a file that
/// will not copy is skipped, and the side can recreate it.
pub(crate) fn copy_ignored(root: &Path, side: &Path) {
    let Ok(listed) = git_raw(root, &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]) else {
        return;
    };
    let mut budget = (512u64 * 1024 * 1024, 5000usize);
    for entry in listed.split(|byte| *byte == 0).filter(|entry| !entry.is_empty()) {
        if budget.1 == 0 {
            break;
        }
        let relative = String::from_utf8_lossy(entry).trim_end_matches('/').to_string();
        if relative.split(['/', '\\']).any(|part| LEFT_BEHIND.iter().any(|skip| skip.eq_ignore_ascii_case(part))) {
            continue;
        }
        copy_tree(&root.join(&relative), &side.join(&relative), &mut budget);
    }
}

fn copy_tree(from: &Path, to: &Path, budget: &mut (u64, usize)) {
    if budget.1 == 0 {
        return;
    }
    let Ok(meta) = std::fs::symlink_metadata(from) else { return };
    if meta.is_dir() {
        let Ok(entries) = std::fs::read_dir(from) else { return };
        for entry in entries.flatten() {
            if budget.1 == 0 {
                break;
            }
            let name = entry.file_name();
            let lossy = name.to_string_lossy();
            if LEFT_BEHIND.iter().any(|skip| skip.eq_ignore_ascii_case(&lossy)) || lossy.eq_ignore_ascii_case(".git") {
                continue;
            }
            copy_tree(&entry.path(), &to.join(name), budget);
        }
    } else if meta.is_file() && meta.len() <= LARGEST_COPIED && meta.len() <= budget.0 {
        if let Some(parent) = to.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if std::fs::copy(from, to).is_ok() {
            budget.0 -= meta.len();
            budget.1 -= 1;
        }
    }
}

/// Make the two copies of `root` under `home/<id>/{a,b}`.
fn start_at(root: &Path, home: &Path, id: &str) -> Result<BattleInfo, String> {
    let inside = git(root, &["rev-parse", "--is-inside-work-tree"])
        .map_err(|_| "Build battle needs a git project. Ask the AI to run git init and make a first commit.".to_string())?;
    if inside != "true" {
        return Err("Build battle needs a git project. Ask the AI to run git init and make a first commit.".into());
    }
    let head = git(root, &["rev-parse", "HEAD"])
        .map_err(|_| "Build battle needs at least one commit in this project.".to_string())?;
    let prefix = git(root, &["rev-parse", "--show-prefix"]).unwrap_or_default().trim_end_matches('/').to_string();
    let folder = home.join(id);
    std::fs::create_dir_all(&folder).map_err(|e| format!("could not make the battle folder: {e}"))?;
    let base = match snapshot(root, &head, &folder) {
        Ok(base) => base,
        Err(error) => {
            let _ = std::fs::remove_dir_all(&folder);
            return Err(format!("could not copy the project: {error}"));
        }
    };
    let record = BattleFile { project: root.to_path_buf(), base: base.clone(), prefix: prefix.clone() };
    std::fs::write(folder.join("battle.json"), serde_json::to_vec(&record).unwrap_or_default())
        .map_err(|e| format!("could not save the battle: {e}"))?;
    for side in ["a", "b"] {
        let path = folder.join(side);
        if let Err(error) = git(
            root,
            &["-c", "core.longpaths=true", "-c", "core.hooksPath=", "worktree", "add", "--detach", &path.to_string_lossy(), &base],
        ) {
            cleanup(root, &folder);
            return Err(format!("could not copy the project: {error}"));
        }
        copy_ignored(root, &side_dir(&folder, side, &prefix));
    }
    Ok(BattleInfo {
        id: id.to_string(),
        a: side_dir(&folder, "a", &prefix).to_string_lossy().into_owned(),
        b: side_dir(&folder, "b", &prefix).to_string_lossy().into_owned(),
    })
}

/// A side's copy of the project's own folder: the worktree, then the subfolder.
fn side_dir(folder: &Path, side: &str, prefix: &str) -> PathBuf {
    let worktree = folder.join(side);
    if prefix.is_empty() {
        worktree
    } else {
        worktree.join(prefix)
    }
}

fn read_record(folder: &Path) -> Option<BattleFile> {
    std::fs::read(folder.join("battle.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok())
}

/// Apply the winner's changes to the real project, then throw both copies away.
/// Returns how many files changed.
fn keep_at(home: &Path, id: &str, winner: &str) -> Result<usize, String> {
    if !valid_id(id) || !matches!(winner, "a" | "b") {
        return Err("unknown battle".into());
    }
    let folder = home.join(id);
    let record = read_record(&folder).ok_or("this battle is already over")?;
    // Only the project's own folder counts: in a subfolder project, a change
    // the side made elsewhere in the repo is not the user's to receive.
    let side = side_dir(&folder, winner, &record.prefix);
    git(&side, &["-c", "core.longpaths=true", "-c", "core.safecrlf=false", "add", "-A", ":/"])?;
    let files = git(
        &side,
        &[
            "-c",
            "core.longpaths=true",
            "-c",
            "diff.relative=false",
            "-c",
            "color.ui=never",
            "diff",
            "--no-ext-diff",
            "--no-color",
            "--cached",
            "--name-only",
            &record.base,
            "--",
            ".",
        ],
    )?;
    let changed = files.lines().filter(|line| !line.trim().is_empty()).count();
    if changed > 0 {
        let patch = git_raw(
            &side,
            &[
                "-c",
                "core.longpaths=true",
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
                "--binary",
                &record.base,
                "--",
                ".",
            ],
        )?;
        let patch_file = folder.join(format!("{winner}.patch"));
        std::fs::write(&patch_file, patch).map_err(|e| format!("could not save the changes: {e}"))?;
        // On a clash nothing is applied and the copies stay, so the user can retry or discard.
        git(
            &record.project,
            &[
                "-c",
                "core.longpaths=true",
                "-c",
                "core.safecrlf=false",
                "apply",
                "--binary",
                "--whitespace=nowarn",
                &patch_file.to_string_lossy(),
            ],
        )
        .map_err(|error| format!("Your project changed in the same places, so the winner's changes could not be applied: {error}"))?;
    }
    cleanup(&record.project, &folder);
    Ok(changed)
}

/// Remove both copies and the battle's folder.
fn discard_at(home: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("unknown battle".into());
    }
    let folder = home.join(id);
    match read_record(&folder) {
        Some(record) => cleanup(&record.project, &folder),
        None => {
            let _ = std::fs::remove_dir_all(&folder);
        }
    }
    Ok(())
}

fn cleanup(project: &Path, folder: &Path) {
    for side in ["a", "b"] {
        let path = folder.join(side);
        if path.exists() {
            let _ = git(project, &["-c", "core.longpaths=true", "worktree", "remove", "--force", &path.to_string_lossy()]);
        }
    }
    let _ = git(project, &["worktree", "prune"]);
    let _ = std::fs::remove_dir_all(folder);
}

/// Remove every battle left in `home` - by a restart or a crash mid-battle,
/// whose chats are gone with the app's memory of them. Folders the app did not
/// make are left alone.
fn sweep_at(home: &Path) {
    for id in leftovers(home) {
        let _ = discard_at(home, &id);
    }
}

fn leftovers(home: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(home) else { return Vec::new() };
    entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| valid_id(name))
        .collect()
}

/// At start-up: clear the battles a previous run of the app left behind. The
/// list is read now, before any new battle can start, and cleared off the
/// main thread.
pub fn sweep_leftovers() {
    let Ok(home) = battles_home() else { return };
    let found = leftovers(&home);
    if found.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        for id in found {
            let _ = discard_at(&home, &id);
        }
    });
}

fn served_root_at(home: &Path, host: &str) -> Option<PathBuf> {
    let name = host.strip_suffix(".localhost")?.strip_prefix("battle-")?;
    let (id, side) = name.rsplit_once('-')?;
    if !valid_id(id) || !matches!(side, "a" | "b") {
        return None;
    }
    let folder = home.join(id);
    let record = read_record(&folder)?;
    let dir = side_dir(&folder, side, &record.prefix);
    dir.is_dir().then_some(dir)
}

/// `served_root_at` for the app's own battles folder (fileserver.rs).
pub fn served_root(host: &str) -> Option<PathBuf> {
    served_root_at(&battles_home().ok()?, host)
}

#[tauri::command]
pub async fn battle_start(state: tauri::State<'_, Arc<AppState>>) -> Result<BattleInfo, String> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let root = state.root().filter(|root| root.is_dir()).ok_or("Open a project first - a battle builds in copies of it.")?;
    let home = battles_home()?;
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let id = format!("b{ms}{seq}");
    tauri::async_runtime::spawn_blocking(move || start_at(&root, &home, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn battle_keep(id: String, winner: String) -> Result<usize, String> {
    let home = battles_home()?;
    tauri::async_runtime::spawn_blocking(move || keep_at(&home, &id, &winner))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn battle_discard(id: String) -> Result<(), String> {
    let home = battles_home()?;
    tauri::async_runtime::spawn_blocking(move || discard_at(&home, &id))
        .await
        .map_err(|e| e.to_string())?
}

