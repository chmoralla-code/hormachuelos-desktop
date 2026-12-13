//! Bridge providers: each agent the user set up, as an instance of a driver
//! (shaped after T3 Code's provider instances). One driver can have several
//! instances, e.g. two Claude Code accounts kept apart by their own config
//! folder. Saved in `bridge-providers.json` in the app's data folder; a
//! variable marked sensitive is kept in the system keyring instead.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A kind of agent Bridge can run.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Driver {
    pub id: &'static str,
    pub name: &'static str,
    /// The program looked for when no binary path is set.
    pub program: &'static str,
    /// How a chat talks to it: "claude", "acp", "codex" or "pi".
    pub protocol: &'static str,
    /// The arguments that start its programmatic mode (`acp`, `app-server`).
    pub args: &'static [&'static str],
    /// The variable that moves its config folder, when it has one.
    pub home_env: Option<&'static str>,
    /// The flag that moves its config folder instead, when it takes one.
    pub home_flag: Option<&'static str>,
    /// Where its config folder is by default, for the form.
    pub home_default: &'static str,
    /// Variables that keep it from updating itself in the background.
    #[serde(skip)]
    pub quiet_env: &'static [(&'static str, &'static str)],
    /// Its npm package, to look up the newest version.
    pub npm: Option<&'static str>,
    /// Its own updater's arguments (`update`); empty: updated with npm.
    pub update: &'static [&'static str],
    /// Shown first in Add provider.
    pub featured: bool,
}

const fn driver_row(
    id: &'static str,
    name: &'static str,
    program: &'static str,
    protocol: &'static str,
    args: &'static [&'static str],
) -> Driver {
    Driver {
        id,
        name,
        program,
        protocol,
        args,
        home_env: None,
        home_flag: None,
        home_default: "",
        quiet_env: &[],
        npm: None,
        update: &[],
        featured: false,
    }
}

pub const DEEPSEEK_ONLY: &str = r#"{"enabled_providers":["deepseek"]}"#;

