//! The reader behind the Chat side's `read_page` tool: one web page, or one
//! PDF on the web, as text, cut into pages the model asks for one at a time.
//!
//! The address is chosen by the model, and the model can be steered by any page
//! it has read, so this is a security boundary: it only ever connects to a
//! public internet address. [`check_host`] judges the address (a number is
//! judged as it stands, a name by every address it resolves to), and the
//! connection is pinned to the address that was checked, so a name that answers
//! differently a moment later (DNS rebinding) is not followed. Redirects are
//! followed here, by hand, and every hop is checked again. No system proxy is
//! used: a proxy would resolve the name itself and so defeat the pin.
//!
//! shortcut: the text of a page is one run of words (`html_text` collapses all
//! whitespace, so there are no paragraph breaks and no link addresses); a page
//! that builds its text with JavaScript reads as empty; only the first checked
//! address of a name is tried; and a menu, header or footer nested inside an
//! article is dropped with the rest. Upgrade if people hit them.

use std::io::{self, Read};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::{Host, Url};

use crate::documents::{self, PdfRead};
use crate::websearch::{decode_entities, html_text};

/// The most of a page that is read; the rest is left on the wire.
pub const MAX_BYTES: usize = 5 * 1024 * 1024;
/// One wall-clock deadline for the whole read: the name lookups, every hop and
/// every body end by it, whatever the server is doing (see `within`). It does
/// not cover the PDF reader, which has a limit of its own after the fetch.
pub const TIMEOUT_SECS: u64 = 20;
pub const MAX_REDIRECTS: usize = 5;

const NOT_WEB: &str = "Only http and https pages can be read.";
const NOT_PUBLIC: &str = "Only public web pages can be read.";
const NOT_FOUND: &str = "I couldn't find that web address.";
const BAD_ADDRESS: &str = "That doesn't look like a web address; it should start with http:// or https://.";
const BAD_REDIRECT: &str = "That page sent me to an address I can't use.";
const TOO_MANY: &str = "That page sent me around too many times.";
const SLOW: &str = "That page took too long to load.";
const STOPPED: &str = "Stopped.";
const NOT_A_PAGE: &str = "That address isn't a page I can read.";
// Both of these say "5 MB": keep them in step with MAX_BYTES.
const PDF_TOO_BIG: &str = "That PDF is over 5 MB, too big to read.";
const CUT_NOTE: &str = "\n\n[This page was longer than 5 MB; the rest was not read.]";

/// An ordinary browser agent: plenty of sites refuse anything else. The search
/// uses the same one.
const AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                     (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const ACCEPT: &str = "text/html,application/xhtml+xml,application/pdf;q=0.9,text/plain;q=0.8,*/*;q=0.1";

/// What one hop of the fetch brought back.
struct Reply {
    status: u16,
    location: Option<String>,
    content_type: Option<String>,
    /// Read only when the status is a success, and only up to `MAX_BYTES`.
    body: Vec<u8>,
    /// There was more body than `MAX_BYTES`, and `body` stops short.
    cut: bool,
}

// ---- which addresses may be reached ----

/// Whether an address is on the public internet: global unicast, and nothing
/// that is private, shared, loopback, link-local (cloud metadata lives at
/// 169.254.169.254), multicast, reserved or documentation. An IPv4 address
/// carried inside an IPv6 one is judged as the IPv4 address it carries.
///
/// This is written with plain octet checks because the standard library's
/// `is_global` is not stable.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => public_v6(ip),
    }
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(a == 0                                           // 0.0.0.0/8, "this network", and 0.0.0.0 itself
        || a == 10                                     // 10/8
        || a == 127                                    // loopback
        || (a == 100 && (b & 0xc0) == 64)              // 100.64/10, shared address space
        || (a == 169 && b == 254)                      // link-local
        || (a == 172 && (b & 0xf0) == 16)              // 172.16/12
        || (a == 192 && b == 168)                      // 192.168/16
        || (a == 192 && b == 0 && (c == 0 || c == 2))  // 192.0.0/24 protocol, 192.0.2/24 documentation
        || (a == 198 && (b & 0xfe) == 18)              // 198.18/15, benchmarking
        || (a == 198 && b == 51 && c == 100)           // documentation
        || (a == 203 && b == 0 && c == 113)            // documentation
        || a >= 224) // multicast 224/4, reserved 240/4, broadcast
}

