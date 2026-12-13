//! The one safety check the Chat side's look-only tools share.
//!
//! The Chat side may look at the user's PC but never change it, and a web
//! page or a file it reads can try to steer it into opening something
//! private. So `read_document`, `list_folder`, `find_files`, `view_image` and
//! `watch_video` all ask [`blocked`] first, and a place on this list stays shut
//! whatever the model is told: keys and secrets, browser data, the app's own
//! data, and system folders.
//!
//! A path is judged twice: by its name, with `.` and `..` resolved without
//! touching the disk (so a path that does not exist yet is still judged), and,
//! when it exists, by where the system really takes it once links and
//! junctions are followed. Either one being blocked blocks it. Letters are
//! compared lowercase everywhere: Windows and Mac folders do not care about
//! case, and on Linux the cost is only that `Cookies` and `cookies` are both
//! shut.
//!
//! shortcut: the path must be absolute, so the caller joins a relative one
//! onto the folder the tool resolves it against first. A hard link to a
//! secret under an innocent name, and a swap between this check and the read,
//! are not caught; move to opening the file once and checking the handle if
//! that ever matters.

use crate::{attachments, state::AppState};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

pub struct Places {
    pub home: PathBuf,
    /// The app's own data, local-data and config folders.
    pub app_dirs: Vec<PathBuf>,
    /// Folders inside an app folder the Chat side must still read.
    pub app_allowed: Vec<PathBuf>,
    /// Folders the system owns.
    pub system: Vec<PathBuf>,
}

impl Places {
    pub fn for_this_pc(app: &tauri::AppHandle) -> Places {
        use tauri::Manager;
        let path = app.path();
        let data = path.app_data_dir().unwrap_or_default();
        let base = app.state::<Arc<AppState>>().settings.lock().unwrap().base_dir();
        let system: Vec<String> = if cfg!(windows) {
            vec![std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into())]
        } else if cfg!(target_os = "macos") {
            vec!["/System".into(), "/private".into()]
        } else {
            ["/etc", "/proc", "/sys", "/var"].map(String::from).to_vec()
        };
        // Home as the system really spells it, to match a canonical path.
        let home = path.home_dir().unwrap_or_default();
        let id = app.config().identifier.clone();
        let mut app_dirs: Vec<PathBuf> =
            [path.app_data_dir(), path.app_local_data_dir(), path.app_config_dir(), path.app_cache_dir()].into_iter().flatten().collect();
        // The webview keeps the sign-in session (localStorage) in its own store. On Windows that is
        // `<local data>\EBWebView`, already inside the folders above. WebKit on a Mac keeps it
        // outside them, and WebKitGTK names its folders after the program, not the identifier.
        if cfg!(target_os = "macos") {
            app_dirs.extend(["WebKit", "HTTPStorages"].map(|dir| home.join("Library").join(dir).join(&id)));
        } else if cfg!(target_os = "linux") {
            let exe = std::env::current_exe().ok().and_then(|exe| exe.file_name().map(PathBuf::from));
            app_dirs.extend(exe.into_iter().flat_map(|exe| [path.data_dir(), path.cache_dir()].into_iter().flatten().map(move |dir| dir.join(&exe))));
        }
        Places {
            home: std::fs::canonicalize(&home).unwrap_or(home),
            app_dirs: with_real(with_twins(app_dirs, &id)),
            // Chat groups' files: copies the user added for the Chat side to read.
            app_allowed: with_real([attachments::dir_for(None, &data), base].into_iter().chain(crate::threads::group_files_root(app).ok())),
            system: with_real(system.into_iter().map(PathBuf::from)),
        }
    }
}

/// Each folder named after the app's identifier, plus the same folder under the other
/// copy's identifier: the debug copy ends its identifier in ".dev", the installed one
/// does not, and each keeps its own data.
fn with_twins(dirs: Vec<PathBuf>, id: &str) -> Vec<PathBuf> {
    let other = id.strip_suffix(".dev").map_or_else(|| format!("{id}.dev"), String::from);
    let twins: Vec<PathBuf> = dirs.iter().filter(|dir| dir.file_name().is_some_and(|name| name == id)).map(|dir| dir.with_file_name(&other)).collect();
    dirs.into_iter().chain(twins).collect()
}