/// Every driver, in the order the Providers page lists them.
pub const DRIVERS: &[Driver] = &[
    Driver {
        home_env: Some("CLAUDE_CONFIG_DIR"),
        home_default: "~/.claude",
        // Claude Code tells Anthropic which app runs it: this one, by its
        // real name (T3 Code sends "t3-code"), never posing as anything else.
        quiet_env: &[("CLAUDE_CODE_ENTRYPOINT", "hormachuelos")],
        npm: Some("@anthropic-ai/claude-code"),
        update: &["update"],
        featured: true,
        ..driver_row("claude", "Claude Code", "claude", "claude", &[])
    },
    Driver {
        home_env: Some("CODEX_HOME"),
        home_default: "~/.codex",
        npm: Some("@openai/codex"),
        update: &["update"],
        featured: true,
        ..driver_row("codex", "Codex", "codex", "codex", &["app-server"])
    },
    Driver {
        home_flag: Some("--app-data-dir"),
        home_default: "~/.gemini/antigravity-cli",
        quiet_env: &[("AGY_CLI_DISABLE_AUTO_UPDATE", "1")],
        update: &["update"],
        featured: true,
        ..driver_row("antigravity", "Antigravity", "agy", "acp", &["acp"])
    },
    Driver {
        home_env: Some("OPENCODE_CONFIG_DIR"),
        home_default: "~/.config/opencode",
        quiet_env: &[("OPENCODE_DISABLE_AUTOUPDATE", "1")],
        npm: Some("@opencode/cli"),
        update: &["upgrade"],
        featured: true,
        ..driver_row("opencode", "OpenCode", "opencode", "acp", &["acp"])
    },
    Driver {
        home_env: Some("OPENCODE_CONFIG_DIR"),
        home_default: "~/.config/opencode",
        quiet_env: &[
            ("OPENCODE_DISABLE_AUTOUPDATE", "1"),
            ("OPENCODE_CONFIG_CONTENT", DEEPSEEK_ONLY),
        ],
        npm: Some("@opencode/cli"),
        update: &["upgrade"],
        featured: true,
        ..driver_row("deepseek", "DeepSeek", "opencode", "acp", &["acp"])
    },
    Driver {
        home_env: Some("GEMINI_CLI_HOME"),
        home_default: "~",
        npm: Some("@google/gemini-cli"),
        featured: true,
        ..driver_row("gemini", "Gemini CLI", "gemini", "acp", &["--acp"])
    },
    Driver {
        home_env: Some("COPILOT_HOME"),
        home_default: "~/.copilot",
        quiet_env: &[("COPILOT_AUTO_UPDATE", "false")],
        npm: Some("@github/copilot"),
        update: &["update"],
        featured: true,
        ..driver_row("copilot", "GitHub Copilot", "copilot", "acp", &["--acp", "--no-auto-update"])
    },
    Driver {
        quiet_env: &[],
        npm: Some("command-code"),
        update: &["update"],
        featured: true,
        ..driver_row("commandcode", "Command Code", "commandcode", "acp", &["acp"])
    },
    Driver {
        home_env: Some("PI_CODING_AGENT_DIR"),
        home_default: "~/.pi/agent",
        quiet_env: &[("PI_SKIP_VERSION_CHECK", "1")],
        npm: Some("@earendil-works/pi-coding-agent"),
        update: &["update", "self"],
        featured: true,
        ..driver_row("pi", "Pi", "pi", "pi", &["--mode", "rpc"])
    },
    Driver {
        home_env: Some("OPENCODE_CONFIG_DIR"),
        home_default: "~/.config/hormachuelos",
        quiet_env: &[("OPENCODE_DISABLE_AUTOUPDATE", "1")],
        npm: Some("hormachuelos"),
        update: &["upgrade"],
        featured: true,
        ..driver_row("hormachuelos", "HORMACHUELOS CLI", "hormachuelos", "acp", &["acp"])
    },
    Driver {
        home_env: Some("GROK_HOME"),
        home_default: "~/.grok",
        quiet_env: &[("GROK_DISABLE_AUTOUPDATER", "1")],
        npm: Some("@xai-official/grok"),
        update: &["update"],
        ..driver_row("grok", "Grok", "grok", "acp", &["agent", "--no-leader", "stdio"])
    },
    Driver { npm: Some("@kilocode/cli"), ..driver_row("kilo", "Kilo Code", "kilo", "acp", &["acp"]) },
    Driver { npm: Some("cline"), ..driver_row("cline", "Cline", "cline", "acp", &["--acp"]) },
    driver_row("minimax", "MiniMax Code", "mcode", "acp", &["acp"]),
    // Any other ACP agent: its program goes in Binary path, its arguments in
    // Launch arguments.
    driver_row("acp", "Custom ACP agent", "", "acp", &[]),
];

pub fn driver(id: &str) -> Option<&'static Driver> {
    DRIVERS.iter().find(|driver| driver.id == id)
}

fn yes() -> bool {
    true
}

/// One variable an instance sets for its agent. A sensitive one's value
/// lives in the keyring; the file keeps it empty.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EnvVar {
    pub name: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub sensitive: bool,
}

/// One provider the user set up.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInstance {
    pub id: String,
    pub driver: String,
    /// The name shown in the app; empty: the driver's own name.
    #[serde(default)]
    pub display_name: String,
    /// A colour that marks it in the model menu ("#rrggbb"); empty: none.
    #[serde(default)]
    pub accent_color: String,
    /// Off: kept, but not offered for new turns.
    #[serde(default = "yes")]
    pub enabled: bool,
    /// The program to run; empty: found on PATH and the usual places.
    #[serde(default)]
    pub binary_path: String,
    /// The agent's own config folder (CLAUDE_CONFIG_DIR, CODEX_HOME...); empty: its default.
    #[serde(default)]
    pub home_path: String,
    /// Codex: an account-only home that shares everything else with `home_path`.
    #[serde(default)]
    pub shadow_home_path: String,
    /// Claude Code: compact after this many tokens; empty: its default.
    #[serde(default)]
    pub auto_compact_window: String,
    /// More arguments passed at every start, split like a shell would.
    #[serde(default)]
    pub launch_args: String,
    /// Variables set for its agent (API keys, base URLs, other CLI settings).
    #[serde(default)]
    pub environment: Vec<EnvVar>,
}

