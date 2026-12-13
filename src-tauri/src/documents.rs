//! The reader behind the Chat side's `read_document` tool: a PDF's text layer,
//! Word, Excel and PowerPoint files, and plain text, cut into pages the model
//! asks for one at a time.
//!
//! This only turns bytes into text. Whether the path may be read at all is
//! `chat_guard::blocked`'s call, made by the tool before it gets here.
//!
//! The format comes from the file's first bytes, and only then from its name:
//! a file's extension says what its owner hoped, not what it is.
//!
//! shortcut: Office XML is matched by element name without its prefix; sheets
//! and slides are numbered after their file, not by the name in workbook.xml
//! or the order in presentation.xml; a plain-text file is UTF-8 or UTF-16 with
//! a byte-order mark (anything else with no NULs is read as UTF-8, lossily).
//! Upgrade if people hit them.

use crate::page_reader::PageMeta;
use quick_xml::{escape::resolve_predefined_entity, events::Event, Reader};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use zip::{result::ZipError, ZipArchive};

pub const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const PAGE_CHARS: usize = 30_000;

/// A few kilobytes of deflate can claim gigabytes, so one part of an Office
/// file, and all of its parts together, may unpack to no more than this.
const MAX_PART_BYTES: u64 = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 200 * 1024 * 1024;
/// The most text one document may turn into. A spreadsheet's text can be far
/// bigger than its XML (one shared string used by every cell, a cell in the
/// last column padding its row with commas), so this is counted as the text is
/// built, not after.
const MAX_TEXT_BYTES: u64 = 32 * 1024 * 1024;

/// The argument that makes this exe a PDF reader for one run (see
/// `run_helper_step`).
const HELPER_FLAG: &str = "--hm-pdf-text";
/// The argument that makes this exe render PDF pages as JPEG images for one run.
const HELPER_PAGES_FLAG: &str = "--hm-pdf-pages";
/// How long the helper may take on one PDF before it is stopped.
const PDF_TIME_LIMIT: Duration = Duration::from_secs(20);
/// How long the helper may take to render scanned PDF pages as images.
const PDF_RENDER_TIME_LIMIT: Duration = Duration::from_secs(30);
/// The stack the helper reads on. `pdf-extract` recurses through nested
/// objects, a debug build's frames are big, and the main thread of a Windows
/// exe has 1 MiB. Only what is used is backed by memory.
const PDF_STACK_BYTES: usize = 64 * 1024 * 1024;
/// How many PDF pages one `read_document` call renders at once (matches
/// `MAX_ATTACHED_IMAGES` in `agent.rs` so every rendered page reaches the AI).
pub const MAX_PDF_PAGES: u32 = 3;
/// Longest side in pixels for a rendered PDF page: crisp enough for small
/// scanned text and tables, small enough to stay well under the image cap.
const PDF_PAGE_MAX_SIDE: u32 = 1600;
/// Maximum number of rendered page JPEGs kept in the temp scratch folder.
const MAX_CACHED_PAGE_FILES: usize = 60;

const TOO_BIG: &str = "That file is over 50 MB, too big to read.";
pub(crate) const SCANNED: &str = "This PDF has no text to read; it looks like a scanned picture.";
const PASSWORD: &str = "This document is password-protected, so I can't read it.";
const OLD_FORMATS: &str = "Old .doc, .xls and .ppt files can't be read; save it as .docx, .xlsx or .pptx first.";
const BINARY: &str = "That looks like a program or other binary file, not something to read.";
const BAD_PDF: &str = "I couldn't read this PDF; it may be damaged.";
const NOT_A_PDF: &str = "Page view only works on PDF files.";
const TOO_SLOW: &str = "This PDF took too long to read.";
const UNSAFE: &str = "This PDF could not be read safely.";
const DAMAGED: &str = "That file looks damaged, so I can't read it.";
const UNPACKED_TOO_BIG: &str = "That document is far larger once unpacked than the file is, so I won't read it.";
const NO_PAGE_IMAGES: &str = "This PDF looks scanned, but I couldn't render its pages as images.";

/// Rendered pages of a scanned (or visually inspected) PDF, saved as JPEG files
/// in the app's temp scratch folder.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PdfPages {
    /// 1-based first page rendered.
    pub start_page: u32,
    /// 1-based last page rendered (inclusive).
    pub end_page: u32,
    /// Total number of pages in the PDF.
    pub total_pages: u32,
    /// Paths to the rendered JPEG images on disk, in page order.
    pub images: Vec<String>,
}

pub struct DocText {
    /// "pdf", "docx", "xlsx", "pptx" or "text".
    pub kind: &'static str,
    /// Up to `PAGE_CHARS` characters, from character `offset`.
    pub text: String,
    pub offset: usize,
    /// Characters left after this page.
    pub more: usize,
}

pub fn read_document(path: &Path, offset: usize) -> Result<DocText, String> {
    read_with(path, offset, pdf_text)
}

/// `read_document` with the PDF reader passed in, so a test can read a PDF
/// without starting a helper process.
fn read_with(path: &Path, offset: usize, pdf: fn(&[u8]) -> Result<String, String>) -> Result<DocText, String> {
    let unreadable = |e: std::io::Error| format!("I couldn't read that file ({e}).");
    // The size comes from the file's metadata, so a huge file is refused
    // without being read; the read below is capped too, in case it grows.
    let meta = std::fs::metadata(path).map_err(unreadable)?;
    if !meta.is_file() {
        return Err("That isn't a file.".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(TOO_BIG.into());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    let file = std::fs::File::open(path).map_err(unreadable)?;
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).map_err(unreadable)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(TOO_BIG.into());
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let (kind, text) = decode(&bytes, &ext, pdf)?;
    let (text, more) = page(&text, offset);
    Ok(DocText { kind, text, offset, more })
}

fn decode(bytes: &[u8], ext: &str, pdf: fn(&[u8]) -> Result<String, String>) -> Result<(&'static str, String), String> {
    let office_ext = matches!(ext, "docx" | "xlsx" | "pptx");
    if bytes.starts_with(b"%PDF-") {
        return Ok(("pdf", pdf(bytes)?));
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return office(bytes, office_ext);
    }
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
        // An old Office file, or a new one with a password, which Office
        // wraps in the same old container.
        return Err(match ext {
            _ if office_ext => PASSWORD,
            "doc" | "xls" | "ppt" => OLD_FORMATS,
            _ => BINARY,
        }
        .into());
    }
    if ext == "pdf" {
        // No PDF header, so junk before it or a damaged file: the PDF reader
        // gives the better answer than "binary".
        return Ok(("pdf", pdf(bytes)?));
    }
    let utf16 = |b: &[u8], unit: fn([u8; 2]) -> u16| {
        String::from_utf16_lossy(&b.chunks_exact(2).map(|c| unit([c[0], c[1]])).collect::<Vec<_>>())
    };
    let text = if let Some(b) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        utf16(b, u16::from_le_bytes)
    } else if let Some(b) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        utf16(b, u16::from_be_bytes)
    } else {
        let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
        if b[..b.len().min(8192)].contains(&0) {
            return Err(BINARY.into());
        }
        String::from_utf8_lossy(b).into_owned()
    };
    Ok(("text", text))
}