fn public_v6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    let v4 = |high: u16, low: u16| Ipv4Addr::new((high >> 8) as u8, high as u8, (low >> 8) as u8, low as u8);
    let zero = |range: std::ops::Range<usize>| s[range].iter().all(|&part| part == 0);
    // The IPv4 inside is what is reached: ::ffff:a.b.c.d (mapped), ::a.b.c.d
    // (compatible, which is also :: and ::1), 64:ff9b::a.b.c.d (NAT64).
    if (zero(0..5) && s[5] == 0xffff) || zero(0..6) || (s[0] == 0x64 && s[1] == 0xff9b && zero(2..6)) {
        return public_v4(v4(s[6], s[7]));
    }
    // 6to4 is a tunnel to the IPv4 address in it, and a PC with a 6to4
    // adapter would send 2002:c0a8:101:: to 192.168.1.1.
    if s[0] == 0x2002 {
        return public_v4(v4(s[1], s[2]));
    }
    // Only 2000::/3 is global unicast. That leaves out unique-local (fc00::/7),
    // link-local (fe80::/10), site-local (fec0::/10) and multicast (ff00::/8).
    if s[0] & 0xe000 != 0x2000 {
        return false;
    }
    !((s[0] == 0x2001 && (s[1] < 0x200 || s[1] == 0x0db8)) // 2001::/23 protocol assignments (Teredo, benchmarking), 2001:db8::/32 documentation
        || (s[0] == 0x3fff && s[1] < 0x1000)) // 3fff::/20 documentation
}

/// A name only the network inside uses: `localhost`, `.localhost`, `.local`,
/// `.internal`, `.lan`, and any one-word name (`intranet`, `printer`), with or
/// without a trailing dot. These are refused for their name, before anything
/// is looked up.
fn public_name(name: &str) -> bool {
    let name = name.trim_end_matches('.');
    name.contains('.') && !(name.ends_with(".localhost") || name.ends_with(".local") || name.ends_with(".internal") || name.ends_with(".lan"))
}

/// Whether this address may be fetched, and the address to connect to. The
/// scheme must be http or https; an address typed as numbers (`2130706433`,
/// `0x7f.1`, `[::ffff:7f00:1]` all arrive here as the IP they stand for) is
/// judged as it stands, without asking `resolve`; a name is refused for its
/// name, or if `resolve` finds nothing or any address that is not public. The
/// first address is the one to connect to, and the caller must connect to
/// exactly that address: asking again would let the name answer differently.
pub fn check_host(
    url: &Url,
    resolve: &dyn Fn(&str, u16) -> io::Result<Vec<IpAddr>>,
) -> Result<SocketAddr, &'static str> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(NOT_WEB);
    }
    let port = url.port_or_known_default().ok_or(NOT_PUBLIC)?;
    let ip = match url.host().ok_or(NOT_PUBLIC)? {
        Host::Ipv4(ip) => IpAddr::V4(ip),
        Host::Ipv6(ip) => IpAddr::V6(ip),
        Host::Domain(name) => {
            if !public_name(name) {
                return Err(NOT_PUBLIC);
            }
            let found = resolve(name, port).map_err(|error| if error.kind() == io::ErrorKind::TimedOut { SLOW } else { NOT_FOUND })?;
            if !found.iter().all(|ip| is_public(*ip)) {
                return Err(NOT_PUBLIC);
            }
            *found.first().ok_or(NOT_PUBLIC)?
        }
    };
    if !is_public(ip) {
        return Err(NOT_PUBLIC);
    }
    Ok(SocketAddr::new(ip, port))
}

// ---- a page as text ----

