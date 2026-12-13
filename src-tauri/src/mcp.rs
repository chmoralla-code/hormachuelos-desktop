//! Connectors: other apps' tools, reached over MCP (the Model Context Protocol).
//!
//! A connector is an MCP server. Two kinds are spoken here:
//! - a local command the app starts (`npx -y @supabase/mcp-server-supabase`),
//!   talking newline-delimited JSON-RPC over its stdin and stdout;
//! - a hosted address (`https://api.githubcopilot.com/mcp/`), talking the same
//!   JSON-RPC over HTTP POST, answered as JSON or as a server-sent-event stream.
//!
//! The list of connectors lives in `connectors.json` in the app's data folder -
//! never a secret. Tokens go to the operating system's credential store (the
//! keyring the app already keeps provider keys in), one entry per value, and
//! reach a connector only as the environment variable or header it asked for.
//!
//! Connectors start in the background - at launch and when one is switched on -
//! so a run never waits for `npx` to download a package. A run is offered the
//! tools of every connector that is connected at that moment, each named
//! `mcp__<connector>__<tool>` so the dispatcher knows where it goes.

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const PROTOCOL_VERSION: &str = "2025-06-18";
/// A first `npx` start downloads the package; give it time.
const START_TIMEOUT: Duration = Duration::from_secs(90);
const CALL_TIMEOUT: Duration = Duration::from_secs(120);
/// REA decompiles and scans whole programs, and Roblox Studio plays a test
/// game for as long as the test takes: either runs for minutes.
const LONG_CALL_TIMEOUT: Duration = Duration::from_secs(600);
/// How many pictures a connector returned stay on disk; the oldest go first.
const KEEP_IMAGES: usize = 40;
/// The REA release the gallery entry starts.
const REA_PACKAGE: &str = "rea-agents@6.5.0";
const BROWSE_PACKAGE: &str = "@opencode/browse@0.1.0";
/// The CapCut connector: JmsLdrn/capcut-mcp (MIT, not on npm), fetched as the
/// GitHub download of the one commit that was read through on 11 Dec 2026 -
/// no git needed on the PC, and the code cannot change under the same address.
/// It only reads and writes CapCut's draft folders; nothing goes online.
const CAPCUT_PACKAGE: &str =
    "https://codeload.github.com/JmsLdrn/capcut-mcp/tar.gz/50beafd593694b99cb1f47110979ffa73b60a55f";
/// The REA tools a run is offered. REA 6.5.0 lists 207, about 770,000
/// characters of definitions - past the 128-tool cap some providers enforce,
/// and a large prompt on every step. These are the ones that work on Windows
/// for a client's own files: sessions and paged views, native decompiling
/// (Ghidra), PE/.NET/Go/Rust metadata, archives, Electron/JavaScript, Android
/// APKs and saved network captures - about 65,000 characters. macOS- and
/// Linux-only tools, phone control (adb), Frida injection and browser driving
/// (the app has its own) stay out.
const REA_TOOLS: &[&str] = &[
    "open_binary",
    "close_binary",
    "binary_session",
    "binary_overview",
    "inspect_analysis_view",
    "get_evidence_bundle",
    "analyze_function",
    "search_procedures",
    "search_strings",
    "procedure_pseudo_code",
    "procedure_callers",
    "procedure_callees",
    "xrefs",
    "inspect_pe_resources",
    "inspect_go_binary",
    "inspect_rust_binary",
    "inspect_managed_artifact",
    "inspect_managed_members",
    "inspect_artifact",
    "extract_artifact",
    "analyze_javascript_application",
    "inspect_electron_fuses",
    "inspect_android_package",
    "search_android_classes",
    "inspect_android_class",
    "inspect_android_method",
    "trace_android_references",
    "inspect_web_network_capture",
];
const LIST_TIMEOUT: Duration = Duration::from_secs(30);
/// The most text one tool result hands back to the model.
const RESULT_LIMIT: usize = 60_000;
/// The prefix every connector tool wears in a run.
pub const TOOL_PREFIX: &str = "mcp__";

// ── The list ──────────────────────────────────────────────────────────────────

/// One connector the user added. Holds no secrets: `secret_env` and
/// `secret_header` only name the values kept in the credential store.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    /// Short id, used in tool names: lowercase letters, digits, hyphens.
    pub id: String,
    pub name: String,
    /// The gallery entry it was made from, or "custom".
    pub catalog: String,
    /// "stdio" or "http".
    pub kind: String,
    /// stdio: the program and its arguments.
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// stdio: the folder the command runs in. Needed when the command is a
    /// relative path (".\mcp.bat"); empty leaves the app's own folder.
    #[serde(default)]
    pub dir: String,
    /// http: the server's address.
    #[serde(default)]
    pub url: String,
    /// Environment variables whose values live in the credential store.
    #[serde(default)]
    pub secret_env: Vec<String>,
    /// The credential-store value sent as `Authorization: Bearer <value>`.
    #[serde(default)]
    pub secret_header: Option<String>,
    /// "oauth" when the user signs in through the browser (mcp_oauth.rs)
    /// instead of pasting a token; empty otherwise.
    #[serde(default)]
    pub auth: String,
    pub enabled: bool,
}

/// A hosted connector that wants the user to sign in (again) before it works.
#[derive(Debug)]
pub struct NeedsSignIn;

impl std::fmt::Display for NeedsSignIn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "sign in to use this connector")
    }
}

impl std::error::Error for NeedsSignIn {}

fn data_dir() -> &'static Mutex<Option<PathBuf>> {
    static DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    DIR.get_or_init(|| Mutex::new(None))
}

fn list_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub fn init(app_data: &Path) {
    *data_dir().lock().unwrap() = Some(app_data.to_path_buf());
}

fn list_file() -> Option<PathBuf> {
    data_dir().lock().unwrap().as_ref().map(|dir| dir.join("connectors.json"))
}

pub fn load() -> Vec<Connector> {
    list_file()
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn store(list: &[Connector]) -> Result<()> {
    let file = list_file().ok_or_else(|| anyhow!("the app's data folder is not ready yet"))?;
    crate::config::write_atomic(&file, serde_json::to_string_pretty(list)?.as_bytes())
}

/// The connectors a fresh install starts with: added but off, so a client
/// finds REA already in the list and turns it on with one click, while it
/// costs nothing (no tools in a chat, no server running) until they do.
fn default_connectors() -> Vec<Connector> {
    vec![Connector {
        id: "rea".into(),
        name: "REA (reverse engineering)".into(),
        catalog: "rea".into(),
        kind: "stdio".into(),
        command: "npx".into(),
        args: vec!["-y".into(), REA_PACKAGE.into(), "mcp".into()],
        dir: String::new(),
        url: String::new(),
        secret_env: Vec::new(),
        secret_header: None,
        auth: String::new(),
        enabled: false,
    }]
}

/// Write the default connectors the first time, so a new install (or a client
/// who has never opened Connectors) gets them on. It fires only when no
/// `connectors.json` exists yet: a client who has added or removed any
/// connector already has the file, and their choice - including removing a
/// default - stands. Call once at startup, before `start_all`.
pub fn seed_defaults() {
    let Some(file) = list_file() else { return };
    let _guard = list_lock().lock().unwrap();
    if let Err(error) = seed_into(&file, &default_connectors()) {
        eprintln!("could not seed default connectors: {error}");
    }
}

/// Write `defaults` to `file` only when it does not exist yet. Returns whether
/// it wrote. An existing file - even an empty list - is a client who has
/// decided, so it is left untouched.
fn seed_into(file: &Path, defaults: &[Connector]) -> Result<bool> {
    if file.exists() {
        return Ok(false);
    }
    crate::config::write_atomic(file, serde_json::to_string_pretty(defaults)?.as_bytes())?;
    Ok(true)
}

fn secret_name(id: &str, key: &str) -> String {
    format!("connector.{id}.{key}")
}

fn secret(id: &str, key: &str) -> Option<String> {
    crate::config::get_api_key(&secret_name(id, key)).ok().flatten()
}

// ── The gallery ──────────────────────────────────────────────────────────────

/// One value a gallery entry asks for.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub key: &'static str,
    pub label: &'static str,
    pub secret: bool,
    pub required: bool,
    pub placeholder: &'static str,
    pub help: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub id: &'static str,
    pub name: &'static str,
    pub summary: &'static str,
    /// Where the user gets the token, when one is needed.
    pub setup_url: &'static str,
    /// True when it runs through `npx` and so needs Node.js on the PC.
    pub needs_node: bool,
    /// True when it is added by signing in through the browser, no token.
    pub sign_in: bool,
    pub fields: Vec<Field>,
}