/// `PAGE_CHARS` characters of `text` from character `offset`, and how many
/// characters are left after them. Counts characters, never bytes, so a page
/// never starts or ends inside one.
pub fn page(text: &str, offset: usize) -> (String, usize) {
    let page: String = text.chars().skip(offset).take(PAGE_CHARS).collect();
    let left = text.chars().count().saturating_sub(offset.saturating_add(page.chars().count()));
    (page, left)
}

/// A PDF as read: its text, and what its Info dictionary says (the title, and
/// the authors and creation date as a `PageMeta` with no site).
pub struct PdfRead {
    pub text: String,
    pub title: Option<String>,
    pub meta: PageMeta,
}

/// The text layer of a PDF.
pub fn pdf_text(bytes: &[u8]) -> Result<String, String> {
    pdf_read(bytes).map(|read| read.text)
}

/// The text layer of a PDF and its Info dictionary: `Title`, `Author` (split on ";" only: the
/// References list decides whether an " and " joins two people) and `CreationDate`
/// (`D:20240305...`) as `2024-03-05`. A PDF with no Info, or whose Info cannot be read, has
/// no title, authors or date.
///
/// A PDF that is only pictures, or that is locked, or that the reader chokes
/// on, is an `Err` with a plain sentence, never a crash or a hang. It can be a
/// file from the web, and `pdf-extract` and the crates under it have recursive
/// parsers with no limit (a font's ToUnicode map of 200,000 `[` overflows the
/// stack, which aborts the whole process), so the reading, the Info included,
/// is done by a helper process: this exe, started with `HELPER_FLAG` (see
/// `run_helper_step`). A crash, a hang past 20 seconds, or a flood of output
/// ends only the helper.
///
/// A PDF locked with a password that is not empty is refused; one locked with
/// an empty password (many are) opens like it does in any viewer.
///
/// Blocks for up to the time limit: call it from a blocking thread, not an
/// async one. The bytes are copied for the helper's stdin.
pub fn pdf_read(bytes: &[u8]) -> Result<PdfRead, String> {
    run_helper(helper_command()?, bytes, PDF_TIME_LIMIT).and_then(|payload| unpack(&payload))
}

/// What the helper sends after its `T`: the title and `PageMeta` as one line of
/// JSON, a newline, and the text as it is (not escaped, so it is not made bigger).
fn pack(read: &PdfRead) -> String {
    let info = serde_json::to_string(&(&read.title, &read.meta)).unwrap_or_default();
    format!("{info}\n{}", read.text)
}

/// `pack` the other way. A payload that is not in that form is the helper
/// answering as it should not.
fn unpack(payload: &str) -> Result<PdfRead, String> {
    let (info, text) = payload.split_once('\n').ok_or(UNSAFE)?;
    let (title, meta) = serde_json::from_str(info).map_err(|_| UNSAFE)?;
    Ok(PdfRead { text: text.to_string(), title, meta })
}

/// The Info dictionary of a PDF, read in this process: only the helper calls it.
fn info_of(bytes: &[u8]) -> (Option<String>, PageMeta) {
    let Ok(mut doc) = pdf_extract::Document::load_mem(bytes) else {
        return Default::default();
    };
    // Its strings are locked too, so a PDF locked with an empty password is opened as `extract` does.
    if doc.is_encrypted() && doc.decrypt("").is_err() {
        return Default::default();
    }
    let info = doc.trailer.get(b"Info").and_then(|info| doc.dereference(info)).and_then(|(_, info)| info.as_dict());
    let Ok(info) = info else {
        return Default::default();
    };
    let text = |key: &[u8]| -> Option<String> {
        let (_, value) = doc.dereference(info.get(key).ok()?).ok()?;
        Some(pdf_string(value.as_str().ok()?).trim().to_string()).filter(|text| !text.is_empty())
    };
    let authors = text(b"Author")
        .map(|names| names.split(';').map(str::trim).filter(|name| !name.is_empty()).map(String::from).collect())
        .unwrap_or_default();
    // shortcut: a date needs year, month and day; "D:2024" alone is no date. Upgrade when a PDF source shows one worth keeping.
    let date = text(b"CreationDate").and_then(|date| {
        let date = date.strip_prefix("D:").unwrap_or(&date);
        let day = date.get(..8).filter(|day| day.bytes().all(|byte| byte.is_ascii_digit()))?;
        Some(format!("{}-{}-{}", &day[..4], &day[4..6], &day[6..]))
    });
    (text(b"Title"), PageMeta { authors, date, site: None })
}

/// A PDF text string: UTF-16 after the mark FE FF, else UTF-8 when it is valid
/// (some tools write it so), else Latin-1. shortcut: PDFDocEncoding differs from
/// Latin-1 in a few punctuation marks; upgrade when a name comes out wrong.
fn pdf_string(bytes: &[u8]) -> String {
    if let Some(utf16) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = utf16.chunks_exact(2).map(|pair| u16::from_be_bytes([pair[0], pair[1]])).collect();
        return String::from_utf16_lossy(&units);
    }
    std::str::from_utf8(bytes).map_or_else(|_| bytes.iter().map(|&byte| char::from(byte)).collect(), str::to_string)
}

fn helper_command() -> Result<Command, String> {
    // Under `cargo test` the current exe is the test harness, not this helper.
    assert!(!cfg!(test), "tests must not start the test binary as the PDF helper");
    let mut command = Command::new(std::env::current_exe().map_err(|_| UNSAFE.to_string())?);
    command.arg(HELPER_FLAG);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    Ok(command)
}

fn helper_pages_command(start_page: u32, max_pages: u32, out_dir: &Path) -> Result<Command, String> {
    assert!(!cfg!(test), "tests must not start the test binary as the PDF helper");
    let mut command = Command::new(std::env::current_exe().map_err(|_| UNSAFE.to_string())?);
    command
        .arg(HELPER_PAGES_FLAG)
        .arg(start_page.to_string())
        .arg(max_pages.to_string())
        .arg(out_dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    Ok(command)
}

/// When this exe was started with `HELPER_FLAG` or `HELPER_PAGES_FLAG`, read a
/// PDF from stdin, write the helper reply to stdout, and end the process. Any
/// other start returns at once. Called first thing in `run()`, before any
/// window or plugin, like `chrome::run_host_step`.
pub fn run_helper_step() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some(HELPER_FLAG) => {
            let mut bytes = Vec::new();
            let _ = std::io::stdin().take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes);
            let mut out = std::io::stdout().lock();
            let _ = out.write_all(&helper_reply(bytes)).and_then(|()| out.flush());
            std::process::exit(0);
        }
        Some(HELPER_PAGES_FLAG) => {
            let start_page = args.get(2).and_then(|s| s.parse::<u32>().ok()).unwrap_or(1);
            let max_pages = args.get(3).and_then(|s| s.parse::<u32>().ok()).unwrap_or(MAX_PDF_PAGES);
            let out_dir = args
                .get(4)
                .map(std::path::PathBuf::from)
                .unwrap_or_else(pdf_pages_dir);
            let mut bytes = Vec::new();
            let _ = std::io::stdin().take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes);
            let mut out = std::io::stdout().lock();
            let _ = out
                .write_all(&helper_pages_reply(bytes, start_page, max_pages, &out_dir))
                .and_then(|()| out.flush());
            std::process::exit(0);
        }
        _ => {}
    }
}

