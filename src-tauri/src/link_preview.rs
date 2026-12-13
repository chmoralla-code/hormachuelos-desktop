//! The picture and title behind a link pasted into the /boost card, so the
//! customer sees the post, video or profile they are about to boost.
//!
//! Only social platforms' own sites are read (redirects included), only over
//! https, and the picture comes back as a data URL: the app's CSP shows no
//! outside pictures, and SVG never passes.

use std::time::Duration;

use serde::Serialize;

/// The sites a boost link may point at (and their short-link hosts).
const PREVIEW_HOSTS: &[&str] = &[
    "facebook.com", "fb.com", "fb.watch", "instagram.com", "tiktok.com", "youtube.com", "youtu.be",
    "x.com", "twitter.com", "t.me", "telegram.me", "threads.net", "threads.com", "twitch.tv",
    "shopee.ph", "spotify.com", "linkedin.com", "discord.com", "discord.gg",
];
/// The platforms hand their preview tags to link-preview robots, so the agent
/// says what it is and carries the token they look for.
const AGENT: &str = "Mozilla/5.0 (compatible; HormachuelosLinkPreview/1.0; +https://hormachuelos.com) Twitterbot/1.0";
const TIMEOUT: Duration = Duration::from_secs(10);
/// The preview tags sit in the page head; nothing past this is read.
const PAGE_MAX_BYTES: usize = 1024 * 1024;
const PICTURE_MAX_BYTES: usize = 3 * 1024 * 1024;

#[derive(Serialize, Debug, PartialEq)]
pub struct LinkPreview {
    pub title: String,
    /// A data URL, or None when the page names no picture (or it would not load).
    pub image: Option<String>,
    pub host: String,
}

fn allowed_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    PREVIEW_HOSTS.iter().any(|known| host == *known || host.ends_with(&format!(".{known}")))
}

/// An https address on a platform's own site; None for anything else.
fn preview_url(raw: &str) -> Option<url::Url> {
    let url = url::Url::parse(raw.trim()).ok()?;
    (url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.host_str().is_some_and(allowed_host))
        .then_some(url)
}

/// One `<meta property|name="key" content="...">` value, entities decoded.
fn meta(html: &str, key: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("<meta") {
        let start = from + at;
        let end = start + lower[start..].find('>')?;
        let tag = &html[start..end];
        let tag_lower = &lower[start..end];
        from = end;
        let names_key = [format!("property=\"{key}\""), format!("name=\"{key}\""), format!("property='{key}'"), format!("name='{key}'")]
            .iter()
            .any(|needle| tag_lower.contains(needle.as_str()));
        if !names_key {
            continue;
        }
        let (quote, at) = match (tag_lower.find("content=\""), tag_lower.find("content='")) {
            (Some(at), _) => ('"', at),
            (None, Some(at)) => ('\'', at),
            _ => continue,
        };
        let value = &tag[at + 9..];
        let value = &value[..value.find(quote)?];
        let value = crate::websearch::decode_entities(value.trim());
        if !value.is_empty() {
            return Some(value);
        }
    }
    None
}

fn page_title(html: &str) -> Option<String> {
    meta(html, "og:title").or_else(|| meta(html, "twitter:title")).or_else(|| {
        let lower = html.to_ascii_lowercase();
        let start = lower.find("<title")?;
        let start = start + lower[start..].find('>')? + 1;
        let end = start + lower[start..].find("</title")?;
        let text = crate::websearch::decode_entities(html[start..end].split_whitespace().collect::<Vec<_>>().join(" ").as_str());
        (!text.is_empty()).then_some(text)
    })
}

async fn read_capped(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() >= max {
            break;
        }
    }
    Some(bytes)
}

/// A page up to the end of its head, where the preview tags are. Facebook sends
/// the head at once and then trickles the rest for many seconds, so waiting for
/// the whole page runs out the clock; a stall after some of the page keeps it.
async fn read_head(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        // The client's timeout ends a trickling body with an error; keep what came.
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(_) if !bytes.is_empty() => break,
            Err(_) => return None,
        };
        // Look from just before the new bytes, so a tag split across chunks is found.
        let from = bytes.len().saturating_sub(6);
        bytes.extend_from_slice(&chunk);
        if bytes.len() >= max || head_ends(&bytes[from..]) {
            break;
        }
    }
    Some(bytes)
}

fn head_ends(bytes: &[u8]) -> bool {
    bytes.windows(7).any(|window| window.eq_ignore_ascii_case(b"</head>"))
}

/// The page's preview picture and title, or None when the link is not a
/// platform's https page or the page could not be read.
pub async fn link_preview(raw: &str) -> Option<LinkPreview> {
    let url = preview_url(raw)?;
    let page_client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(AGENT)
        // Short links (vm.tiktok.com, youtu.be, fb.watch) redirect; follow only onto platform sites.
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let ok = attempt.url().scheme() == "https" && attempt.url().host_str().is_some_and(allowed_host);
            if attempt.previous().len() >= 5 || !ok { attempt.stop() } else { attempt.follow() }
        }))
        .build()
        .ok()?;
    let response = page_client.get(url.clone()).send().await.ok()?;
    let final_url = response.url().clone();
    if !response.status().is_success() {
        return None;
    }
    let bytes = read_head(response, PAGE_MAX_BYTES).await?;
    let html = String::from_utf8_lossy(&bytes);
    let host = final_url.host_str().unwrap_or_default().trim_start_matches("www.").to_string();
    let title = page_title(&html).unwrap_or_else(|| host.clone());
    let picture = meta(&html, "og:image").or_else(|| meta(&html, "twitter:image"));
    let image = match picture.and_then(|src| final_url.join(&src).ok()) {
        Some(src) => fetch_picture(src).await,
        None => None,
    };
    Some(LinkPreview { title, image, host })
}

/// The preview picture itself: https on a named public host. The page picks
/// this address, so it is looked up first and refused when any address is
/// private, loopback or link-local (page_reader::check_host); the request then
/// goes to exactly that address, and redirects are not followed.
async fn fetch_picture(src: url::Url) -> Option<String> {
    let Some(url::Host::Domain(name)) = src.host() else { return None };
    if src.scheme() != "https" {
        return None;
    }
    let name = name.to_string();
    let check = src.clone();
    let addr = tokio::task::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        crate::page_reader::check_host(&check, &|host: &str, port: u16| {
            (host, port).to_socket_addrs().map(|found| found.map(|addr| addr.ip()).collect())
        })
    })
    .await
    .ok()?
    .ok()?;
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(AGENT)
        .redirect(reqwest::redirect::Policy::none())
        .resolve(&name, addr)
        .build()
        .ok()?;
    let response = client.get(src).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = read_capped(response, PICTURE_MAX_BYTES + 1).await?;
    crate::websearch::picture_data_url(&bytes, PICTURE_MAX_BYTES)
}

