//! Files the user attaches to a message: pasted images and videos from the
//! clipboard, picked files, and dropped files.
//!
//! Everything lands in one folder so the agent can read it back by path:
//! `<project>/.hormachuelos/attachments` when a project is open, otherwise
//! `<app data>/attachments`. Images are also handed to the model as content
//! parts, so it can actually look at a pasted screenshot.

use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

/// Files at or below this size are copied into the attachments folder. Bigger
/// ones are referenced where they already are, so dropping a 2 GB video does
/// not duplicate it.
const COPY_LIMIT: u64 = 64 * 1024 * 1024;

/// Images above this size are described by path instead of being sent to the
/// model. Kept modest on purpose: a multi-megabyte data URL is the usual cause
/// of a provider request being refused or dropped.
pub const IMAGE_LIMIT: u64 = 3 * 1024 * 1024;

/// Thumbnails are only built for reasonably small images.
const PREVIEW_LIMIT: u64 = 6 * 1024 * 1024;

/// The long edge a scaled-down copy is fitted to before it is sent: plenty for
/// the model to look at, small enough to travel as a request part.
const IMAGE_MAX_EDGE: u32 = 1600;

/// Images above this are never decoded, whatever the format; the note points
/// the agent at the file instead. Well beyond what any camera produces.
const IMAGE_CEILING: u64 = 48 * 1024 * 1024;

/// One attachment, as the frontend and the agent both see it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    /// Absolute path on disk; this is what the agent is told about.
    pub path: String,
    /// Display name, usually the original file name.
    pub name: String,
    /// "image" | "video" | "audio" | "file"
    pub kind: String,
    pub mime: String,
    pub size: u64,
    /// Small data URL for image thumbnails; null for everything else.
    #[serde(default)]
    pub preview_data_url: Option<String>,
}

/// Where attachments live for the current session.
pub fn dir_for(root: Option<&Path>, data_dir: &Path) -> PathBuf {
    match root {
        Some(root) => root.join(".hormachuelos").join("attachments"),
        None => data_dir.join("attachments"),
    }
}

/// Keep the user's file name readable but harmless on disk.
pub(crate) fn safe_name(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "attachment".to_string());
    let cleaned: String = base
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            c if (c as u32) < 32 => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "attachment".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

/// Append " 2", " 3", ... until the name is free, so nothing is overwritten.
pub(crate) fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    if !path.exists() {
        return path;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), format!(".{ext}")),
        _ => (name.to_string(), String::new()),
    };
    for n in 2..10_000 {
        let candidate = dir.join(format!("{stem} {n}{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}{ext}", timestamp_ms()))
}

fn existing_copy(dir: &Path, size: u64, same: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            std::fs::metadata(path)
                .map(|meta| meta.is_file() && meta.len() == size)
                .unwrap_or(false)
        })
        .find(|path| same(path))
}

/// Whether two files hold the same bytes, read side by side in chunks.
fn same_contents(a: &Path, b: &Path) -> bool {
    use std::io::Read;
    fn fill(reader: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut filled = 0;
        while filled < buf.len() {
            let read = reader.read(&mut buf[filled..])?;
            if read == 0 {
                break;
            }
            filled += read;
        }
        Ok(filled)
    }
    let (Ok(mut left), Ok(mut right)) = (std::fs::File::open(a), std::fs::File::open(b)) else {
        return false;
    };
    let mut left_buf = vec![0u8; 256 * 1024];
    let mut right_buf = vec![0u8; 256 * 1024];
    loop {
        let (Ok(left_len), Ok(right_len)) = (fill(&mut left, &mut left_buf), fill(&mut right, &mut right_buf)) else {
            return false;
        };
        if left_len != right_len || left_buf[..left_len] != right_buf[..right_len] {
            return false;
        }
        if left_len == 0 {
            return true;
        }
    }
}

fn timestamp_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

/// Classify by extension: images get sent to the model, videos get a note that
/// frames can be extracted, everything else is a plain file.
pub fn kind_for(path: &Path) -> &'static str {
    match extension(path).as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "avif" | "ico" => "image",
        "mp4" | "webm" | "mov" | "mkv" | "avi" | "m4v" | "wmv" | "mpg" | "mpeg" => "video",
        "mp3" | "wav" | "ogg" | "m4a" | "flac" | "aac" | "opus" => "audio",
        _ => "file",
    }
}