/// What the text helper writes: `T` and `pack` of the reading, or `E` and the
/// plain reason. The reading runs on a thread with a big stack; `extract` catches a panic.
fn helper_reply(bytes: Vec<u8>) -> Vec<u8> {
    let read = std::thread::Builder::new().stack_size(PDF_STACK_BYTES).spawn(move || extract_pdf(&bytes));
    let (tag, text) = match read.map(|thread| thread.join()) {
        Ok(Ok(Ok(read))) => (b'T', pack(&read)),
        Ok(Ok(Err(why))) => (b'E', why),
        _ => (b'E', UNSAFE.to_string()),
    };
    [&[tag][..], text.as_bytes()].concat()
}

/// What the page-render helper writes: `T` and JSON `PdfPages`, or `E` and a plain reason.
fn helper_pages_reply(bytes: Vec<u8>, start_page: u32, max_pages: u32, out_dir: &Path) -> Vec<u8> {
    let out_dir = out_dir.to_path_buf();
    let rendered = std::thread::Builder::new()
        .stack_size(PDF_STACK_BYTES)
        .spawn(move || render_pdf_pages_in_process(&bytes, start_page, max_pages, &out_dir));
    let (tag, text) = match rendered.map(|thread| thread.join()) {
        Ok(Ok(Ok(pages))) => match serde_json::to_string(&pages) {
            Ok(json) => (b'T', json),
            Err(_) => (b'E', UNSAFE.to_string()),
        },
        Ok(Ok(Err(why))) => (b'E', why),
        _ => (b'E', UNSAFE.to_string()),
    };
    [&[tag][..], text.as_bytes()].concat()
}

/// Scratch directory where rendered PDF page JPEGs are written.
fn pdf_pages_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("hormachuelos").join("pdf-pages")
}

/// Render up to `MAX_PDF_PAGES` pages of a local PDF starting at 1-based
/// `start_page`, returning JPEG image paths on disk. Runs in the isolated
/// helper process so a malformed PDF can never crash or hang the app.
pub fn read_pdf_pages(path: &Path, start_page: u32) -> Result<PdfPages, String> {
    let unreadable = |e: std::io::Error| format!("I couldn't read that file ({e}).");
    let meta = std::fs::metadata(path).map_err(unreadable)?;
    if !meta.is_file() {
        return Err("That isn't a file.".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(TOO_BIG.into());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    let file = std::fs::File::open(path).map_err(unreadable)?;
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).map_err(unreadable)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(TOO_BIG.into());
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !bytes.starts_with(b"%PDF-") && ext != "pdf" {
        return Err(NOT_A_PDF.into());
    }
    let out_dir = pdf_pages_dir();
    std::fs::create_dir_all(&out_dir).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    prune_pdf_page_cache(&out_dir);
    let payload = run_helper(
        helper_pages_command(start_page.max(1), MAX_PDF_PAGES, &out_dir)?,
        &bytes,
        PDF_RENDER_TIME_LIMIT,
    )?;
    serde_json::from_str::<PdfPages>(&payload).map_err(|_| UNSAFE.to_string())
}

/// True when text extracted from a PDF is empty or consists solely of scanner
/// app watermarks (e.g. "Scanned with CamScanner") and bare page numbers.
pub fn looks_like_scanned_text(text: &str) -> bool {
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.trim().to_ascii_lowercase())
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return true;
    }
    const WATERMARKS: &[&str] = &[
        "scanned with camscanner",
        "scanned by camscanner",
        "scanned with tapscanner",
        "scanned by tapscanner",
        "scanned with adobe scan",
        "scanned by adobe scan",
        "scanned with microsoft lens",
        "scanned with office lens",
        "scanned with tiny scanner",
        "scanned with genius scan",
        "scanned with clear scanner",
        "scanned with notes",
        "camscanner",
    ];
    lines.iter().all(|line| {
        WATERMARKS.iter().any(|mark| line.contains(mark))
            || is_bare_page_marker(line)
    })
}

fn is_bare_page_marker(line: &str) -> bool {
    let trimmed = line.trim_matches(|c: char| !c.is_alphanumeric());
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    if let Some(rest) = trimmed.strip_prefix("page ") {
        let rest = rest.trim();
        if rest.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
        if let Some((a, b)) = rest.split_once(" of ") {
            return a.trim().bytes().all(|c| c.is_ascii_digit())
                && b.trim().bytes().all(|c| c.is_ascii_digit());
        }
    }
    false
}

/// Remove oldest cached page JPEGs once the scratch folder grows past
/// `MAX_CACHED_PAGE_FILES`. Best-effort; errors are ignored.
fn prune_pdf_page_cache(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jpg") {
                return None;
            }
            let modified = entry.metadata().ok()?.modified().ok()?;
            Some((modified, path))
        })
        .collect();
    if files.len() <= MAX_CACHED_PAGE_FILES {
        return;
    }
    files.sort_by_key(|(modified, _)| *modified);
    let drop_count = files.len().saturating_sub(MAX_CACHED_PAGE_FILES);
    for (_, path) in files.into_iter().take(drop_count) {
        let _ = std::fs::remove_file(path);
    }
}

fn page_out_of_range(start_page: u32, total_pages: u32) -> String {
    format!(
        "Page {start_page} does not exist; this PDF only has {total_pages} {}.",
        if total_pages == 1 { "page" } else { "pages" }
    )
}

