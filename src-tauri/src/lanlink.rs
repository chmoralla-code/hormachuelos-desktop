//! "Open on my phone": a short-lived, Wi-Fi-only doorway to the page the
//! preview shows from this computer (a dev server, or the project's own file
//! server).
//!
//! Those pages live on 127.0.0.1, which a phone cannot reach. This listens on
//! the local network instead and passes each connection through to that one
//! address as raw bytes, so pages, assets and live-reload sockets all work.
//! Only the holder of the link's key gets in: the first visit carries the key in
//! the address and trades it for a cookie, and from then on only that device's
//! address is let in: a key or cookie read off a shared Wi-Fi is no use from
//! another device. The doorway listens on the home network's own address only,
//! never on every adapter. It closes by itself after 30 minutes, when a new
//! link replaces it, or when the app quits, and pages still open are cut off
//! then too. Nothing listens until the owner asks for a link from their phone.

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::net::{IpAddr, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};

/// How long a link works.
const LIFETIME: Duration = Duration::from_secs(30 * 60);
/// A request head larger than this is not a browser's.
const MAX_HEAD: usize = 32 * 1024;
/// The cookie a visit with the key earns.
const COOKIE: &str = "hm_lan";
/// Where a fresh link lands first, to trade its key for the cookie.
const ENTRY: &str = "/__hm_lan";
/// Connections open at once; a page and its sockets need a handful.
const MAX_OPEN: usize = 64;
/// A request head that takes longer than this to arrive is not a browser's.
const HEAD_WAIT: Duration = Duration::from_secs(20);

struct Link {
    stop: watch::Sender<bool>,
}

static CURRENT: Mutex<Option<Link>> = Mutex::new(None);

/// This computer's address on its local network: the one a packet to the
/// internet would leave from. No packet is sent to find it.
fn lan_ip() -> Option<IpAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    match ip {
        IpAddr::V4(v4) if v4.is_private() || v4.is_link_local() => Some(ip),
        _ => None,
    }
}

/// The page's own server, which must be this computer's: a link never opens a
/// doorway to anywhere else.
fn loopback_target(address: &str) -> Result<(String, u16)> {
    let parsed = url::Url::parse(address).map_err(|_| anyhow!("that page has no address a phone can open"))?;
    if parsed.scheme() != "http" {
        bail!("only pages served from this computer can be opened on the phone");
    }
    let host = parsed.host_str().unwrap_or_default().trim_matches(|c| c == '[' || c == ']').to_string();
    let local = host == "localhost" || host == "127.0.0.1" || host == "::1";
    if !local {
        bail!("only pages served from this computer can be opened on the phone");
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    Ok((if host == "::1" { "[::1]".into() } else { host }, port))
}

fn new_key() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|error| anyhow!("no randomness: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Open a doorway to `address` (replacing any earlier one) and say where the
/// phone should go.
pub async fn open(address: &str) -> Result<Value> {
    let (host, port) = loopback_target(address)?;
    let ip = lan_ip().ok_or_else(|| {
        anyhow!("this computer is not on a home or office network that a phone can reach")
    })?;
    close();
    let listener = TcpListener::bind((ip, 0)).await?;
    let lan_port = listener.local_addr()?.port();
    let key = new_key()?;
    let (stop, mut stopped) = watch::channel(false);
    *CURRENT.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(Link { stop });

    // The path the page had, so the phone lands on the same screen.
    let path = url::Url::parse(address)
        .map(|parsed| {
            let mut path = parsed.path().to_string();
            if let Some(query) = parsed.query() {
                path.push('?');
                path.push_str(query);
            }
            path
        })
        .unwrap_or_else(|_| "/".into());
    let target = format!("{host}:{port}");
    let deadline = tokio::time::Instant::now() + LIFETIME;
    let accept_key = key.clone();
    // The device that traded the key for its cookie; nobody else gets in.
    let holder: Arc<Mutex<Option<IpAddr>>> = Arc::new(Mutex::new(None));
    let open_slots = Arc::new(Semaphore::new(MAX_OPEN));
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => break,
                _ = stopped.changed() => break,
                accepted = listener.accept() => {
                    let Ok((stream, peer)) = accepted else { continue };
                    // Once the phone is in, nobody else is even read.
                    let taken = *holder.lock().unwrap_or_else(|poison| poison.into_inner());
                    if taken.is_some_and(|owner| owner != peer.ip()) {
                        continue;
                    }
                    let Ok(slot) = open_slots.clone().try_acquire_owned() else { continue };
                    let key = accept_key.clone();
                    let target = target.clone();
                    let holder = holder.clone();
                    let mut ended = stopped.clone();
                    tauri::async_runtime::spawn(async move {
                        let _slot = slot;
                        // An open page (a live-reload socket, say) ends with the link.
                        tokio::select! {
                            _ = serve(stream, peer.ip(), &holder, &key, &target) => {}
                            _ = tokio::time::sleep_until(deadline) => {}
                            _ = ended.changed() => {}
                        }
                    });
                }
            }
        }
    });

    let expires = SystemTime::now()
        .checked_add(LIFETIME)
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
        .map(|at| at.as_millis() as u64)
        .unwrap_or_default();
    let next = urlencode(&path);
    Ok(json!({
        "url": format!("http://{ip}:{lan_port}{ENTRY}?k={key}&next={next}"),
        "expiresAt": expires
    }))
}

/// Close the doorway, if one is open.
pub fn close() {
    if let Some(link) = CURRENT.lock().unwrap_or_else(|poison| poison.into_inner()).take() {
        let _ = link.stop.send(true);
    }
}

fn urlencode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

