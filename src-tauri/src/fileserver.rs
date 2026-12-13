
use crate::state::AppState;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// The port the server bound to; 0 until `start` succeeds.
static PORT: AtomicU16 = AtomicU16::new(0);

/// `http://127.0.0.1:<port>`, or `None` until the server is listening.
pub fn base_url() -> Option<String> {
    match PORT.load(Ordering::SeqCst) {
        0 => None,
        port => Some(format!("http://127.0.0.1:{port}")),
    }
}

pub fn start(state: Arc<AppState>) {
    let listener = match TcpListener::bind(("127.0.0.1", 0)) {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("preview server could not start: {error}");
            return;
        }
    };
    let port = match listener.local_addr() {
        Ok(address) => address.port(),
        Err(error) => {
            eprintln!("preview server has no address: {error}");
            return;
        }
    };
    PORT.store(port, Ordering::SeqCst);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let state = state.clone();
            std::thread::spawn(move || {
                // A browser that walks away mid-request is routine here.
                let _ = serve(&state, stream);
            });
        }
    });
}

/// Read one request, answer it, and close the connection.
///
/// `Connection: close` is deliberate: requests are few and local, and it keeps
/// the server free of session state.
fn serve(state: &AppState, mut stream: TcpStream) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let mut raw = Vec::new();
    let mut buffer = [0u8; 4096];
    while raw.len() < 16 * 1024 {
        let read = stream.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        raw.extend_from_slice(&buffer[..read]);
        if raw.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
    }
    let head = String::from_utf8_lossy(&raw).into_owned();
    let request_line = head.lines().next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or("/");
    if method != "GET" && method != "HEAD" {
        return plain(&mut stream, 405, "method not allowed");
    }
    // Only this machine may read the project, and only under a name that
    // belongs to it: without this check a page on the web could re-point its
    // own domain at 127.0.0.1 (DNS rebinding) and read the open project as if
    // it were same-origin.
    // A build battle side has its own host (battle.rs served_root): `*.localhost`
    // always resolves to this machine, so a rebound web name never matches it.
    let battle_root = host_name(&head).and_then(|name| crate::battle::served_root(&name));
    if battle_root.is_none() && !host_is_ours(&head) {
        return plain(&mut stream, 403, "forbidden");
    }
    // The open project, or the fallback folder when no project is open, so
    // the pane can serve a page before any project is.
    // The scene player is the app's own page, beside whatever folder is open.
    if request_path(target) == SCENE_PLAYER_PATH {
        return send_page(&mut stream, SCENE_PLAYER, method == "HEAD");
    }
    let root = battle_root.unwrap_or_else(|| state.root().unwrap_or_else(|| state.settings.lock().unwrap().base_dir()));
    let Some(path) = resolve(&root, &request_path(target)) else {
        return plain(&mut stream, 404, "not found in this folder");
    };
    let range = header(&head, "range").map(str::to_string);
    send_file(&mut stream, &path, method == "HEAD", range.as_deref())
}