/// Tags that start a new line of text. `html_text` joins what is between tags
/// without a space, so without these `<p>One</p><p>Two</p>` would read "OneTwo".
const BREAKS: &[&str] = &[
    "p", "div", "br", "hr", "li", "ul", "ol", "dl", "dt", "dd", "tr", "td", "th", "table", "h1", "h2", "h3", "h4", "h5", "h6", "section",
    "article", "main", "aside", "blockquote", "pre", "figure", "figcaption", "form", "details", "summary",
];
/// Blocks that are not the page's text, dropped with what is in them.
const DROPPED: &[&str] = &["script", "style", "nav", "header", "footer", "noscript", "title"];
/// Of those, the ones that run to the end of the page when they are never
/// closed, as in a browser (a page cut at the size limit can end inside a
/// script). A menu that is never closed loses only its tag.
const RAW: &[&str] = &["script", "style"];

/// The title and the readable text of an HTML page: no scripts, styles, menus,
/// headers, footers, comments or tags, entities decoded, words in one run.
pub fn readable(html: &str) -> (Option<String>, String) {
    // Matching is done on an ASCII-lowercase copy, which has the same byte
    // offsets as the page (other characters are left alone).
    let lower = html.to_ascii_lowercase();
    (title_of(html, &lower), html_text(&without_furniture(html, &lower)))
}

/// Whether `tag`, which starts at a `<`, opens an element called `name`.
fn opens(tag: &str, name: &str) -> bool {
    let after = &tag.as_bytes()[1..];
    after.starts_with(name.as_bytes()) && matches!(after.get(name.len()), None | Some(b' ' | b'\t' | b'\n' | b'\r' | b'\x0c' | b'/' | b'>'))
}

fn title_of(html: &str, lower: &str) -> Option<String> {
    let open = lower.match_indices('<').find(|(at, _)| opens(&lower[*at..], "title"))?.0;
    let start = open + lower[open..].find('>')? + 1;
    let end = start + lower[start..].find("</title")?;
    Some(html_text(&html[start..end])).filter(|title| !title.is_empty())
}

/// Where a page says it came from: who wrote it, when, and on which site. Each
/// is as the page writes it (a date is not reshaped); a page that says nothing
/// has no authors and no date or site.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PageMeta {
    pub authors: Vec<String>,
    pub date: Option<String>,
    pub site: Option<String>,
}

/// Most characters of one author, a date, a site name or a title that are kept. This
/// rides in front of the text in what the model is given, which keeps only the start and the
/// end of a long reply, so a page could push its own text out of it.
pub const META_CHARS: usize = 300;

/// Most authors kept: the first 19 and the last, as a References list shows 20 or more.
const MAX_AUTHORS: usize = 20;

/// Most attributes kept of one tag; the scan still goes on to the tag's end.
const MAX_ATTRIBUTES: usize = 50;

/// The text up to `max` characters, cut between characters.
pub fn cut_chars(text: &str, max: usize) -> &str {
    text.char_indices().nth(max).map_or(text, |(end, _)| &text[..end])
}

/// A name, date or title on one line (a newline in a PDF's title would start a heading or a
/// list in the References), cut to `META_CHARS`; `None` when nothing is left.
fn one_line(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(cut_chars(&line, META_CHARS).trim_end().to_string()).filter(|line| !line.is_empty())
}

impl PageMeta {
    /// Every name, date and site on one line and cut to `META_CHARS`, and no more than
    /// `MAX_AUTHORS` authors.
    fn capped(self) -> PageMeta {
        let mut authors = self.authors;
        if authors.len() > MAX_AUTHORS {
            let last = authors.pop().unwrap_or_default();
            authors.truncate(MAX_AUTHORS - 1);
            authors.push(last);
        }
        PageMeta {
            authors: authors.iter().filter_map(|author| one_line(author)).collect(),
            date: self.date.as_deref().and_then(one_line),
            site: self.site.as_deref().and_then(one_line),
        }
    }
}

