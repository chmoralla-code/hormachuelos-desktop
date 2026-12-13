//! Per-project safety choices, kept in their own file beside settings.json:
//! - `verify`: when a run calls `done`, the app also runs the project's tests
//!   and reports the repo state before accepting it (see `agent`).
//! - `test_command`: the command that runs those tests; detected when unset.
//! - `protected`: folders automated work must not change without the user's
//!   yes - production data, live exports - even in Full access (see
//!   `approval::protected`).
//!
//! The file is loaded once at startup and read from memory afterwards, so the
//! tools and the approval gate can consult it on every step without an app
//! handle.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPrefs {
    #[serde(default)]
    pub verify: bool,
    #[serde(default)]
    pub test_command: Option<String>,
    /// Absolute folder paths.
    #[serde(default)]
    pub protected: Vec<String>,
}

struct Store {
    file: Option<PathBuf>,
    projects: BTreeMap<String, ProjectPrefs>,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| {
        Mutex::new(Store {
            file: None,
            projects: BTreeMap::new(),
        })
    })
}

/// Read the saved choices; called once when the app starts.
pub fn init(data_dir: &Path) {
    let file = data_dir.join("project_prefs.json");
    let projects = std::fs::read_to_string(&file)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    let mut store = store().lock().unwrap();
    store.file = Some(file);
    store.projects = projects;
}

/// One spelling per folder: the real path, without the Windows verbatim prefix,
/// backslashes, no trailing separator, and lower-cased, because Windows paths
/// ignore case.
///
/// A path that does not exist yet - a file about to be written - takes the
/// real spelling of its nearest existing folder, so "C:\Users\RUNNER~1\..."
/// and "C:\Users\runneradmin\..." still land on the same key.
pub fn key(path: &Path) -> String {
    let mut existing = path.to_path_buf();
    let mut rest = Vec::new();
    let real = loop {
        if let Ok(real) = std::fs::canonicalize(&existing) {
            break rest.iter().rev().fold(real, |acc: PathBuf, part| acc.join(part));
        }
        match existing.file_name() {
            Some(name) => {
                rest.push(name.to_os_string());
                existing.pop();
            }
            None => break path.to_path_buf(),
        }
    };
    let text = real.to_string_lossy().replace('/', "\\");
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    text.trim_end_matches('\\').to_lowercase()
}

pub fn get(project: &Path) -> ProjectPrefs {
    store()
        .lock()
        .unwrap()
        .projects
        .get(&key(project))
        .cloned()
        .unwrap_or_default()
}

pub fn set(project: &Path, mut prefs: ProjectPrefs) -> Result<ProjectPrefs> {
    prefs.test_command = prefs
        .test_command
        .map(|command| command.trim().to_string())
        .filter(|command| !command.is_empty());
    // Protected folders are stored as real, absolute paths, once each.
    let mut folders: Vec<String> = Vec::new();
    for folder in &prefs.protected {
        let raw = Path::new(folder.trim());
        if folder.trim().is_empty() {
            continue;
        }
        let absolute = if raw.is_absolute() { raw.to_path_buf() } else { project.join(raw) };
        let real = std::fs::canonicalize(&absolute).unwrap_or(absolute);
        let text = real.to_string_lossy().into_owned();
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text).to_string();
        if !folders.iter().any(|seen| key(Path::new(seen)) == key(Path::new(&text))) {
            folders.push(text);
        }
    }
    prefs.protected = folders;
    let mut store = store().lock().unwrap();
    let id = key(project);
    if prefs == ProjectPrefs::default() {
        store.projects.remove(&id);
    } else {
        store.projects.insert(id, prefs.clone());
    }
    if let Some(file) = &store.file {
        crate::config::write_atomic(file, &serde_json::to_vec_pretty(&store.projects)?)?;
    }
    Ok(prefs)
}

/// The protected folder `target` lies in, if any.
pub fn protected_folder_for(project: &Path, target: &Path) -> Option<String> {
    let prefs = get(project);
    let target = key(target);
    prefs.protected.into_iter().find(|folder| {
        let folder_key = key(Path::new(folder));
        target == folder_key || target.starts_with(&format!("{folder_key}\\"))
    })
}

/// A protected folder a command's text names, by its full path or by its path
/// inside the project ("Data\Commercial").
pub fn protected_folder_named_in(project: &Path, command: &str) -> Option<String> {
    let prefs = get(project);
    if prefs.protected.is_empty() {
        return None;
    }
    let text = command.replace('/', "\\").to_lowercase();
    let root = key(project);
    prefs.protected.into_iter().find(|folder| {
        let full = key(Path::new(folder));
        let relative = full.strip_prefix(&format!("{root}\\")).unwrap_or(&full).to_string();
        text.contains(&full) || text.contains(&relative)
    })
}

/// The command that runs a project's tests, from what the project contains.
pub fn detect_test_command(project: &Path) -> Option<String> {
    let has = |name: &str| project.join(name).exists();
    if let Ok(text) = std::fs::read_to_string(project.join("package.json")) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
            let test = json.pointer("/scripts/test").and_then(serde_json::Value::as_str).unwrap_or("");
            // npm's placeholder script only prints an error.
            if !test.is_empty() && !test.contains("no test specified") {
                let runner = if has("pnpm-lock.yaml") {
                    "pnpm test"
                } else if has("yarn.lock") {
                    "yarn test"
                } else {
                    "npm test"
                };
                return Some(runner.to_string());
            }
        }
    }
    if has("Cargo.toml") {
        return Some("cargo test".into());
    }
    let dotnet = std::fs::read_dir(project).ok().is_some_and(|entries| {
        entries.flatten().any(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            name.ends_with(".sln") || name.ends_with(".csproj")
        })
    });
    if dotnet {
        return Some("dotnet test".into());
    }
    if has("go.mod") {
        return Some("go test ./...".into());
    }
    if has("pytest.ini") || has("conftest.py") || (has("tests") && (has("pyproject.toml") || has("setup.py"))) {
        return Some("python -m pytest".into());
    }
    None
}

pub fn suggest_protected(project: &Path) -> Vec<String> {
    let mut found = Vec::new();
    scan_for_data(project, project, 0, &mut found);
    found.sort();
    found.truncate(12);
    found
}

fn scan_for_data(project: &Path, dir: &Path, depth: usize, found: &mut Vec<String>) {
    const NAMES: &[&str] = &[
        "data", "production", "prod", "live", "backup", "backups", "database", "db", "storage", "uploads",
    ];
    const SKIP: &[&str] = &["node_modules", ".git", "target", "dist", "build", "bin", "obj", ".next", "vendor"];
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if SKIP.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        if NAMES.contains(&name.as_str()) {
            if let Ok(relative) = path.strip_prefix(project) {
                found.push(relative.to_string_lossy().into_owned());
            }
        } else if depth == 0 {
            scan_for_data(project, &path, 1, found);
        }
    }
}

