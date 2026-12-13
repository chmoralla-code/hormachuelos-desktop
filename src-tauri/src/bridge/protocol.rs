
use std::io::BufRead;
use std::path::{Component, Path, PathBuf};

use anyhow::Result;
use serde_json::Value;

use super::claude::{BridgeModel, Mapped, PermissionMode, Selection};
use super::providers::{AuthInfo, Driver};
use super::Policy;

/// Read a single UTF-8-lossy newline-terminated line with a hard memory cap so
/// non-UTF-8 bytes never terminate a reader loop and huge lines cannot OOM.
pub(crate) fn read_line_lossy(reader: &mut impl BufRead, max_bytes: usize) -> std::io::Result<Option<String>> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
            };
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            let room = max_bytes.saturating_sub(buf.len());
            if room > 0 {
                buf.extend_from_slice(&available[..take.min(room)]);
            }
            reader.consume(take);
            while matches!(buf.last(), Some(b'\n' | b'\r')) {
                buf.pop();
            }
            return Ok(Some(String::from_utf8_lossy(&buf).into_owned()));
        }
        let room = max_bytes.saturating_sub(buf.len());
        if room > 0 {
            let n = available.len().min(room);
            buf.extend_from_slice(&available[..n]);
        }
        let len = available.len();
        reader.consume(len);
    }
}

/// Whether `raw` resolves safely inside `cwd`, rejecting relative drive/root
/// escapes on Windows (`\foo`, `D:foo`), parent traversal (`..`), empty paths,
/// and symlink/junction escapes outside canonical `cwd`.
pub(crate) fn path_inside_project(cwd: &Path, raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || cwd.as_os_str().is_empty() {
        return false;
    }
    // Reject Windows root-relative (`\foo`) and drive-relative (`D:foo`) paths on all OSes.
    let bytes = trimmed.as_bytes();
    if bytes.starts_with(b"\\") {
        return false;
    }
    if bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && !matches!(bytes.get(2), Some(b'\\' | b'/'))
    {
        return false;
    }
    let candidate_path = Path::new(trimmed);
    #[cfg(target_os = "windows")]
    {
        let mut comps = candidate_path.components();
        match (comps.next(), comps.next()) {
            (Some(Component::RootDir), _) => return false,
            (Some(Component::Prefix(_)), next) if !matches!(next, Some(Component::RootDir)) => return false,
            _ => {}
        }
    }
    if candidate_path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    let resolved = if candidate_path.is_absolute() {
        candidate_path.to_path_buf()
    } else {
        cwd.join(candidate_path)
    };
    let canon_cwd = canonical_or_lexical(cwd);
    let canon_target = canonical_or_lexical(&resolved);
    #[cfg(target_os = "windows")]
    {
        let norm = |p: &Path| {
            let s = p.to_string_lossy().replace('/', "\\");
            s.strip_prefix(r"\\?\").unwrap_or(&s).to_ascii_lowercase()
        };
        let c = norm(&canon_cwd);
        let t = norm(&canon_target);
        t == c || (t.starts_with(&c) && t.as_bytes().get(c.len()).is_some_and(|&b| b == b'\\' || c.ends_with('\\')))
    }
    #[cfg(not(target_os = "windows"))]
    {
        canon_target.starts_with(&canon_cwd)
    }
}

fn canonical_or_lexical(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    let mut existing = path.to_path_buf();
    let mut tail = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else { break };
        tail.push(name.to_os_string());
        let Some(parent) = existing.parent() else { break };
        existing = parent.to_path_buf();
    }
    let mut base = std::fs::canonicalize(&existing).unwrap_or(existing);
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    base
}

/// Lines to write to the agent, and the ids of the answers to wait for
/// (`Mapped::Ack`) before the chat goes on.
#[derive(Debug, Default)]
pub struct Outgoing {
    pub lines: Vec<Value>,
    pub wait_for: Vec<String>,
}

