//! Remote device hosts: a Mac (for iOS simulators) or a Linux computer, reached
//! with the user's own `ssh` and keys.
//!
//! `remote-setup.cjs` runs there through `ssh <host> node -`: it installs the
//! same pinned helpers, starts them on the host's loopback with fresh tokens,
//! and prints their ports. A long-lived `ssh -N -L` tunnel then brings both
//! ports to this PC's loopback, so the rest of the app treats the host like
//! this computer. No password is ever stored: a host that asks for one is
//! refused (BatchMode), and the user sets up a key instead.

use super::{device_dir, Conn, Running, AGENT_PACKAGE, HUB_PACKAGE};
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SETUP_SCRIPT: &str = include_str!("remote-setup.cjs");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshHost {
    pub id: String,
    pub label: String,
    /// `user@host` or an alias from ~/.ssh/config.
    pub target: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub identity_file: Option<String>,
    /// What the host offered at its last start ("android", "ios").
    #[serde(default)]
    pub platforms: Vec<String>,
}

/// What the setup script prints on its `HMDEVICE` line.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupReply {
    pub hub_port: u16,
    pub hub_token: String,
    pub daemon_port: u16,
    pub daemon_token: String,
    #[serde(default)]
    pub platforms: Vec<String>,
}

fn hosts_file() -> PathBuf {
    device_dir().join("hosts.json")
}