fn urldecode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(value) = u8::from_str_radix(&text[index + 1..index + 3], 16) {
                out.push(value);
                index += 3;
                continue;
            }
        }
        out.push(if bytes[index] == b'+' { b' ' } else { bytes[index] });
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One query value from a request target.
fn query_value(target: &str, name: &str) -> Option<String> {
    let query = target.split_once('?')?.1;
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        (key == name).then(|| urldecode(value))
    })
}

fn has_cookie(head: &str, key: &str) -> bool {
    head.lines().any(|line| {
        let Some((name, value)) = line.split_once(':') else { return false };
        name.trim().eq_ignore_ascii_case("cookie")
            && value
                .split(';')
                .any(|pair| pair.trim() == format!("{COOKIE}={key}"))
    })
}

async fn reply(stream: &mut TcpStream, status: &str, headers: &str, body: &str) -> Result<()> {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n{headers}\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    Ok(())
}

/// The page's own server. A "localhost" one may listen on either loopback
/// address: a dev server on Windows often takes only `::1`.
async fn connect_local(target: &str) -> std::io::Result<TcpStream> {
    match target.strip_prefix("localhost:") {
        Some(port) => match TcpStream::connect(format!("127.0.0.1:{port}")).await {
            Ok(stream) => Ok(stream),
            Err(_) => TcpStream::connect(format!("[::1]:{port}")).await,
        },
        None => TcpStream::connect(target).await,
    }
}

/// Where a fresh link may send the phone: a path on this same page's server.
/// No other host (`//host`, or `/\host` that browsers read the same way), and
/// nothing that could break out of the header it goes into.
fn safe_next(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
}

/// Whether `peer` may use the link: the first device to bring the key owns it.
fn admit(holder: &Mutex<Option<IpAddr>>, peer: IpAddr, claim: bool) -> bool {
    let mut owner = holder.lock().unwrap_or_else(|poison| poison.into_inner());
    match *owner {
        Some(known) => known == peer,
        None if claim => {
            *owner = Some(peer);
            true
        }
        None => false,
    }
}

/// One connection from the phone: check the key, then pass it through.
async fn serve(
    mut stream: TcpStream,
    peer: IpAddr,
    holder: &Mutex<Option<IpAddr>>,
    key: &str,
    target: &str,
) -> Result<()> {
    let mut buffer = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let head_end = tokio::time::timeout(HEAD_WAIT, async {
        loop {
            let read = stream.read(&mut chunk).await?;
            if read == 0 {
                return Ok(None);
            }
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(at) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                return Ok(Some(at + 4));
            }
            if buffer.len() > MAX_HEAD {
                bail!("request head too large");
            }
        }
    })
    .await??;
    let Some(head_end) = head_end else { return Ok(()) };
    let head = String::from_utf8_lossy(&buffer[..head_end]).into_owned();
    let request_target = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/")
        .to_string();

    if request_target.starts_with(ENTRY) {
        if query_value(&request_target, "k").as_deref() == Some(key) && admit(holder, peer, true) {
            let next = query_value(&request_target, "next")
                .filter(|path| safe_next(path))
                .unwrap_or_else(|| "/".into());
            let headers = format!(
                "Location: {next}\r\nSet-Cookie: {COOKIE}={key}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}\r\n",
                LIFETIME.as_secs()
            );
            return reply(&mut stream, "302 Found", &headers, "").await;
        }
    }
    if !has_cookie(&head, key) || !admit(holder, peer, false) {
        return reply(
            &mut stream,
            "403 Forbidden",
            "",
            "<!doctype html><meta name=viewport content='width=device-width'><body style='font:16px system-ui;padding:24px'>This link has run out. Make a new one from the HORMACHUELOS app on your phone.</body>",
        )
        .await;
    }

    // The page's server sees itself asked for by its own name, and each request
    // comes on its own connection so every one is rewritten the same way. A
    // live-reload socket keeps its upgrade.
    let upgrade = head.to_ascii_lowercase().contains("upgrade: websocket");
    let mut rewritten = String::with_capacity(head.len() + 32);
    for (index, line) in head.split("\r\n").enumerate() {
        if line.is_empty() {
            continue;
        }
        let name = line.split_once(':').map(|(name, _)| name.trim().to_ascii_lowercase());
        match name.as_deref() {
            _ if index == 0 => rewritten.push_str(line),
            Some("host") => rewritten.push_str(&format!("Host: {target}")),
            Some("connection") if !upgrade => continue,
            Some("cookie") => {
                // The doorway's own cookie stays here; the page never sees it.
                let kept: Vec<&str> = line
                    .split_once(':')
                    .map(|(_, value)| value)
                    .unwrap_or_default()
                    .split(';')
                    .map(str::trim)
                    .filter(|pair| !pair.is_empty() && !pair.starts_with(&format!("{COOKIE}=")))
                    .collect();
                if kept.is_empty() {
                    continue;
                }
                rewritten.push_str(&format!("Cookie: {}", kept.join("; ")));
            }
            _ => rewritten.push_str(line),
        }
        rewritten.push_str("\r\n");
    }
    if !upgrade {
        rewritten.push_str("Connection: close\r\n");
    }
    rewritten.push_str("\r\n");

    let mut upstream = connect_local(target).await?;
    upstream.write_all(rewritten.as_bytes()).await?;
    upstream.write_all(&buffer[head_end..]).await?;
    tokio::io::copy_bidirectional(&mut stream, &mut upstream).await?;
    Ok(())
}

#[tauri::command]
pub async fn lan_link_open(url: String) -> Result<Value, String> {
    open(&url).await.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn lan_link_close() {
    close();
}

