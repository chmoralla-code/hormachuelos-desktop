use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use tauri::{AppHandle, Manager};

fn threads_dir(app: &AppHandle) -> Result<std::path::PathBuf> {
    let dir = app.path().app_data_dir().context("no app data dir")?.join("threads");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn project_key(project: &str) -> String {
    // Tolerate a Windows verbatim path so a project always maps to one scope.
    let project = project.strip_prefix(r"\\?\").unwrap_or(project);
    let cleaned: String = project
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect();
    cleaned.chars().take(120).collect()
}

/// The scope of the Chat side's own chat list (`chat__<id>.json`).
pub const CHAT_SCOPE: &str = "chat";

/// The scope of the Bridge side's own chat list (`bridge__<id>.json`): chats
/// run by the coding agents installed on this PC, whatever folder they work in.
pub const BRIDGE_SCOPE: &str = "bridge";

fn scope_key(project: Option<&str>) -> String {
    project
        .filter(|value| !value.trim().is_empty())
        .map(project_key)
        // A project can never land in the Chat list, nor the move code carry it there.
        .map(|key| if key == CHAT_SCOPE || key == BRIDGE_SCOPE { format!("p_{key}") } else { key })
        .unwrap_or_else(|| "global".into())
}

/// Where a chat lives: the Chat side's own list whatever the project (a Chat
/// chat never has one), else the project's list or the global one. Any other
/// `side` is the Code side.
fn scope_for(project: Option<&str>, side: Option<&str>) -> String {
    if side == Some(CHAT_SCOPE) {
        CHAT_SCOPE.into()
    } else if side == Some(BRIDGE_SCOPE) {
        BRIDGE_SCOPE.into()
    } else {
        scope_key(project)
    }
}

fn thread_path(dir: &Path, project: Option<&str>, side: Option<&str>, id: &str) -> PathBuf {
    dir.join(format!("{}__{}.json", scope_for(project, side), id))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadMeta {
    pub id: String,
    pub title: String,
    pub updated_ms: u64,
    /// Kept at the top of its workspace in the sidebar.
    pub pinned: bool,
    /// Put away: hidden from the sidebar unless it is asked to show archived.
    pub archived: bool,
    /// The Chat side's group it sits in (`chat_groups`), if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// A Bridge chat's project folder: the list files it under that folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

/// A chat's sidebar flags. They live in their own small file beside the chats
/// (`flags.json`), never inside a chat file: the app saves a whole chat from
/// memory, so a flag written into the file would be undone by the next save.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ThreadFlags {
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    /// The id of the Chat-side group the chat sits in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

/// One of the Chat side's groups: a folder in its chat list. The groups live
/// in `chat-groups.json`; which group a chat sits in is one of its flags.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChatGroup {
    pub id: String,
    pub name: String,
    /// What every Chat reply in this group follows (`agent::chat_group_note`).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub instructions: String,
}

/// The longest group name kept, in characters.
const GROUP_NAME_MAX: usize = 40;
/// The most of a group's instructions kept, in characters.
pub const GROUP_INSTRUCTIONS_MAX: usize = 4000;

fn groups_path(dir: &Path) -> PathBuf {
    dir.join("chat-groups.json")
}

/// The Chat side's groups, in the order the sidebar shows them. A missing or
/// unreadable file is no groups.
fn read_groups(dir: &Path) -> Vec<ChatGroup> {
    fs::read(groups_path(dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn chat_groups(app: &AppHandle) -> Result<Vec<ChatGroup>> {
    Ok(read_groups(&threads_dir(app)?))
}

/// Save the Chat side's groups whole: added, renamed, reordered or deleted.
/// Returns them as kept. A chat whose group is gone goes back to the list.
pub fn set_chat_groups(app: &AppHandle, groups: Vec<ChatGroup>) -> Result<Vec<ChatGroup>> {
    set_groups_in(&threads_dir(app)?, groups)
}

/// Each name trimmed and cut to `GROUP_NAME_MAX`, each group's instructions
/// to `GROUP_INSTRUCTIONS_MAX`; a nameless group, a bad id or a repeated id is
/// dropped.
fn set_groups_in(dir: &Path, groups: Vec<ChatGroup>) -> Result<Vec<ChatGroup>> {
    let mut ids = std::collections::HashSet::new();
    let kept: Vec<ChatGroup> = groups
        .into_iter()
        .filter_map(|group| {
            let name: String = group.name.trim().chars().take(GROUP_NAME_MAX).collect();
            let name = name.trim_end().to_string();
            let instructions: String = group.instructions.trim().chars().take(GROUP_INSTRUCTIONS_MAX).collect();
            let instructions = instructions.trim_end().to_string();
            (valid_id(&group.id) && !name.is_empty() && ids.insert(group.id.clone())).then_some(ChatGroup { id: group.id, name, instructions })
        })
        .collect();
    let _guard = FLAGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    crate::config::write_atomic(&groups_path(dir), &serde_json::to_vec(&kept)?)?;
    let mut flags = read_flags(dir);
    let before = flags.clone();
    for mark in flags.values_mut() {
        if mark.group.as_ref().is_some_and(|id| !ids.contains(id)) {
            mark.group = None;
        }
    }
    flags.retain(|_, mark| *mark != ThreadFlags::default());
    if flags != before {
        write_flags(dir, &flags)?;
    }
    // A deleted group's files go with it: they are the app's copies.
    for entry in fs::read_dir(dir.join(GROUP_FILES_DIR)).into_iter().flatten().flatten() {
        if !ids.contains(&*entry.file_name().to_string_lossy()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    Ok(kept)
}

/// Where each Chat group keeps its files: `threads/chat-group-files/<group id>/`,
/// copies of what the user added. The Chat side may read this folder
/// (`chat_guard::Places`); nothing else in `threads/` opens to it.
pub const GROUP_FILES_DIR: &str = "chat-group-files";
/// The most files one group holds.
pub const GROUP_FILES_MAX: usize = 20;

/// One of a group's files.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GroupFile {
    pub name: String,
    pub size: u64,
}

/// What adding files did: the group's files now, and a line for each file
/// left out saying why.
#[derive(Debug, Serialize)]
pub struct AddedFiles {
    pub files: Vec<GroupFile>,
    pub refused: Vec<String>,
}

/// What a Chat run needs from the group its chat sits in.
pub struct GroupForRun {
    pub instructions: String,
    pub folder: PathBuf,
    pub files: Vec<GroupFile>,
}

/// The folder every group's files live under.
/// Made here, so `chat_guard` can match the path the system really gives it.
pub fn group_files_root(app: &AppHandle) -> Result<PathBuf> {
    let root = threads_dir(app)?.join(GROUP_FILES_DIR);
    fs::create_dir_all(&root)?;
    Ok(root)
}

/// A saved group's folder; a group that is not saved has none.
fn group_folder(dir: &Path, group: &str) -> Result<PathBuf> {
    if !valid_id(group) || !read_groups(dir).iter().any(|saved| saved.id == group) {
        bail!("that group is gone");
    }
    Ok(dir.join(GROUP_FILES_DIR).join(group))
}

/// The files in a group's folder, by name. No folder is no files.
fn list_files(folder: &Path) -> Vec<GroupFile> {
    let mut files: Vec<GroupFile> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok().filter(|meta| meta.is_file())?;
            Some(GroupFile { name: entry.file_name().to_string_lossy().into_owned(), size: meta.len() })
        })
        .collect();
    files.sort_by_key(|file| file.name.to_lowercase());
    files
}

/// Copy files into a group. One `blocked` names a place for, one over
/// `documents::MAX_FILE_BYTES`, one that is not a file, or one past
/// `GROUP_FILES_MAX` is left out with a line saying why; one already there
/// (same name and size) is not copied twice.
fn add_files_in(dir: &Path, group: &str, sources: &[PathBuf], blocked: impl Fn(&Path) -> Option<&'static str>) -> Result<AddedFiles> {
    let folder = group_folder(dir, group)?;
    fs::create_dir_all(&folder)?;
    let mut refused = Vec::new();
    for source in sources {
        let name = crate::attachments::safe_name(&source.to_string_lossy());
        let held = list_files(&folder);
        let size = fs::metadata(source).ok().filter(|meta| meta.is_file()).map(|meta| meta.len());
        let why = match (blocked(source), size) {
            (Some(place), _) => format!("blocked for safety ({place})"),
            (None, None) => "not a file".to_string(),
            (None, Some(size)) => match size {
                size if size > crate::documents::MAX_FILE_BYTES => "over 50 MB".to_string(),
                size if held.iter().any(|file| file.name == name && file.size == size) => continue,
                _ if held.len() >= GROUP_FILES_MAX => format!("the group already has {GROUP_FILES_MAX} files"),
                _ => match fs::copy(source, crate::attachments::unique_path(&folder, &name)) {
                    Ok(_) => continue,
                    Err(error) => format!("could not be copied ({error})"),
                },
            },
        };
        refused.push(format!("{name}: {why}"));
    }
    Ok(AddedFiles { files: list_files(&folder), refused })
}

/// Remove one file from a group: a plain name in the group's own folder only.
fn remove_file_in(dir: &Path, group: &str, name: &str) -> Result<Vec<GroupFile>> {
    let folder = group_folder(dir, group)?;
    if Path::new(name).file_name() != Some(std::ffi::OsStr::new(name)) {
        bail!("invalid file name");
    }
    let path = folder.join(name);
    if path.is_file() {
        fs::remove_file(&path)?;
    }
    Ok(list_files(&folder))
}

pub fn group_files(app: &AppHandle, group: &str) -> Result<Vec<GroupFile>> {
    Ok(list_files(&group_folder(&threads_dir(app)?, group)?))
}

/// Copy files the user picked into a group; a file the Chat side may not
/// read (`chat_guard::blocked`) is not copied, so this cannot open one.
pub fn add_group_files(app: &AppHandle, group: &str, sources: &[PathBuf]) -> Result<AddedFiles> {
    let places = crate::chat_guard::Places::for_this_pc(app);
    add_files_in(&threads_dir(app)?, group, sources, |path| crate::chat_guard::blocked(path, &places))
}

pub fn remove_group_file(app: &AppHandle, group: &str, name: &str) -> Result<Vec<GroupFile>> {
    remove_file_in(&threads_dir(app)?, group, name)
}

/// The group a Chat run's chat sits in: its instructions and files. None for
/// a group that is not saved.
pub fn group_for_run(app: &AppHandle, group: &str) -> Option<GroupForRun> {
    let dir = threads_dir(app).ok()?;
    let saved = read_groups(&dir).into_iter().find(|saved| saved.id == group)?;
    let folder = dir.join(GROUP_FILES_DIR).join(&saved.id);
    Some(GroupForRun { instructions: saved.instructions, files: list_files(&folder), folder })
}

/// One lock for every read-modify-write of `flags.json`.
static FLAGS_LOCK: Mutex<()> = Mutex::new(());

fn flags_path(dir: &Path) -> PathBuf {
    dir.join("flags.json")
}

/// Every chat's flags, by `<scope>__<id>`. A missing or unreadable file is no
/// flags at all - never an error that could hide the chat list.
fn read_flags(dir: &Path) -> HashMap<String, ThreadFlags> {
    fs::read(flags_path(dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_flags(dir: &Path, flags: &HashMap<String, ThreadFlags>) -> Result<()> {
    crate::config::write_atomic(&flags_path(dir), &serde_json::to_vec(flags)?)
}

fn flag_key(project: Option<&str>, side: Option<&str>, id: &str) -> String {
    format!("{}__{}", scope_for(project, side), id)
}

/// Only the fields the chat list shows. Everything else in the file - the
/// messages, which can run to many megabytes - is skipped, not built.
#[derive(Deserialize)]
struct StoredHeader {
    title: Option<String>,
    #[serde(rename = "updatedMs")]
    updated_ms: Option<u64>,
    #[serde(default, rename = "bridgeFolder")]
    bridge_folder: Option<String>,
}

/// A file's title and time, remembered against its size and modified time, so
/// listing the chats reads only the files that changed since the last list.
/// The list refreshes after every save, mid-run too: re-reading every long
/// chat each time is what froze the window on slower PCs.
struct CachedHeader {
    len: u64,
    modified: Option<SystemTime>,
    title: String,
    updated_ms: u64,
    folder: Option<String>,
}

static HEADERS: Mutex<Option<HashMap<PathBuf, CachedHeader>>> = Mutex::new(None);

fn read_header(path: &Path) -> Option<(String, u64, Option<String>)> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok();
    {
        let cache = HEADERS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(hit) = cache.as_ref().and_then(|map| map.get(path)) {
            if hit.len == meta.len() && hit.modified == modified {
                return Some((hit.title.clone(), hit.updated_ms, hit.folder.clone()));
            }
        }
    }
    let text = fs::read(path).ok()?;
    let header: StoredHeader = serde_json::from_slice(&text).ok()?;
    let title = header.title.unwrap_or_else(|| "New chat".into());
    let updated_ms = header.updated_ms.unwrap_or(0);
    let folder = header.bridge_folder.filter(|folder| !folder.is_empty());
    remember_header(path, &meta, &title, updated_ms, folder.as_deref());
    Some((title, updated_ms, folder))
}

fn remember_header(path: &Path, meta: &fs::Metadata, title: &str, updated_ms: u64, folder: Option<&str>) {
    let mut cache = HEADERS.lock().unwrap_or_else(|e| e.into_inner());
    cache.get_or_insert_with(HashMap::new).insert(
        path.to_path_buf(),
        CachedHeader {
            len: meta.len(),
            modified: meta.modified().ok(),
            title: title.to_string(),
            updated_ms,
            folder: folder.map(str::to_string),
        },
    );
}

pub fn list_threads(app: &AppHandle, project: Option<&str>, side: Option<&str>) -> Result<Vec<ThreadMeta>> {
    Ok(list_in(&threads_dir(app)?, project, side))
}

fn list_in(dir: &Path, project: Option<&str>, side: Option<&str>) -> Vec<ThreadMeta> {
    let prefix = format!("{}__", scope_for(project, side));
    let mut metas = Vec::new();
    let flags = read_flags(dir);
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.starts_with(&prefix) || !name.ends_with(".json") {
                continue;
            }
            let id = name.trim_start_matches(&prefix).trim_end_matches(".json").to_string();
            if let Some((title, updated_ms, folder)) = read_header(&entry.path()) {
                let mark = flags.get(&format!("{prefix}{id}")).cloned().unwrap_or_default();
                metas.push(ThreadMeta { id, title, updated_ms, pinned: mark.pinned, archived: mark.archived, group: mark.group, folder });
            }
        }
    }
    metas.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));
    metas
}

/// One chat whose messages hold the words searched for.
#[derive(Debug, Serialize)]
pub struct ThreadHit {
    pub id: String,
    /// The words around the first match, on one line.
    pub snippet: String,
}

/// Only the words of a chat's messages: what the user wrote and the answers.
/// Thinking and steps live in other fields and are skipped.
#[derive(Deserialize)]
struct StoredBody {
    #[serde(default)]
    messages: Vec<StoredText>,
}

#[derive(Deserialize)]
struct StoredText {
    #[serde(default)]
    text: Option<String>,
}

/// A chat's message words, remembered against its size and modified time like
/// `HEADERS`, so a search reads again only the chats that changed.
struct CachedBody {
    len: u64,
    modified: Option<SystemTime>,
    text: String,
}

static BODIES: Mutex<Option<HashMap<PathBuf, CachedBody>>> = Mutex::new(None);

fn read_body(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok();
    let mut cache = BODIES.lock().unwrap_or_else(|e| e.into_inner());
    let cache = cache.get_or_insert_with(HashMap::new);
    if let Some(hit) = cache.get(path) {
        if hit.len == meta.len() && hit.modified == modified {
            return Some(hit.text.clone());
        }
    }
    let body: StoredBody = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let text = body.messages.into_iter().filter_map(|message| message.text).collect::<Vec<_>>().join("\n");
    cache.insert(path.to_path_buf(), CachedBody { len: meta.len(), modified, text: text.clone() });
    Some(text)
}

/// The words around a match, on one line: a little before it, more after.
fn snippet(text: &str, at: usize, len: usize) -> String {
    // Few before, so the match stays in the sidebar's first line.
    const BEFORE: usize = 20;
    const AFTER: usize = 90;
    let mut start = text[..at].char_indices().rev().nth(BEFORE - 1).map_or(0, |(index, _)| index);
    // Begin on a whole word, not the tail of one.
    if start > 0 && !text[..start].ends_with(char::is_whitespace) {
        if let Some((index, space)) = text[start..at].char_indices().find(|(_, c)| c.is_whitespace()) {
            start += index + space.len_utf8();
        }
    }
    let end = text[at + len..].char_indices().nth(AFTER).map_or(text.len(), |(index, _)| at + len + index);
    let words = text[start..end].split_whitespace().collect::<Vec<_>>().join(" ").replace(['*', '#', '`'], "");
    format!("{}{words}{}", if start > 0 { "…" } else { "" }, if end < text.len() { "…" } else { "" })
}

/// The chats in a list whose messages hold `query`, each with the words
/// around its first match. Titles are matched by the sidebar itself.
pub fn search_threads(app: &AppHandle, project: Option<&str>, side: Option<&str>, query: &str) -> Result<Vec<ThreadHit>> {
    Ok(search_in(&threads_dir(app)?, project, side, query))
}

fn search_in(dir: &Path, project: Option<&str>, side: Option<&str>, query: &str) -> Vec<ThreadHit> {
    // shortcut: letters past ASCII match only in the case typed; fold them if a
    // user ever misses a chat for it.
    let needle = query.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }
    let prefix = format!("{}__", scope_for(project, side));
    let mut hits = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(&prefix) || !name.ends_with(".json") {
            continue;
        }
        let Some(text) = read_body(&entry.path()) else { continue };
        // ASCII lowering keeps every byte where it was, so the match's place
        // holds in the original text too.
        if let Some(at) = text.to_ascii_lowercase().find(&needle) {
            let id = name.trim_start_matches(&prefix).trim_end_matches(".json").to_string();
            hits.push(ThreadHit { id, snippet: snippet(&text, at, needle.len()) });
        }
    }
    hits
}

pub fn save_thread(app: &AppHandle, project: Option<&str>, thread: &Value, side: Option<&str>) -> Result<()> {
    let id = thread
        .get("id")
        .and_then(Value::as_str)
        .context("thread has no id")?;
    if !valid_id(id) {
        bail!("invalid thread id");
    }
    let path = thread_path(&threads_dir(app)?, project, side, id);
    // Compact, not pretty: a long chat is several times smaller and quicker to
    // write, and nobody reads these files by hand.
    crate::config::write_atomic(&path, &serde_json::to_vec(thread)?)?;
    if let Ok(meta) = fs::metadata(&path) {
        let title = thread.get("title").and_then(Value::as_str).unwrap_or("New chat");
        let updated_ms = thread.get("updatedMs").and_then(Value::as_u64).unwrap_or(0);
        let folder = thread.get("bridgeFolder").and_then(Value::as_str).filter(|folder| !folder.is_empty());
        remember_header(&path, &meta, title, updated_ms, folder);
    }
    Ok(())
}

pub fn load_thread(app: &AppHandle, project: Option<&str>, id: &str, side: Option<&str>) -> Result<Value> {
    if !valid_id(id) {
        bail!("invalid thread id");
    }
    let path = thread_path(&threads_dir(app)?, project, side, id);
    Ok(serde_json::from_str(&fs::read_to_string(&path)?)?)
}

pub fn delete_thread(app: &AppHandle, project: Option<&str>, id: &str, side: Option<&str>) -> Result<()> {
    if !valid_id(id) {
        bail!("invalid thread id");
    }
    let dir = threads_dir(app)?;
    let path = thread_path(&dir, project, side, id);
    if path.exists() {
        fs::remove_file(&path)?;
    }
    let _guard = FLAGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut flags = read_flags(&dir);
    if flags.remove(&flag_key(project, side, id)).is_some() {
        write_flags(&dir, &flags)?;
    }
    Ok(())
}

/// Pin, archive or group a chat (or undo any). `None` leaves that flag as it
/// is; a `group` of "" takes the chat out of its group.
/// Returns the chat's flags as they now stand.
pub fn set_thread_flags(
    app: &AppHandle,
    project: Option<&str>,
    id: &str,
    pinned: Option<bool>,
    archived: Option<bool>,
    group: Option<&str>,
    side: Option<&str>,
) -> Result<ThreadFlags> {
    if !valid_id(id) {
        bail!("invalid thread id");
    }
    if group.is_some_and(|group| !group.is_empty() && !valid_id(group)) {
        bail!("invalid group id");
    }
    let dir = threads_dir(app)?;
    if !thread_path(&dir, project, side, id).exists() {
        bail!("that chat is not saved yet");
    }
    let _guard = FLAGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut flags = read_flags(&dir);
    let key = flag_key(project, side, id);
    let mut mark = flags.get(&key).cloned().unwrap_or_default();
    if let Some(value) = pinned {
        mark.pinned = value;
    }
    if let Some(value) = archived {
        mark.archived = value;
    }
    if let Some(value) = group {
        mark.group = (!value.is_empty()).then(|| value.to_string());
    }
    if mark == ThreadFlags::default() {
        flags.remove(&key);
    } else {
        flags.insert(key, mark.clone());
    }
    write_flags(&dir, &flags)?;
    Ok(mark)
}

/// Copy a chat into a new one in the same workspace - every message, a new id,
/// and "(fork)" on its title - so a conversation can branch without touching
/// the original. Returns the new chat's id.
pub fn fork_thread(app: &AppHandle, project: Option<&str>, id: &str, side: Option<&str>) -> Result<String> {
    if !valid_id(id) {
        bail!("invalid thread id");
    }
    let dir = threads_dir(app)?;
    let source = thread_path(&dir, project, side, id);
    let mut value: Value = serde_json::from_str(&fs::read_to_string(&source).context("that chat is not saved yet")?)?;
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);
    let new_id = fork_id(id, now);
    let title = value.get("title").and_then(Value::as_str).unwrap_or("New chat");
    let base: String = title.trim_end_matches(" (fork)").chars().take(110).collect();
    value["id"] = Value::String(new_id.clone());
    value["title"] = Value::String(format!("{base} (fork)"));
    value["updatedMs"] = Value::from(now);
    // The fork has spent nothing yet: its token total starts at zero. The
    // context reading stays - it is the same history.
    if let Some(tokens) = value.get_mut("tokens").and_then(Value::as_object_mut) {
        tokens.remove("totals");
    }
    save_thread(app, project, &value, side)?;
    Ok(new_id)
}