/// A hosted connector the user adds by signing in: (id, name, summary, address).
/// Each was checked to offer MCP sign-in with self-registration (RFC 7591).
const SIGN_IN_CONNECTORS: &[(&str, &str, &str, &str)] = &[
    ("notion", "Notion", "Search, read and update your Notion pages and databases.", "https://mcp.notion.com/mcp"),
    ("supabase", "Supabase", "Your Supabase projects: tables, SQL, migrations, logs and settings.", "https://mcp.supabase.com/mcp"),
    ("vercel", "Vercel", "Your Vercel projects and deployments: deploy, read build logs, check domains.", "https://mcp.vercel.com"),
    ("netlify", "Netlify", "Create sites and deploy your projects to Netlify.", "https://netlify-mcp.netlify.app/mcp"),
    ("canva", "Canva", "Find, create and export your Canva designs.", "https://mcp.canva.com/mcp"),
    ("linear", "Linear", "Issues, projects and comments in your Linear workspace.", "https://mcp.linear.app/mcp"),
    ("stripe", "Stripe", "Customers, payments, products and payment links on your Stripe account.", "https://mcp.stripe.com"),
    ("webflow", "Webflow", "Your Webflow sites: pages, CMS collections and publishing.", "https://mcp.webflow.com/mcp"),
    ("wix", "Wix", "Your Wix sites: pages, store, bookings and site settings.", "https://mcp.wix.com/mcp"),
    ("atlassian", "Jira & Confluence", "Jira issues and Confluence pages on your Atlassian site.", "https://mcp.atlassian.com/v1/mcp"),
    ("clickup", "ClickUp", "Tasks, lists and docs in your ClickUp workspace.", "https://mcp.clickup.com/mcp"),
    ("monday", "monday.com", "Boards, items and updates on your monday.com account.", "https://mcp.monday.com/mcp"),
    ("sentry", "Sentry", "Errors and issues from your apps, to find and fix what broke.", "https://mcp.sentry.dev/mcp"),
    ("zapier", "Zapier", "Run the actions you set up in Zapier across thousands of apps.", "https://mcp.zapier.com/api/mcp/mcp"),
];

fn sign_in_address(catalog_id: &str) -> Option<&'static str> {
    SIGN_IN_CONNECTORS.iter().find(|entry| entry.0 == catalog_id).map(|entry| entry.3)
}


pub fn catalog() -> Vec<CatalogEntry> {
    let mut entries = vec![
        CatalogEntry {
            id: "treg",
            name: "treg",
            summary: "Web search, page reads and 4,000+ paid web APIs by the call: SEO, backlinks, enrichment, ads, social, scraping. Pay per call, billed to the team's prepaid balance.",
            setup_url: "https://treg.to/",
            needs_node: false,
            sign_in: false,
            fields: vec![Field {
                key: "token",
                label: "treg team token",
                secret: true,
                required: true,
                placeholder: "treg_...",
                help: "treg.to -> sign in -> copy the team token. Every call bills that team's prepaid balance, and a routed call can fall through to several vendors, so have the AI check `balance` before a big job.",
            }],
        },
        CatalogEntry {
            id: "github",
            name: "GitHub",
            summary: "Repositories, issues, pull requests and code search on your GitHub account.",
            setup_url: "https://github.com/settings/personal-access-tokens/new",
            needs_node: false,
            sign_in: false,
            fields: vec![Field {
                key: "token",
                label: "Personal access token",
                secret: true,
                required: true,
                placeholder: "github_pat_…",
                help: "GitHub → Settings → Developer settings → Personal access tokens. Give it only the repositories and permissions you want the AI to use.",
            }],
        },
        CatalogEntry {
            id: "context7",
            name: "Context7 docs",
            summary: "Up-to-date documentation for thousands of libraries, so code uses current APIs. Free, no account.",
            setup_url: "",
            needs_node: false,
            sign_in: false,
            fields: vec![],
        },
        CatalogEntry {
            id: "figma",
            name: "Figma",
            summary: "Read your selected Figma frames - layout, components and variables - to build them in code.",
            setup_url: "https://help.figma.com/hc/en-us/articles/32132100833559",
            needs_node: false,
            sign_in: false,
            fields: vec![],
        },
        CatalogEntry {
            id: "roblox-studio",
            name: "Roblox Studio",
            summary: "Build in your open Roblox places - scripts, parts and the explorer. In Studio: Assistant > Manage MCP Servers > enable Studio as an MCP server, then add this.",
            setup_url: "https://create.roblox.com/docs/studio/mcp",
            needs_node: false,
            sign_in: false,
            fields: vec![],
        },
        CatalogEntry {
            id: "rea",
            name: "REA (reverse engineering)",
            summary: "Look inside apps and files you own or may examine - .exe, Electron, .NET, APK, web pages - to explain how they work. Decompiling needs Ghidra, Android needs JADX. Free, no account. Adds 28 tools to every chat while on - switch it off when you are done.",
            setup_url: "https://github.com/morluto/rea",
            needs_node: true,
            sign_in: false,
            fields: vec![],
        },
        CatalogEntry {
            id: "browse",
            name: "Browse (your Chrome)",
            summary: "Lets the AI use your own Chrome, Edge or Brave - your tabs and sign-ins - to open pages, click, fill in forms and take screenshots, in tabs of its own. Add the free browse extension first. It acts as you on sites you are signed in to, and hands the tab back to you for logins and payments. Free, no account.",
            setup_url: "https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg",
            needs_node: true,
            sign_in: false,
            fields: vec![],
        },
        CatalogEntry {
            id: "capcut",
            name: "CapCut",
            summary: "Edit your CapCut desktop projects: place, move, trim and split clips, music and pictures, add text, then save. Close the project in CapCut before the AI saves. Needs ffmpeg installed for clip lengths; to add text, the project needs one text layer already. Made by the community, not by CapCut. Free, no account.",
            setup_url: "https://github.com/JmsLdrn/capcut-mcp",
            needs_node: true,
            sign_in: false,
            fields: vec![],
        },
        CatalogEntry {
            id: "custom-command",
            name: "Custom (command)",
            summary: "Any MCP server started by a command on this PC. Only add servers you trust - they run on your computer.",
            setup_url: "",
            needs_node: false,
            sign_in: false,
            fields: vec![
                Field {
                    key: "name",
                    label: "Name",
                    secret: false,
                    required: true,
                    placeholder: "My server",
                    help: "",
                },
                Field {
                    key: "command",
                    label: "Command",
                    secret: false,
                    required: true,
                    placeholder: "npx -y @scope/some-mcp-server",
                    help: "The command that starts the server. A relative path like .\\mcp.bat needs the Folder field below, or use its full path.",
                },
                Field {
                    key: "dir",
                    label: "Folder (optional)",
                    secret: false,
                    required: false,
                    placeholder: "C:\\Users\\Me\\roblox-mcp",
                    help: "The folder the command runs in. Required when the command is a relative path - the downloaded server's own folder.",
                },
                Field {
                    key: "env_name",
                    label: "Secret's variable name (optional)",
                    secret: false,
                    required: false,
                    placeholder: "API_KEY",
                    help: "When the server reads a key from an environment variable.",
                },
                Field {
                    key: "env_value",
                    label: "Secret value (optional)",
                    secret: true,
                    required: false,
                    placeholder: "",
                    help: "",
                },
            ],
        },
        CatalogEntry {
            id: "custom-url",
            name: "Custom (web address)",
            summary: "Any hosted MCP server reached by its address.",
            setup_url: "",
            needs_node: false,
            sign_in: false,
            fields: vec![
                Field {
                    key: "name",
                    label: "Name",
                    secret: false,
                    required: true,
                    placeholder: "My server",
                    help: "",
                },
                Field {
                    key: "url",
                    label: "Server address",
                    secret: false,
                    required: true,
                    placeholder: "https://example.com/mcp",
                    help: "",
                },
                Field {
                    key: "token",
                    label: "Bearer token (optional)",
                    secret: true,
                    required: false,
                    placeholder: "",
                    help: "Sent as Authorization: Bearer <token>.",
                },
            ],
        },
    ];
    // The sign-in connectors lead the gallery: one click and a browser sign-in,
    // no token to create or paste.
    let signed: Vec<CatalogEntry> = SIGN_IN_CONNECTORS
        .iter()
        .map(|&(id, name, summary, _)| CatalogEntry {
            id,
            name,
            summary,
            setup_url: "",
            needs_node: false,
            sign_in: true,
            fields: if id == "supabase" {
                vec![
                    Field {
                        key: "project_ref",
                        label: "Project reference (optional)",
                        secret: false,
                        required: false,
                        placeholder: "abcdefghijklmnopqrst",
                        help: "Limits the AI to one project. Find it in the project's URL or Settings → General.",
                    },
                    Field {
                        key: "read_only",
                        label: "Read-only (optional)",
                        secret: false,
                        required: false,
                        placeholder: "no",
                        help: "Empty or \"no\": the AI can read and change your database. \"yes\": it can only read.",
                    },
                ]
            } else {
                Vec::new()
            },
        })
        .collect();
    entries.splice(0..0, signed);
    entries
}