/// The attributes of a tag (at most `MAX_ATTRIBUTES` of them), from the text after its name, with names in
/// lowercase and values as written; and where the tag ends, just after its `>`
/// (the end of the text for a tag that is cut off). A `>` inside quotes does not end it.
fn attributes(rest: &str) -> (Vec<(String, String)>, usize) {
    let bytes = rest.as_bytes();
    let (mut at, mut found) = (0, Vec::new());
    loop {
        while at < bytes.len() && (bytes[at].is_ascii_whitespace() || bytes[at] == b'/') {
            at += 1;
        }
        if at >= bytes.len() {
            return (found, bytes.len());
        }
        if bytes[at] == b'>' {
            return (found, at + 1);
        }
        // Here is a name, or a "=" with no name: either way it moves on.
        let start = at;
        while at < bytes.len() && !bytes[at].is_ascii_whitespace() && !matches!(bytes[at], b'=' | b'>' | b'/') {
            at += 1;
        }
        let name = rest[start..at].to_ascii_lowercase();
        while at < bytes.len() && bytes[at].is_ascii_whitespace() {
            at += 1;
        }
        let mut value = "";
        if bytes.get(at) == Some(&b'=') {
            at += 1;
            while at < bytes.len() && bytes[at].is_ascii_whitespace() {
                at += 1;
            }
            let (from, until) = match bytes.get(at) {
                Some(&quote @ (b'"' | b'\'')) => {
                    let from = at + 1;
                    let until = rest[from..].find(quote as char).map_or(bytes.len(), |end| from + end);
                    at = (until + 1).min(bytes.len());
                    (from, until)
                }
                _ => {
                    let from = at;
                    while at < bytes.len() && !bytes[at].is_ascii_whitespace() && bytes[at] != b'>' {
                        at += 1;
                    }
                    (from, at)
                }
            };
            value = &rest[from..until];
        }
        if found.len() < MAX_ATTRIBUTES {
            found.push((name, value.to_string()));
        }
    }
}

/// A name, date or title as a reader sees it: words in one run, and nothing
/// when it is empty or is a web address (`article:author` is often a profile link).
fn clean(text: &str) -> Option<String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let address = Url::parse(&text).is_ok_and(|url| matches!(url.scheme(), "http" | "https"));
    Some(text).filter(|text| !text.is_empty() && !address)
}

/// The objects in one JSON-LD block: the block itself, each of a list, and
/// each of a `@graph`.
fn ld_objects(block: &Value) -> Vec<&Value> {
    match block {
        Value::Array(list) => list.iter().flat_map(ld_objects).collect(),
        Value::Object(map) => std::iter::once(block).chain(map.get("@graph").into_iter().flat_map(ld_objects)).collect(),
        _ => Vec::new(),
    }
}

/// The names in a JSON-LD value that is a string, an object with a `name`, or a list of those.
fn ld_names(value: &Value) -> Vec<String> {
    match value {
        Value::String(text) => clean(text).into_iter().collect(),
        Value::Object(map) => map.get("name").map(ld_names).unwrap_or_default(),
        Value::Array(list) => list.iter().flat_map(ld_names).collect(),
        _ => Vec::new(),
    }
}

