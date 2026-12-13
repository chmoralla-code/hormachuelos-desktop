//! File paths written in the AI's replies: the chat shows them as links, and
//! these commands find what a path names on this PC and show it in the file
//! manager (File Explorer on Windows).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::state::AppState;

/// What a path in a reply names on this PC.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathTarget {
    /// The full path, with a relative one placed under the folder it was found in.
    pub path: String,
    pub is_dir: bool,
}

/// The file or folder a written path names, if it is there. A relative path
/// ("src/main.ts") is read from `project`, the way the AI writes it; quotes (File Explorer's "Copy as path" adds them), a leading
/// "~" and a trailing ":12" line number are allowed.
fn resolve(written: &str, project: Option<&Path>) -> Option<PathBuf> {
    let trimmed = written.trim().trim_matches(|c| c == '"' || c == '\'' || c == '`').trim();
    if trimmed.is_empty() {
        return None;
    }
    let plain = plain_path(trimmed)?;
    let mut text = plain.as_str();
    let mut candidates = vec![text.to_string()];
    // "src/main.ts:42" or "src/main.ts:42:7": the file, not a drive letter.
    while let Some((head, tail)) = text.rsplit_once(':') {
        let is_line_number = !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit());
        if !is_line_number || head.len() <= 2 {
            break;
        }
        text = head;
        candidates.push(text.to_string());
    }
    candidates.into_iter().find_map(|candidate| {
        let path = expand(&candidate, project)?;
        // Even looking at a network path makes Windows sign in to that host,
        // handing it the user's credentials: only the open project's own share
        // may be touched, never a host a reply names.
        if on_network(&path) && !project.is_some_and(|root| path.starts_with(root)) {
            return None;
        }
        path.exists().then_some(path)
    })
}

/// A path as it is spelled on disk. A file address (`file:///C:/a%20b.png`)
/// and a file address's path (`/C:/a.png`, a slash before the drive letter)
/// both name the file at `C:/...`. Any other web address names nothing here,
/// and a file address with a host would reach over the network.
fn plain_path(text: &str) -> Option<String> {
    let text = if text.get(..7).is_some_and(|scheme| scheme.eq_ignore_ascii_case("file://")) {
        let rest = &text[7..];
        // "localhost" is the one host that is this PC.
        let rest = match rest.get(..10) {
            Some(host) if host.eq_ignore_ascii_case("localhost/") => &rest[9..],
            _ => rest,
        };
        if !rest.starts_with('/') {
            return None;
        }
        url::Url::parse(&format!("file://{rest}")).ok()?.to_file_path().ok()?.to_string_lossy().into_owned()
    } else if text.contains("://") {
        return None;
    } else {
        text.to_string()
    };
    let bytes = text.as_bytes();
    let drive_after_slash = bytes.len() >= 3
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
        && bytes.get(3).is_none_or(|c| *c == b'/' || *c == b'\\');
    // That form is a file address's path, so its %20s are escapes.
    Some(if drive_after_slash { percent_decoded(&text[1..]) } else { text })
}

/// `%XX` escapes decoded. A `%` that starts no escape stays as written, and
/// bytes that are not text once decoded leave the whole thing as written.
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let escaped = bytes
            .get(i + 1..i + 3)
            .filter(|pair| pair.iter().all(u8::is_ascii_hexdigit))
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match (bytes[i], escaped) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_string())
}

/// A \\host\share path (or a \\?\ or \\.\ one), which Windows reaches over the network.
fn on_network(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    match path.components().next() {
        Some(Component::Prefix(prefix)) => matches!(
            prefix.kind(),
            Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::DeviceNS(..) | Prefix::Verbatim(..)
        ),
        _ => false,
    }
}

fn expand(text: &str, project: Option<&Path>) -> Option<PathBuf> {
    let home_relative = text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\"));
    if let Some(rest) = home_relative {
        return dirs_home().map(|home| home.join(rest));
    }
    let path = PathBuf::from(text);
    if path.is_absolute() {
        Some(path)
    } else {
        project.map(|root| root.join(text.trim_start_matches("./").trim_start_matches(".\\")))
    }
}

/// Where a relative path in a reply is looked for, in order: the chat's own
/// folder - the workspace folder for a chat without a project, which is where
/// its run works - then the open project.
fn link_roots(chat: Option<String>, open: Option<PathBuf>, workspace: PathBuf) -> Vec<PathBuf> {
    let own = chat
        .map(|folder| folder.trim().to_string())
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .unwrap_or(workspace);
    std::iter::once(own).chain(open).collect()
}