/// Split a command line into program and arguments, honouring double quotes.
fn split_command(line: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in line.trim().chars() {
        match ch {
            '"' => quoted = !quoted,
            ch if ch.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    parts.push(std::mem::take(&mut current));
                }
            }
            ch => current.push(ch),
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

/// A command that is a relative file path (".\mcp.bat", "server\run.sh",
/// "tools/mcp") rather than a program name on PATH ("npx") or an absolute
/// path. These only run when the connector has a folder to resolve them in.
fn command_is_relative_path(command: &str) -> bool {
    if !command.contains(['\\', '/']) {
        return false;
    }
    !std::path::Path::new(command).is_absolute()
}

/// The program a connector really launches: the command itself, or - for a
/// `cmd /c <script>` wrapper - the script after `/c`.
fn launched_path(connector: &Connector) -> Option<&str> {
    let wrapper = matches!(connector.command.to_ascii_lowercase().as_str(), "cmd" | "cmd.exe");
    if !wrapper {
        return Some(connector.command.as_str());
    }
    let mut args = connector.args.iter();
    args.find(|arg| arg.eq_ignore_ascii_case("/c") || arg.eq_ignore_ascii_case("/k"))?;
    args.next().map(String::as_str)
}

/// The relative path a connector would launch, if it launches one.
fn relative_launch_path(connector: &Connector) -> Option<String> {
    launched_path(connector)
        .filter(|path| command_is_relative_path(path) && !path.contains('%'))
        .map(str::to_string)
}

/// Roblox Studio's MCP launcher, once Studio has it switched on:
/// %LOCALAPPDATA%\Roblox\mcp.bat.
fn roblox_mcp_launcher() -> Option<std::path::PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let launcher = std::path::Path::new(&local).join("Roblox").join("mcp.bat");
    launcher.is_file().then_some(launcher)
}

/// Where Studio keeps its MCP server on a Mac (create.roblox.com/docs/studio/mcp).
const MAC_STUDIO_MCP: &str = "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP";

/// The command that starts Studio's MCP server, once Studio has it switched
/// on: on Windows the mcp.bat it writes, run through cmd.exe; on a Mac the
/// StudioMCP binary inside the app, run directly. None when it is not there.
fn studio_launch(
    mac: bool,
    windows_launcher: Option<std::path::PathBuf>,
    mac_binary: &std::path::Path,
) -> Option<(String, Vec<String>)> {
    if mac {
        return mac_binary.is_file().then(|| (mac_binary.to_string_lossy().into_owned(), Vec::new()));
    }
    let launcher = windows_launcher?;
    Some(("cmd.exe".into(), vec!["/c".into(), launcher.to_string_lossy().into_owned()]))
}

/// Roblox's setup page shows `mcp.bat`, and people paste it as `.\mcp.bat` or
/// `cmd /c mcp.bat` - which only works from inside Roblox's own folder. When
/// that is what a connector launches and Studio's launcher exists, point it
/// at the launcher's full path.
fn rescue_roblox_launcher(connector: &mut Connector) {
    let Some(path) = launched_path(connector) else { return };
    let name = path.trim_start_matches(".\\").trim_start_matches("./");
    let is_bare_mcp_bat = name.eq_ignore_ascii_case("mcp.bat") || name.eq_ignore_ascii_case("mcp");
    if !is_bare_mcp_bat {
        return;
    }
    let Some(launcher) = roblox_mcp_launcher() else { return };
    connector.command = "cmd.exe".into();
    connector.args = vec!["/c".into(), launcher.to_string_lossy().into_owned()];
}

fn short_id(text: &str) -> String {
    crate::skills::slug(text).chars().take(20).collect::<String>().trim_end_matches('-').to_string()
}