/// The authors, date and site name a page's `<meta>` tags and JSON-LD give. For
/// each, the first source that has one wins: the citation tags, then JSON-LD,
/// then the general tags (the order is in the lists at the end).
fn meta_of(html: &str) -> PageMeta {
    let lower = html.to_ascii_lowercase();
    let mut metas: Vec<(String, String)> = Vec::new(); // (name or property, content), in page order
    let mut blocks: Vec<Value> = Vec::new(); // JSON-LD that parsed
    let mut done = 0; // everything before this is dealt with
    // Every tag is read once and the scan goes on after it, so a page made of
    // tags that never close costs one pass and not one per tag.
    while let Some(found) = lower[done..].find('<') {
        let open = done + found;
        let tag = &lower[open..];
        done = open + 1;
        if tag.starts_with("<!--") {
            done = tag.find("-->").map_or(lower.len(), |end| open + end + 3);
        } else if opens(tag, "meta") {
            let (attrs, end) = attributes(&html[open + "<meta".len()..]);
            done = open + "<meta".len() + end;
            let attr = |name: &str| attrs.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str());
            if let Some(content) = attr("content") {
                for key in ["name", "property"] {
                    if let Some(key) = attr(key) {
                        metas.push((key.trim().to_ascii_lowercase(), decode_entities(content)));
                    }
                }
            }
        } else if opens(tag, "script") {
            let (attrs, end) = attributes(&html[open + "<script".len()..]);
            let body = open + "<script".len() + end;
            // A script that never ends takes the rest of the page, as in a browser.
            done = lower[body..].find("</script").map_or(lower.len(), |close| body + close);
            if attrs.iter().any(|(key, value)| key == "type" && value.to_ascii_lowercase().contains("ld+json")) {
                blocks.extend(serde_json::from_str(&html[body..done]).ok());
            }
        }
    }
    let meta = |key: &str| -> Vec<String> { metas.iter().filter(|(name, _)| name == key).filter_map(|(_, value)| clean(value)).collect() };
    let ld = |key: &str| -> Vec<String> {
        let nodes = blocks.iter().flat_map(ld_objects);
        nodes.filter_map(|node| node.get(key)).map(ld_names).find(|names| !names.is_empty()).unwrap_or_default()
    };
    PageMeta {
        authors: [meta("citation_author"), ld("author"), meta("article:author"), meta("author")]
            .into_iter()
            .find(|names| !names.is_empty())
            .unwrap_or_default(),
        date: [
            meta("citation_publication_date"),
            meta("citation_date"),
            meta("article:published_time"),
            ld("datePublished"),
            meta("date"),
            meta("dc.date"),
        ]
        .into_iter()
        .find_map(|dates| dates.into_iter().next()),
        site: [meta("og:site_name"), ld("publisher"), meta("citation_journal_title")].into_iter().find_map(|sites| sites.into_iter().next()),
    }
    .capped()
}

fn without_furniture(html: &str, lower: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut done = 0; // everything before this is dealt with
    // Names that have no closing tag anywhere after this point. Without this, a
    // page of a million `<nav>` and no `</nav>` would search to its end a million times.
    let mut unclosed: Vec<&str> = Vec::new();
    while let Some(found) = lower[done..].find('<') {
        let open = done + found;
        out.push_str(&html[done..open]);
        let tag = &lower[open..];
        if tag.starts_with("<!--") {
            done = tag.find("-->").map_or(lower.len(), |end| open + end + 3);
        } else if let Some(name) = DROPPED.iter().copied().find(|name| opens(tag, name)) {
            let after_tag = tag.find('>').map_or(lower.len(), |end| open + end + 1);
            let close = if unclosed.contains(&name) { None } else { lower[after_tag..].find(&format!("</{name}")) };
            done = match close {
                Some(close) => {
                    let close = after_tag + close;
                    lower[close..].find('>').map_or(lower.len(), |end| close + end + 1)
                }
                None => {
                    if !unclosed.contains(&name) {
                        unclosed.push(name);
                    }
                    if RAW.contains(&name) {
                        lower.len()
                    } else {
                        after_tag
                    }
                }
            };
        } else {
            let name = tag[1..].trim_start_matches('/');
            let name = &name[..name.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(name.len())];
            if BREAKS.contains(&name) {
                out.push('\n');
            }
            out.push('<');
            done = open + 1;
        }
    }
    out.push_str(&html[done..]);
    out
}

// ---- the bytes of a page as text ----

/// "text/html; charset=utf-8" as "text/html".
fn media_type(content_type: &str) -> String {
    content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase()
}

/// The charset the header names.
fn named_charset(content_type: &str) -> Option<&'static Encoding> {
    for param in content_type.split(';').skip(1) {
        if let Some((key, value)) = param.split_once('=') {
            if key.trim().eq_ignore_ascii_case("charset") {
                return Encoding::for_label(value.trim().trim_matches(['"', '\'']).as_bytes());
            }
        }
    }
    None
}

/// The charset a page names for itself, in `<meta charset=..>` or
/// `<meta http-equiv=.. content="..; charset=..">` near its top.
fn charset_in_page(body: &[u8]) -> Option<&'static Encoding> {
    let top = String::from_utf8_lossy(&body[..body.len().min(1024)]).to_ascii_lowercase();
    let at = top.find("charset")? + "charset".len();
    let rest = top[at..].trim_start().strip_prefix('=')?.trim_start().trim_start_matches(['"', '\'']);
    let label: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.')).collect();
    let found = Encoding::for_label(label.as_bytes())?;
    // A page that can be searched for its own charset is not UTF-16.
    Some(if found == UTF_16LE || found == UTF_16BE { UTF_8 } else { found })
}

