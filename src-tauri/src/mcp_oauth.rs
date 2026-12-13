//! "Sign in with …" for hosted connectors: MCP's OAuth flow.
//!
//! A hosted MCP server that wants a sign-in answers 401 and points at its
//! authorization server (RFC 9728 protected-resource metadata, then RFC 8414
//! server metadata). The app registers itself there on the spot (RFC 7591
//! dynamic client registration), opens the sign-in page in the browser, and
//! catches the answer on a one-off address on this PC (RFC 8252 loopback
//! redirect, with PKCE). The tokens go to the credential store like every
//! other connector secret and are refreshed when they run out, so a client
//! signs in once instead of creating and pasting a token.

use anyhow::{anyhow, bail, Context, Result};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How long the browser sign-in may take before the wait gives up.
const SIGN_IN_WAIT: Duration = Duration::from_secs(300);
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// A token this close to running out is refreshed before it is used.
const REFRESH_MARGIN_SECS: u64 = 120;
/// One credential-store entry holds about 2.5 KB on Windows; a long token is
/// kept in parts of this many characters.
const PART_CHARS: usize = 1000;
const PARTS_MARK: &str = "\u{1}parts:";

/// Everything needed to use and renew one connector's sign-in.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Record {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    /// Unix seconds; none when the server did not say.
    #[serde(default)]
    pub expires_at: Option<u64>,
    pub token_endpoint: String,
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
    /// "none", "client_secret_post" or "client_secret_basic".
    pub auth_method: String,
    /// The server address the tokens are for (RFC 8707 `resource`).
    pub resource: String,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn record_key(id: &str) -> String {
    format!("connector.{id}.oauth")
}

// ── Long values in the credential store ──────────────────────────────────────

fn save_long(key: &str, value: &str) -> Result<()> {
    clear_long(key);
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= PART_CHARS {
        return crate::config::save_api_key(key, value);
    }
    let parts: Vec<String> = chars.chunks(PART_CHARS).map(|chunk| chunk.iter().collect()).collect();
    for (index, part) in parts.iter().enumerate() {
        crate::config::save_api_key(&format!("{key}.part{index}"), part)?;
    }
    crate::config::save_api_key(key, &format!("{PARTS_MARK}{}", parts.len()))
}

fn load_long(key: &str) -> Option<String> {
    let head = crate::config::get_api_key(key).ok().flatten()?;
    let Some(count) = head.strip_prefix(PARTS_MARK) else {
        return Some(head);
    };
    let count: usize = count.parse().ok()?;
    let mut value = String::new();
    for index in 0..count {
        value.push_str(&crate::config::get_api_key(&format!("{key}.part{index}")).ok().flatten()?);
    }
    Some(value)
}

fn clear_long(key: &str) {
    if let Some(count) = crate::config::get_api_key(key)
        .ok()
        .flatten()
        .and_then(|head| head.strip_prefix(PARTS_MARK).and_then(|n| n.parse::<usize>().ok()))
    {
        for index in 0..count {
            let _ = crate::config::clear_api_key(&format!("{key}.part{index}"));
        }
    }
    let _ = crate::config::clear_api_key(key);
}

pub fn load(id: &str) -> Option<Record> {
    serde_json::from_str(&load_long(&record_key(id))?).ok()
}

fn save(id: &str, record: &Record) -> Result<()> {
    save_long(&record_key(id), &serde_json::to_string(record)?)
        .context("save the sign-in in the credential store")
}

/// Sign out: the tokens leave the credential store.
pub fn forget(id: &str) {
    clear_long(&record_key(id));
}

pub fn is_signed_in(id: &str) -> bool {
    load(id).is_some()
}

// ── Using the tokens ──────────────────────────────────────────────────────────

fn client() -> Result<reqwest::blocking::Client> {
    Ok(reqwest::blocking::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .user_agent(concat!("HORMACHUELOS/", env!("CARGO_PKG_VERSION")))
        .build()?)
}

/// The token to send now, renewed first when it is about to run out. None
/// when this connector was never signed in (or the renewal was refused).
pub fn access_token(id: &str) -> Option<String> {
    let record = load(id)?;
    let fresh = record.expires_at.is_none_or(|at| at > now_secs() + REFRESH_MARGIN_SECS);
    if fresh || record.refresh_token.is_none() {
        return Some(record.access_token);
    }
    refresh(id).ok()
}