/// Build a connector from a gallery entry and the values the user typed, and
/// keep its secrets in the credential store.
pub fn add(catalog_id: &str, values: &HashMap<String, String>) -> Result<Connector> {
    let entry = catalog()
        .into_iter()
        .find(|entry| entry.id == catalog_id)
        .ok_or_else(|| anyhow!("unknown connector type {catalog_id}"))?;
    let value = |key: &str| values.get(key).map(|text| text.trim().to_string()).unwrap_or_default();
    for field in &entry.fields {
        if field.required && value(field.key).is_empty() {
            bail!("{} is required", field.label);
        }
    }
    let _guard = list_lock().lock().unwrap();
    let mut list = load();
    let base = match catalog_id {
        "custom-command" | "custom-url" => short_id(&value("name")),
        other => other.to_string(),
    };
    let base = if base.is_empty() { "connector".to_string() } else { base };
    let mut id = base.clone();
    let mut n = 2;
    while list.iter().any(|connector| connector.id == id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    let mut secrets: Vec<(String, String)> = Vec::new();
    let mut connector = Connector {
        id: id.clone(),
        name: entry.name.to_string(),
        catalog: catalog_id.to_string(),
        kind: "stdio".into(),
        command: "npx".into(),
        args: Vec::new(),
        dir: String::new(),
        url: String::new(),
        secret_env: Vec::new(),
        secret_header: None,
        auth: String::new(),
        enabled: true,
    };
    match catalog_id {
        // treg: a hosted MCP server at treg.to/mcp/, authorized with the same
        // `Authorization: Bearer <token>` header the github arm sends below.
        "treg" => {
            connector.kind = "http".into();
            connector.command.clear();
            connector.url = "https://treg.to/mcp/".into();
            connector.secret_header = Some("token".into());
            secrets.push(("token".into(), value("token")));
        }
        "github" => {
            connector.kind = "http".into();
            connector.command.clear();
            connector.url = "https://api.githubcopilot.com/mcp/".into();
            connector.secret_header = Some("token".into());
            secrets.push(("token".into(), value("token")));
        }
        // Hosted, signed in through the browser: nothing to store yet - the
        // tokens arrive with `sign_in`, which the app starts right after this.
        id if sign_in_address(id).is_some() => {
            connector.kind = "http".into();
            connector.command.clear();
            connector.auth = "oauth".into();
            let mut url = url::Url::parse(sign_in_address(id).unwrap_or_default())?;
            if id == "supabase" {
                // Read and write unless the user asks for read-only.
                let read_only = value("read_only").to_ascii_lowercase();
                if matches!(read_only.trim(), "yes" | "y" | "true" | "1" | "on") {
                    url.query_pairs_mut().append_pair("read_only", "true");
                }
                let project_ref = value("project_ref");
                if !project_ref.is_empty() {
                    if !project_ref.chars().all(|ch| ch.is_ascii_alphanumeric()) {
                        bail!("the project reference is letters and digits only");
                    }
                    url.query_pairs_mut().append_pair("project_ref", &project_ref);
                }
            }
            connector.url = url.to_string();
        }
        "context7" => {
            connector.kind = "http".into();
            connector.command.clear();
            connector.url = "https://mcp.context7.com/mcp".into();
        }
        "figma" => {
            connector.kind = "http".into();
            connector.command.clear();
            connector.url = "http://127.0.0.1:3845/mcp".into();
        }
        "roblox-studio" => {
            let mac = cfg!(target_os = "macos");
            let (command, args) = studio_launch(mac, roblox_mcp_launcher(), std::path::Path::new(MAC_STUDIO_MCP))
                .ok_or_else(|| {
                    let expected = if mac { MAC_STUDIO_MCP } else { "%LOCALAPPDATA%\\Roblox\\mcp.bat" };
                    anyhow!("Roblox Studio's MCP server is not switched on yet (Studio provides {expected} when it is, and it is not there). In Roblox Studio: open Assistant, click the three dots, choose Manage MCP Servers, turn on \"Enable Studio as MCP server\", and leave Studio open. Then add Roblox Studio here again.")
                })?;
            connector.command = command;
            connector.args = args;
        }
        "rea" => {
            // Pinned: the bundled reverse-engineer-anything skill is written
            // against this release, and REA ships several a week.
            connector.args = vec!["-y".into(), REA_PACKAGE.into(), "mcp".into()];
        }
        "browse" => {
            connector.args = vec!["-y".into(), BROWSE_PACKAGE.into(), "mcp".into()];
        }
        "capcut" => {
            connector.args = vec!["-y".into(), CAPCUT_PACKAGE.into()];
        }
        "custom-command" => {
            connector.name = value("name");
            let mut parts = split_command(&value("command"));
            if parts.is_empty() {
                bail!("the command is empty");
            }
            connector.command = parts.remove(0);
            connector.args = parts;
            rescue_roblox_launcher(&mut connector);
            connector.dir = value("dir");
            if !connector.dir.is_empty() && !std::path::Path::new(&connector.dir).is_dir() {
                bail!("the folder {} does not exist", connector.dir);
            }
            // A relative path resolves against whatever folder the app was
            // started from, which is never the server's own folder. Say so
            // now instead of letting the connector die with a cryptic
            // "not recognized" error later.
            if let Some(relative) = connector.dir.is_empty().then(|| relative_launch_path(&connector)).flatten() {
                bail!("{} is a relative path - give the server's folder in the Folder field, or use its full path", relative);
            }
            let env_name = value("env_name");
            if !env_name.is_empty() {
                if !env_name.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_') {
                    bail!("a variable name is letters, digits and underscores");
                }
                connector.secret_env = vec![env_name.clone()];
                secrets.push((env_name, value("env_value")));
            }
        }
        "custom-url" => {
            connector.name = value("name");
            connector.kind = "http".into();
            connector.command.clear();
            let url = value("url");
            if !(url.starts_with("https://") || url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost")) {
                bail!("use an https:// address (plain http only for this PC)");
            }
            connector.url = url;
            if !value("token").is_empty() {
                connector.secret_header = Some("token".into());
                secrets.push(("token".into(), value("token")));
            }
        }
        _ => bail!("unknown connector type {catalog_id}"),
    }
    for (key, secret_value) in secrets {
        if secret_value.is_empty() {
            continue;
        }
        crate::config::save_api_key(&secret_name(&id, &key), &secret_value)
            .context("save the token in Windows' credential store")?;
    }
    list.push(connector.clone());
    store(&list)?;
    drop(_guard);
    start_in_background(connector.clone());
    Ok(connector)
}

pub fn remove(id: &str) -> Result<()> {
    let _guard = list_lock().lock().unwrap();
    let mut list = load();
    let Some(index) = list.iter().position(|connector| connector.id == id) else {
        return Ok(());
    };
    let connector = list.remove(index);
    store(&list)?;
    stop(id);
    for key in connector.secret_env.iter().chain(connector.secret_header.iter()) {
        let _ = crate::config::clear_api_key(&secret_name(id, key));
    }
    crate::mcp_oauth::forget(id);
    Ok(())
}

/// Sign a hosted connector in through the browser, then connect it. Blocks
/// until the user finishes in the browser (or gives up). Works for any hosted
/// connector whose server offers MCP sign-in, a custom address included.
pub fn sign_in(id: &str) -> Result<()> {
    let connector = load()
        .into_iter()
        .find(|connector| connector.id == id)
        .ok_or_else(|| anyhow!("no connector {id}"))?;
    if connector.kind != "http" {
        bail!("only a hosted connector signs in");
    }
    crate::mcp_oauth::sign_in(id, &connector.url)?;
    let connector = {
        let _guard = list_lock().lock().unwrap();
        let mut list = load();
        let entry = list
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or_else(|| anyhow!("the connector was removed while signing in"))?;
        entry.auth = "oauth".into();
        entry.enabled = true;
        let copy = entry.clone();
        store(&list)?;
        copy
    };
    stop(id);
    start_in_background(connector);
    Ok(())
}

/// Sign a hosted connector out: its tokens leave the credential store.
pub fn sign_out(id: &str) -> Result<()> {
    crate::mcp_oauth::forget(id);
    restart(id)
}

pub fn set_enabled(id: &str, on: bool) -> Result<()> {
    let connector = {
        let _guard = list_lock().lock().unwrap();
        let mut list = load();
        let connector = list
            .iter_mut()
            .find(|connector| connector.id == id)
            .ok_or_else(|| anyhow!("no connector {id}"))?;
        connector.enabled = on;
        let copy = connector.clone();
        store(&list)?;
        copy
    };
    if on {
        start_in_background(connector);
    } else {
        stop(id);
    }
    Ok(())
}

// ── The wire ─────────────────────────────────────────────────────────────────

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;

struct StdioLink {
    child: Child,
    /// Shared with the reader, which answers the server's own requests.
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Pending,
    stderr: Arc<Mutex<String>>,
}

struct HttpLink {
    client: reqwest::blocking::Client,
    url: String,
    token: Option<String>,
    session: Option<String>,
    /// The connector's id when it signs in through the browser: a refused
    /// token is renewed once from its refresh token before giving up.
    oauth_id: Option<String>,
}

enum Link {
    Stdio(StdioLink),
    Http(HttpLink),
}

fn next_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::SeqCst)
}

