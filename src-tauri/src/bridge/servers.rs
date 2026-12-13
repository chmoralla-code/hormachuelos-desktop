//! Local web servers a Bridge chat's agent started (`npm run dev` and the
//! like), for the side panel's "Local servers" list. Found the way T3 Code
//! finds them: the TCP ports listening on this PC, kept when the process that
//! holds one is something the chat's agent started (not the agent itself), and only when the
//! port answers like a web server.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::helper::ASK_MARK;
use super::sessions;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    /// The chat whose agent started it.
    pub session_id: String,
    pub port: u16,
    pub url: String,
    /// The program holding the port ("node.exe").
    pub process: String,
    pub pid: u32,
}

/// How long a positive or negative probe answer is cached.
const PROBE_TTL: Duration = Duration::from_secs(15);
const NEGATIVE_PROBE_TTL: Duration = Duration::from_secs(2);
/// How far up the parent chain a server may sit under its agent.
const MAX_DEPTH: usize = 64;

/// Every Bridge chat's local web servers, by port.
pub fn scan() -> Vec<LocalServer> {
    // Snapshot PIDs without holding `sessions()` across process enumeration.
    let roots: HashMap<u32, String> = {
        let children: Vec<(String, std::sync::Arc<std::sync::Mutex<Option<std::process::Child>>>)> = sessions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|(id, session)| (id.clone(), session.child.clone()))
            .collect();
        children
            .into_iter()
            .filter_map(|(id, child_lock)| {
                let pid = child_lock
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_ref()
                    .map(|child| child.id())?;
                let chat = id.split(ASK_MARK).next().unwrap_or(&id).to_string();
                Some((pid, chat))
            })
            .collect()
    };
    if roots.is_empty() {
        return Vec::new();
    }
    let procs = processes();
    let mut found: Vec<LocalServer> = Vec::new();
    for (port, pid) in listeners() {
        if found.iter().any(|server| server.port == port) {
            continue;
        }
        let Some(chat) = owner(pid, &procs, &roots) else { continue };
        if !answers_http(port) {
            continue;
        }
        found.push(LocalServer {
            session_id: chat.clone(),
            port,
            url: format!("http://localhost:{port}/"),
            process: procs.get(&pid).map(|(_, name)| name.clone()).unwrap_or_default(),
            pid,
        });
    }
    found.sort_by_key(|server| server.port);
    found
}

fn owner<'a>(pid: u32, procs: &HashMap<u32, (u32, String)>, roots: &'a HashMap<u32, String>) -> Option<&'a String> {
    if roots.contains_key(&pid) {
        return None;
    }
    let mut at = pid;
    for _ in 0..MAX_DEPTH {
        if let Some(chat) = roots.get(&at) {
            return Some(chat);
        }
        let parent = procs.get(&at)?.0;
        if parent == 0 || parent == at {
            return None;
        }
        at = parent;
    }
    None
}

/// Whether the port answers HTTP (a dev server, not a database or a debugger).
fn answers_http(port: u16) -> bool {
    static SEEN: OnceLock<Mutex<HashMap<u16, (bool, Instant)>>> = OnceLock::new();
    let cache = SEEN.get_or_init(Default::default);
    if let Some((web, at)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&port) {
        let ttl = if *web { PROBE_TTL } else { NEGATIVE_PROBE_TTL };
        if at.elapsed() < ttl {
            return *web;
        }
    }
    let web = ["127.0.0.1", "[::1]"].iter().any(|host| probe(&format!("{host}:{port}"), port));
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(port, (web, Instant::now()));
    web
}

fn probe(address: &str, port: u16) -> bool {
    let Ok(address) = address.parse::<SocketAddr>() else { return false };
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(500)) else { return false };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    if stream.write_all(format!("HEAD / HTTP/1.0\r\nHost: localhost:{port}\r\n\r\n").as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 5];
    stream.read_exact(&mut head).is_ok() && &head == b"HTTP/"
}

/// A listening address this PC's browser can open: loopback or every interface.
fn local_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "0.0.0.0" | "::" | "::1" | "*" | "[::]" | "[::1]" | "localhost")
}

/// Split "host:port" (IPv6 in brackets or bare, as tools print them).
fn split_address(address: &str) -> Option<(&str, u16)> {
    let (host, port) = address.rsplit_once(':')?;
    Some((host, port.parse().ok()?))
}

/// `netstat -ano` rows that listen. The state word is translated on other
/// Windows languages, so a listener is told by its foreign address (`*:0`).
fn parse_netstat(text: &str) -> Vec<(u16, u32)> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            if fields.len() < 5 || !fields[0].starts_with("TCP") {
                return None;
            }
            if fields[2] != "0.0.0.0:0" && fields[2] != "[::]:0" {
                return None;
            }
            let (host, port) = split_address(fields[1])?;
            let pid = fields[fields.len() - 1].parse().ok()?;
            local_host(host).then_some((port, pid))
        })
        .collect()
}

/// `lsof -nP -iTCP -sTCP:LISTEN -Fpn` output: "p<pid>" then "n<host>:<port>" lines.
#[cfg_attr(windows, allow(dead_code))]
fn parse_lsof(text: &str) -> Vec<(u16, u32)> {
    let mut pid = 0u32;
    let mut out = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix('p') {
            pid = rest.parse().unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix('n') {
            if let Some((host, port)) = split_address(rest) {
                if pid != 0 && local_host(host) {
                    out.push((port, pid));
                }
            }
        }
    }
    out
}

/// `ss -ltnpH` rows: `LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=12,fd=20))`.
#[cfg_attr(windows, allow(dead_code))]
fn parse_ss(text: &str) -> Vec<(u16, u32)> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            let (host, port) = split_address(fields.get(3)?)?;
            let pid = line.split("pid=").nth(1)?.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()?;
            local_host(host.trim_start_matches('[').trim_end_matches(']').split('%').next().unwrap_or(host))
                .then_some((port, pid))
        })
        .collect()
}

fn run(program: &str, args: &[&str]) -> Option<String> {
    let mut command = std::process::Command::new(program);
    command.args(args).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command.output().ok()?;
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn listeners() -> Vec<(u16, u32)> {
    #[cfg(windows)]
    {
        let netstat = std::env::var("SystemRoot")
            .map(|root| format!("{root}\\System32\\netstat.exe"))
            .unwrap_or_else(|_| "netstat".into());
        run(&netstat, &["-ano"]).map(|text| parse_netstat(&text)).unwrap_or_default()
    }
    #[cfg(unix)]
    {
        if let Some(text) = run("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]).filter(|text| !text.is_empty()) {
            return parse_lsof(&text);
        }
        run("ss", &["-ltnpH"]).map(|text| parse_ss(&text)).unwrap_or_default()
    }
}

/// Every process: pid -> (parent pid, program name).
#[cfg(windows)]
fn processes() -> HashMap<u32, (u32, String)> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut out = HashMap::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            out.insert(entry.th32ProcessID, (entry.th32ParentProcessID, name));
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    out
}

#[cfg(unix)]
fn processes() -> HashMap<u32, (u32, String)> {
    run("ps", &["-A", "-o", "pid=,ppid=,comm="]).map(|text| parse_ps(&text)).unwrap_or_default()
}

#[cfg_attr(windows, allow(dead_code))]
fn parse_ps(text: &str) -> HashMap<u32, (u32, String)> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let pid = fields.next()?.parse().ok()?;
            let parent = fields.next()?.parse().ok()?;
            let name: Vec<&str> = fields.collect();
            let name = name.join(" ");
            Some((pid, (parent, name.rsplit('/').next().unwrap_or(&name).to_string())))
        })
        .collect()
}