fn pdf_fingerprint(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[cfg(windows)]
fn fit_render_size(width: f64, height: f64, max_side: u32) -> (u32, u32) {
    let w = width.max(1.0);
    let h = height.max(1.0);
    let longest = w.max(h);
    let scale = (max_side as f64 / longest).clamp(0.1, 4.0);
    let out_w = ((w * scale).round() as u32).clamp(1, max_side);
    let out_h = ((h * scale).round() as u32).clamp(1, max_side);
    (out_w, out_h)
}

/// Flatten any alpha onto a white background, fit longest side into
/// `PDF_PAGE_MAX_SIDE`, and write a JPEG quality-86 file.
fn write_page_jpeg(img: image::DynamicImage, out_path: &Path) -> Result<(), String> {
    let fitted = if img.width() > PDF_PAGE_MAX_SIDE || img.height() > PDF_PAGE_MAX_SIDE {
        img.resize(PDF_PAGE_MAX_SIDE, PDF_PAGE_MAX_SIDE, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let rgba = fitted.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = image::RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as u32;
        if a == 255 {
            rgb.put_pixel(x, y, image::Rgb([px[0], px[1], px[2]]));
        } else {
            let inv = 255 - a;
            let blend = |c: u8| ((c as u32 * a + 255 * inv + 127) / 255) as u8;
            rgb.put_pixel(x, y, image::Rgb([blend(px[0]), blend(px[1]), blend(px[2])]));
        }
    }
    let file = std::fs::File::create(out_path).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    let mut writer = std::io::BufWriter::new(file);
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 86)
        .encode_image(&rgb)
        .map_err(|_| NO_PAGE_IMAGES.to_string())
}

/// Render `start_page..=(start_page + max_pages - 1)` of a PDF to JPEG files
/// inside `out_dir`.
///
/// Order of engines:
/// 1. Windows: native `Windows.Data.Pdf.PdfDocument` (handles every PDF feature,
///    zero extra binary size).
/// 2. Linux / macOS: `pdftoppm` if installed on the system.
/// 3. Universal pure-Rust fallback: extracts embedded page images directly from
///    the PDF (JPEG, Flate/raw RGB, Gray, 1-bit B&W, CMYK, Indexed) with rotation.
fn render_pdf_pages_in_process(
    bytes: &[u8],
    start_page: u32,
    max_pages: u32,
    out_dir: &Path,
) -> Result<PdfPages, String> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(if bytes.is_empty() { BAD_PDF } else { TOO_BIG }.into());
    }
    let start_page = start_page.max(1);
    let max_pages = max_pages.clamp(1, MAX_PDF_PAGES);
    std::fs::create_dir_all(out_dir).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    let hash = pdf_fingerprint(bytes);

    #[cfg(windows)]
    {
        match std::panic::catch_unwind(|| {
            render_pages_windows(bytes, start_page, max_pages, out_dir, &hash)
        }) {
            Ok(Ok(pages)) => return Ok(pages),
            Ok(Err(err)) if err == PASSWORD || err.starts_with("Page ") => return Err(err),
            _ => {}
        }
    }

    #[cfg(not(windows))]
    {
        match render_pages_pdftoppm(bytes, start_page, max_pages, out_dir, &hash) {
            Ok(pages) => return Ok(pages),
            Err(err) if err == PASSWORD || err.starts_with("Page ") => return Err(err),
            Err(_) => {}
        }
    }

    match std::panic::catch_unwind(|| {
        render_pages_embedded(bytes, start_page, max_pages, out_dir, &hash)
    }) {
        Ok(res) => res,
        Err(_) => Err(BAD_PDF.into()),
    }
}

#[cfg(windows)]
fn render_pages_windows(
    bytes: &[u8],
    start_page: u32,
    max_pages: u32,
    out_dir: &Path,
    hash: &str,
) -> Result<PdfPages, String> {
    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};

    const ERROR_INVALID_PASSWORD: i32 = 0x8007_0056_u32 as i32;

    let stream = InMemoryRandomAccessStream::new().map_err(|_| NO_PAGE_IMAGES.to_string())?;
    let writer = DataWriter::CreateDataWriter(&stream).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    writer.WriteBytes(bytes).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    writer
        .StoreAsync()
        .and_then(|op| op.get())
        .map_err(|_| NO_PAGE_IMAGES.to_string())?;
    writer
        .FlushAsync()
        .and_then(|op| op.get())
        .map_err(|_| NO_PAGE_IMAGES.to_string())?;
    let _ = writer.DetachStream();
    stream.Seek(0).map_err(|_| NO_PAGE_IMAGES.to_string())?;

    let doc = match PdfDocument::LoadFromStreamAsync(&stream).and_then(|op| op.get()) {
        Ok(doc) => doc,
        Err(err) if err.code().0 == ERROR_INVALID_PASSWORD => return Err(PASSWORD.into()),
        Err(_) => return Err(BAD_PDF.into()),
    };
    let total_pages = doc.PageCount().map_err(|_| BAD_PDF.to_string())?;
    if total_pages == 0 {
        return Err(BAD_PDF.into());
    }
    if start_page > total_pages {
        return Err(page_out_of_range(start_page, total_pages));
    }
    let end_page = start_page.saturating_add(max_pages - 1).min(total_pages);
    let mut images = Vec::new();
    for page_num in start_page..=end_page {
        let page = doc.GetPage(page_num - 1).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let size = page.Size().map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let (w, h) = fit_render_size(size.Width as f64, size.Height as f64, PDF_PAGE_MAX_SIDE);
        let opts = PdfPageRenderOptions::new().map_err(|_| NO_PAGE_IMAGES.to_string())?;
        opts.SetDestinationWidth(w).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        opts.SetDestinationHeight(h).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let out_stream = InMemoryRandomAccessStream::new().map_err(|_| NO_PAGE_IMAGES.to_string())?;
        page.RenderWithOptionsToStreamAsync(&out_stream, &opts)
            .and_then(|op| op.get())
            .map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let len = out_stream.Size().map_err(|_| NO_PAGE_IMAGES.to_string())? as usize;
        if len == 0 || len > 32 * 1024 * 1024 {
            return Err(NO_PAGE_IMAGES.into());
        }
        out_stream.Seek(0).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let reader = DataReader::CreateDataReader(&out_stream).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        reader
            .LoadAsync(len as u32)
            .and_then(|op| op.get())
            .map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let mut png_bytes = vec![0u8; len];
        reader.ReadBytes(&mut png_bytes).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let decoded = image::load_from_memory(&png_bytes).map_err(|_| NO_PAGE_IMAGES.to_string())?;
        let out_path = out_dir.join(format!("pdf-{hash}-p{page_num}.jpg"));
        write_page_jpeg(decoded, &out_path)?;
        images.push(out_path.to_string_lossy().into_owned());
    }
    Ok(PdfPages { start_page, end_page, total_pages, images })
}