/// Drivers restricted to one default profile on this PC (no multi-account cloning or folder rotation).
pub(crate) fn single_instance_only(driver_id: &str) -> bool {
    matches!(driver_id, "antigravity" | "gemini")
}

/// A valid env variable name: letters, digits and `_`, not led by a digit.
pub fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        && name.len() <= 128
}

/// The keyring slot of a sensitive variable.
fn secret_slot(instance: &str, name: &str) -> String {
    format!("bridge-env/{instance}/{name}")
}

impl ProviderInstance {
    pub fn default_for(driver_id: &str) -> Self {
        Self {
            id: driver_id.to_string(),
            driver: driver_id.to_string(),
            display_name: String::new(),
            accent_color: String::new(),
            enabled: true,
            binary_path: String::new(),
            home_path: String::new(),
            shadow_home_path: String::new(),
            auto_compact_window: String::new(),
            launch_args: String::new(),
            environment: Vec::new(),
        }
    }

    pub fn name(&self) -> String {
        let name = self.display_name.trim();
        if !name.is_empty() {
            return name.to_string();
        }
        driver(&self.driver).map(|driver| driver.name.to_string()).unwrap_or_else(|| self.driver.clone())
    }

    /// The variables this instance sets for its agent: the ones that stop it
    /// updating itself mid-chat, its own config folder, and the variables the
    /// user added to it (sensitive ones read from the keyring).
    pub fn env(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = Vec::new();
        let Some(driver) = driver(&self.driver) else { return out };
        out.extend(driver.quiet_env.iter().map(|(name, value)| (name.to_string(), value.to_string())));
        let single = single_instance_only(&self.driver);
        let home = if single { "" } else { self.home_path.trim() };
        let fallback_shadow = if home.is_empty() && driver.id == "codex" {
            self.shadow_home_path.trim()
        } else {
            ""
        };
        let chosen_home = if !home.is_empty() { home } else { fallback_shadow };
        if let (Some(variable), false) = (driver.home_env, chosen_home.is_empty()) {
            out.push((variable.to_string(), expand_home(chosen_home).to_string_lossy().into_owned()));
        }
        let window = self.auto_compact_window.trim();
        if driver.id == "claude" && !window.is_empty() {
            out.push(("CLAUDE_CODE_AUTO_COMPACT_WINDOW".into(), window.to_string()));
        }
        for var in &self.environment {
            let name = var.name.trim();
            if !valid_env_name(name) {
                continue;
            }
            if single && name.eq_ignore_ascii_case("GEMINI_CLI_HOME") {
                continue;
            }
            let value = if var.sensitive {
                match crate::config::get_api_key(&secret_slot(&self.id, name)).ok().flatten() {
                    Some(secret) => secret,
                    None => continue,
                }
            } else {
                var.value.clone()
            };
            let name = if cfg!(windows) { name.to_ascii_uppercase() } else { name.to_string() };
            out.retain(|(existing, _)| existing != &name);
            out.push((name, value));
        }
        out
    }