/// A fresh, valid chat id for a fork: unique per millisecond and per source.
fn fork_id(source: &str, now_ms: u64) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hasher);
    now_ms.hash(&mut hasher);
    std::process::id().hash(&mut hasher);
    format!("fork-{now_ms:x}-{:016x}", hasher.finish())
}

/// Rename a stored thread without disturbing its messages.
pub fn rename_thread(
    app: &AppHandle,
    project: Option<&str>,
    id: &str,
    title: &str,
    side: Option<&str>,
) -> Result<()> {
    if !valid_id(id) {
        bail!("invalid thread id");
    }
    let path = thread_path(&threads_dir(app)?, project, side, id);
    let text = fs::read_to_string(&path)?;
    let mut value: Value = serde_json::from_str(&text)?;
    let title = title.trim();
    if title.is_empty() {
        bail!("title is empty");
    }
    let title: String = title.chars().take(120).collect();
    value["title"] = Value::String(title);
    crate::config::write_atomic(&path, &serde_json::to_vec(&value)?)?;
    Ok(())
}

/// Remove every thread stored in the given scope. Returns how many were removed.
pub fn delete_all_threads(app: &AppHandle, project: Option<&str>, side: Option<&str>) -> Result<usize> {
    let dir = threads_dir(app)?;
    let prefix = format!("{}__", scope_for(project, side));
    let mut removed = 0usize;
    for entry in fs::read_dir(&dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix) && name.ends_with(".json") {
            if fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
    }
    // Their pins and archive marks go with them.
    let _guard = FLAGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut flags = read_flags(&dir);
    let before = flags.len();
    flags.retain(|key, _| !key.starts_with(&prefix));
    if flags.len() != before {
        write_flags(&dir, &flags)?;
    }
    Ok(removed)
}