pub fn hosts() -> Vec<SshHost> {
    std::fs::read_to_string(hosts_file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn host(id: &str) -> Option<SshHost> {
    hosts().into_iter().find(|h| h.id == id)
}

fn save(hosts: &[SshHost]) -> Result<()> {
    std::fs::create_dir_all(device_dir())?;
    std::fs::write(hosts_file(), serde_json::to_string_pretty(hosts)?)?;
    Ok(())
}

/// A target is passed to ssh as one argument; refuse anything ssh would read
/// as an option or that carries shell or line breaks.
pub fn valid_target(target: &str) -> bool {
    !target.is_empty()
        && !target.starts_with('-')
        && target.len() <= 200
        && target.chars().all(|c| c.is_ascii_alphanumeric() || "@._-:[]".contains(c))
}

fn ssh_base(host: &SshHost) -> Vec<String> {
    // accept-new: a host seen for the first time is trusted and remembered
    // (BatchMode cannot ask); a changed key is still refused.
    let mut args: Vec<String> =
        ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    if let Some(port) = host.port {
        args.push("-p".into());
        args.push(port.to_string());
    }
    if let Some(identity) = host.identity_file.as_deref().filter(|s| !s.trim().is_empty()) {
        args.push("-i".into());
        args.push(identity.into());
    }
    args
}

/// The tunnel's arguments: both remote ports onto this PC's loopback.
pub fn tunnel_args(host: &SshHost, hub: (u16, u16), daemon: (u16, u16)) -> Vec<String> {
    let mut args = ssh_base(host);
    for arg in ["-N", "-T", "-o", "ExitOnForwardFailure=yes"] {
        args.push(arg.into());
    }
    for (local, remote) in [hub, daemon] {
        args.push("-L".into());
        args.push(format!("127.0.0.1:{local}:127.0.0.1:{remote}"));
    }
    args.push(host.target.clone());
    args
}

/// Find the reply line among whatever the login shell printed.
pub fn parse_reply(stdout: &str) -> Result<SetupReply> {
    let line = stdout
        .lines()
        .rev()
        .find_map(|line| line.trim().strip_prefix("HMDEVICE "))
        .ok_or_else(|| anyhow!("The host did not answer. Is Node.js installed there and on the PATH of a non-interactive ssh login?"))?;
    let value: Value = serde_json::from_str(line)?;
    if let Some(error) = value["error"].as_str() {
        bail!("{error}");
    }
    let reply: SetupReply = serde_json::from_value(value)?;
    if reply.hub_token.is_empty() || reply.daemon_token.is_empty() {
        bail!("The host's answer is missing a token.");
    }
    Ok(reply)
}

fn ssh_command() -> Command {
    let mut command = Command::new("ssh");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

/// This install's own folder name on device hosts, so two PCs (or a dev and
/// a release build) sharing one host never stop each other's helpers.
fn client_id() -> String {
    let file = device_dir().join("client-id");
    if let Ok(id) = std::fs::read_to_string(&file) {
        let id = id.trim().to_string();
        if id.len() == 12 && id.chars().all(|c| c.is_ascii_hexdigit()) {
            return id;
        }
    }
    let id = super::random_token()[..12].to_string();
    let _ = std::fs::create_dir_all(device_dir());
    let _ = std::fs::write(&file, &id);
    id
}

/// How long the host may take to install the helpers and start them.
const SETUP_LIMIT: Duration = Duration::from_secs(600);

async fn run_setup(host: &SshHost) -> Result<SetupReply> {
    use tokio::io::AsyncWriteExt;
    let script = SETUP_SCRIPT
        .replace("__HUB_VERSION__", HUB_PACKAGE.1)
        .replace("__AGENT_VERSION__", AGENT_PACKAGE.1)
        .replace("__CLIENT__", &client_id());
    let mut command = tokio::process::Command::from(ssh_command());
    command
        .args(ssh_base(host))
        .arg(&host.target)
        .arg("node -")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .context("Could not run ssh. Install OpenSSH (Windows: Settings > Optional features > OpenSSH Client).")?;
    let mut stdin = child.stdin.take().ok_or_else(|| anyhow!("ssh has no input"))?;
    stdin.write_all(script.as_bytes()).await?;
    drop(stdin);
    let output = tokio::time::timeout(SETUP_LIMIT, child.wait_with_output())
        .await
        .map_err(|_| anyhow!("The host took over 10 minutes to set up and was stopped."))??;
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_reply(&stdout).map_err(|err| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let hint = if stderr.contains("Host key verification failed") || stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
            " This host's key changed since the last connection. If you expected that, remove its old line from ~/.ssh/known_hosts (ssh-keygen -R <host>) and try again."
        } else if stderr.contains("Permission denied") || stderr.contains("password") {
            " ssh asked for a password; set up a key for this host (ssh-copy-id) and try again."
        } else {
            ""
        };
        anyhow!("{err}{hint} {}", super::tail(&stderr, 300))
    })
}

/// The tunnel a crashed app left behind for this host.
fn stop_stale_tunnel(file: &std::path::Path) {
    if let Some(pid) = std::fs::read_to_string(file).ok().and_then(|t| t.trim().parse::<u32>().ok()) {
        super::kill_if_named(pid, "ssh");
    }
    let _ = std::fs::remove_file(file);
}

pub(crate) async fn start(host: &SshHost) -> Result<Running> {
    let reply = run_setup(host).await?;
    let configs = device_dir().join("hosts");
    std::fs::create_dir_all(&configs)?;
    let pid_file = configs.join(format!("{}.tunnel", host.id));
    stop_stale_tunnel(&pid_file);
    let (hub_local, daemon_local) = (super::free_port()?, super::free_port()?);
    let mut tunnel = ssh_command()
        .args(tunnel_args(host, (hub_local, reply.hub_port), (daemon_local, reply.daemon_port)))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not open the ssh tunnel")?;
    let _ = std::fs::write(&pid_file, tunnel.id().to_string());
    let hub_url = format!("http://127.0.0.1:{hub_local}");
    let deadline = Instant::now() + Duration::from_secs(20);
    let client = reqwest::Client::new();
    loop {
        if let Ok(Some(status)) = tunnel.try_wait() {
            bail!("The ssh tunnel closed ({status}).");
        }
        let ok = client
            .get(format!("{hub_url}/readyz"))
            .bearer_auth(&reply.hub_token)
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        if ok {
            break;
        }
        if Instant::now() > deadline {
            let _ = tunnel.kill();
            bail!("The ssh tunnel did not come up.");
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    // agent-device reads where its daemon is from a config file.
    let config = configs.join(format!("{}.json", host.id));
    std::fs::write(
        &config,
        serde_json::json!({
            "daemonBaseUrl": format!("http://127.0.0.1:{daemon_local}"),
            "daemonAuthToken": reply.daemon_token,
        })
        .to_string(),
    )?;
    remember_platforms(&host.id, &reply.platforms);
    Ok(Running {
        conn: Conn {
            hub_url,
            hub_token: reply.hub_token,
            agent_args: vec!["--config".into(), config.to_string_lossy().into_owned()],
        },
        children: vec![tunnel],
        booted: HashSet::new(),
        // The daemon stops if the host restarts it or sleeps: check it answers.
        probe: vec![daemon_local],
    })
}

fn remember_platforms(id: &str, platforms: &[String]) {
    let mut all = hosts();
    if let Some(host) = all.iter_mut().find(|h| h.id == id) {
        if host.platforms != platforms {
            host.platforms = platforms.to_vec();
            let _ = save(&all);
        }
    }
}

#[tauri::command]
pub async fn device_host_add(
    label: String,
    target: String,
    port: Option<u16>,
    identity_file: Option<String>,
) -> Result<super::HostInfo, String> {
    let target = target.trim().to_string();
    if !valid_target(&target) {
        return Err("Write the host as user@address, for example me@192.168.1.20.".into());
    }
    let mut all = hosts();
    let id = format!("ssh-{}", &super::random_token()[..10]);
    let label = if label.trim().is_empty() { target.clone() } else { label.trim().chars().take(60).collect() };
    let host = SshHost { id: id.clone(), label, target, port, identity_file, platforms: Vec::new() };
    all.push(host.clone());
    save(&all).map_err(|e| e.to_string())?;
    let listed = super::list(Some(&id)).await;
    listed.hosts.into_iter().next().ok_or_else(|| "The host was saved but could not be read.".to_string())
}

#[tauri::command]
pub async fn device_host_remove(host_id: String) -> Result<(), String> {
    let mut all = hosts();
    all.retain(|h| h.id != host_id);
    save(&all).map_err(|e| e.to_string())?;
    super::forget(&host_id);
    let _ = std::fs::remove_file(device_dir().join("hosts").join(format!("{host_id}.json")));
    Ok(())
}