/// The body as text, in the charset the header names; failing that (for a
/// page) the one the page names; failing that UTF-8. A byte that does not fit
/// becomes "\u{fffd}" and does not stop the read.
fn decode(body: &[u8], content_type: &str, html: bool) -> String {
    let encoding = named_charset(content_type)
        .or_else(|| if html { charset_in_page(body) } else { None })
        .unwrap_or(UTF_8);
    encoding.decode(body).0.into_owned()
}

/// The title, text and `PageMeta` of what came back, by what it is. A server's
/// word for it is trusted for pages; a PDF is also found by its first bytes,
/// because many servers send one as `application/octet-stream`.
fn text_of(reply: &Reply, pdf: fn(&[u8]) -> Result<PdfRead, String>) -> Result<(Option<String>, String, PageMeta)> {
    let content_type = reply.content_type.as_deref().unwrap_or("");
    let kind = media_type(content_type);
    if reply.body.starts_with(b"%PDF-") || kind == "application/pdf" {
        // A PDF's index is at its end, so half of one is not a smaller PDF.
        if reply.cut {
            bail!(PDF_TOO_BIG);
        }
        // The Info dictionary is whatever the file's maker wrote: one line each, and no longer than a page's own names.
        return pdf(&reply.body)
            .map(|read| (read.title.as_deref().and_then(one_line), read.text, read.meta.capped()))
            .map_err(|sentence| anyhow!(sentence));
    }
    match kind.as_str() {
        "text/html" | "application/xhtml+xml" => {
            let html = decode(&reply.body, content_type, true);
            let (title, text) = readable(&html);
            Ok((title, text, meta_of(&html)))
        }
        other if other.starts_with("text/") => Ok((None, decode(&reply.body, content_type, false), PageMeta::default())),
        _ => bail!(NOT_A_PAGE),
    }
}

// ---- the fetch ----

/// Fetch one page and give it as text, a piece at a time.
///
/// `args` is `{"url": string, "offset"?: number}`; `offset` is a character
/// offset into the page's text, 0 when it is not given. The answer is
/// `{"url", "title", "text", "authors", "date", "site", "offset", "more"}`: `url`
/// is the address after redirects, `title` is a string or null, `text` is up to
/// `PAGE_CHARS` characters from `offset`, `authors` is a list of names (empty
/// when the page names none), `date` and `site` are what the page says about
/// its date and its site (a string or null; a PDF has a date but no site), and
/// `more` is how many characters are left after the text. A PDF's `title` is
/// the one in its Info dictionary. A page longer than `MAX_BYTES` is read up
/// to that and its text ends with a line saying so; a PDF that long is refused.
///
/// Everything wrong is an `Err` with a plain sentence. `cancel` ends it with
/// "Stopped." within a fraction of a second, and a fetch still going after
/// `TIMEOUT_SECS` ends with "That page took too long to load."
///
/// This blocks: `reqwest::blocking`, a name lookup, and up to 20 more seconds
/// when the address is a PDF. Call it from a blocking thread (`spawn_blocking`),
/// never from inside the async runtime.
pub fn run(args: &Value, cancel: &AtomicBool) -> Result<Value> {
    let deadline = Instant::now() + Duration::from_secs(TIMEOUT_SECS);
    read(
        args,
        cancel,
        &|name, port| lookup(name, port, deadline, cancel),
        &|url, addr| fetch(url, addr, deadline, cancel),
        documents::pdf_read,
    )
}