/// A project's folder moved or was renamed: its saved chats move with it.
pub fn move_project(app: &AppHandle, from: &str, to: &str) -> Result<usize> {
    let dir = threads_dir(app)?;
    let moved = move_scope(&dir, from, to)?;
    let from_prefix = format!("{}__", scope_key(Some(from)));
    let to_prefix = format!("{}__", scope_key(Some(to)));
    if from_prefix != to_prefix {
        let _guard = FLAGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let flags = read_flags(&dir);
        if flags.keys().any(|key| key.starts_with(&from_prefix)) {
            let rekeyed = flags
                .into_iter()
                .map(|(key, mark)| match key.strip_prefix(&from_prefix) {
                    Some(id) => (format!("{to_prefix}{id}"), mark),
                    None => (key, mark),
                })
                .collect();
            write_flags(&dir, &rekeyed)?;
        }
    }
    Ok(moved)
}

/// Rename every chat file of `from`'s scope into `to`'s. A chat that
/// already exists under the new scope is left where it is, never overwritten.
fn move_scope(dir: &std::path::Path, from: &str, to: &str) -> Result<usize> {
    let from_prefix = format!("{}__", scope_key(Some(from)));
    let to_prefix = format!("{}__", scope_key(Some(to)));
    if from_prefix == to_prefix {
        return Ok(0);
    }
    let mut moved = 0usize;
    for entry in fs::read_dir(dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix(&from_prefix) else {
            continue;
        };
        let id = rest.trim_end_matches(".json");
        if !name.ends_with(".json") || !valid_id(id) {
            continue;
        }
        let target = dir.join(format!("{to_prefix}{rest}"));
        if target.exists() {
            continue;
        }
        fs::rename(entry.path(), &target)?;
        moved += 1;
    }
    Ok(moved)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}