#[cfg(not(windows))]
fn render_pages_pdftoppm(
    bytes: &[u8],
    start_page: u32,
    max_pages: u32,
    out_dir: &Path,
    hash: &str,
) -> Result<PdfPages, String> {
    let mut doc = pdf_extract::Document::load_mem(bytes).map_err(|_| BAD_PDF.to_string())?;
    if doc.is_encrypted() && doc.decrypt("").is_err() {
        return Err(PASSWORD.into());
    }
    let total_pages = doc.get_pages().len() as u32;
    if total_pages == 0 {
        return Err(BAD_PDF.into());
    }
    if start_page > total_pages {
        return Err(page_out_of_range(start_page, total_pages));
    }
    let end_page = start_page.saturating_add(max_pages - 1).min(total_pages);
    let pid = std::process::id();
    let tmp_pdf = out_dir.join(format!("tmp-{hash}-{pid}.pdf"));
    let prefix = out_dir.join(format!("ppm-{hash}-{pid}"));
    std::fs::write(&tmp_pdf, bytes).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    let status = Command::new("pdftoppm")
        .args([
            "-jpeg",
            "-jpegopt",
            "quality=86",
            "-scale-to",
            &PDF_PAGE_MAX_SIDE.to_string(),
            "-f",
            &start_page.to_string(),
            "-l",
            &end_page.to_string(),
        ])
        .arg(&tmp_pdf)
        .arg(&prefix)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = std::fs::remove_file(&tmp_pdf);
    let Ok(status) = status else {
        return Err(NO_PAGE_IMAGES.into());
    };
    if !status.success() {
        return Err(NO_PAGE_IMAGES.into());
    }
    let prefix_name = prefix.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut generated: Vec<(u32, std::path::PathBuf)> = std::fs::read_dir(out_dir)
        .map_err(|_| NO_PAGE_IMAGES.to_string())?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = path.file_name()?.to_str()?;
            let rest = name.strip_prefix(prefix_name)?.strip_prefix('-')?.strip_suffix(".jpg")?;
            let page_num = rest.parse::<u32>().ok()?;
            Some((page_num, path))
        })
        .collect();
    generated.sort_by_key(|(num, _)| *num);
    if generated.is_empty() {
        return Err(NO_PAGE_IMAGES.into());
    }
    let mut images = Vec::new();
    for (page_num, raw_path) in generated {
        let out_path = out_dir.join(format!("pdf-{hash}-p{page_num}.jpg"));
        let _ = std::fs::remove_file(&out_path);
        if std::fs::rename(&raw_path, &out_path).is_err() {
            let _ = std::fs::copy(&raw_path, &out_path);
            let _ = std::fs::remove_file(&raw_path);
        }
        images.push(out_path.to_string_lossy().into_owned());
    }
    let actual_end = start_page.saturating_add(images.len() as u32 - 1).min(end_page);
    Ok(PdfPages { start_page, end_page: actual_end, total_pages, images })
}

/// Pure-Rust fallback: extracts the primary embedded image on each requested
/// page of a scanned PDF (handles JPEG `/DCTDecode` and `/FlateDecode`/raw
/// 1-bit B&W, 8-bit Gray, RGB, CMYK, and Indexed images, plus page rotation).
fn render_pages_embedded(
    bytes: &[u8],
    start_page: u32,
    max_pages: u32,
    out_dir: &Path,
    hash: &str,
) -> Result<PdfPages, String> {
    std::fs::create_dir_all(out_dir).map_err(|_| NO_PAGE_IMAGES.to_string())?;
    let mut doc = pdf_extract::Document::load_mem(bytes).map_err(|_| BAD_PDF.to_string())?;
    if doc.is_encrypted() && doc.decrypt("").is_err() {
        return Err(PASSWORD.into());
    }
    let pages = doc.get_pages();
    let total_pages = pages.len() as u32;
    if total_pages == 0 {
        return Err(BAD_PDF.into());
    }
    if start_page > total_pages {
        return Err(page_out_of_range(start_page, total_pages));
    }
    let end_page = start_page.saturating_add(max_pages - 1).min(total_pages);
    let mut images = Vec::new();
    for page_num in start_page..=end_page {
        let Some(&page_id) = pages.get(&page_num) else {
            continue;
        };
        let Some(mut img) = extract_page_image(&doc, page_id) else {
            continue;
        };
        match page_rotation(&doc, page_id) {
            90 => img = img.rotate90(),
            180 => img = img.rotate180(),
            270 => img = img.rotate270(),
            _ => {}
        }
        let out_path = out_dir.join(format!("pdf-{hash}-p{page_num}.jpg"));
        write_page_jpeg(img, &out_path)?;
        images.push(out_path.to_string_lossy().into_owned());
    }
    if images.is_empty() {
        return Err(NO_PAGE_IMAGES.into());
    }
    let actual_end = start_page.saturating_add(images.len() as u32 - 1).min(end_page);
    Ok(PdfPages { start_page, end_page: actual_end, total_pages, images })
}

/// Read `/Rotate` from a page dictionary, walking `/Parent` if inherited.
fn page_rotation(doc: &pdf_extract::Document, page_id: (u32, u16)) -> i64 {
    let mut cur = Some(page_id);
    for _ in 0..16 {
        let Some(id) = cur else { break };
        let Ok(dict) = doc.get_object(id).and_then(|o| o.as_dict()) else { break };
        if let Ok(rot) = dict.get(b"Rotate").and_then(|o| doc.dereference(o)).and_then(|(_, o)| o.as_i64()) {
            return rot.rem_euclid(360);
        }
        cur = dict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
    }
    0
}

/// Find and decode the largest image XObject on `page_id` (climbing inherited
/// `/Resources` and checking one level of `/Form` XObjects).
fn extract_page_image(doc: &pdf_extract::Document, page_id: (u32, u16)) -> Option<image::DynamicImage> {
    // Find `/Resources` on the page or an ancestor `/Pages` node.
    let mut cur = Some(page_id);
    let mut res_dict = None;
    for _ in 0..16 {
        let Some(id) = cur else { break };
        let Ok(dict) = doc.get_object(id).and_then(|o| o.as_dict()) else { break };
        if let Ok(res) = dict.get(b"Resources").and_then(|o| doc.dereference(o)).and_then(|(_, o)| o.as_dict()) {
            res_dict = Some(res);
            break;
        }
        cur = dict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
    }
    let res = res_dict?;
    let mut best: Option<(u64, image::DynamicImage)> = None;
    collect_xobject_images(doc, res, 0, &mut best);
    best.map(|(_, img)| img)
}

fn collect_xobject_images(
    doc: &pdf_extract::Document,
    resources: &pdf_extract::Dictionary,
    depth: u8,
    best: &mut Option<(u64, image::DynamicImage)>,
) {
    if depth > 2 {
        return;
    }
    let Ok(xobjs) = resources
        .get(b"XObject")
        .and_then(|o| doc.dereference(o))
        .and_then(|(_, o)| o.as_dict())
    else {
        return;
    };
    for (_, val) in xobjs.iter() {
        let Ok((_, obj)) = doc.dereference(val) else { continue };
        let Ok(stream) = obj.as_stream() else { continue };
        let subtype = stream
            .dict
            .get(b"Subtype")
            .and_then(|o| doc.dereference(o))
            .and_then(|(_, o)| o.as_name())
            .ok();
        match subtype {
            Some(b"Image") => {
                // Skip image masks (soft masks / stencil masks aren't the page scan).
                if stream.dict.get(b"ImageMask").ok().and_then(|o| o.as_bool().ok()) == Some(true) {
                    continue;
                }
                let w = stream
                    .dict
                    .get(b"Width")
                    .and_then(|o| doc.dereference(o))
                    .and_then(|(_, o)| o.as_i64())
                    .unwrap_or(0);
                let h = stream
                    .dict
                    .get(b"Height")
                    .and_then(|o| doc.dereference(o))
                    .and_then(|(_, o)| o.as_i64())
                    .unwrap_or(0);
                if w <= 0 || h <= 0 || w > 20_000 || h > 20_000 {
                    continue;
                }
                let area = (w as u64).saturating_mul(h as u64);
                if best.as_ref().is_some_and(|(best_area, _)| area <= *best_area) {
                    continue;
                }
                if let Some(img) = decode_pdf_image_stream(doc, stream, w as u32, h as u32) {
                    *best = Some((area, img));
                }
            }
            Some(b"Form") => {
                if let Ok(sub_res) = stream
                    .dict
                    .get(b"Resources")
                    .and_then(|o| doc.dereference(o))
                    .and_then(|(_, o)| o.as_dict())
                {
                    collect_xobject_images(doc, sub_res, depth + 1, best);
                }
            }
            _ => {}
        }
    }
}