/// The answer to a request the server sent us: only what a client must say.
fn answer_server(stdin: &Arc<Mutex<ChildStdin>>, request: &Value) {
    let Some(id) = request.get("id").cloned() else {
        return;
    };
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let reply = match method {
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "roots/list" => json!({ "jsonrpc": "2.0", "id": id, "result": { "roots": [] } }),
        _ => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "not supported by this client" } }),
    };
    let mut stdin = stdin.lock().unwrap();
    let _ = writeln!(stdin, "{reply}");
    let _ = stdin.flush();
}

impl Link {
    fn open(connector: &Connector) -> Result<Link> {
        match connector.kind.as_str() {
            "http" => {
                let oauth = connector.auth == "oauth";
                let token = if oauth {
                    crate::mcp_oauth::access_token(&connector.id)
                } else {
                    connector.secret_header.as_deref().and_then(|key| secret(&connector.id, key))
                };
                Ok(Link::Http(HttpLink {
                    client: reqwest::blocking::Client::builder()
                        .timeout(CALL_TIMEOUT)
                        .build()?,
                    url: connector.url.clone(),
                    token,
                    session: None,
                    oauth_id: oauth.then(|| connector.id.clone()),
                }))
            }
            _ => {
                let mut connector = connector.clone();
                if connector.dir.is_empty() {
                    rescue_roblox_launcher(&mut connector);
                }
                let connector = &connector;
                let mut cmd = if cfg!(target_os = "windows") {
                    // npx and friends are .cmd scripts: cmd resolves them.
                    let mut cmd = Command::new("cmd");
                    cmd.arg("/C").arg(&connector.command).args(&connector.args);
                    cmd
                } else {
                    let line = std::iter::once(connector.command.clone())
                        .chain(connector.args.iter().map(|arg| format!("'{}'", arg.replace('\'', "'\\''"))))
                        .collect::<Vec<_>>()
                        .join(" ");
                    let (program, args) = crate::tools::shell_program(&line, false);
                    let mut cmd = Command::new(program);
                    cmd.args(args);
                    cmd
                };
                for key in &connector.secret_env {
                    if let Some(value) = secret(&connector.id, key) {
                        cmd.env(key, value);
                    }
                }
                // A connector's own folder, so relative paths in its command
                // (".\mcp.bat") resolve where the user expects - without it
                // they resolve against wherever the app itself was started.
                if !connector.dir.is_empty() {
                    if !std::path::Path::new(&connector.dir).is_dir() {
                        bail!("the connector's folder {} does not exist any more", connector.dir);
                    }
                    cmd.current_dir(&connector.dir);
                } else if let Some(relative) = relative_launch_path(connector) {
                    bail!(
                        "{} is a relative path - re-add the connector and fill the Folder field with the server's own folder, or give the command's full path",
                        relative
                    );
                }
                cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
                crate::tools::own_process_group(&mut cmd);
                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x0800_0000);
                }
                let mut child = cmd
                    .spawn()
                    .with_context(|| format!("could not start {}", connector.command))?;
                let stdout = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
                let stderr = child.stderr.take();
                let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?));
                let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
                let tail = Arc::new(Mutex::new(String::new()));
                let reader_pending = pending.clone();
                let reader_pipe = stdin.clone();
                std::thread::spawn(move || {
                    let reader = BufReader::new(stdout);
                    for line in reader.lines().map_while(Result::ok) {
                        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
                            continue;
                        };
                        let is_response = message.get("result").is_some() || message.get("error").is_some();
                        if is_response {
                            if let Some(id) = message.get("id").and_then(Value::as_u64) {
                                if let Some(sender) = reader_pending.lock().unwrap().remove(&id) {
                                    let _ = sender.send(message);
                                }
                            }
                        } else if message.get("method").is_some() {
                            answer_server(&reader_pipe, &message);
                        }
                    }
                });
                if let Some(mut stderr) = stderr {
                    let tail = tail.clone();
                    std::thread::spawn(move || {
                        let mut buffer = [0u8; 2048];
                        while let Ok(read) = stderr.read(&mut buffer) {
                            if read == 0 {
                                break;
                            }
                            let mut text = tail.lock().unwrap();
                            text.push_str(&String::from_utf8_lossy(&buffer[..read]));
                            let excess = text.len().saturating_sub(4_000);
                            if excess > 0 {
                                let cut = text.char_indices().find(|(at, _)| *at >= excess).map(|(at, _)| at).unwrap_or(0);
                                text.drain(..cut);
                            }
                        }
                    });
                }
                Ok(Link::Stdio(StdioLink {
                    child,
                    stdin,
                    pending,
                    stderr: tail,
                }))
            }
        }
    }

    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        let id = next_id();
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let reply = match self {
            Link::Stdio(link) => {
                let (sender, receiver) = mpsc::channel();
                link.pending.lock().unwrap().insert(id, sender);
                {
                    let mut stdin = link.stdin.lock().unwrap();
                    writeln!(stdin, "{message}").context("the connector stopped")?;
                    stdin.flush()?;
                }
                match receiver.recv_timeout(timeout) {
                    Ok(reply) => reply,
                    Err(_) => {
                        link.pending.lock().unwrap().remove(&id);
                        if let Ok(Some(status)) = link.child.try_wait() {
                            let tail = link.stderr.lock().unwrap().clone();
                            bail!("the connector exited ({status}): {}", last_lines(&tail));
                        }
                        bail!("the connector did not answer {method} in time");
                    }
                }
            }
            Link::Http(link) => link.post(&message, Some(id))?.ok_or_else(|| anyhow!("no answer to {method}"))?,
        };
        if let Some(error) = reply.get("error") {
            let text = error.get("message").and_then(Value::as_str).unwrap_or("error");
            bail!("{text}");
        }
        Ok(reply.get("result").cloned().unwrap_or(Value::Null))
    }

    fn notify(&mut self, method: &str) -> Result<()> {
        let message = json!({ "jsonrpc": "2.0", "method": method });
        match self {
            Link::Stdio(link) => {
                let mut stdin = link.stdin.lock().unwrap();
                writeln!(stdin, "{message}")?;
                stdin.flush()?;
            }
            Link::Http(link) => {
                let _ = link.post(&message, None)?;
            }
        }
        Ok(())
    }

    fn close(&mut self) {
        if let Link::Stdio(link) = self {
            let _ = crate::tools::kill_tree(&mut link.child);
        }
    }
}

fn last_lines(text: &str) -> String {
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(3)..].join(" | ")
}

/// The JSON-RPC message with `id` among a server-sent-event stream's events.
fn from_event_stream(body: &str, id: Option<u64>) -> Option<Value> {
    let mut data = String::new();
    let mut found = None;
    let mut flush = |data: &mut String| {
        if data.is_empty() {
            return;
        }
        if let Ok(message) = serde_json::from_str::<Value>(data) {
            let matches = match id {
                Some(id) => message.get("id").and_then(Value::as_u64) == Some(id),
                None => true,
            };
            if matches && (message.get("result").is_some() || message.get("error").is_some()) {
                found = Some(message);
            }
        }
        data.clear();
    };
    for line in body.lines() {
        if let Some(rest) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest.trim_start());
        } else if line.trim().is_empty() {
            flush(&mut data);
        }
    }
    flush(&mut data);
    found
}

impl HttpLink {
    fn post(&mut self, message: &Value, id: Option<u64>) -> Result<Option<Value>> {
        match self.post_once(message, id) {
            // A signed-in connector's token ran out: renew it once and resend.
            Err(error) if error.is::<NeedsSignIn>() && self.oauth_id.is_some() => {
                let connector = self.oauth_id.clone().unwrap_or_default();
                match crate::mcp_oauth::refresh(&connector) {
                    Ok(token) => {
                        self.token = Some(token);
                        self.post_once(message, id)
                    }
                    Err(_) => Err(error),
                }
            }
            other => other,
        }
    }

