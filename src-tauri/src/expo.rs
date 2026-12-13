//! Run on phone: Expo's dev server, started by the app rather than the AI.
//!
//! `npx expo start` only draws its QR code in a visible terminal, and a run's
//! commands go through a hidden shell - so a client building a mobile app had
//! to open another editor just to scan it, while the AI kept retrying the
//! command. The app owns the server instead: one click starts it in the open
//! project, the `exp://` link Expo prints is caught here and handed to the
//! frontend, which draws the QR code. No model call is involved, so it costs
//! no tokens.

use serde::Serialize;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

/// How many log lines the panel can scroll back through.
const LOG_LINES: usize = 300;

const DEFAULT_PORT: u16 = 8081;

struct Session {
    child: Child,
    root: PathBuf,
    tunnel: bool,
    url: Option<String>,
    log: VecDeque<String>,
}

fn session() -> &'static Mutex<Option<Session>> {
    static SESSION: OnceLock<Mutex<Option<Session>>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpoStatus {
    pub running: bool,
    pub url: Option<String>,
    pub tunnel: bool,
    pub root: Option<String>,
    pub log: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ExpoEvent {
    Line { text: String },
    Url { url: String },
    Exit { code: Option<i32> },
}

/// True when the folder is an Expo app: its package.json depends on `expo`.
pub fn is_expo_project(root: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(root.join("package.json")) else {
        return false;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    ["dependencies", "devDependencies"]
        .iter()
        .any(|field| json.get(field).and_then(|deps| deps.get("expo")).is_some())
}

/// Drop terminal colour codes and the cursor moves Expo prints around them.
fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                // Parameters, then one final letter.
                for next in chars.by_ref() {
                    if next.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        if ch != '\r' {
            out.push(ch);
        }
    }
    out
}

/// The `exp://` (or tunnel `exp+...`) link on a line, when there is one.
fn find_exp_url(line: &str) -> Option<String> {
    let start = line.find("exp://")?;
    let url: String = line[start..]
        .chars()
        .take_while(|ch| !ch.is_whitespace() && *ch != '"' && *ch != '\'')
        .collect();
    (url.len() > "exp://".len()).then_some(url)
}

/// "Waiting on http://localhost:8082" - the port Metro actually took.
fn find_local_port(line: &str) -> Option<u16> {
    let at = line.find("localhost:")? + "localhost:".len();
    let digits: String = line[at..].chars().take_while(|ch| ch.is_ascii_digit()).collect();
    digits.parse().ok()
}

/// This PC's address on the local network: the one a phone on the same Wi-Fi
/// reaches it at. Nothing is sent - connecting a UDP socket only picks the
/// route.
fn lan_address() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then(|| ip.to_string())
}

fn tunnel_host(port: u16) -> Option<String> {
    use std::io::{Read, Write};
    let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(10)))
        .ok()?;
    let request = format!(
        "GET / HTTP/1.1\r\nHost: localhost:{port}\r\nexpo-platform: android\r\n\
         Accept: application/expo+json,application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut body = String::new();
    stream.read_to_string(&mut body).ok()?;
    host_from_manifest(&body)
}

/// The tunnel host in a manifest: `hostUri` when Expo names it, else the host
/// of the bundle URL a phone would download.
fn host_from_manifest(body: &str) -> Option<String> {
    let quoted = |key: &str| -> Option<String> {
        let at = body.find(key)? + key.len();
        let rest = &body[at..];
        let start = rest.find('"')? + 1;
        let end = rest[start..].find('"')? + start;
        Some(rest[start..end].to_string())
    };
    if let Some(host) = quoted("\"hostUri\":").filter(|host| host.contains(".exp.direct")) {
        return Some(host);
    }
    let url = quoted("\"launchAsset\":{\"key\":\"bundle\",\"contentType\":\"application/javascript\",\"url\":")
        .or_else(|| quoted("\"url\":"))?;
    let host = url.split("://").nth(1)?.split('/').next()?.to_string();
    host.contains(".exp.direct").then_some(host)
}

fn set_url(app: &AppHandle, url: String) {
    {
        let mut guard = session().lock().unwrap();
        let Some(current) = guard.as_mut() else {
            return;
        };
        if current.url.is_some() {
            return;
        }
        current.url = Some(url.clone());
    }
    let _ = app.emit("expo", ExpoEvent::Url { url });
}