    pub fn extra_args(&self) -> Vec<String> {
        let mut args = Vec::new();
        let single = single_instance_only(&self.driver);
        let home = if single { "" } else { self.home_path.trim() };
        if let (Some(flag), false) = (driver(&self.driver).and_then(|driver| driver.home_flag), home.is_empty()) {
            args.push(flag.to_string());
            args.push(expand_home(home).to_string_lossy().into_owned());
        }
        let raw = split_args(&self.launch_args);
        if single {
            let mut skip_next = false;
            for arg in raw {
                if skip_next {
                    skip_next = false;
                    continue;
                }
                if arg == "--app-data-dir" {
                    skip_next = true;
                    continue;
                }
                if arg.starts_with("--app-data-dir=") {
                    continue;
                }
                args.push(arg);
            }
        } else {
            args.extend(raw);
        }
        args
    }
}

pub(crate) fn normalize_home_key(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = resolved.to_string_lossy().replace('\\', "/");
    let clean = text.strip_prefix("//?/").unwrap_or(&text).trim_end_matches('/').to_string();
    if cfg!(windows) { clean.to_ascii_lowercase() } else { clean }
}

pub(crate) fn effective_home_key(driver: &Driver, instance: &ProviderInstance) -> Option<String> {
    let single = single_instance_only(driver.id);
    let custom = if single { "" } else { instance.home_path.trim() };
    if !custom.is_empty() {
        return Some(normalize_home_key(&expand_home(custom)));
    }
    if driver.id == "codex" && !instance.shadow_home_path.trim().is_empty() {
        return Some(normalize_home_key(&expand_home(instance.shadow_home_path.trim())));
    }
    if let Some(env_name) = driver.home_env {
        if !single {
            if let Some(var) = instance.environment.iter().find(|v| v.name.trim().eq_ignore_ascii_case(env_name) && !v.value.trim().is_empty() && !v.sensitive) {
                return Some(normalize_home_key(&expand_home(var.value.trim())));
            }
        }
        if let Ok(val) = std::env::var(env_name) {
            if !val.trim().is_empty() {
                return Some(normalize_home_key(&expand_home(&val)));
            }
        }
    }
    if !driver.home_default.is_empty() {
        return Some(normalize_home_key(&expand_home(driver.home_default)));
    }
    None
}

/// `~` at the start of a path is the user's home folder.
pub fn expand_home(path: &str) -> PathBuf {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    match (path.strip_prefix("~"), home) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\') => {
            home.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(path),
    }
}

/// Words of a command line: spaces split, quotes keep spaces in.
pub fn split_args(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut quote: Option<char> = None;
    let mut has_word = false;
    for ch in text.chars() {
        match (quote, ch) {
            (Some(open), c) if c == open => quote = None,
            (Some(_), c) => word.push(c),
            (None, '"' | '\'') => {
                quote = Some(ch);
                has_word = true;
            }
            (None, c) if c.is_whitespace() => {
                if has_word || !word.is_empty() {
                    out.push(std::mem::take(&mut word));
                    has_word = false;
                }
            }
            (None, c) => word.push(c),
        }
    }
    if has_word || !word.is_empty() {
        out.push(word);
    }
    out
}

fn file() -> PathBuf {
    crate::control::data_dir().join("bridge-providers.json")
}

pub fn load() -> Vec<ProviderInstance> {
    load_from(&file(), &|driver: &Driver| driver.id == "claude" || (driver.id != "deepseek" && super::find_default(driver)))
}

pub fn load_from(path: &Path, offer: &dyn Fn(&Driver) -> bool) -> Vec<ProviderInstance> {
    let saved: Vec<ProviderInstance> = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Vec<ProviderInstance>>(&text).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|item| driver(&item.driver).is_some())
        .collect();
    let mut list = Vec::new();
    for driver in DRIVERS {
        let mut mine: Vec<ProviderInstance> = saved.iter().filter(|item| item.driver == driver.id).cloned().collect();
        if single_instance_only(driver.id) {
            mine.truncate(1);
            for inst in &mut mine {
                inst.home_path.clear();
                inst.shadow_home_path.clear();
            }
        }
        let taken = saved.iter().any(|item| item.id.eq_ignore_ascii_case(driver.id));
        if !taken && driver.id != "acp" && offer(driver) {
            list.push(ProviderInstance::default_for(driver.id));
        }
        list.extend(mine);
    }
    list
}