pub fn mime_for(path: &Path) -> String {
    match extension(path).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "doc" => "application/msword",
        "xls" => "application/vnd.ms-excel",
        "ppt" => "application/vnd.ms-powerpoint",
        "json" => "application/json",
        "csv" => "text/csv",
        "txt" | "md" | "log" => "text/plain",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn describe(dir: &Path, path: PathBuf) -> Result<Attachment> {
    let meta = std::fs::metadata(&path).with_context(|| format!("stat {}", path.display()))?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "attachment".to_string());
    let kind = kind_for(&path).to_string();
    let mime = mime_for(&path);
    let size = meta.len();
    let preview_data_url = if kind == "image" && size <= PREVIEW_LIMIT {
        std::fs::read(&path)
            .ok()
            .map(|bytes| format!("data:{mime};base64,{}", base64_encode(&bytes)))
    } else {
        None
    };
    let _ = dir;
    Ok(Attachment {
        path: path.to_string_lossy().into_owned(),
        name,
        kind,
        mime,
        size,
        preview_data_url,
    })
}

/// Store clipboard bytes (a pasted image, or a file copied from Explorer).
pub fn save_bytes(dir: &Path, name: &str, bytes: &[u8]) -> Result<Attachment> {
    std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
    let size = bytes.len() as u64;
    if let Some(earlier) = existing_copy(dir, size, |path| std::fs::read(path).is_ok_and(|held| held == bytes)) {
        return describe(dir, earlier);
    }
    let path = unique_path(dir, &safe_name(name));
    std::fs::write(&path, bytes).with_context(|| format!("write {}", path.display()))?;
    describe(dir, path)
}

/// Ask GTK for the clipboard's picture as PNG bytes; `done` gets None when the
/// clipboard holds no picture. Call it on the GTK main thread.
#[cfg(target_os = "linux")]
pub fn request_clipboard_png(done: impl FnOnce(Option<Vec<u8>>) + 'static) {
    let clipboard = gtk::Clipboard::get(&gtk::gdk::Atom::intern("CLIPBOARD"));
    clipboard.request_image(move |_, picture| {
        done(picture.and_then(|picture| picture.save_to_bufferv("png", &[]).ok()));
    });
}

/// Take a file the user picked or dropped. Small files are copied into the
/// attachments folder; large ones stay where they are and are referenced.
pub fn take_path(dir: &Path, source: &Path) -> Result<Attachment> {
    let meta = std::fs::metadata(source)
        .with_context(|| format!("stat {}", source.display()))?;
    if !meta.is_file() {
        bail!("{} is not a file", source.display());
    }
    if meta.len() <= COPY_LIMIT {
        std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
        if let Some(earlier) = existing_copy(dir, meta.len(), |path| same_contents(path, source)) {
            return describe(dir, earlier);
        }
        let name = source
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "attachment".to_string());
        let target = unique_path(dir, &safe_name(&name));
        std::fs::copy(source, &target)
            .with_context(|| format!("copy {} -> {}", source.display(), target.display()))?;
        return describe(dir, target);
    }
    describe(dir, source.to_path_buf())
}

/// Whether this image can ride to the model as a content part: anything it
/// already fits, plus anything big enough to shrink when the format is one
/// this build can decode (a phone photo is routinely 4-8 MB). SVG is XML, not
/// pixels, so it is read from its path instead.
fn can_send_image(attachment: &Attachment) -> bool {
    if attachment.kind != "image" || attachment.mime == "image/svg+xml" {
        return false;
    }
    if attachment.size <= IMAGE_LIMIT {
        return true;
    }
    matches!(attachment.mime.as_str(), "image/jpeg" | "image/png")
        && attachment.size <= IMAGE_CEILING
}

/// The data URL for one image: the bytes as-is when they already fit, and a
/// JPEG copy fitted to `IMAGE_MAX_EDGE` when the original is over the limit.
/// Without the copy a seven-megabyte phone photo left the model staring at a
/// path and apologising that it could not see the picture.
fn image_data_url(attachment: &Attachment) -> Option<String> {
    if !can_send_image(attachment) {
        return None;
    }
    if attachment.size <= IMAGE_LIMIT {
        if let Some(url) = attachment.preview_data_url.clone() {
            return Some(url);
        }
        let bytes = std::fs::read(&attachment.path).ok()?;
        return Some(format!(
            "data:{};base64,{}",
            attachment.mime,
            base64_encode(&bytes)
        ));
    }
    shrink_image(attachment, IMAGE_LIMIT)
}