/// The first of `roots` where `written` names a file or folder.
fn find_written(written: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    roots.iter().find_map(|root| resolve(written, Some(root)))
}

/// `project` is the folder of the chat the link is in (none: a chat without a project).
fn roots_for(state: &AppState, project: Option<String>) -> Vec<PathBuf> {
    let workspace = state.settings.lock().unwrap().base_dir();
    link_roots(project, state.root(), workspace)
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn shown(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    // Canonical Windows paths start with \\?\; nobody writes those.
    let text = text.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(text);
    if cfg!(windows) {
        text.replace('/', "\\")
    } else {
        text
    }
}

/// What a path in a reply names here, or nothing when it is not on this PC.
#[tauri::command(async)]
pub fn path_target(state: tauri::State<Arc<AppState>>, path: String, project: Option<String>) -> Option<PathTarget> {
    let found = find_written(&path, &roots_for(&state, project))?;
    Some(PathTarget {
        is_dir: found.is_dir(),
        path: shown(&found),
    })
}

/// Show a path from a reply in the file manager: a folder opens, a file is
/// shown selected in its folder.
#[tauri::command(async)]
pub fn show_path_in_folder(state: tauri::State<Arc<AppState>>, path: String, project: Option<String>) -> Result<(), String> {
    let found = find_written(&path, &roots_for(&state, project)).ok_or("not found on this PC")?;
    reveal(&found)
}

/// Show `found` in the system's file manager: a folder opens; a file is shown
/// selected in its folder (on Linux its folder opens).
pub fn reveal(found: &Path) -> Result<(), String> {
    let full = shown(found);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut command = std::process::Command::new("explorer.exe");
        if found.is_dir() {
            command.arg(&full);
        } else {
            // Explorer reads its own command line: the path goes in quotes
            // right after the comma, which the usual argument quoting breaks.
            command.raw_arg(format!("/select,\"{full}\""));
        }
        command.spawn().map_err(|error| error.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("open");
        // A `.app` (or any bundle: `.prefPane`, `.saver`...) is a folder to the
        // file system but a program to `open`, and a link named like a plain
        // folder can point at one: only a real, plain folder is opened, the
        // rest is revealed like a file instead of launched.
        let real = found.canonicalize().unwrap_or_else(|_| found.to_path_buf());
        if !real.is_dir() || real.extension().is_some() {
            command.arg("-R");
        }
        command.arg(&full).spawn().map_err(|error| error.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let folder = if found.is_dir() { found.to_path_buf() } else { found.parent().map(Path::to_path_buf).unwrap_or(found.to_path_buf()) };
        std::process::Command::new("xdg-open")
            .arg(folder)
            .spawn()
            .map_err(|error| error.to_string())?;
    }
    let _ = full;
    Ok(())
}

/// The largest picture a reply may show, so a stray path to a huge file
/// cannot stall the chat.
const MAX_SHOWN_IMAGE_BYTES: u64 = 25 * 1024 * 1024;

/// A picture file a reply wants to show (`![what it is](path)`).
///
/// Only image files, under the size cap, and only from this PC: the chat never
/// loads a web address, so a reply cannot reach out to a server just by being
/// read. The one file is allowed for the webview's asset protocol and its full
/// path comes back for the picture's source.
fn shown_image_path(written: &str, project: Option<&Path>) -> Result<PathBuf, String> {
    let found = resolve(written, project).ok_or("not found on this PC")?;
    if !found.is_file() || crate::attachments::kind_for(&found) != "image" {
        return Err("not a picture".into());
    }
    let size = std::fs::metadata(&found).map(|meta| meta.len()).unwrap_or(u64::MAX);
    if size > MAX_SHOWN_IMAGE_BYTES {
        return Err("too large to show".into());
    }
    Ok(found)
}

/// `project` is the chat's own folder - a chat keeps its project even when
/// another one is open, and the AI wrote the picture there. A chat without a
/// project works in the workspace folder, so a relative path is read there.
#[tauri::command(async)]
pub fn show_image(
    app: tauri::AppHandle,
    state: tauri::State<Arc<AppState>>,
    path: String,
    project: Option<String>,
) -> Result<String, String> {
    use tauri::Manager;
    let root = project
        .map(|folder| folder.trim().to_string())
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| state.settings.lock().unwrap().base_dir());
    let found = shown_image_path(&path, Some(root.as_path()))?;
    app.asset_protocol_scope().allow_file(&found).map_err(|error| error.to_string())?;
    Ok(found.to_string_lossy().to_string())
}