fn save_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(Default::default)
}

fn same_slot(a: (&str, &str), b: (&str, &str)) -> bool {
    if cfg!(windows) {
        a.0.eq_ignore_ascii_case(b.0) && a.1.eq_ignore_ascii_case(b.1)
    } else {
        a.0 == b.0 && a.1 == b.1
    }
}

/// Save the instances, keeping only known drivers and unique, valid ids.
/// A sensitive variable's typed value moves to the keyring; one left as the
/// placeholder keeps the value already there; empty clears the keyring entry.
pub fn save(list: &[ProviderInstance]) -> anyhow::Result<Vec<ProviderInstance>> {
    let _guard = save_lock().lock().unwrap_or_else(|e| e.into_inner());
    let old = load_from(&file(), &|_| false);
    let secret_err: std::sync::Mutex<Option<anyhow::Error>> = std::sync::Mutex::new(None);
    let mut clean = save_to(&file(), list, &|instance, var| {
        if secret_err.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
            return;
        }
        let slot = secret_slot(instance, &var.name);
        if var.value == SECRET_PLACEHOLDER {
            return;
        }
        let res = if var.value.is_empty() {
            crate::config::clear_api_key(&slot)
        } else {
            crate::config::save_api_key(&slot, &var.value)
        };
        if let Err(err) = res {
            *secret_err.lock().unwrap_or_else(|e| e.into_inner()) = Some(err);
        }
    })?;
    if let Some(err) = secret_err.into_inner().unwrap_or(None) {
        return Err(err);
    }
    // Variables removed (or made plain) leave the keyring too.
    for instance in &old {
        for var in instance.environment.iter().filter(|var| var.sensitive) {
            let kept = clean.iter().any(|item| {
                item.environment
                    .iter()
                    .any(|other| other.sensitive && same_slot((&item.id, &other.name), (&instance.id, &var.name)))
            });
            if !kept {
                let _ = crate::config::clear_api_key(&secret_slot(&instance.id, &var.name));
            }
        }
    }
    for instance in &mut clean {
        shown_secrets(instance);
    }
    Ok(clean)
}

/// What the page shows for a sensitive value that is set.
pub const SECRET_PLACEHOLDER: &str = "••••••";

/// A sensitive variable reads as the placeholder when set, empty when not.
pub fn shown_secrets(instance: &mut ProviderInstance) {
    let id = instance.id.clone();
    for var in instance.environment.iter_mut().filter(|var| var.sensitive) {
        let set = crate::config::api_key_status(&secret_slot(&id, &var.name)).unwrap_or(false);
        var.value = if set { SECRET_PLACEHOLDER.to_string() } else { String::new() };
    }
}

/// A valid instance id: a letter, then letters, digits, `-` or `_`, at most 64.
pub fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && id.len() <= 64
}