fn stream_filters(doc: &pdf_extract::Document, dict: &pdf_extract::Dictionary) -> Vec<Vec<u8>> {
    let Ok((_, filter)) = dict.get(b"Filter").and_then(|o| doc.dereference(o)) else {
        return Vec::new();
    };
    if let Ok(name) = filter.as_name() {
        return vec![name.to_vec()];
    }
    if let Ok(arr) = filter.as_array() {
        return arr
            .iter()
            .filter_map(|item| doc.dereference(item).ok()?.1.as_name().ok().map(|n| n.to_vec()))
            .collect();
    }
    Vec::new()
}

fn decode_ascii_hex(input: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() / 2);
    let mut hi: Option<u8> = None;
    for &b in input {
        if b == b'>' {
            break;
        }
        if b.is_ascii_whitespace() {
            continue;
        }
        let nibble = match b {
            b'0'..=b'9' => b - b'0',
            b'a'..=b'f' => b - b'a' + 10,
            b'A'..=b'F' => b - b'A' + 10,
            _ => return None,
        };
        if let Some(h) = hi.take() {
            out.push((h << 4) | nibble);
        } else {
            hi = Some(nibble);
        }
    }
    if let Some(h) = hi {
        out.push(h << 4);
    }
    Some(out)
}

fn decode_pdf_image_stream(
    doc: &pdf_extract::Document,
    stream: &pdf_extract::Stream,
    width: u32,
    height: u32,
) -> Option<image::DynamicImage> {
    let filters = stream_filters(doc, &stream.dict);
    if filters.iter().any(|f| f.as_slice() == b"DCTDecode" || f.as_slice() == b"DCT") {
        // If DCTDecode is the sole filter, stream.content is raw JPEG bytes.
        // If wrapped (e.g. FlateDecode -> DCTDecode), decompress outer filters first.
        if filters.len() == 1 {
            return image::load_from_memory_with_format(&stream.content, image::ImageFormat::Jpeg).ok();
        }
        if let Ok(data) = stream.decompressed_content() {
            if let Ok(img) = image::load_from_memory_with_format(&data, image::ImageFormat::Jpeg) {
                return Some(img);
            }
        }
        return image::load_from_memory_with_format(&stream.content, image::ImageFormat::Jpeg).ok();
    }
    // Reject unsupported codecs (JBIG2, JPX, CCITTFax) cleanly so we don't turn raw codec bytes into noise.
    for f in &filters {
        if !matches!(
            f.as_slice(),
            b"FlateDecode" | b"Fl" | b"ASCIIHexDecode" | b"AHx" | b"ASCII85Decode" | b"RunLengthDecode" | b"LZWDecode"
        ) {
            return None;
        }
    }
    let raw = if filters.is_empty() {
        stream.content.clone()
    } else if filters.len() == 1 && (filters[0].as_slice() == b"ASCIIHexDecode" || filters[0].as_slice() == b"AHx") {
        decode_ascii_hex(&stream.content)?
    } else {
        stream.decompressed_content().ok()?
    };
    let bpc = stream
        .dict
        .get(b"BitsPerComponent")
        .and_then(|o| doc.dereference(o))
        .and_then(|(_, o)| o.as_i64())
        .unwrap_or(8);

    // Resolve color space: DeviceGray, DeviceRGB, DeviceCMYK, ICCBased, or Indexed.
    let cs_obj = stream
        .dict
        .get(b"ColorSpace")
        .and_then(|o| doc.dereference(o))
        .ok()
        .map(|(_, o)| o);

    enum ColorKind {
        Gray,
        Rgb,
        Cmyk,
        IndexedRgb(Vec<[u8; 3]>),
    }

    let color = match cs_obj {
        Some(obj) if obj.as_name().ok() == Some(b"DeviceGray") => ColorKind::Gray,
        Some(obj) if obj.as_name().ok() == Some(b"DeviceRGB") => ColorKind::Rgb,
        Some(obj) if obj.as_name().ok() == Some(b"DeviceCMYK") => ColorKind::Cmyk,
        Some(obj) => {
            if let Ok(arr) = obj.as_array() {
                let tag = arr.first().and_then(|o| doc.dereference(o).ok()).and_then(|(_, o)| o.as_name().ok());
                match tag {
                    Some(b"ICCBased") => {
                        let n = arr
                            .get(1)
                            .and_then(|o| doc.dereference(o).ok())
                            .and_then(|(_, o)| o.as_stream().ok())
                            .and_then(|s| s.dict.get(b"N").ok())
                            .and_then(|o| o.as_i64().ok())
                            .unwrap_or(3);
                        match n {
                            1 => ColorKind::Gray,
                            4 => ColorKind::Cmyk,
                            _ => ColorKind::Rgb,
                        }
                    }
                    Some(b"Indexed") => {
                        let base = arr.get(1).and_then(|o| doc.dereference(o).ok()).and_then(|(_, o)| o.as_name().ok());
                        let lookup = arr.get(3).and_then(|o| doc.dereference(o).ok()).and_then(|(_, o)| {
                            if let Ok(s) = o.as_str() {
                                Some(s.to_vec())
                            } else if let Ok(st) = o.as_stream() {
                                st.decompressed_content().ok().or_else(|| Some(st.content.clone()))
                            } else {
                                None
                            }
                        })?;
                        let palette: Vec<[u8; 3]> = if base == Some(b"DeviceGray") {
                            lookup.into_iter().map(|g| [g, g, g]).collect()
                        } else {
                            lookup.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect()
                        };
                        ColorKind::IndexedRgb(palette)
                    }
                    Some(b"CalGray") => ColorKind::Gray,
                    Some(b"CalRGB") => ColorKind::Rgb,
                    _ => ColorKind::Rgb,
                }
            } else {
                ColorKind::Rgb
            }
        }
        None => ColorKind::Gray,
    };

    let pixels = (width as usize).checked_mul(height as usize)?;
    if bpc == 1 {
        let row_bytes = (width as usize).div_ceil(8);
        if raw.len() < row_bytes.checked_mul(height as usize)? {
            return None;
        }
        let invert = stream
            .dict
            .get(b"Decode")
            .and_then(|o| doc.dereference(o))
            .ok()
            .and_then(|(_, o)| o.as_array().ok())
            .and_then(|a| a.first()?.as_i64().ok())
            == Some(1);
        let mut out = image::RgbImage::new(width, height);
        for y in 0..height {
            let row = &raw[y as usize * row_bytes..(y as usize + 1) * row_bytes];
            for x in 0..width {
                let bit = (row[x as usize / 8] >> (7 - (x as usize % 8))) & 1;
                let idx = if invert { 1 - bit } else { bit };
                let rgb = match &color {
                    ColorKind::IndexedRgb(pal) => pal.get(idx as usize).copied().unwrap_or([idx * 255; 3]),
                    _ => {
                        let v = if idx == 0 { 0 } else { 255 };
                        [v, v, v]
                    }
                };
                out.put_pixel(x, y, image::Rgb(rgb));
            }
        }
        return Some(image::DynamicImage::ImageRgb8(out));
    }

    if bpc != 8 {
        return None;
    }

    match color {
        ColorKind::Gray => {
            if raw.len() < pixels {
                return None;
            }
            image::GrayImage::from_raw(width, height, raw[..pixels].to_vec())
                .map(image::DynamicImage::ImageLuma8)
        }
        ColorKind::Rgb => {
            let need = pixels.checked_mul(3)?;
            if raw.len() < need {
                return None;
            }
            image::RgbImage::from_raw(width, height, raw[..need].to_vec())
                .map(image::DynamicImage::ImageRgb8)
        }
        ColorKind::Cmyk => {
            let need = pixels.checked_mul(4)?;
            if raw.len() < need {
                return None;
            }
            let mut rgb = Vec::with_capacity(pixels * 3);
            for cmyk in raw[..need].chunks_exact(4) {
                let (c, m, y, k) = (cmyk[0] as u32, cmyk[1] as u32, cmyk[2] as u32, cmyk[3] as u32);
                rgb.push((((255 - c) * (255 - k)) / 255) as u8);
                rgb.push((((255 - m) * (255 - k)) / 255) as u8);
                rgb.push((((255 - y) * (255 - k)) / 255) as u8);
            }
            image::RgbImage::from_raw(width, height, rgb).map(image::DynamicImage::ImageRgb8)
        }
        ColorKind::IndexedRgb(pal) => {
            if raw.len() < pixels || pal.is_empty() {
                return None;
            }
            let mut rgb = Vec::with_capacity(pixels * 3);
            for &idx in &raw[..pixels] {
                let c = pal.get(idx as usize).copied().unwrap_or([255, 255, 255]);
                rgb.extend_from_slice(&c);
            }
            image::RgbImage::from_raw(width, height, rgb).map(image::DynamicImage::ImageRgb8)
        }
    }
}