/// Trade the refresh token for a new access token.
pub fn refresh(id: &str) -> Result<String> {
    let record = load(id).ok_or_else(|| anyhow!("not signed in"))?;
    let refresh_token = record.refresh_token.clone().ok_or_else(|| anyhow!("sign in again"))?;
    let mut form = vec![
        ("grant_type".to_string(), "refresh_token".to_string()),
        ("refresh_token".to_string(), refresh_token.clone()),
        ("resource".to_string(), record.resource.clone()),
    ];
    let tokens = token_request(&record, &mut form)?;
    let updated = Record {
        access_token: tokens.access_token,
        // A server that rotates refresh tokens sends a new one; the rest keep theirs.
        refresh_token: tokens.refresh_token.or(Some(refresh_token)),
        expires_at: tokens.expires_in.map(|secs| now_secs() + secs),
        ..record
    };
    save(id, &updated)?;
    Ok(updated.access_token)
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

fn token_request(record: &Record, form: &mut Vec<(String, String)>) -> Result<TokenAnswer> {
    let mut request = client()?.post(&record.token_endpoint).header("Accept", "application/json");
    match record.auth_method.as_str() {
        "client_secret_basic" => {
            request = request.basic_auth(&record.client_id, record.client_secret.as_deref());
        }
        "client_secret_post" => {
            form.push(("client_id".into(), record.client_id.clone()));
            if let Some(secret) = &record.client_secret {
                form.push(("client_secret".into(), secret.clone()));
            }
        }
        _ => form.push(("client_id".into(), record.client_id.clone())),
    }
    let response = request.form(form).send().context("could not reach the sign-in server")?;
    let status = response.status();
    let body = response.text().unwrap_or_default();
    if !status.is_success() {
        bail!("the sign-in server refused (HTTP {status}): {}", body.chars().take(200).collect::<String>());
    }
    serde_json::from_str(&body).context("the sign-in server sent an answer without a token")
}

// ── Finding the sign-in server ────────────────────────────────────────────────

/// `https://host/.well-known/<name>/<path>` then `https://host/.well-known/<name>`:
/// RFC 9728 and RFC 8414 put a path-carrying address's document under the path.
fn well_known(base: &str, name: &str) -> Vec<String> {
    let Ok(parsed) = url::Url::parse(base) else {
        return Vec::new();
    };
    let origin = parsed.origin().ascii_serialization();
    let path = parsed.path().trim_end_matches('/');
    let mut found = Vec::new();
    if !path.is_empty() {
        found.push(format!("{origin}/.well-known/{name}{path}"));
    }
    found.push(format!("{origin}/.well-known/{name}"));
    found
}

/// The `resource_metadata` address a 401's WWW-Authenticate header names.
fn resource_metadata_hint(header: &str) -> Option<String> {
    let at = header.find("resource_metadata=")? + "resource_metadata=".len();
    let rest = &header[at..];
    let value = if let Some(quoted) = rest.strip_prefix('"') {
        quoted.split('"').next()?
    } else {
        rest.split([',', ' ']).next()?
    };
    (!value.is_empty()).then(|| value.to_string())
}

fn get_json(http: &reqwest::blocking::Client, address: &str) -> Option<Value> {
    let response = http.get(address).header("Accept", "application/json").send().ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json().ok()
}

#[derive(Debug)]
struct Server {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    auth_methods: Vec<String>,
    scopes: Vec<String>,
}

fn discover(http: &reqwest::blocking::Client, server_url: &str) -> Result<Server> {
    // An unsigned call: a server that wants a sign-in says where to go.
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": { "name": "HORMACHUELOS", "version": env!("CARGO_PKG_VERSION") } } });
    let hint = http
        .post(server_url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .json(&hello)
        .send()
        .ok()
        .and_then(|response| {
            response
                .headers()
                .get("www-authenticate")
                .and_then(|value| value.to_str().ok())
                .and_then(resource_metadata_hint)
        });
    let resource_doc = hint
        .into_iter()
        .chain(well_known(server_url, "oauth-protected-resource"))
        .find_map(|address| get_json(http, &address));
    let issuer = resource_doc
        .as_ref()
        .and_then(|doc| doc.get("authorization_servers"))
        .and_then(Value::as_array)
        .and_then(|servers| servers.first())
        .and_then(Value::as_str)
        .map(str::to_string)
        // Servers from before RFC 9728 run their own sign-in at their origin.
        .or_else(|| url::Url::parse(server_url).ok().map(|url| url.origin().ascii_serialization()))
        .ok_or_else(|| anyhow!("that address is not a web address"))?;
    let meta = well_known(&issuer, "oauth-authorization-server")
        .into_iter()
        .chain(well_known(&issuer, "openid-configuration"))
        .find_map(|address| get_json(http, &address))
        .ok_or_else(|| anyhow!("this connector does not offer a sign-in - add it with a token instead"))?;
    let text = |key: &str| meta.get(key).and_then(Value::as_str).map(str::to_string);
    let list = |value: Option<&Value>| -> Vec<String> {
        value
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    };
    Ok(Server {
        authorization_endpoint: text("authorization_endpoint")
            .ok_or_else(|| anyhow!("the sign-in server has no sign-in page"))?,
        token_endpoint: text("token_endpoint").ok_or_else(|| anyhow!("the sign-in server has no token address"))?,
        registration_endpoint: text("registration_endpoint"),
        auth_methods: list(meta.get("token_endpoint_auth_methods_supported")),
        scopes: list(resource_doc.as_ref().and_then(|doc| doc.get("scopes_supported"))),
    })
}

/// The way the app proves itself at the token address: none when the server
/// allows a public client, else a secret sent in the form, else in a header.
fn pick_auth_method(supported: &[String]) -> &'static str {
    if supported.is_empty() || supported.iter().any(|method| method == "none") {
        "none"
    } else if supported.iter().any(|method| method == "client_secret_post") {
        "client_secret_post"
    } else {
        "client_secret_basic"
    }
}

struct Registration {
    client_id: String,
    client_secret: Option<String>,
    auth_method: String,
}

fn register(http: &reqwest::blocking::Client, server: &Server, redirect_uri: &str) -> Result<Registration> {
    let endpoint = server
        .registration_endpoint
        .as_deref()
        .ok_or_else(|| anyhow!("this connector only signs in apps it already knows - add it with a token instead"))?;
    let method = pick_auth_method(&server.auth_methods);
    let response = http
        .post(endpoint)
        .header("Accept", "application/json")
        .json(&json!({
            "client_name": "HORMACHUELOS",
            "client_uri": "https://hormachuelos.com",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": method,
        }))
        .send()
        .context("could not reach the sign-in server")?;
    let status = response.status();
    let body: Value = response.json().unwrap_or(Value::Null);
    if !status.is_success() {
        let reason = body
            .get("error_description")
            .or_else(|| body.get("error"))
            .and_then(Value::as_str)
            .unwrap_or("no reason given");
        bail!("the sign-in server would not register the app (HTTP {status}): {reason}");
    }
    let client_id = body
        .get("client_id")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("the sign-in server registered the app without an id"))?
        .to_string();
    let client_secret = body.get("client_secret").and_then(Value::as_str).map(str::to_string);
    // The server may grant another method than the one asked for.
    let auth_method = body
        .get("token_endpoint_auth_method")
        .and_then(Value::as_str)
        .unwrap_or(method)
        .to_string();
    Ok(Registration { client_id, client_secret, auth_method })
}