/// The path part of the request target, percent-decoded. `..` survives, so
/// [`resolve`] can refuse it.
fn request_path(target: &str) -> String {
    let raw = target.split(['?', '#']).next().unwrap_or("/");
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                out.push(high * 16 + low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Map a URL path onto a file inside the project, refusing anything that
/// escapes it. A directory falls back to its `index.html`.
fn resolve(root: &Path, url_path: &str) -> Option<PathBuf> {
    let canonical_root = fs::canonicalize(root).ok()?;
    let mut path = canonical_root.clone();
    for part in url_path.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        // ".." escapes; any other dot name (.env, .git) is a secret a page could fetch.
        if part.starts_with('.') {
            return None;
        }
        path.push(part);
    }
    let path = fs::canonicalize(path).ok()?;
    if !path.starts_with(&canonical_root) {
        return None;
    }
    if path.is_dir() {
        let index = path.join("index.html");
        return index.is_file().then_some(index);
    }
    path.is_file().then_some(path)
}

/// Case-insensitive lookup of one header from the raw request head.
fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

/// Whether the request's `Host` names this machine. A browser always sends
/// one, and a page that re-points its own domain at loopback (DNS rebinding)
/// sends its own name instead - which is what this turns away. The port is
/// ignored, and a request with no `Host` at all (an HTTP/1.0 client) is
/// allowed: only a browser can be steered by a rebound name, and a browser
/// always names its host.
fn host_is_ours(head: &str) -> bool {
    match host_name(head) {
        None => true,
        Some(name) => matches!(name.as_str(), "127.0.0.1" | "localhost" | "[::1]"),
    }
}

/// The request's `Host`, lower-cased and without its port.
fn host_name(head: &str) -> Option<String> {
    let host = header(head, "host")?.trim().to_ascii_lowercase();
    // An IPv6 literal keeps its brackets, so it is cut at the closing one.
    Some(if let Some(end) = host.find(']') {
        host[..=end].to_string()
    } else {
        host.split(':').next().unwrap_or("").to_string()
    })
}

fn requested_range(value: &str, length: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start, end) = first.split_once('-')?;
    let last = length - 1;
    if start.is_empty() {
        let wanted: u64 = end.trim().parse().ok()?;
        if wanted == 0 {
            return None;
        }
        return Some((length.saturating_sub(wanted), last));
    }
    let start: u64 = start.trim().parse().ok()?;
    if start > last {
        return None;
    }
    let end = match end.trim() {
        "" => last,
        value => value.parse::<u64>().ok()?.min(last),
    };
    (end >= start).then_some((start, end))
}

/// Serve one file, whole or as the requested byte range.
fn send_file(
    stream: &mut TcpStream,
    path: &Path,
    head_only: bool,
    range: Option<&str>,
) -> std::io::Result<()> {
    let mut file = fs::File::open(path)?;
    let length = file.metadata()?.len();
    // An empty file has no byte ranges at all.
    if length == 0 {
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: 0\r\n\
             Cache-Control: no-store\r\nConnection: close\r\n\r\n",
            content_type(path)
        );
        stream.write_all(head.as_bytes())?;
        return stream.flush();
    }
    let (status, reason, start, end, extra) = match range {
        None => (200u16, "OK", 0u64, length - 1, String::new()),
        Some(value) => match requested_range(value, length) {
            Some((start, end)) => (
                206,
                "Partial Content",
                start,
                end,
                format!("Content-Range: bytes {start}-{end}/{length}\r\n"),
            ),
            None => return plain(stream, 416, "that byte range does not exist"),
        },
    };
    let count = end - start + 1;
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {}\r\nContent-Length: {count}\r\n\
         Accept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n{extra}\r\n",
        content_type(path)
    );
    stream.write_all(head.as_bytes())?;
    if !head_only {
        file.seek(SeekFrom::Start(start))?;
        let mut slice = (&mut file).take(count);
        std::io::copy(&mut slice, stream)?;
    }
    stream.flush()
}

pub const SCENE_PLAYER_PATH: &str = "/__scene-player";
const SCENE_PLAYER: &str = include_str!("scene_player.html");

/// One of the app's own pages.
fn send_page(stream: &mut TcpStream, html: &str, head_only: bool) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        html.len()
    );
    stream.write_all(head.as_bytes())?;
    if !head_only {
        stream.write_all(html.as_bytes())?;
    }
    stream.flush()
}

/// A small text reply for anything that is not a file.
fn plain(stream: &mut TcpStream, status: u16, message: &str) -> std::io::Result<()> {
    let body = format!("{status} {message}\n");
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        reason_phrase(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

/// Content type for the extensions a web project actually ships.
fn content_type(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("json") | Some("map") | Some("webmanifest") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("bmp") => "image/bmp",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") | Some("oga") => "audio/ogg",
        Some("wasm") => "application/wasm",
        Some("xml") => "application/xml",
        Some("txt") | Some("md") => "text/plain; charset=utf-8",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