/// How long `raw` bytes become as base64 text, which is what providers bill
/// and refuse on.
fn base64_len(raw: usize) -> u64 {
    (raw as u64).div_ceil(3) * 4
}

/// Decode, fit to `IMAGE_MAX_EDGE`, and re-encode as JPEG, easing quality and
/// halving the edge until the copy fits `limit`.
fn shrink_image(attachment: &Attachment, limit: u64) -> Option<String> {
    let bytes = std::fs::read(&attachment.path).ok()?;
    let decoded = image::load_from_memory(&bytes).ok()?;
    let mut edge = IMAGE_MAX_EDGE;
    for _ in 0..4 {
        let copy = fit_within(&decoded, edge);
        for quality in [82u8, 70, 55] {
            let mut jpeg: Vec<u8> = Vec::new();
            let mut encoder =
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality);
            if encoder.encode_image(&copy).is_ok() && base64_len(jpeg.len()) <= limit {
                return Some(format!("data:image/jpeg;base64,{}", base64_encode(&jpeg)));
            }
        }
        edge /= 2;
    }
    None
}

/// The longest edge of the copy a chat shows for a screenshot.
const PREVIEW_EDGE: u32 = 1400;
/// A screenshot at or under this size is shown as it is.
const PREVIEW_KEEP: usize = 220 * 1024;
/// The most a chat preview may weigh as JPEG bytes before quality steps down.
const PREVIEW_BUDGET: usize = 300 * 1024;

/// A screenshot for the chat to draw, as a data URL. A run that drives a
/// browser for hours takes hundreds of them, and each is kept in the window's
/// memory as text - so what the chat holds is a fitted JPEG (a fraction of a
/// full-size PNG), and the full file stays on disk for Save and Copy. Small
/// files, vector and animated pictures are passed through unchanged.
pub fn preview_data_url(path: &Path) -> Result<String> {
    let bytes = std::fs::read(path).with_context(|| format!("could not read {}", path.display()))?;
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    };
    let raster = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp");
    if !raster || bytes.len() <= PREVIEW_KEEP {
        return Ok(format!("data:{mime};base64,{}", base64_encode(&bytes)));
    }
    let Ok(decoded) = image::load_from_memory(&bytes) else {
        // Not something the decoder knows: the picture as it is.
        return Ok(format!("data:{mime};base64,{}", base64_encode(&bytes)));
    };
    let copy = fit_within(&decoded, PREVIEW_EDGE);
    let mut best: Option<Vec<u8>> = None;
    for quality in [80u8, 68, 55] {
        let mut jpeg: Vec<u8> = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality);
        if encoder.encode_image(&copy.to_rgb8()).is_err() {
            continue;
        }
        let fits = jpeg.len() <= PREVIEW_BUDGET;
        best = Some(jpeg);
        if fits {
            break;
        }
    }
    match best {
        // Never larger than the file it replaces.
        Some(jpeg) if jpeg.len() < bytes.len() => {
            Ok(format!("data:image/jpeg;base64,{}", base64_encode(&jpeg)))
        }
        _ => Ok(format!("data:{mime};base64,{}", base64_encode(&bytes))),
    }
}

/// A copy whose long edge is at most `edge`; the original when it already is.
fn fit_within(image: &image::DynamicImage, edge: u32) -> image::DynamicImage {
    let longest = image.width().max(image.height());
    if longest <= edge {
        return image.clone();
    }
    let scale = edge as f64 / longest as f64;
    let width = ((image.width() as f64 * scale).round() as u32).max(1);
    let height = ((image.height() as f64 * scale).round() as u32).max(1);
    image.resize(width, height, image::imageops::FilterType::Triangle)
}

/// The images the model should see, as data URLs.
pub fn image_data_urls(attachments: &[Attachment]) -> Vec<String> {
    attachments.iter().filter_map(image_data_url).collect()
}

fn human_size(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let value = bytes as f64;
    if value >= GB {
        format!("{:.1} GB", value / GB)
    } else if value >= MB {
        format!("{:.1} MB", value / MB)
    } else if value >= KB {
        format!("{:.0} KB", value / KB)
    } else {
        format!("{bytes} B")
    }
}

/// The Office formats that are just a ZIP full of XML, and the part inside that
/// holds their readable text. These can be read without installing anything.
fn ooxml_part(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".docx") {
        Some("word/document.xml")
    } else if lower.ends_with(".xlsx") {
        Some("xl/sharedStrings.xml and xl/worksheets/*.xml")
    } else if lower.ends_with(".pptx") {
        Some("ppt/slides/*.xml")
    } else {
        None
    }
}