// ── The browser round trip ────────────────────────────────────────────────────

fn random_text(bytes: usize) -> Result<String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::getrandom(&mut buffer).map_err(|error| anyhow!("no randomness: {error}"))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buffer))
}

fn challenge_for(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Each new sign-in ends any earlier one still waiting on its browser tab.
fn sign_in_generation() -> &'static AtomicU64 {
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    &GENERATION
}

/// Stop waiting on a sign-in the user gave up on.
pub fn cancel_sign_in() {
    sign_in_generation().fetch_add(1, Ordering::SeqCst);
}

/// A sign-in page the shell may open: https, or http on this machine. The
/// address comes from the connector's own metadata, and the Windows shell
/// would run a `file:`, `search-ms:` or `ms-msdt:` link as readily as a page.
fn is_web_page(address: &str) -> bool {
    let Ok(url) = url::Url::parse(address) else { return false };
    match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    }
}

fn open_in_browser(address: &str) -> Result<()> {
    if !is_web_page(address) {
        bail!("this connector's sign-in page is not a web address, so it was not opened");
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // rundll32 hands the address over untouched; `cmd /c start` would cut
        // it at the first & of the query.
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", address])
            .creation_flags(0x0800_0000)
            .spawn()
            .context("could not open the browser")?;
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(address).spawn().context("could not open the browser")?;
    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open").arg(address).spawn().context("could not open the browser")?;
    Ok(())
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>HORMACHUELOS</title><body style=\"font-family:system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#f7f7f8;color:#191a1c\"><div style=\"text-align:center\"><h2 style=\"margin:0 0 8px\">{TITLE}</h2><p style=\"margin:0;color:#5f6368\">{TEXT}</p></div>";

fn answer_browser(mut stream: TcpStream, ok: bool, text: &str) {
    let page = DONE_PAGE
        .replace("{TITLE}", if ok { "Signed in" } else { "Sign-in did not finish" })
        .replace("{TEXT}", &text.replace('<', "&lt;"));
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = stream.flush();
}

/// Wait for the browser to come back to the loopback address with a code.
fn wait_for_code(listener: &TcpListener, state: &str, generation: u64) -> Result<String> {
    listener.set_nonblocking(true)?;
    let deadline = Instant::now() + SIGN_IN_WAIT;
    loop {
        if sign_in_generation().load(Ordering::SeqCst) != generation {
            bail!("sign-in cancelled");
        }
        if Instant::now() > deadline {
            bail!("the sign-in was not finished in the browser within 5 minutes - try again");
        }
        let (stream, _) = match listener.accept() {
            Ok(pair) => pair,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(150));
                continue;
            }
            Err(error) => return Err(error.into()),
        };
        stream.set_nonblocking(false)?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut line = String::new();
        let _ = BufReader::new(&stream).read_line(&mut line);
        let target = line.split_whitespace().nth(1).unwrap_or("");
        let Ok(address) = url::Url::parse(&format!("http://127.0.0.1{target}")) else {
            continue;
        };
        if address.path() != "/callback" {
            // A favicon or a stray visit: not the answer.
            answer_browser(stream, false, "Waiting for the sign-in.");
            continue;
        }
        let query: std::collections::HashMap<String, String> = address.query_pairs().into_owned().collect();
        if query.get("state").map(String::as_str) != Some(state) {
            answer_browser(stream, false, "This sign-in link is out of date. Start it again from HORMACHUELOS.");
            continue;
        }
        if let Some(error) = query.get("error") {
            let why = query.get("error_description").cloned().unwrap_or_else(|| error.clone());
            answer_browser(stream, false, &format!("{why}. You can close this tab."));
            bail!("the sign-in was refused: {why}");
        }
        let Some(code) = query.get("code").cloned() else {
            answer_browser(stream, false, "No sign-in code came back. Start it again from HORMACHUELOS.");
            bail!("no sign-in code came back");
        };
        answer_browser(stream, true, "You can close this tab and go back to HORMACHUELOS.");
        return Ok(code);
    }
}

