//! Keeps a web page from steering a Chat-side reply into carrying the user's
//! files out inside an address.
//!
//! Once anything on the PC has been read in a chat, `read_page` may open only
//! an address that appeared exactly in this reply's search results or in the
//! user's own messages. An address the model builds itself (say
//! `https://evil.example/?d=<file text>`) is refused. Before any local read
//! nothing is held back: the page reader does its own checks.
//!
//! Two addresses are the same when they parse to the same thing apart from a
//! fragment and one trailing `/` on the path; a query, port, userinfo or path
//! case makes them different.

use serde_json::Value;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use url::Url;

/// The tools that read the user's PC; a call to any of them marks the chat.
pub const LOCAL_READ_TOOLS: [&str; 5] = ["read_document", "list_folder", "find_files", "view_image", "watch_video"];
pub const REFUSAL: &str = "I can't open new addresses in a chat that has read your files. Paste the link, or start a new chat.";
/// Notes reach every later chat, where this guard starts open again.
pub const NOTE_REFUSAL: &str = "I can't save notes in a chat that has read your files. Start a new chat to save one.";
/// A connector call carries words to another service, as an address does.
pub const CONNECTOR_REFUSAL: &str = "I can't use connectors in a chat that has read your files. Start a new chat to use one.";

pub struct LinkGuard {
    read_local: AtomicBool,
    allowed: Mutex<HashSet<String>>,
}

impl LinkGuard {
    /// `read_local` is the mark saved with the chat; the user's messages seed
    /// the list of addresses `read_page` may open after a local read.
    pub fn new(read_local: bool, user_texts: &[&str]) -> Self {
        let allowed = user_texts.iter().flat_map(|t| urls_in(t)).filter_map(|u| normal(&u)).collect();
        Self { read_local: AtomicBool::new(read_local), allowed: Mutex::new(allowed) }
    }

    /// Lists the address of each result. Only the `url` / `link` values count:
    /// a title or snippet is page-controlled text and never lists anything.
    pub fn note_search_results(&self, result: &Value) {
        let mut found = Vec::new();
        collect_links(result, &mut found);
        self.allowed.lock().unwrap_or_else(|e| e.into_inner()).extend(found.iter().filter_map(|u| normal(u)));
    }

    pub fn note_local_read(&self) {
        self.read_local.store(true, Ordering::SeqCst);
    }

    pub fn read_local(&self) -> bool {
        self.read_local.load(Ordering::SeqCst)
    }

    pub fn allows(&self, url: &str) -> bool {
        if !self.read_local() {
            return true;
        }
        normal(url).is_some_and(|n| self.allowed.lock().unwrap_or_else(|e| e.into_inner()).contains(&n))
    }
}

/// The http(s) addresses in `text`, as written, each once, in order.
pub fn urls_in(text: &str) -> Vec<String> {
    // ASCII lowercasing keeps every byte offset, so offsets in `lower` fit `text`.
    let lower = text.to_ascii_lowercase();
    let (mut out, mut seen, mut pos) = (Vec::new(), HashSet::new(), 0);
    while let Some(off) = lower[pos..].find("http") {
        let start = pos + off;
        let after = &lower[start + 4..];
        let scheme = if after.starts_with("://") { 7 } else if after.starts_with("s://") { 8 } else { 0 };
        if scheme == 0 {
            pos = start + 4;
            continue;
        }
        let end = text[start..].find(|c: char| c.is_whitespace() || "<>\"'`".contains(c)).map_or(text.len(), |n| start + n);
        pos = end;
        let url = trim_tail(&text[start..end]);
        if url.len() > scheme && seen.insert(url) {
            out.push(url.to_string());
        }
    }
    out
}

/// Drops sentence punctuation after an address, and a closing bracket that
/// has no opener inside it (so `Foo_(bar)` keeps its `)`).
fn trim_tail(mut url: &str) -> &str {
    while let Some(c) = url.chars().next_back() {
        let open = match c {
            '.' | ',' | ';' | ':' | '!' | '?' => None,
            ')' => Some('('),
            ']' => Some('['),
            '}' => Some('{'),
            _ => return url,
        };
        if open.is_some_and(|o| url.matches(c).count() <= url.matches(o).count()) {
            return url;
        }
        url = &url[..url.len() - 1];
    }
    url
}

/// Every string under a `url` or `link` key, however deep.
fn collect_links(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Array(items) => items.iter().for_each(|x| collect_links(x, out)),
        Value::Object(map) => {
            for (key, x) in map {
                match x {
                    Value::String(s) if key == "url" || key == "link" => out.push(s.clone()),
                    _ => collect_links(x, out),
                }
            }
        }
        _ => {}
    }
}

/// The form two addresses are compared in: an http(s) address with its
/// fragment and one trailing `/` on the path removed; `None` if it is not one.
pub(crate) fn normal(url: &str) -> Option<String> {
    let mut u = Url::parse(url.trim()).ok().filter(|u| matches!(u.scheme(), "http" | "https"))?;
    u.set_fragment(None);
    if let Some(p) = u.path().strip_suffix('/').filter(|p| !p.is_empty()).map(str::to_string) {
        u.set_path(&p);
    }
    Some(u.into())
}