fn push_line(app: &AppHandle, text: String) {
    let mut url_found = None;
    let mut tunnel_port = None;
    {
        let mut guard = session().lock().unwrap();
        let Some(current) = guard.as_mut() else {
            return;
        };
        if current.log.len() >= LOG_LINES {
            current.log.pop_front();
        }
        current.log.push_back(text.clone());
        if current.url.is_none() {
            let found = find_exp_url(&text).or_else(|| {
                let port = find_local_port(&text)?;
                if current.tunnel {
                    // The tunnel's host is asked for below, off the lock.
                    tunnel_port = Some(port);
                    return None;
                }
                lan_address().map(|ip| format!("exp://{ip}:{port}"))
            });
            if let Some(url) = found {
                current.url = Some(url.clone());
                url_found = Some(url);
            }
        }
    }
    let _ = app.emit("expo", ExpoEvent::Line { text });
    if let Some(url) = url_found {
        let _ = app.emit("expo", ExpoEvent::Url { url });
    }
    if let Some(port) = tunnel_port {
        let app = app.clone();
        std::thread::spawn(move || {
            for _ in 0..10 {
                if let Some(host) = tunnel_host(port) {
                    set_url(&app, format!("exp://{host}"));
                    return;
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
            }
        });
    }
}

fn read_stream(app: AppHandle, stream: impl std::io::Read + Send + 'static) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stream);
        for line in reader.split(b'\n').map_while(Result::ok) {
            let text = strip_ansi(&String::from_utf8_lossy(&line));
            let text = text.trim_end().to_string();
            if text.trim().is_empty() {
                continue;
            }
            push_line(&app, text);
        }
    });
}

/// Stop the server this app started, and everything it started.
pub fn stop() {
    let taken = session().lock().unwrap().take();
    if let Some(mut current) = taken {
        let _ = crate::tools::kill_tree(&mut current.child);
    }
}

/// Start Expo in `root`, replacing any server this app already runs.
pub fn start(app: &AppHandle, root: &Path, tunnel: bool) -> Result<(), String> {
    if !is_expo_project(root) {
        return Err("This project is not an Expo app (its package.json has no \"expo\").".into());
    }
    stop();
    let command = if tunnel {
        // Expo needs @expo/ngrok for a tunnel and would stop to ask about it,
        // which a hidden window cannot answer; the project gets it as a dev
        // package the first time instead.
        let start = format!("npx expo start --tunnel --port {DEFAULT_PORT}");
        if root.join("node_modules").join("@expo").join("ngrok").is_dir() {
            start
        } else {
            let install = "npm install --save-dev @expo/ngrok@^4.1.0 --no-audit --no-fund";
            if cfg!(target_os = "windows") {
                format!("{install}; {start}")
            } else {
                format!("{install} && {start}")
            }
        }
    } else {
        format!("npx expo start --lan --port {DEFAULT_PORT}")
    };
    let (program, args) = crate::tools::shell_program(&command, false);
    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // No browser tab of its own, and no telemetry prompt to answer.
        .env("BROWSER", "none")
        .env("EXPO_NO_TELEMETRY", "1")
        .env("FORCE_COLOR", "0");
    crate::tools::own_process_group(&mut cmd);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|error| format!("Could not start Expo: {error}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    *session().lock().unwrap() = Some(Session {
        child,
        root: root.to_path_buf(),
        tunnel,
        url: None,
        log: VecDeque::new(),
    });
    if let Some(out) = stdout {
        read_stream(app.clone(), out);
    }
    if let Some(err) = stderr {
        read_stream(app.clone(), err);
    }
    // Watch for the server ending on its own (an error, a closed port).
    let watcher = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(700));
        let mut guard = session().lock().unwrap();
        let Some(current) = guard.as_mut() else {
            return;
        };
        if let Ok(Some(status)) = current.child.try_wait() {
            let code = status.code();
            *guard = None;
            drop(guard);
            let _ = watcher.emit("expo", ExpoEvent::Exit { code });
            return;
        }
    });
    Ok(())
}

pub fn status() -> ExpoStatus {
    let guard = session().lock().unwrap();
    match guard.as_ref() {
        Some(current) => ExpoStatus {
            running: true,
            url: current.url.clone(),
            tunnel: current.tunnel,
            root: Some(current.root.to_string_lossy().into_owned()),
            log: current.log.iter().cloned().collect(),
        },
        None => ExpoStatus {
            running: false,
            url: None,
            tunnel: false,
            root: None,
            log: Vec::new(),
        },
    }
}