/// `run` with the name lookup, the fetch of one hop and the PDF reader passed
/// in, so the redirects, the checks and the paging can be tried without a
/// network (and without starting the PDF helper).
fn read(
    args: &Value,
    cancel: &AtomicBool,
    resolve: &dyn Fn(&str, u16) -> io::Result<Vec<IpAddr>>,
    get: &dyn Fn(&Url, SocketAddr) -> Result<Reply>,
    pdf: fn(&[u8]) -> Result<PdfRead, String>,
) -> Result<Value> {
    let address = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|address| !address.is_empty())
        .ok_or_else(|| anyhow!("missing string argument 'url'"))?;
    let offset = args.get("offset").and_then(Value::as_u64).map_or(0, |offset| usize::try_from(offset).unwrap_or(usize::MAX));
    let start = Url::parse(address).map_err(|_| anyhow!(BAD_ADDRESS))?;
    let (url, reply) = load(start, cancel, resolve, get)?;
    if !(200..300).contains(&reply.status) {
        bail!("That page didn't load: the site answered {}.", reply.status);
    }
    let (title, mut text, meta) = text_of(&reply, pdf)?;
    if reply.cut {
        text.push_str(CUT_NOTE);
    }
    let (page, more) = documents::page(&text, offset);
    let (authors, date, site) = (meta.authors, meta.date, meta.site);
    Ok(json!({ "url": url.as_str(), "title": title, "text": page, "authors": authors, "date": date, "site": site, "offset": offset, "more": more }))
}

/// Follow the address and its redirects, up to `MAX_REDIRECTS`, to the reply
/// that is not a redirect. Every hop, the first included, is checked on its own
/// and fetched at the address that was checked.
fn load(
    start: Url,
    cancel: &AtomicBool,
    resolve: &dyn Fn(&str, u16) -> io::Result<Vec<IpAddr>>,
    get: &dyn Fn(&Url, SocketAddr) -> Result<Reply>,
) -> Result<(Url, Reply)> {
    let mut url = start;
    let mut redirects = 0;
    loop {
        if cancel.load(Ordering::Relaxed) {
            bail!(STOPPED);
        }
        let addr = check_host(&url, resolve).map_err(|refusal| anyhow!(if cancel.load(Ordering::Relaxed) { STOPPED } else { refusal }))?;
        let reply = get(&url, addr)?;
        let redirect = reply.location.as_deref().filter(|_| matches!(reply.status, 301 | 302 | 303 | 307 | 308));
        let Some(location) = redirect else {
            return Ok((url, reply));
        };
        if redirects == MAX_REDIRECTS {
            bail!(TOO_MANY);
        }
        redirects += 1;
        url = url.join(location).map_err(|_| anyhow!(BAD_REDIRECT))?;
    }
}

/// How often a wait looks at Stop and the clock.
const TURN: Duration = Duration::from_millis(100);