/// Each folder as named and, when it exists, as the system really spells it
/// (a folder reached through a link is judged by where it lands).
fn with_real(folders: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    folders.into_iter().flat_map(|dir| [std::fs::canonicalize(&dir).ok(), Some(dir)]).flatten().collect()
}

/// Why the Chat side must not open `path`, or None when it may. The reasons are what the
/// user reads in `<reason> is blocked for safety`:
/// - "keys and secrets": ssh, gpg, cloud and git credentials, `.env` files, key files.
/// - "browser data": profiles, cookies and saved logins of every browser.
/// - "the app's own data": the app's data, config, cache and webview folders.
/// - "system folders": the operating system's own folders and credential stores.
/// - "network paths": any network or device path (`\\host\share`, `\\.\pipe\x`), whatever the host.
pub fn blocked(path: &Path, places: &Places) -> Option<&'static str> {
    blocked_with(path, places, |named| std::fs::canonicalize(named).ok())
}

/// `blocked` with the step that touches the disk passed in, so a test can prove it is not reached.
fn blocked_with(path: &Path, places: &Places, canonical: impl Fn(&Path) -> Option<PathBuf>) -> Option<&'static str> {
    let named = expand_home(path, &places.home);
    // The text first, before the disk is touched: on Windows `canonicalize` opens the path,
    // and opening a network path starts a session with the host (the user's sign-in hash and
    // a name lookup go out). A network path can also reach an admin share on this very PC or
    // carry text out in a host name, so it is refused outright.
    if is_network(&named) {
        return Some("network paths");
    }
    // shortcut: hard links to a secret are not detected, move to opening the file once and checking the handle if that ever matters.
    if let Some(why) = verdict(&parts(&named), places) {
        return Some(why);
    }
    // Only now the disk: links and junctions, where the system really takes the path as written.
    // shortcut: a link that lands on a share still opens the share here, before it is refused; upgrade to reading the link target without following it if that ever matters.
    let real = canonical(&named)?;
    if is_network(&real) {
        return Some("network paths");
    }
    verdict(&parts(&real), places)
}

/// Windows only: the path's text names a network or device path.
fn is_network(path: &Path) -> bool {
    cfg!(windows) && is_network_text(&path.to_string_lossy())
}

/// A Windows network or device path in any spelling Windows accepts: `\\host\share` with
/// either slash, `\\?\UNC\...`, `\\.\pipe\...`, `\\?\GLOBALROOT\...`, `\??\...`. Only a
/// local disk passes: `\\?\C:\...` and `\\?\Volume{...}\...`.
fn is_network_text(text: &str) -> bool {
    let text = text.replace('/', "\\");
    if let Some(rest) = text.strip_prefix(r"\\?\").or_else(|| text.strip_prefix(r"\??\")) {
        let first = rest.split('\\').next().unwrap_or("").to_ascii_lowercase();
        let disk = matches!(first.as_bytes(), [letter, b':'] if letter.is_ascii_alphabetic());
        return !(disk || first.starts_with("volume{"));
    }
    text.starts_with(r"\\")
}

/// The path-argument(s) of a Chat tool call, trimmed the way the tool trims them.
pub fn call_paths(tool: &str, args: &Value) -> Vec<String> {
    let one = |key: &str| args.get(key).and_then(Value::as_str);
    let many = args.get("paths").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    let found: Vec<&str> = match tool {
        "view_image" => one("path").into_iter().chain(many).collect(),
        "watch_video" | "read_document" | "list_folder" => one("path").into_iter().collect(),
        "find_files" => one("folder").into_iter().collect(),
        _ => vec![],
    };
    found.into_iter().map(|raw| raw.trim().to_string()).collect()
}