/// The whole sign-in for one connector: find its sign-in server, register,
/// send the user to the browser, and keep the tokens. Blocks until the user
/// finishes (or five minutes pass).
pub fn sign_in(id: &str, server_url: &str) -> Result<()> {
    let generation = sign_in_generation().fetch_add(1, Ordering::SeqCst) + 1;
    let http = client()?;
    let server = discover(&http, server_url)?;
    let listener = TcpListener::bind("127.0.0.1:0").context("could not open the sign-in return address")?;
    let redirect_uri = format!("http://127.0.0.1:{}/callback", listener.local_addr()?.port());
    let registration = register(&http, &server, &redirect_uri)?;
    let verifier = random_text(32)?;
    let state = random_text(16)?;
    let mut params = vec![
        ("response_type", "code".to_string()),
        ("client_id", registration.client_id.clone()),
        ("redirect_uri", redirect_uri.clone()),
        ("code_challenge", challenge_for(&verifier)),
        ("code_challenge_method", "S256".to_string()),
        ("state", state.clone()),
        ("resource", server_url.to_string()),
    ];
    if !server.scopes.is_empty() {
        params.push(("scope", server.scopes.join(" ")));
    }
    let page = url::Url::parse_with_params(&server.authorization_endpoint, &params)
        .context("the sign-in server's page address is not valid")?;
    open_in_browser(page.as_str())?;
    let code = wait_for_code(&listener, &state, generation)?;
    let pending = Record {
        access_token: String::new(),
        refresh_token: None,
        expires_at: None,
        token_endpoint: server.token_endpoint,
        client_id: registration.client_id,
        client_secret: registration.client_secret,
        auth_method: registration.auth_method,
        resource: server_url.to_string(),
    };
    let mut form = vec![
        ("grant_type".to_string(), "authorization_code".to_string()),
        ("code".to_string(), code),
        ("redirect_uri".to_string(), redirect_uri),
        ("code_verifier".to_string(), verifier),
        ("resource".to_string(), server_url.to_string()),
    ];
    let tokens = token_request(&pending, &mut form)?;
    save(
        id,
        &Record {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: tokens.expires_in.map(|secs| now_secs() + secs),
            ..pending
        },
    )
}