/// Run `work` on a thread of its own and wait for what it returns, in short
/// turns, until `deadline` or Stop. The limit is the wall clock's, and does not
/// depend on `work` noticing it: a name lookup cannot be interrupted, and
/// reqwest's blocking timeout is per call, not per request (it bounds the send,
/// then gives every read of the body the same time again, so a server that
/// sends a byte before each one holds a request for twice as long, or longer,
/// and Stop is not heard while a read is blocked).
///
/// Errors: `Interrupted` for Stop and `TimedOut` for the deadline, both with
/// their plain sentence, and `Other` if `work` panicked. Nothing is started when
/// either has already happened. `work` is given a flag that is set when it is
/// given up on, so that it can stop early; if it is blocked it is left to end by
/// itself (reqwest's own timeout is at most one `TIMEOUT_SECS` away), and its
/// answer is dropped.
fn within<T: Send + 'static>(
    deadline: Instant,
    cancel: &AtomicBool,
    work: impl FnOnce(&AtomicBool) -> T + Send + 'static,
) -> io::Result<T> {
    let ended = || {
        if cancel.load(Ordering::Relaxed) {
            Some(io::Error::new(io::ErrorKind::Interrupted, STOPPED))
        } else if Instant::now() >= deadline {
            Some(io::Error::new(io::ErrorKind::TimedOut, SLOW))
        } else {
            None
        }
    };
    if let Some(error) = ended() {
        return Err(error);
    }
    let (send, receive) = mpsc::channel();
    let gone = Arc::new(AtomicBool::new(false));
    let heard = Arc::clone(&gone);
    thread::spawn(move || {
        let _ = send.send(work(&heard));
    });
    loop {
        let wait = deadline.saturating_duration_since(Instant::now()).min(TURN);
        match receive.recv_timeout(wait) {
            Ok(done) => return Ok(done),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Some(error) = ended() {
                    gone.store(true, Ordering::Relaxed);
                    return Err(error);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(io::Error::other("the work ended without an answer")),
        }
    }
}

/// Look a name up, within the deadline and Stop (see `within`: the lookup is the
/// system's and cannot be interrupted).
fn lookup(name: &str, port: u16, deadline: Instant, cancel: &AtomicBool) -> io::Result<Vec<IpAddr>> {
    let name = name.to_string();
    within(deadline, cancel, move |_| (name.as_str(), port).to_socket_addrs().map(|found| found.map(|addr| addr.ip()).collect()))?
}

/// One request, within the deadline and Stop (see `within`).
fn fetch(url: &Url, addr: SocketAddr, deadline: Instant, cancel: &AtomicBool) -> Result<Reply> {
    fetch_via(url, addr, deadline, cancel, fetch_now)
}

/// `fetch` with the request itself passed in, so a test can hand it one that
/// stalls and does not look at the clock or at Stop.
fn fetch_via(
    url: &Url,
    addr: SocketAddr,
    deadline: Instant,
    cancel: &AtomicBool,
    get: fn(Url, SocketAddr, Instant, &AtomicBool) -> Result<Reply>,
) -> Result<Reply> {
    let url = url.clone();
    within(deadline, cancel, move |gone| get(url, addr, deadline, gone)).map_err(|error| {
        anyhow!(match error.kind() {
            io::ErrorKind::Interrupted => STOPPED,
            io::ErrorKind::TimedOut => SLOW,
            _ => "I couldn't load that page.",
        })
    })?
}

/// One request, to the address that was checked. The client is built for this
/// one hop: it follows no redirect (the caller does, and checks), uses no proxy
/// (a proxy would look the name up itself), and for a name is told which
/// address that name is, so nothing is looked up again. `gone` is set when the
/// caller has stopped waiting; the body is then no longer read.
fn fetch_now(url: Url, addr: SocketAddr, deadline: Instant, gone: &AtomicBool) -> Result<Reply> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        bail!(SLOW);
    }
    let mut builder = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(left)
        .user_agent(AGENT);
    if let Some(Host::Domain(name)) = url.host() {
        builder = builder.resolve(name, addr);
    }
    let client = builder.build().map_err(|_| anyhow!("I couldn't start the web request."))?;
    let mut response = client
        .get(url.clone())
        .header(reqwest::header::ACCEPT, ACCEPT)
        .send()
        .map_err(|error| anyhow!(if error.is_timeout() { SLOW } else if error.is_connect() { "I couldn't connect to that site." } else { "I couldn't load that page." }))?;

    let status = response.status();
    let header = |name| response.headers().get(name).map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned());
    let location = header(reqwest::header::LOCATION);
    let content_type = header(reqwest::header::CONTENT_TYPE);

    // Only a page that arrived is read; a redirect or an error has no body worth the time.
    let mut body = Vec::new();
    let mut cut = false;
    if status.is_success() {
        let mut chunk = vec![0u8; 64 * 1024];
        loop {
            if gone.load(Ordering::Relaxed) {
                bail!(STOPPED);
            }
            if Instant::now() >= deadline {
                bail!(SLOW);
            }
            // The client's own timeout ends a stalled read, as an error that
            // is not marked as one: past the deadline, that is what it is.
            let got = response.read(&mut chunk).map_err(|error| {
                anyhow!(if error.kind() == io::ErrorKind::TimedOut || Instant::now() >= deadline { SLOW } else { "The page stopped loading partway." })
            })?;
            if got == 0 {
                break;
            }
            let room = MAX_BYTES - body.len();
            if got > room {
                body.extend_from_slice(&chunk[..room]);
                cut = true;
                break;
            }
            body.extend_from_slice(&chunk[..got]);
        }
    }
    Ok(Reply { status: status.as_u16(), location, content_type, body, cut })
}