fn verdict(p: &[String], places: &Places) -> Option<&'static str> {
    let name = p.last().map_or("", String::as_str);
    let ext = name.rsplit_once('.').map_or("", |(_, ext)| ext);
    if SECRET_DIRS.iter().any(|run| has_run(p, run))
        || SECRET_FILES.contains(&name)
        || name.starts_with(".env.")
        || name.starts_with("id_")
        || SECRET_EXTS.contains(&ext)
    {
        return Some("keys and secrets");
    }
    // `User Data` is any Chromium browser's profile folder; matching the name
    // alone also catches the ones this list does not know.
    if BROWSER_DIRS.iter().any(|run| has_run(p, run)) || BROWSER_FILES.contains(&name) {
        return Some("browser data");
    }
    let allowed: Vec<Vec<String>> = places.app_allowed.iter().map(|dir| parts(dir)).collect();
    // An allowed folder counts only when it lies inside the app folder: a
    // workspace set to the app's own folder must not open it.
    let in_app = places.app_dirs.iter().map(|dir| parts(dir)).any(|app| {
        under(p, &app) && !allowed.iter().any(|ok| ok.len() > app.len() && under(ok, &app) && under(p, ok))
    });
    if in_app {
        return Some("the app's own data");
    }
    // The home folder is never a system folder, even where the system keeps it
    // inside one (`/var/home` on Fedora's atomic editions): without this every
    // file the user owns would be shut.
    let system = places.system.iter().any(|dir| under(p, &parts(dir))) && !under(p, &parts(&places.home));
    if system || microsoft_secrets(p) || has_run(p, &["library", "keychains"]) {
        return Some("system folders");
    }
    None
}

const SECRET_DIRS: &[&[&str]] = &[
    &[".ssh"],
    &[".gnupg"],
    // GnuPG's home on Windows.
    &["appdata", "roaming", "gnupg"],
    &[".aws"],
    &[".azure"],
    &[".kube"],
    &[".docker"],
    &[".config", "gh"],
];
// `_netrc` is the Windows spelling of `.netrc`.
const SECRET_FILES: &[&str] = &[".netrc", "_netrc", ".npmrc", ".pypirc", ".git-credentials", ".env"];
const SECRET_EXTS: &[&str] = &["pem", "key", "p12", "pfx", "kdbx"];
const BROWSER_DIRS: &[&[&str]] = &[
    &["user data"],
    &["opera software"],
    &["firefox", "profiles"],
    &[".mozilla", "firefox"],
    &[".config", "google-chrome"],
    &[".config", "chromium"],
    &[".config", "microsoft-edge"],
    &[".config", "bravesoftware"],
    &[".config", "vivaldi"],
    &[".config", "opera"],
    &["library", "application support", "google", "chrome"],
    &["library", "application support", "microsoft edge"],
    &["library", "application support", "bravesoftware"],
    &["library", "application support", "vivaldi"],
    &["library", "application support", "com.operasoftware.opera"],
    &["library", "safari"],
];
const BROWSER_FILES: &[&str] = &["cookies", "login data", "web data", "key4.db", "logins.json"];

/// Windows' own credential stores under AppData or ProgramData.
fn microsoft_secrets(p: &[String]) -> bool {
    let Some(at) = p.iter().position(|piece| piece == "appdata" || piece == "programdata") else {
        return false;
    };
    p[at + 1..].windows(2).any(|pair| pair[0] == "microsoft" && matches!(pair[1].as_str(), "credentials" | "protect" | "crypto"))
}

/// `names` appear in `p` one right after the other, anywhere.
fn has_run(p: &[String], names: &[&str]) -> bool {
    p.windows(names.len()).any(|window| window.iter().zip(names).all(|(piece, name)| piece == name))
}

/// `p` is `dir` or inside it. A folder with no name never matches: an
/// unknown place must not turn into "everything".
fn under(p: &[String], dir: &[String]) -> bool {
    !dir.is_empty() && p.starts_with(dir)
}

/// A leading `~/` is the home folder, as the tools read it.
fn expand_home(path: &Path, home: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\")) {
        Some(rest) => home.join(rest),
        None => path.to_path_buf(),
    }
}

/// The lowercase names in `path`, with `.` and `..` resolved by name alone
/// and the Windows `\\?\` prefix dropped, so a canonical path and a plain
/// one compare equal.
fn parts(path: &Path) -> Vec<String> {
    let plain = crate::tools::display_path(path);
    let mut out: Vec<String> = Vec::new();
    // How many leading pieces are the drive and the root, which `..` cannot remove.
    let mut floor = 0;
    for piece in Path::new(&plain).components() {
        let name = || piece.as_os_str().to_string_lossy().to_lowercase();
        match piece {
            Component::CurDir => {}
            Component::Prefix(_) | Component::RootDir => {
                out.push(name());
                floor = out.len();
            }
            Component::ParentDir if out.len() > floor && out.last().map(String::as_str) != Some("..") => {
                out.pop();
            }
            Component::ParentDir if floor == 0 => out.push("..".into()),
            Component::ParentDir => {}
            Component::Normal(_) => out.push(name()),
        }
    }
    out
}