pub fn save_to(
    path: &Path,
    list: &[ProviderInstance],
    keep_secret: &dyn Fn(&str, &EnvVar),
) -> anyhow::Result<Vec<ProviderInstance>> {
    let mut seen = std::collections::HashSet::new();
    let mut seen_single = std::collections::HashSet::new();
    let mut clean: Vec<ProviderInstance> = list
        .iter()
        .filter(|item| {
            let key = if cfg!(windows) { item.id.to_ascii_lowercase() } else { item.id.clone() };
            let single_ok = !single_instance_only(&item.driver) || seen_single.insert(item.driver.clone());
            driver(&item.driver).is_some() && valid_id(&item.id) && single_ok && seen.insert(key)
        })
        .cloned()
        .collect();
    for instance in &mut clean {
        if single_instance_only(&instance.driver) {
            instance.home_path.clear();
            instance.shadow_home_path.clear();
        }
        let mut deduped: Vec<EnvVar> = Vec::new();
        for mut var in instance.environment.drain(..) {
            let trimmed = var.name.trim().to_string();
            if !valid_env_name(&trimmed) {
                continue;
            }
            var.name = trimmed;
            deduped.retain(|existing| {
                if cfg!(windows) {
                    !existing.name.eq_ignore_ascii_case(&var.name)
                } else {
                    existing.name != var.name
                }
            });
            deduped.push(var);
        }
        instance.environment = deduped;
        for var in &mut instance.environment {
            if var.sensitive {
                keep_secret(&instance.id, var);
                var.value.clear();
            }
        }
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let bytes = serde_json::to_vec_pretty(&clean)?;
    crate::config::write_atomic(path, &bytes)?;
    Ok(clean)
}

/// How an instance's sign-in reads, from the agent's `initialize` answer
/// (its `account`) and the address its settings point it at.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuthInfo {
    /// "authenticated", "unauthenticated" or "unknown".
    pub status: String,
    /// "Claude Team", "Claude API key", "Custom API endpoint"...
    pub label: Option<String>,
}

/// Whether Claude Code is pointed at another address than its company's,
/// by the environment or by its own settings file in `config_dir`.
pub fn custom_endpoint(env: &[(String, String)], config_dir: Option<&Path>) -> bool {
    let set = |value: Option<String>| value.is_some_and(|value| !value.trim().is_empty());
    if set(env.iter().find(|(name, _)| name == "ANTHROPIC_BASE_URL").map(|(_, value)| value.clone()))
        || set(std::env::var("ANTHROPIC_BASE_URL").ok())
    {
        return true;
    }
    let dir = config_dir
        .map(Path::to_path_buf)
        .or_else(|| {
            env.iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("CLAUDE_CONFIG_DIR") && !k.is_empty())
                .map(|(_, v)| expand_home(v))
        })
        .or_else(|| {
            std::env::var_os("CLAUDE_CONFIG_DIR")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .or_else(|| {
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|home| PathBuf::from(home).join(".claude"))
        });
    let Some(dir) = dir else { return false };
    let settings: Option<Value> =
        std::fs::read_to_string(dir.join("settings.json")).ok().and_then(|text| serde_json::from_str(&text).ok());
    set(settings.and_then(|settings| settings["env"]["ANTHROPIC_BASE_URL"].as_str().map(str::to_string)))
}

impl Default for AuthInfo {
    fn default() -> Self {
        Self { status: "unknown".into(), label: None }
    }
}

pub fn claude_auth(account: &Value, custom_endpoint: bool) -> AuthInfo {
    let text = |key: &str| account[key].as_str().filter(|value| !value.trim().is_empty()).map(str::to_string);
    let authenticated = |label: &str| AuthInfo { status: "authenticated".into(), label: Some(label.to_string()) };
    if custom_endpoint {
        return authenticated("Custom API endpoint");
    }
    if text("apiProvider").as_deref() == Some("bedrock") {
        return authenticated("Amazon Bedrock");
    }
    if let Some(provider) = text("apiProvider").filter(|provider| provider != "firstParty") {
        return authenticated(&provider);
    }
    let api_key = text("apiKeySource").is_some_and(|source| source != "none") || text("tokenSource").as_deref() == Some("apiKey");
    if api_key {
        return authenticated("Claude API key");
    }
    if let Some(plan) = text("subscriptionType") {
        let plan = if plan.to_ascii_lowercase().starts_with("claude") { plan } else { format!("Claude {plan}") };
        return authenticated(&plan);
    }
    if text("email").is_some() || text("tokenSource").is_some_and(|source| source != "none") {
        return AuthInfo { status: "authenticated".into(), label: None };
    }
    if text("tokenSource").as_deref() == Some("none") || account.as_object().is_some_and(|fields| fields.is_empty()) {
        return AuthInfo { status: "unauthenticated".into(), label: None };
    }
    AuthInfo { status: "unknown".into(), label: None }
}