/// One chat's conversation with one agent process.
pub trait Protocol: Send {
    /// Arguments after the program (the provider's launch arguments follow).
    fn args(&self, resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Vec<String>;

    /// What to write right after the process starts (a handshake, a new or
    /// loaded session), and which answers the first turn waits for.
    fn start(&mut self, cwd: &Path, resume: Option<&str>, mode: PermissionMode, selection: &Selection) -> Outgoing;

    /// The address of this app's own tools (side panel, Device tab), for a
    /// protocol that hands MCP servers over in its own messages. Called before
    /// `start`; Claude and Codex get it on their command line instead.
    fn mcp_server(&mut self, _url: &str) {}

    /// One line the agent wrote.
    fn line(&mut self, line: &str) -> Vec<Mapped>;

    /// What to write to change model, effort or speed between turns.
    fn change(&mut self, from: &Selection, to: &Selection) -> Outgoing;

    /// Whether going from one selection to another needs a new process.
    fn needs_restart(&self, _from: &Selection, _to: &Selection) -> bool {
        false
    }

    /// What to write for one turn. The turn ends with `Mapped::Done`.
    fn turn(&mut self, prompt: &str, selection: &Selection) -> Vec<Value>;

    /// What to write to stop the turn in progress.
    fn interrupt(&mut self) -> Vec<Value>;

    /// The answer to the permission request `request_id` (the id this
    /// protocol gave in `Mapped::Permission`), with the input it carried.
    fn permission_reply(&mut self, request_id: &str, allow: bool, input: &Value) -> Value;

    /// The agent's own session id, for resuming after a restart.
    fn agent_session(&self) -> Option<String>;
}

/// What a check of a provider found, without spending anything.
#[derive(Debug, Clone, Default)]
pub struct Probe {
    pub models: Vec<BridgeModel>,
    pub auth: AuthInfo,
    /// The signed-in account's email, when the agent tells it.
    pub email: Option<String>,
    /// The version the agent reports about itself, when `--version` gave none.
    pub version: Option<String>,
    /// The sign-in methods it advertises (ACP `authMethods`).
    pub sign_in: Vec<super::auth::SignInMethod>,
    /// Whether it can sign out over its protocol (ACP `logout`).
    pub can_sign_out: bool,
    /// Its plan's limits, when its protocol reports them (Claude Code, Codex).
    pub usage: Option<super::usage::UsageLimits>,
}

/// Where and how to start an agent for a probe.
pub struct Launch<'a> {
    pub program: &'a Path,
    pub prefix: &'a [String],
    pub cwd: &'a Path,
    pub env: &'a [(String, String)],
    pub extra_args: &'a [String],
    /// Whether this probe should also query live plan quota limits (costly / rate-limited).
    pub include_usage: bool,
}

/// The protocol a driver's chats use.
pub fn for_driver(driver: &Driver, session_id: &str) -> Result<Box<dyn Protocol>, String> {
    match driver.protocol {
        "claude" => Ok(Box::new(super::claude::ClaudeProtocol::new(session_id))),
        "acp" => super::acp::new_protocol(driver, session_id),
        "codex" => super::codex::new_protocol(driver, session_id),
        "pi" => super::pi::new_protocol(driver, session_id),
        other => Err(format!("Bridge cannot talk to {other} agents yet.")),
    }
}

/// The protocol a chat's policy uses (passes environment hints such as custom endpoints).
pub(crate) fn for_policy(driver: &Driver, policy: &Policy, session_id: &str) -> Result<Box<dyn Protocol>, String> {
    if driver.protocol == "claude" {
        return Ok(Box::new(super::claude::ClaudeProtocol::new_for_env(session_id, &policy.env)));
    }
    for_driver(driver, session_id)
}

/// Check a driver's agent: its models and sign-in.
pub fn probe(driver: &Driver, launch: &Launch) -> Result<Probe> {
    match driver.protocol {
        "claude" => super::claude_probe(launch),
        "acp" => super::acp::probe(driver, launch),
        "codex" => super::codex::probe(driver, launch),
        "pi" => super::pi::probe(driver, launch),
        other => anyhow::bail!("Bridge cannot talk to {other} agents yet."),
    }
}

