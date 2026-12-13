
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

/// The drivers that take the address on their command line (`launch_args`). The
/// ACP ones take it in their `session/new` instead (`mcp_url`).
const HELPER_DRIVERS: [&str; 2] = ["claude", "codex"];
/// Marks any sub-turn suffix on a session id (`<chat>~ask~<n>`).
pub(crate) const ASK_MARK: &str = "~ask~";
/// Server name in the agents' MCP settings; tools show as `mcp__hormachuelos__*`.
pub(crate) const SERVER: &str = "hormachuelos";

fn session_tokens() -> &'static Mutex<HashMap<String, String>> {
    static TOKENS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    TOKENS.get_or_init(Default::default)
}

pub(crate) fn clear_token(session_id: &str) {
    session_tokens()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(session_id);
}

fn random_token() -> Option<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The local address, started on first use: (port, secret).
fn server() -> Option<&'static (u16, String)> {
    static SERVER_AT: OnceLock<Option<(u16, String)>> = OnceLock::new();
    SERVER_AT
        .get_or_init(|| {
            let listener = TcpListener::bind("127.0.0.1:0").ok()?;
            let port = listener.local_addr().ok()?.port();
            let secret = random_token()?;
            let token = secret.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let token = token.clone();
                    std::thread::spawn(move || {
                        let _ = handle(stream, &token, port);
                    });
                }
            });
            Some((port, secret))
        })
        .as_ref()
}

/// Extra launch arguments that give a chat's agent the tools: (before its own, after its own).
/// Nothing for a helper's own turn or for a driver that is not a helper driver.
pub(crate) fn launch_args(driver: &str, session_id: &str) -> (Vec<String>, Vec<String>) {
    // The test fakes run without the PC's own providers.
    if cfg!(test) || session_id.contains(ASK_MARK) || !HELPER_DRIVERS.contains(&driver) {
        return (Vec::new(), Vec::new());
    }
    match session_url(session_id) {
        Some(url) => args_for(driver, &url),
        None => (Vec::new(), Vec::new()),
    }
}

/// The address for an agent whose protocol takes MCP servers in its own
/// messages (ACP `session/new`). None for a helper's own turn and in tests.
pub(crate) fn mcp_url(session_id: &str) -> Option<String> {
    if cfg!(test) || session_id.contains(ASK_MARK) {
        return None;
    }
    session_url(session_id)
}

/// This chat's address on the local server, with the chat's own secret.
fn session_url(session_id: &str) -> Option<String> {
    let (port, _) = server()?;
    let token = {
        let mut map = session_tokens().lock().unwrap_or_else(|e| e.into_inner());
        let tok = map.get(session_id).cloned().or_else(random_token)?;
        map.insert(session_id.to_string(), tok.clone());
        tok
    };
    Some(format!("http://127.0.0.1:{port}/mcp/{token}/{session_id}"))
}

fn args_for(driver: &str, url: &str) -> (Vec<String>, Vec<String>) {
    match driver {
        "claude" => {
            let config = json!({ "mcpServers": { SERVER: { "type": "http", "url": url } } });
            (Vec::new(), vec!["--mcp-config".into(), config.to_string()])
        }
        // Root-level `-c` overrides, before `app-server`. Codex gives up on a
        // tool after 60 s unless told otherwise; a helper turn takes minutes.
        "codex" => (
            vec![
                "-c".into(),
                format!("mcp_servers.{SERVER}.url={}", json!(url)),
                "-c".into(),
                format!("mcp_servers.{SERVER}.tool_timeout_sec=1800"),
            ],
            Vec::new(),
        ),
        _ => (Vec::new(), Vec::new()),
    }
}

fn read_chunked_body(reader: &mut BufReader<TcpStream>, max_bytes: usize) -> std::io::Result<Result<Vec<u8>, &'static str>> {
    let mut out = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(Err("400 Bad Request"));
        }
        let hex = line.trim().split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(hex, 16) else {
            return Ok(Err("400 Bad Request"));
        };
        if size == 0 {
            // Drain trailing headers until empty line.
            loop {
                let mut trailer = String::new();
                if reader.read_line(&mut trailer)? == 0 || trailer.trim().is_empty() {
                    break;
                }
            }
            return Ok(Ok(out));
        }
        if out.len().saturating_add(size) > max_bytes {
            return Ok(Err("413 Payload Too Large"));
        }
        let mut chunk = vec![0u8; size];
        reader.read_exact(&mut chunk)?;
        out.extend_from_slice(&chunk);
        let mut crlf = String::new();
        reader.read_line(&mut crlf)?;
    }
}

