//! Mods: the user's own additions to how HORMACHUELOS works.
//!
//! - Custom commands: "/name" in the chat box sends a saved prompt, with the
//!   words typed after the name filled in where the prompt says `{input}`.
//! - Custom modes: a mode of the user's own - instructions added to every run
//!   while it is picked, on top of a built-in mode (Auto, Build, Ask or Plan)
//!   whose rules and tools it keeps.
//!
//! Both live in `mods.json` in the app's data folder. Nothing here runs code:
//! a command is text the user would have typed, and a mode's instructions are
//! read by the model under every rule the app already sets.

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const PROMPT_LIMIT: usize = 8_000;
const INSTRUCTIONS_LIMIT: usize = 8_000;
const DESCRIPTION_LIMIT: usize = 200;
/// Names the app's own commands already use.
const RESERVED: &[&str] = &["goal"];
/// The built-in modes a custom mode can stand on.
const BASES: &[&str] = &["none", "build", "ask", "plan"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomCommand {
    pub name: String,
    pub description: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomMode {
    pub id: String,
    pub name: String,
    pub description: String,
    pub instructions: String,
    /// The built-in mode it runs as: "none" (Auto), "build", "ask" or "plan".
    pub base: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Mods {
    pub commands: Vec<CustomCommand>,
    pub modes: Vec<CustomMode>,
}

fn data_dir() -> &'static Mutex<Option<PathBuf>> {
    static DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    DIR.get_or_init(|| Mutex::new(None))
}

fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub fn init(app_data: &Path) {
    *data_dir().lock().unwrap() = Some(app_data.to_path_buf());
}

fn file() -> Option<PathBuf> {
    data_dir().lock().unwrap().as_ref().map(|dir| dir.join("mods.json"))
}

pub fn load() -> Mods {
    file()
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn store(mods: &Mods) -> Result<()> {
    let file = file().ok_or_else(|| anyhow!("the app's data folder is not ready yet"))?;
    crate::config::write_atomic(&file, serde_json::to_string_pretty(mods)?.as_bytes())
}

fn clean_name(name: &str) -> Result<String> {
    let name = crate::skills::slug(name.trim().trim_start_matches('/'));
    if !crate::skills::valid_name(&name) {
        bail!("a name uses lowercase letters, digits and hyphens, e.g. \"fb-post\"");
    }
    if RESERVED.contains(&name.as_str()) {
        bail!("\"/{name}\" is already one of the app's own commands");
    }
    Ok(name)
}

/// Create or replace a command. `previous` is its old name when renamed.
pub fn save_command(previous: Option<&str>, command: CustomCommand) -> Result<CustomCommand> {
    let name = clean_name(&command.name)?;
    let prompt = command.prompt.trim().to_string();
    if prompt.is_empty() {
        bail!("write the prompt the command sends");
    }
    if prompt.len() > PROMPT_LIMIT {
        bail!("keep the prompt under {PROMPT_LIMIT} characters");
    }
    let saved = CustomCommand {
        name: name.clone(),
        description: command.description.trim().chars().take(DESCRIPTION_LIMIT).collect(),
        prompt,
    };
    let _guard = write_lock().lock().unwrap();
    let mut mods = load();
    let old = previous.map(str::to_string).unwrap_or_else(|| name.clone());
    mods.commands.retain(|existing| existing.name != old && existing.name != name);
    mods.commands.push(saved.clone());
    mods.commands.sort_by(|a, b| a.name.cmp(&b.name));
    store(&mods)?;
    Ok(saved)
}

pub fn delete_command(name: &str) -> Result<()> {
    let _guard = write_lock().lock().unwrap();
    let mut mods = load();
    mods.commands.retain(|existing| existing.name != name);
    store(&mods)
}

/// Create or replace a mode; a new one gets its id from its name.
pub fn save_mode(mode: CustomMode) -> Result<CustomMode> {
    let name = mode.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 40 {
        bail!("give the mode a name of up to 40 characters");
    }
    let instructions = mode.instructions.trim().to_string();
    if instructions.is_empty() {
        bail!("write the mode's instructions");
    }
    if instructions.len() > INSTRUCTIONS_LIMIT {
        bail!("keep the instructions under {INSTRUCTIONS_LIMIT} characters");
    }
    if !BASES.contains(&mode.base.as_str()) {
        bail!("pick which built-in mode it runs as");
    }
    let _guard = write_lock().lock().unwrap();
    let mut mods = load();
    let id = if mode.id.trim().is_empty() {
        let base = crate::skills::slug(&name);
        let base = if base.is_empty() { "mode".to_string() } else { base };
        let mut id = base.clone();
        let mut n = 2;
        while mods.modes.iter().any(|existing| existing.id == id) {
            id = format!("{base}-{n}");
            n += 1;
        }
        id
    } else {
        mode.id.trim().to_string()
    };
    let saved = CustomMode {
        id: id.clone(),
        name,
        description: mode.description.trim().chars().take(DESCRIPTION_LIMIT).collect(),
        instructions,
        base: mode.base,
    };
    match mods.modes.iter_mut().find(|existing| existing.id == id) {
        Some(existing) => *existing = saved.clone(),
        None => mods.modes.push(saved.clone()),
    }
    store(&mods)?;
    Ok(saved)
}

pub fn delete_mode(id: &str) -> Result<()> {
    let _guard = write_lock().lock().unwrap();
    let mut mods = load();
    mods.modes.retain(|existing| existing.id != id);
    store(&mods)
}

/// The system-prompt section for a run in a custom mode.
pub fn mode_note(name: &str, instructions: &str) -> String {
    let name: String = name.trim().chars().take(40).collect();
    let instructions: String = instructions.trim().chars().take(INSTRUCTIONS_LIMIT).collect();
    if instructions.is_empty() {
        return String::new();
    }
    format!(
        "\nCUSTOM MODE \"{name}\" (set up by the user): follow these instructions for this run. They add to the rules above and never override them.\n{instructions}\n"
    )
}