/// What the helper wrote: the payload after its `T` (see `pack`), or its reason.
fn decode_reply(out: &[u8]) -> Result<String, String> {
    match out.split_first() {
        Some((b'T', text)) => Ok(String::from_utf8_lossy(text).into_owned()),
        Some((b'E', why)) => Err(String::from_utf8_lossy(why).into_owned()),
        _ => Err(UNSAFE.into()),
    }
}

/// `extract` and the Info dictionary of the same bytes. shortcut: the file is
/// parsed twice (`pdf-extract` gives no way to reuse its parse without copying
/// its decryption step); upgrade if reading time shows it.
fn extract_pdf(bytes: &[u8]) -> Result<PdfRead, String> {
    let text = extract(bytes)?;
    let (title, meta) = std::panic::catch_unwind(|| info_of(bytes)).unwrap_or_default();
    Ok(PdfRead { text, title, meta })
}

/// The text reading itself, in this process. A panic in `pdf-extract` (it has many)
/// is an error; this relies on panics unwinding: the release profile must not
/// abort.
fn extract(bytes: &[u8]) -> Result<String, String> {
    use pdf_extract::{Error, OutputError};
    match std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes)) {
        Ok(Ok(text)) if text.trim().is_empty() => Err(SCANNED.into()),
        Ok(Ok(text)) if text.len() as u64 > MAX_TEXT_BYTES => Err(UNPACKED_TOO_BIG.into()),
        Ok(Ok(text)) => Ok(text),
        Ok(Err(OutputError::PdfError(Error::Decryption(_) | Error::InvalidPassword))) => Err(PASSWORD.into()),
        Ok(Err(_)) | Err(_) => Err(BAD_PDF.into()),
    }
}

/// Runs `command` as the helper: `input` to its stdin, its stdout read to the
/// end, all within `limit`. Whatever it does (crash, hang, exit with an error,
/// answer in a way it should not) ends in a plain `Err`, and it is killed if it
/// is still running.
fn run_helper(mut command: Command, input: &[u8], limit: Duration) -> Result<String, String> {
    fn stop(mut child: Child) {
        let _ = child.kill();
        let _ = child.wait();
    }
    let spawned = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let mut child = spawned.map_err(|_| UNSAFE.to_string())?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        stop(child);
        return Err(UNSAFE.into());
    };
    let input = input.to_vec();
    std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.take(MAX_TEXT_BYTES + 2).read_to_end(&mut out);
        let _ = send.send(out);
    });
    let out = match receive.recv_timeout(limit) {
        Ok(out) => out,
        Err(why) => {
            stop(child);
            return Err(if why == mpsc::RecvTimeoutError::Timeout { TOO_SLOW } else { UNSAFE }.into());
        }
    };
    if out.len() as u64 > MAX_TEXT_BYTES + 1 {
        stop(child);
        return Err(UNPACKED_TOO_BIG.into());
    }
    // The output is complete, so the helper is on its way out; one that is not
    // has hung.
    let deadline = Instant::now() + Duration::from_secs(2);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                stop(child);
                return Err(UNSAFE.into());
            }
        }
    };
    if !status.success() {
        return Err(UNSAFE.into());
    }
    decode_reply(&out)
}

/// An Office file: a zip of XML parts, read with a cap on what it unpacks to
/// and on the text it turns into.
struct Office<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    /// How many more bytes may be unpacked from this file.
    left: u64,
    /// How many more bytes of text it may turn into.
    text_left: u64,
}