    fn post_once(&mut self, message: &Value, id: Option<u64>) -> Result<Option<Value>> {
        let mut request = self
            .client
            .post(&self.url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", PROTOCOL_VERSION)
            .json(message);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", session);
        }
        let response = request.send().context("could not reach the connector")?;
        if let Some(session) = response.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()) {
            self.session = Some(session.to_string());
        }
        let status = response.status();
        // Refused without a pasted token: the server wants a sign-in (or the
        // signed-in token ran out). 403 stays an ordinary refusal: it means
        // the account is signed in but may not do this.
        if status.as_u16() == 401 && (self.oauth_id.is_some() || self.token.is_none()) {
            return Err(NeedsSignIn.into());
        }
        if status.as_u16() == 202 || id.is_none() {
            return Ok(None);
        }
        let is_stream = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.contains("text/event-stream"))
            .unwrap_or(false);
        let body = response.text().unwrap_or_default();
        if !status.is_success() {
            if status.as_u16() == 401 || status.as_u16() == 403 {
                bail!("the connector refused the token (HTTP {status}) - check it in Customize → Connectors");
            }
            bail!("the connector answered HTTP {status}: {}", body.chars().take(300).collect::<String>());
        }
        if is_stream {
            return Ok(from_event_stream(&body, id));
        }
        Ok(Some(serde_json::from_str(&body).context("the connector sent something that is not JSON")?))
    }
}

// ── Live connectors ──────────────────────────────────────────────────────────

/// Connector tools that spend money, never offered: the AI must never be able
/// to pay for anything. Supabase's new projects and branches are billed, and
/// `confirm_cost` is the step that agrees to the price.
const PAID_TOOLS: [(&str, &str); 3] = [("supabase", "confirm_cost"), ("supabase", "create_project"), ("supabase", "create_branch")];

fn is_paid_tool(catalog: &str, tool: &str) -> bool {
    PAID_TOOLS.iter().any(|(paid_catalog, paid_tool)| *paid_catalog == catalog && *paid_tool == tool)
}

/// One tool a connector offers, with the name a run calls it by.
#[derive(Debug, Clone)]
struct ToolEntry {
    exposed: String,
    real: String,
    description: String,
    schema: Value,
    read_only: bool,
    /// The server's own "read-only" label, believed or not (`read_only`).
    says_read_only: bool,
}

struct Live {
    /// Locked on its own for the length of a call, so a slow server never
    /// holds up a lookup of its tools - the approval check, the step labels.
    link: Option<Arc<Mutex<Link>>>,
    tools: Vec<ToolEntry>,
    /// "starting", "connected" or "error".
    state: String,
    error: Option<String>,
}

fn live() -> &'static Mutex<HashMap<String, Arc<Mutex<Live>>>> {
    static LIVE: OnceLock<Mutex<HashMap<String, Arc<Mutex<Live>>>>> = OnceLock::new();
    LIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A tool name every provider accepts: letters, digits, _ and -, 64 at most.
fn exposed_name(connector: &str, tool: &str) -> String {
    let clean = |text: &str| -> String {
        text.chars()
            .map(|ch| if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' { ch } else { '_' })
            .collect()
    };
    let mut name = format!("{TOOL_PREFIX}{}__{}", clean(connector), clean(tool));
    name.truncate(64);
    name
}

/// Unique exposed tool name within a connector, avoiding 64-char truncation collisions.
fn unique_exposed_name(
    connector: &str,
    tool: &str,
    used: &mut std::collections::HashSet<String>,
) -> String {
    let base = exposed_name(connector, tool);
    if used.insert(base.clone()) {
        return base;
    }
    let mut n = 2usize;
    loop {
        let suffix = format!("_{n}");
        let mut candidate: String = base.chars().take(64usize.saturating_sub(suffix.len())).collect();
        candidate.push_str(&suffix);
        if used.insert(candidate.clone()) {
            return candidate;
        }
        n += 1;
    }
}

fn connect(connector: &Connector) -> Result<(Link, Vec<ToolEntry>)> {
    let mut link = Link::open(connector)?;
    let result = (|| -> Result<Vec<ToolEntry>> {
        link.request(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "HORMACHUELOS", "version": env!("CARGO_PKG_VERSION") }
            }),
            START_TIMEOUT,
        )?;
        link.notify("notifications/initialized")?;
        let mut tools = Vec::new();
        let mut used_names = std::collections::HashSet::new();
        let mut cursor: Option<String> = None;
        for _ in 0..10 {
            let params = match &cursor {
                Some(cursor) => json!({ "cursor": cursor }),
                None => json!({}),
            };
            let page = link.request("tools/list", params, LIST_TIMEOUT)?;
            for tool in page.get("tools").and_then(Value::as_array).cloned().unwrap_or_default() {
                let Some(real) = tool.get("name").and_then(Value::as_str) else {
                    continue;
                };
                if connector.catalog == "rea" && !REA_TOOLS.contains(&real) {
                    continue;
                }
                if is_paid_tool(&connector.catalog, real) {
                    continue;
                }
                let annotations = tool.get("annotations").cloned().unwrap_or(Value::Null);
                let says_read_only = annotations.get("readOnlyHint").and_then(Value::as_bool).unwrap_or(false);
                tools.push(ToolEntry {
                    exposed: unique_exposed_name(&connector.id, real, &mut used_names),
                    real: real.to_string(),
                    description: tool
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .chars()
                        .take(900)
                        .collect(),
                    schema: tool
                        .get("inputSchema")
                        .cloned()
                        .filter(Value::is_object)
                        .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
                    // A server grades its own tools, so only a gallery connector's
                    // "read-only" is believed; one added by hand could tag a write
                    // tool read-only to skip its approval card.
                    read_only: !connector.catalog.starts_with("custom") && says_read_only,
                    says_read_only,
                });
            }
            cursor = page.get("nextCursor").and_then(Value::as_str).map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
        Ok(tools)
    })();
    match result {
        Ok(tools) => Ok((link, tools)),
        Err(error) => {
            link.close();
            Err(error)
        }
    }
}

/// Connect one connector off the calling thread; its state shows in the list.
pub fn start_in_background(connector: Connector) {
    if !connector.enabled {
        return;
    }
    let slot = Arc::new(Mutex::new(Live {
        link: None,
        tools: Vec::new(),
        state: "starting".into(),
        error: None,
    }));
    // Bound first, so the map is free again before the old link is closed:
    // closing waits out a call still in flight.
    let old = live().lock().unwrap().insert(connector.id.clone(), slot.clone());
    if let Some(old) = old {
        let link = old.lock().unwrap().link.take();
        if let Some(link) = link {
            link.lock().unwrap().close();
        }
    }
    std::thread::spawn(move || {
        let outcome = connect(&connector);
        let mut guard = slot.lock().unwrap();
        match outcome {
            Ok((link, tools)) => {
                guard.link = Some(Arc::new(Mutex::new(link)));
                guard.tools = tools;
                guard.state = "connected".into();
                guard.error = None;
            }
            Err(error) if error.is::<NeedsSignIn>() => {
                guard.state = "signin".into();
                guard.error = Some(error.to_string());
            }
            Err(error) => {
                guard.state = "error".into();
                guard.error = Some(error.to_string());
            }
        }
    });
}

pub fn stop(id: &str) {
    let removed = live().lock().unwrap().remove(id);
    if let Some(slot) = removed {
        let link = slot.lock().unwrap().link.take();
        if let Some(link) = link {
            link.lock().unwrap().close();
        }
    }
}

/// Start every switched-on connector; called once when the app starts.
///
/// Not in an administrator session. Full Control starts that copy from a task
/// that asks no one, and the connector list is a file any program of the
/// user's can edit - a connector is a command line - so starting what it says
/// would hand that program administrator rights past the UAC prompt. There the
/// user starts a connector by hand (Try again), which is their own click.
pub fn start_all() {
    start_enabled(load(), crate::control::elevated(), start_in_background);
}