/// One HTTP request on the local address. Only POSTs of JSON-RPC to
/// `/mcp/<token>/<chat>` from this PC (no browser `Origin`) are answered.
fn handle(stream: TcpStream, secret: &str, port: u16) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut out = stream;
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let (mut length, mut chunked, mut host, mut origin) = (0usize, false, String::new(), false);
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header.trim().is_empty() {
            break;
        }
        let Some((name, value)) = header.split_once(':') else { continue };
        match name.trim().to_ascii_lowercase().as_str() {
            "content-length" => length = value.trim().parse().unwrap_or(0),
            "transfer-encoding" => {
                if value.to_ascii_lowercase().contains("chunked") {
                    chunked = true;
                }
            }
            "host" => host = value.trim().to_string(),
            "origin" => origin = true,
            _ => {}
        }
    }
    let local_host = host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}");
    let parsed_path = path.strip_prefix("/mcp/").and_then(|rest| rest.split_once('/'));
    let chat = parsed_path.and_then(|(tok, c)| {
        if !valid_chat(c) {
            return None;
        }
        let expected = session_tokens().lock().unwrap_or_else(|e| e.into_inner()).get(c).cloned();
        let authorized = match expected {
            Some(session_tok) => session_tok == tok,
            None => tok == secret,
        };
        authorized.then_some(c)
    });
    let (Some(chat), true, false) = (chat, local_host, origin) else {
        return respond(&mut out, "404 Not Found", None);
    };
    if method != "POST" {
        return respond(&mut out, "405 Method Not Allowed", None);
    }
    let body = if chunked {
        match read_chunked_body(&mut reader, 1 << 20)? {
            Ok(bytes) => bytes,
            Err(status) => return respond(&mut out, status, None),
        }
    } else {
        if length > 1 << 20 {
            return respond(&mut out, "413 Payload Too Large", None);
        }
        let mut buf = vec![0u8; length];
        reader.read_exact(&mut buf)?;
        buf
    };
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return respond(&mut out, "400 Bad Request", None);
    };
    let chat = chat.to_string();
    let reply = rpc(&request, || tool_list(), |name, args| super::preview::call(&chat, name, args).or_else(|| crate::device::mcp_call(&chat, name, args)));
    match reply {
        Some(reply) => respond(&mut out, "200 OK", Some(&reply)),
        None => respond(&mut out, "202 Accepted", None),
    }
}

fn valid_chat(chat: &str) -> bool {
    !chat.is_empty() && chat.len() <= 128 && chat.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn respond(out: &mut TcpStream, status: &str, body: Option<&Value>) -> std::io::Result<()> {
    let text = body.map(Value::to_string).unwrap_or_default();
    let kind = if body.is_some() { "Content-Type: application/json\r\n" } else { "" };
    write!(out, "HTTP/1.1 {status}\r\n{kind}Content-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len())?;
    out.flush()
}

/// The tools as `tools/list` shows them: side-panel preview tools only
/// (`ask_agent` disabled to comply with provider automation policies).
fn tool_list() -> Vec<Value> {
    let mut tools = super::preview::tools();
    // The Device tab's phones, only once the user let the AI use them.
    tools.extend(crate::device::mcp_tools());
    tools
}

/// Answer one JSON-RPC message. None for a notification (no id).
fn rpc(
    request: &Value,
    tools: impl FnOnce() -> Vec<Value>,
    preview: impl FnOnce(&str, &Value) -> Option<Result<Vec<Value>, String>>,
) -> Option<Value> {
    let id = request.get("id").filter(|id| !id.is_null())?.clone();
    let params = &request["params"];
    let result = match request["method"].as_str().unwrap_or("") {
        "initialize" => json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-03-26"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": SERVER, "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => match preview(params["name"].as_str().unwrap_or(""), &params["arguments"]) {
            Some(Ok(content)) => json!({ "content": content, "isError": false }),
            Some(Err(error)) => json!({ "content": [{ "type": "text", "text": error }], "isError": true }),
            None => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": "Unknown tool" } })),
        },
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