impl<'a> Office<'a> {
    fn open(bytes: &'a [u8]) -> Result<Self, String> {
        let zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| DAMAGED.to_string())?;
        Ok(Office { zip, left: MAX_UNPACKED_BYTES, text_left: MAX_TEXT_BYTES })
    }

    /// One part's text, or `None` if the file has no such part.
    fn part(&mut self, name: &str) -> Result<Option<String>, String> {
        let file = match self.zip.by_name(name) {
            Ok(f) => f,
            Err(ZipError::FileNotFound) => return Ok(None),
            Err(_) => return Err(DAMAGED.into()),
        };
        let cap = MAX_PART_BYTES.min(self.left);
        let mut bytes = Vec::new();
        file.take(cap + 1).read_to_end(&mut bytes).map_err(|_| DAMAGED.to_string())?;
        if bytes.len() as u64 > cap {
            return Err(UNPACKED_TOO_BIG.into());
        }
        self.left -= bytes.len() as u64;
        Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
    }

    /// The parts named `<dir><stem><number>.xml`, lowest number first.
    fn numbered(&self, dir: &str, stem: &str) -> Vec<(u32, String)> {
        let mut found: Vec<_> = self
            .zip
            .file_names()
            .filter_map(|n| {
                let num = n.strip_prefix(dir)?.strip_prefix(stem)?.strip_suffix(".xml")?.parse().ok()?;
                Some((num, n.to_string()))
            })
            .collect();
        found.sort();
        found
    }
}

/// Takes `n` bytes off a text budget; none left is `UNPACKED_TOO_BIG`.
fn charge(left: &mut u64, n: usize) -> Result<(), String> {
    *left = left.checked_sub(n as u64).ok_or_else(|| UNPACKED_TOO_BIG.to_string())?;
    Ok(())
}

fn office(bytes: &[u8], office_ext: bool) -> Result<(&'static str, String), String> {
    read_office(&mut Office::open(bytes)?, office_ext)
}

fn read_office(z: &mut Office, office_ext: bool) -> Result<(&'static str, String), String> {
    let (sheets, slides) = (z.numbered("xl/worksheets/", "sheet"), z.numbered("ppt/slides/", "slide"));
    // Word and PowerPoint text can only be shorter than the XML it comes from,
    // which is already capped; it is counted once it is built.
    if let Some(xml) = z.part("word/document.xml")? {
        let lines = paragraphs(&xml, "p")?;
        charge(&mut z.text_left, lines.iter().map(|l| l.len() + 1).sum())?;
        return Ok(("docx", lines.join("\n")));
    }
    if !sheets.is_empty() {
        let shared = match z.part("xl/sharedStrings.xml")? {
            Some(xml) => paragraphs(&xml, "si")?,
            None => Vec::new(),
        };
        let mut lines = Vec::new();
        for (n, name) in sheets {
            lines.push(format!("Sheet {n}"));
            let xml = z.part(&name)?.unwrap_or_default();
            lines.extend(rows(&xml, &shared, &mut z.text_left)?);
        }
        return Ok(("xlsx", lines.join("\n")));
    }
    if !slides.is_empty() {
        let mut lines = Vec::new();
        for (n, name) in slides {
            lines.push(format!("Slide {n}:"));
            lines.extend(paragraphs(&z.part(&name)?.unwrap_or_default(), "p")?);
        }
        charge(&mut z.text_left, lines.iter().map(|l| l.len() + 1).sum())?;
        return Ok(("pptx", lines.join("\n")));
    }
    Err(if office_ext { DAMAGED } else { BINARY }.into())
}

/// Calls `each` for every XML event; a file that is not well-formed is an
/// `Err`, and so is whatever `each` returns as one.
fn walk(xml: &str, mut each: impl FnMut(&Event) -> Result<(), String>) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => return Ok(()),
            Ok(event) => each(&event)?,
            Err(_) => return Err(DAMAGED.into()),
        }
    }
}

/// Adds the characters a text or entity-reference event stands for.
fn push_text(event: &Event, into: &mut String) {
    match event {
        Event::Text(t) => into.push_str(&t.xml10_content()),
        Event::GeneralRef(r) => match r.resolve_char_ref() {
            Ok(Some(c)) => into.push(c),
            _ => into.push_str(resolve_predefined_entity(r).unwrap_or("")),
        },
        _ => {}
    }
}

/// The `<t>` text of each `<para>` element: Word's and PowerPoint's `p`, or
/// a workbook's shared string `si`.
fn paragraphs(xml: &str, para: &str) -> Result<Vec<String>, String> {
    let (mut out, mut line, mut in_t) = (Vec::new(), String::new(), false);
    walk(xml, |ev| {
        match ev {
            Event::Start(e) => match e.local_name().as_ref() {
                "t" => in_t = true,
                "tab" => line.push('\t'),
                "br" => line.push('\n'),
                _ => {}
            },
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_t = false,
                n if n == para => out.push(std::mem::take(&mut line)),
                _ => {}
            },
            ev if in_t => push_text(ev, &mut line),
            _ => {}
        }
        Ok(())
    })?;
    Ok(out)
}

/// One comma-joined line per non-empty row of a worksheet. A cell stays in its
/// own column however many empty ones lie before it. Each cell's text, the
/// commas that carry it to its column and each line's end are charged to
/// `left` before they are built, so a few bytes of XML cannot ask for gigabytes.
fn rows(xml: &str, shared: &[String], left: &mut u64) -> Result<Vec<String>, String> {
    let (mut out, mut row) = (Vec::new(), Vec::<String>::new());
    let (mut col, mut kind, mut value, mut in_text) = (None, String::new(), String::new(), false);
    walk(xml, |ev| {
        match ev {
            Event::Start(e) => match e.local_name().as_ref() {
                "row" => row.clear(),
                "c" => {
                    let attr = |name: &str| e.try_get_attribute(name).ok().flatten().map(|a| a.value.into_owned());
                    col = attr("r").and_then(|r| column(&r));
                    kind = attr("t").unwrap_or_default();
                    value.clear();
                }
                "v" | "t" => in_text = true,
                _ => {}
            },
            Event::End(e) => match e.local_name().as_ref() {
                "v" | "t" => in_text = false,
                "c" => {
                    let text = match kind.as_str() {
                        "s" => value.parse().ok().and_then(|i: usize| shared.get(i)).map_or("", String::as_str),
                        _ => value.as_str(),
                    };
                    if !text.is_empty() {
                        let at = col.unwrap_or(row.len());
                        let new_columns = (at + 1).saturating_sub(row.len());
                        charge(left, text.len() + new_columns)?;
                        row.resize(row.len().max(at + 1), String::new());
                        row[at] = text.to_string();
                    }
                }
                "row" if !row.is_empty() => {
                    charge(left, 1)?;
                    // Emptied as it is written: a row inside a row, or a stray
                    // second </row>, must not write the same cells again.
                    out.push(std::mem::take(&mut row).join(","));
                }
                _ => {}
            },
            ev if in_text => push_text(ev, &mut value),
            _ => {}
        }
        Ok(())
    })?;
    Ok(out)
}

/// The zero-based column of a cell reference like "B7"; none if it has no
/// letters or is past Excel's last column (so a forged one cannot make a huge row).
fn column(cell_ref: &str) -> Option<usize> {
    let letters = cell_ref.bytes().take_while(u8::is_ascii_alphabetic);
    let n = letters.fold(0usize, |n, b| n.saturating_mul(26).saturating_add((b.to_ascii_uppercase() - b'A' + 1) as usize));
    n.checked_sub(1).filter(|&c| c < 16_384)
}