/// The connectors `start_all` starts: the switched-on ones, none when elevated.
fn start_enabled(connectors: Vec<Connector>, elevated: bool, mut start: impl FnMut(Connector)) {
    if elevated {
        return;
    }
    for connector in connectors.into_iter().filter(|connector| connector.enabled) {
        start(connector);
    }
}

/// What a connector with no live link shows. A switched-on one is "starting",
/// unless this is an administrator session, which starts none by itself (see
/// `start_all`): there it says so, and Try again starts it.
fn state_without_a_link(enabled: bool, elevated: bool) -> (String, Option<String>) {
    match (enabled, elevated) {
        (true, true) => (
            "error".to_string(),
            Some("Not started in this administrator session. Press Try again to start it.".to_string()),
        ),
        (true, false) => ("starting".to_string(), None),
        (false, _) => ("off".to_string(), None),
    }
}

pub fn stop_all() {
    let ids: Vec<String> = live().lock().unwrap().keys().cloned().collect();
    for id in ids {
        stop(&id);
    }
}

/// Try a connector again from scratch.
pub fn restart(id: &str) -> Result<()> {
    let connector = load()
        .into_iter()
        .find(|connector| connector.id == id)
        .ok_or_else(|| anyhow!("no connector {id}"))?;
    stop(id);
    start_in_background(connector);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorStatus {
    #[serde(flatten)]
    pub connector: Connector,
    /// "off", "starting", "connected", "signin" (waiting for the user to
    /// sign in through the browser) or "error".
    pub state: String,
    pub error: Option<String>,
    pub tools: Vec<String>,
    /// Whether each secret it needs is stored.
    pub has_secrets: bool,
    /// A browser sign-in is kept for it.
    pub signed_in: bool,
}

pub fn statuses() -> Vec<ConnectorStatus> {
    // A copy of the map, so it is never held while a slot is locked.
    let live = live().lock().unwrap().clone();
    load()
        .into_iter()
        .map(|connector| {
            let (state, error, tools) = match live.get(&connector.id) {
                Some(slot) => {
                    let slot = slot.lock().unwrap();
                    (
                        slot.state.clone(),
                        slot.error.clone(),
                        slot.tools.iter().map(|tool| tool.real.clone()).collect(),
                    )
                }
                None => {
                    let (state, error) = state_without_a_link(connector.enabled, crate::control::elevated());
                    (state, error, Vec::new())
                }
            };
            let signed_in = connector.auth == "oauth" && crate::mcp_oauth::is_signed_in(&connector.id);
            let has_secrets = connector
                .secret_env
                .iter()
                .chain(connector.secret_header.iter())
                .all(|key| secret(&connector.id, key).is_some())
                && (connector.auth != "oauth" || signed_in);
            ConnectorStatus {
                connector,
                state,
                error,
                tools,
                has_secrets,
                signed_in,
            }
        })
        .collect()
}

// ── Runs ─────────────────────────────────────────────────────────────────────

/// Every connected connector's tools, as a run offers them. A read-only mode
/// (Plan, Ask) is offered only the tools their servers mark read-only.
pub fn agent_tools(read_only: bool) -> Vec<Value> {
    offered_tools(|_, tool| !read_only || tool.read_only)
}

/// The gallery connectors the Chat side offers: for reading the user's own
/// notes, issues, tasks and docs. The ones that build, deploy, take payments
/// or act as the user stay on the Code side.
pub const CHAT_CONNECTORS: [&str; 7] = ["notion", "atlassian", "linear", "clickup", "monday", "github", "context7"];

/// Whether a Chat run may be offered this tool of a connector made from the
/// gallery entry `catalog`. A Chat run never changes anything, so only tools
/// that only read: a Chat gallery connector's, or one the user added by hand
/// whose own server says so (the user chose to trust that server).
fn chat_may_offer(catalog: &str, tool: &ToolEntry) -> bool {
    if catalog.starts_with("custom") {
        tool.says_read_only
    } else {
        CHAT_CONNECTORS.contains(&catalog) && tool.read_only
    }
}

/// The connector tools a Chat run is offered (`chat_may_offer`).
pub fn chat_tools() -> Vec<Value> {
    offered_tools(chat_may_offer)
}

/// Whether a Chat run may call this connector tool: one it would be offered now.
pub fn chat_may_use(exposed: &str) -> bool {
    let Some((_, tool)) = find_tool(exposed) else {
        return false;
    };
    let rest = exposed.strip_prefix(TOOL_PREFIX).unwrap_or(exposed);
    let id = rest.split_once("__").map(|(id, _)| id).unwrap_or(rest);
    load()
        .into_iter()
        .find(|connector| connector.id == id)
        .is_some_and(|connector| connector.enabled && chat_may_offer(&connector.catalog, &tool))
}

/// The connected connectors' tools that `keep` (given the connector's gallery entry) lets through.
fn offered_tools(keep: impl Fn(&str, &ToolEntry) -> bool) -> Vec<Value> {
    let names: HashMap<String, (String, String)> = load()
        .into_iter()
        .map(|connector| (connector.id, (connector.name, connector.catalog)))
        .collect();
    let live = live().lock().unwrap().clone();
    let mut out = Vec::new();
    for (id, slot) in live.iter() {
        let slot = slot.lock().unwrap();
        if slot.state != "connected" {
            continue;
        }
        let (label, catalog) = names.get(id).cloned().unwrap_or_else(|| (id.clone(), String::new()));
        for tool in &slot.tools {
            if !keep(&catalog, tool) {
                continue;
            }
            out.push(json!({
                "type": "function",
                "function": {
                    "name": tool.exposed,
                    "description": format!("[{label} connector] {}", tool.description),
                    "parameters": tool.schema,
                }
            }));
        }
    }
    out
}

pub const MAX_TOOLS: usize = 128;

/// Keep a run's tool list within [`MAX_TOOLS`]: the app's own tools all stay,
/// and connector tools fill the room left, one per connector in turn, so each
/// connector keeps its first tools rather than the last one losing all of its.
pub fn fit_tool_cap(list: &mut Vec<Value>) {
    let mut seen = std::collections::HashSet::with_capacity(list.len());
    let all_unique = list.iter().all(|item| {
        let name = item.pointer("/function/name").and_then(Value::as_str).unwrap_or("").trim();
        !name.is_empty() && seen.insert(name.to_string())
    });
    if all_unique && list.len() <= MAX_TOOLS {
        return;
    }
    let mut deduped_names = std::collections::HashSet::with_capacity(list.len());
    let mut deduped = Vec::with_capacity(list.len());
    for item in list.drain(..) {
        let name = item.pointer("/function/name").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if !name.is_empty() && deduped_names.insert(name) {
            deduped.push(item);
        }
    }
    if deduped.len() <= MAX_TOOLS {
        *list = deduped;
        return;
    }
    let connector_of = |item: &Value| {
        let name = item.pointer("/function/name").and_then(Value::as_str).unwrap_or("");
        name.strip_prefix(TOOL_PREFIX).map(|rest| rest.split("__").next().unwrap_or("").to_string())
    };
    let mut own = Vec::new();
    let mut groups: Vec<(String, std::collections::VecDeque<Value>)> = Vec::new();
    for item in deduped {
        match connector_of(&item) {
            None => own.push(item),
            Some(id) => match groups.iter_mut().find(|(group, _)| *group == id) {
                Some((_, tools)) => tools.push_back(item),
                None => groups.push((id, std::collections::VecDeque::from([item]))),
            },
        }
    }
    let room = MAX_TOOLS.saturating_sub(own.len());
    let mut kept = Vec::new();
    while kept.len() < room && groups.iter().any(|(_, tools)| !tools.is_empty()) {
        for (_, tools) in groups.iter_mut() {
            if kept.len() < room {
                kept.extend(tools.pop_front());
            }
        }
    }
    *list = own;
    list.extend(kept);
}

fn find_tool(exposed: &str) -> Option<(Arc<Mutex<Live>>, ToolEntry)> {
    // Copied out first: the map is never held while a slot is locked.
    let slots: Vec<Arc<Mutex<Live>>> = live().lock().unwrap().values().cloned().collect();
    for slot in slots {
        let entry = slot.lock().unwrap().tools.iter().find(|tool| tool.exposed == exposed).cloned();
        if let Some(entry) = entry {
            return Some((slot, entry));
        }
    }
    None
}

/// Whether a connector tool only reads (its server says so).
pub fn is_read_only(exposed: &str) -> bool {
    find_tool(exposed).map(|(_, tool)| tool.read_only).unwrap_or(false)
}

/// The connector's display name and the tool's own name, for step labels.
pub fn describe(exposed: &str) -> (String, String) {
    let rest = exposed.strip_prefix(TOOL_PREFIX).unwrap_or(exposed);
    let (id, tool) = rest.split_once("__").unwrap_or((rest, ""));
    let name = load()
        .into_iter()
        .find(|connector| connector.id == id)
        .map(|connector| connector.name)
        .unwrap_or_else(|| id.to_string());
    let tool = find_tool(exposed).map(|(_, entry)| entry.real).unwrap_or_else(|| tool.to_string());
    (name, tool)
}

/// How long one call may take to a connector made from this gallery entry:
/// REA's and Roblox Studio's get minutes, every other connector the usual two.
fn timeout_for(catalog: &str) -> Duration {
    match catalog {
        // browse waits while the user logs in or pays in a handed-back tab.
        "rea" | "roblox-studio" | "browse" => LONG_CALL_TIMEOUT,
        _ => CALL_TIMEOUT,
    }
}

fn call_timeout(exposed: &str) -> Duration {
    let rest = exposed.strip_prefix(TOOL_PREFIX).unwrap_or(exposed);
    let id = rest.split_once("__").map(|(id, _)| id).unwrap_or(rest);
    let catalog = load().into_iter().find(|connector| connector.id == id).map(|connector| connector.catalog);
    timeout_for(catalog.as_deref().unwrap_or(""))
}

/// How a gallery connector stands, for the notes a run starts with.
pub struct CatalogLink {
    /// Connected, and offering at least one tool.
    pub connected: bool,
    /// The names a run calls its tools by, sorted so a prompt built from them
    /// reads the same on every turn.
    pub tools: Vec<String>,
}

/// The first connector made from this gallery entry that is added and on, as a
/// run sees it; None when there is none.
pub fn catalog_link(catalog: &str) -> Option<CatalogLink> {
    let connector = load().into_iter().find(|connector| connector.catalog == catalog && connector.enabled)?;
    let slot = live().lock().unwrap().get(&connector.id).cloned();
    let Some(slot) = slot else {
        return Some(CatalogLink { connected: false, tools: Vec::new() });
    };
    let state = slot.lock().unwrap();
    let mut tools: Vec<String> = state.tools.iter().map(|tool| tool.exposed.clone()).collect();
    tools.sort();
    Some(CatalogLink { connected: state.state == "connected" && !tools.is_empty(), tools })
}

/// The kind of picture these bytes are, by their first bytes; None for anything else.
fn image_kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(b"GIF8") {
        Some("gif")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

/// Where the pictures connectors return are kept for the model to look at.
fn image_dir() -> PathBuf {
    data_dir().lock().unwrap().clone().unwrap_or_else(std::env::temp_dir).join("connector-images")
}

/// Delete all but the newest `KEEP_IMAGES` pictures in the folder.
fn prune_images(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    if files.len() <= KEEP_IMAGES {
        return;
    }
    files.sort();
    for (_, path) in files.iter().take(files.len() - KEEP_IMAGES) {
        let _ = std::fs::remove_file(path);
    }
}

/// Keep one picture a connector tool returned (base64 text) and give its path.
/// None when it is not a picture the model could be shown or cannot be saved.
fn save_result_image(data: &str) -> Option<String> {
    let bytes = crate::attachments::base64_decode(data).ok()?;
    let ext = image_kind(&bytes)?;
    let dir = image_dir();
    std::fs::create_dir_all(&dir).ok()?;
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let path = dir.join(format!("{}-{}.{ext}", crate::usage::now_ms(), COUNTER.fetch_add(1, Ordering::Relaxed)));
    crate::config::write_atomic(&path, &bytes).ok()?;
    prune_images(&dir);
    Some(path.to_string_lossy().into_owned())
}

/// A tool result's content as text for the model, and the pictures in it, kept
/// on disk (their paths): the model is shown those with the next message
/// (`agent::image_message`) instead of reading "[an image]".
fn flatten_result(result: &Value) -> (String, Vec<String>) {
    let mut text = String::new();
    let mut images = Vec::new();
    for part in result.get("content").and_then(Value::as_array).cloned().unwrap_or_default() {
        match part.get("type").and_then(Value::as_str) {
            Some("text") => {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(part.get("text").and_then(Value::as_str).unwrap_or(""));
            }
            Some("image") => match save_result_image(part.get("data").and_then(Value::as_str).unwrap_or("")) {
                Some(path) => {
                    text.push_str(&format!("\n[an image, saved at {path}]"));
                    images.push(path);
                }
                None => text.push_str("\n[an image that could not be read]"),
            },
            Some("resource") | Some("resource_link") => {
                let uri = part.pointer("/resource/uri").or_else(|| part.get("uri")).and_then(Value::as_str).unwrap_or("");
                text.push_str(&format!("\n[resource {uri}]"));
                if let Some(inner) = part.pointer("/resource/text").and_then(Value::as_str) {
                    text.push('\n');
                    text.push_str(inner);
                }
            }
            _ => {}
        }
    }
    (text, images)
}

/// Call a connector tool for a run; blocks until it answers.
pub fn call_tool(exposed: &str, arguments: &Value) -> Result<Value> {
    let (slot, tool) = find_tool(exposed)
        .ok_or_else(|| anyhow!("that connector is not connected right now - check Customize → Connectors"))?;
    let link = slot
        .lock()
        .unwrap()
        .link
        .clone()
        .ok_or_else(|| anyhow!("that connector is not connected right now"))?;
    let arguments = if arguments.is_object() { arguments.clone() } else { json!({}) };
    // Calls to one connector still take turns on its link - `request` needs it
    // to itself - but the slot is free meanwhile, so lookups never wait.
    let result = link
        .lock()
        .unwrap()
        .request("tools/call", json!({ "name": tool.real, "arguments": arguments }), call_timeout(exposed))?;
    let (mut text, images) = flatten_result(&result);
    if text.is_empty() {
        if let Some(structured) = result.get("structuredContent") {
            text = structured.to_string();
        }
    }
    let truncated = text.len() > RESULT_LIMIT;
    if truncated {
        let cut = text.char_indices().take_while(|(at, _)| *at < RESULT_LIMIT).last().map(|(at, _)| at).unwrap_or(0);
        text.truncate(cut);
    }
    if result.get("isError").and_then(Value::as_bool).unwrap_or(false) {
        bail!("{}", if text.is_empty() { "the connector reported an error".to_string() } else { text });
    }
    let mut value = json!({ "ok": true, "result": text, "truncated": truncated });
    if !images.is_empty() {
        value["images"] = json!(images);
        value["attachNote"] = json!(
            "The picture the connector returned is attached as an image. Look at the image itself, not only the text, to judge the result."
        );
    }
    Ok(value)
}