/// The block appended to the prompt so the agent knows what was attached and
/// where to find it. Images are called out as already visible. A `chat` run
/// (the Chat side) reads documents with `read_document` and has neither a
/// screenshot tool nor a shell, so its notes never point at those.
pub fn prompt_note(attachments: &[Attachment], chat: bool) -> String {
    if attachments.is_empty() {
        return String::new();
    }
    let mut note = String::from("\n\n[Attached files]\n");
    for attachment in attachments {
        let size = human_size(attachment.size);
        let lower = attachment.name.to_ascii_lowercase();
        let old_office = lower.ends_with(".doc") || lower.ends_with(".xls") || lower.ends_with(".ppt");
        match attachment.kind.as_str() {
            "image" if chat && !can_send_image(attachment) => note.push_str(&format!(
                "- {} (image, {}, {}) at {} - not sent inline; look at it with `view_image`.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
            "image" if can_send_image(attachment) => note.push_str(&format!(
                "- {} (image, {}, {}) at {} - shown to you in this message{}.\n",
                attachment.name,
                attachment.mime,
                size,
                attachment.path,
                if attachment.size > IMAGE_LIMIT {
                    " as a scaled-down copy"
                } else {
                    ""
                }
            )),
            "image" => note.push_str(&format!(
                "- {} (image, {}, {}) at {} - not sent inline; read it from that path.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
            "video" => note.push_str(&format!(
                "- {} (video, {}, {}) at {} - saved on disk. Watch it with `watch_video`: it returns a contact sheet of frames already shown to you, with a legend of the frame times. Never extract frames by hand with ffmpeg.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
            "audio" => note.push_str(&format!(
                "- {} (audio, {}, {}) at {} - saved on disk; you cannot listen to it.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
            _ if chat && !old_office => note.push_str(&format!(
                "- {} ({}, {}) at {} - saved on disk; read it with `read_document`.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
            _ if chat => note.push_str(&format!(
                "- {} ({}, {}) at {} - an older Office file in the binary format, which can't be read; ask the user to re-save it as .docx/.xlsx/.pptx.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
            _ if attachment.mime == "application/pdf" => note.push_str(&format!(
                "- {} (PDF, {}, {}) at {} - a document, saved on disk. Extracting its text is often awkward; `take_screenshot` with this path opens it and captures real pixels, which is usually the fastest way to read it.\n",
                attachment.name, size, attachment.mime, attachment.path
            )),
            _ if ooxml_part(&attachment.name).is_some() => note.push_str(&format!(
                "- {} ({}, {}) at {} - an Office file, which is really a ZIP of XML. Its text can be read without any extra tools: copy it to a .zip, expand it, then take the text from {} (for example `$x=[xml](Get-Content -Raw word/document.xml); $x.InnerText`).\n",
                attachment.name,
                attachment.mime,
                size,
                attachment.path,
                ooxml_part(&attachment.name).unwrap_or("the document XML")
            )),
            _ if old_office => {
                note.push_str(&format!(
                    "- {} ({}, {}) at {} - an older Office file in the binary format, so its text is not directly readable. Ask the user to re-save it as .docx/.xlsx/.pptx, or drive the installed Office app through COM from PowerShell.\n",
                    attachment.name, attachment.mime, size, attachment.path
                ))
            }
            _ => note.push_str(&format!(
                "- {} ({}, {}) at {} - read it from that path.\n",
                attachment.name, attachment.mime, size, attachment.path
            )),
        }
    }
    note
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = *chunk.get(1).unwrap_or(&0) as u32;
        let third = *chunk.get(2).unwrap_or(&0) as u32;
        let packed = (first << 16) | (second << 8) | third;
        out.push(BASE64_ALPHABET[((packed >> 18) & 63) as usize] as char);
        out.push(BASE64_ALPHABET[((packed >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            BASE64_ALPHABET[((packed >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_ALPHABET[(packed & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn base64_decode(text: &str) -> Result<Vec<u8>> {
    let mut lookup = [255u8; 256];
    for (index, byte) in BASE64_ALPHABET.iter().enumerate() {
        lookup[*byte as usize] = index as u8;
    }
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for byte in text.bytes() {
        if byte == b'=' {
            break;
        }
        let value = lookup[byte as usize];
        if value == 255 {
            // Ignore whitespace and any stray newlines from the clipboard.
            continue;
        }
        buffer = (buffer << 6) | value as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

