// "See your PC": the frames behind the phone's live view.
//
// The phone asks; the app captures one frame at a time, downscales it and
// JPEG-encodes it, so what leaves the machine is a small picture the phone can
// paint right away. Monitor and window capture both go through Windows
// Graphics Capture, so hardware-accelerated windows (a browser running a game,
// say) come back whole instead of black.

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, RgbImage, RgbaImage};
use serde::Serialize;
use std::hash::{DefaultHasher, Hasher};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use xcap::{Monitor, Window};

/// A screen or window the phone may watch.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSource {
    /// `monitor:{id}` or `window:{id}`.
    pub id: String,
    pub label: String,
    /// "monitor" | "window"
    pub kind: String,
    pub width: u32,
    pub height: u32,
}

/// One captured frame, ready to paint.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenFrame {
    pub source: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    /// `data:image/jpeg;base64,...`
    pub data: String,
}

/// The name a screen is shown by everywhere - the phone's picker, the look
/// notes and the model's own tools. The number in front is the number the
/// model passes as `screen`, so a label is also a way to ask for that screen.
pub(crate) fn monitor_label_for(index: usize, monitor: &Monitor) -> String {
    let number = index + 1;
    let model = monitor_model_of(monitor);
    let main = monitor.is_primary().unwrap_or(false);
    match (model, main) {
        (Some(model), true) => format!("Screen {number} (main, {model})"),
        (Some(model), false) => format!("Screen {number} ({model})"),
        (None, true) => format!("Screen {number} (main)"),
        (None, false) => format!("Screen {number}"),
    }
}

/// A monitor's real name: the model Windows knows ("DELL U2412M"), asked for by
/// rectangle first so a look's label matches the screen the user is looking at.
/// The capture library's own names come second, and its "Unknown Monitor 1234"
/// placeholder counts as no name at all.
fn monitor_model_of(monitor: &Monitor) -> Option<String> {
    let x = monitor.x().unwrap_or(0);
    let y = monitor.y().unwrap_or(0);
    let w = monitor.width().unwrap_or(0);
    let h = monitor.height().unwrap_or(0);
    crate::desktop::monitor_model(x, y, w, h)
        .or_else(|| monitor.friendly_name().ok())
        .or_else(|| monitor.name().ok())
        .map(|name| name.trim().to_string())
        .filter(|name| {
            !name.is_empty()
                && !name.starts_with("Unknown")
                && !name.eq_ignore_ascii_case("Generic PnP Monitor")
        })
}

/// Every screen and open window, as the phone's picker lists them.
#[tauri::command]
pub async fn screen_sources() -> Result<Vec<ScreenSource>, String> {
    tauri::async_runtime::spawn_blocking(list_sources)
        .await
        .map_err(|error| error.to_string())?
}

fn list_sources() -> Result<Vec<ScreenSource>, String> {
    let monitors = Monitor::all().map_err(|error| error.to_string())?;
    let mut sources: Vec<ScreenSource> = monitors
        .iter()
        .enumerate()
        .map(|(index, monitor)| ScreenSource {
            id: format!("monitor:{}", monitor.id().unwrap_or(index as u32)),
            label: monitor_label_for(index, monitor),
            kind: "monitor".to_string(),
            width: monitor.width().unwrap_or(0),
            height: monitor.height().unwrap_or(0),
        })
        .collect();

    let windows = Window::all().map_err(|error| error.to_string())?;
    for window in &windows {
        if window.is_minimized().unwrap_or(false) {
            continue;
        }
        let title = window.title().unwrap_or_default().trim().to_string();
        if title.is_empty() {
            continue;
        }
        let app = window.app_name().unwrap_or_default().trim().to_string();
        let label = if app.is_empty() || title.starts_with(&app) {
            title
        } else {
            format!("{app} - {title}")
        };
        sources.push(ScreenSource {
            id: format!("window:{}", window.id().unwrap_or(0)),
            label,
            kind: "window".to_string(),
            width: window.width().unwrap_or(0),
            height: window.height().unwrap_or(0),
        });
    }

    Ok(sources)
}

/// Where the system pointer sits over a source, as fractions of its picture
/// (left/top = 0), so the phone can draw it wherever it is zoomed.
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
pub struct Pointer {
    pub fx: f64,
    pub fy: f64,
}

/// A frame for the phone's live view: the picture, plus the pointer while it
/// is over the source.
#[derive(Serialize)]
pub struct LiveFrame {
    #[serde(flatten)]
    frame: ScreenFrame,
    #[serde(skip_serializing_if = "Option::is_none")]
    pointer: Option<Pointer>,
}

/// One frame, downscaled and encoded. `source` is a picker id; an empty or
/// unknown one falls back to the main screen.
#[tauri::command]
pub async fn screen_frame(
    source: Option<String>,
    max_width: Option<u32>,
    quality: Option<u8>,
) -> Result<LiveFrame, String> {
    let want = source.unwrap_or_default();
    let max_width = max_width.unwrap_or(1280).clamp(480, 2560);
    let quality = quality.unwrap_or(60).clamp(30, 90);
    tauri::async_runtime::spawn_blocking(move || capture(&want, max_width, quality))
        .await
        .map_err(|error| error.to_string())?
}

/// A captured source: its picture, id and label, and where it sits on the
/// desktop (x, y, width, height), for the pointer.
struct Grab {
    image: RgbaImage,
    id: String,
    label: String,
    rect: (i32, i32, u32, u32),
}

fn grab(want: &str) -> Result<Grab, String> {
    if let Some(rest) = want.strip_prefix("window:") {
        let id: u32 = rest.parse().map_err(|_| "Unknown window.".to_string())?;
        let window = Window::all()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|window| window.id().map(|value| value == id).unwrap_or(false))
            .ok_or_else(|| "That window is closed.".to_string())?;
        let title = window.title().unwrap_or_default().trim().to_string();
        let label = if title.is_empty() {
            "Window".to_string()
        } else {
            title
        };
        let rect = (
            window.x().unwrap_or(0),
            window.y().unwrap_or(0),
            window.width().unwrap_or(0),
            window.height().unwrap_or(0),
        );
        let image = window.capture_image().map_err(|error| error.to_string())?;
        return Ok(Grab {
            image,
            id: format!("window:{id}"),
            label,
            rect,
        });
    }
    let monitors = Monitor::all().map_err(|error| error.to_string())?;
    let wanted = want
        .strip_prefix("monitor:")
        .and_then(|rest| rest.parse::<u32>().ok());
    let index = monitors
        .iter()
        .position(|monitor| match wanted {
            Some(id) => monitor.id().map(|value| value == id).unwrap_or(false),
            None => monitor.is_primary().unwrap_or(false),
        })
        .or(if monitors.is_empty() { None } else { Some(0) })
        .ok_or_else(|| "No screen to capture.".to_string())?;
    let monitor = &monitors[index];
    let rect = (
        monitor.x().unwrap_or(0),
        monitor.y().unwrap_or(0),
        monitor.width().unwrap_or(0),
        monitor.height().unwrap_or(0),
    );
    Ok(Grab {
        image: monitor.capture_image().map_err(|error| error.to_string())?,
        id: format!("monitor:{}", monitor.id().unwrap_or(index as u32)),
        label: monitor_label_for(index, monitor),
        rect,
    })
}

/// Shrink to `max_width` and drop alpha. Scaling happens before colour
/// conversion: the JPEG encoder only speaks RGB, and shrinking first keeps the
/// conversion cheap.
fn scale_rgb(frame: RgbaImage, max_width: u32) -> RgbImage {
    let (width, height) = frame.dimensions();
    let dynamic = DynamicImage::ImageRgba8(frame);
    let scaled = if width > max_width && width > 0 {
        let target_height =
            ((height as f64) * (max_width as f64) / (width as f64)).round().max(1.0) as u32;
        dynamic.resize_exact(max_width, target_height, FilterType::Triangle)
    } else {
        dynamic
    };
    scaled.to_rgb8()
}

fn jpeg(rgb: &RgbImage, quality: u8) -> Result<String, String> {
    let mut bytes: Vec<u8> = Vec::new();
    rgb.write_with_encoder(JpegEncoder::new_with_quality(&mut bytes, quality))
        .map_err(|error| error.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

fn capture(want: &str, max_width: u32, quality: u8) -> Result<LiveFrame, String> {
    let grabbed = grab(want)?;
    let pointer = cursor_now().and_then(|at| pointer_over(at, grabbed.rect));
    let rgb = scale_rgb(grabbed.image, max_width);
    Ok(LiveFrame {
        frame: ScreenFrame {
            source: grabbed.id,
            label: grabbed.label,
            width: rgb.width(),
            height: rgb.height(),
            data: format!("data:image/jpeg;base64,{}", jpeg(&rgb, quality)?),
        },
        pointer,
    })
}

// ── the pointer ─────────────────────────────────────────────────────────────

/// The system pointer in physical desktop pixels, the pixels the capture
/// library gives monitor and window rectangles in.
#[cfg(windows)]
fn cursor_now() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut point = POINT { x: 0, y: 0 };
    unsafe {
        // Per thread: a capture thread left in scaled pixels would put the
        // pointer in the wrong place on a 150% screen.
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        GetCursorPos(&mut point).ok()?;
    }
    Some((point.x, point.y))
}

// shortcut: no pointer on Mac and Linux yet (their reads are private to
// desktop.rs, and Mac points vs pixels is unchecked); share one from there.
#[cfg(not(windows))]
fn cursor_now() -> Option<(i32, i32)> {
    None
}

/// The pointer as fractions of a source's rectangle, or None off it.
fn pointer_over(at: (i32, i32), rect: (i32, i32, u32, u32)) -> Option<Pointer> {
    let (x, y, width, height) = rect;
    if width == 0 || height == 0 {
        return None;
    }
    let fx = (at.0 - x) as f64 / width as f64;
    let fy = (at.1 - y) as f64 / height as f64;
    ((0.0..1.0).contains(&fx) && (0.0..1.0).contains(&fy)).then_some(Pointer { fx, fy })
}

// ── tiles: only the parts that changed ──────────────────────────────────────

/// Tile edge in picture pixels: a multiple of 16, so tile edges fall on JPEG
/// block edges and pasted tiles show no seams.
const TILE: u32 = 128;
/// A whole picture at least this often, so a phone that missed a piece heals.
const FULL_EVERY: Duration = Duration::from_secs(10);

/// What the last call sent for the source being streamed (one stream per desk).
struct TileState {
    source: String,
    width: u32,
    height: u32,
    /// Per tile, row-major: its pixel hash and the JPEG quality it went at.
    tiles: Vec<(u64, u8)>,
    full_at: Instant,
}

static TILE_STATE: Mutex<Option<TileState>> = Mutex::new(None);

/// What to send this time.
#[derive(Debug, PartialEq)]
enum TilePlan {
    /// The whole picture as one piece.
    Whole,
    /// These tiles (row-major indexes); empty when nothing changed.
    Tiles(Vec<usize>),
}

fn tile_grid(width: u32, height: u32) -> (u32, u32) {
    (width.div_ceil(TILE), height.div_ceil(TILE))
}

fn tile_rect(index: usize, width: u32, height: u32) -> (u32, u32, u32, u32) {
    let (cols, _) = tile_grid(width, height);
    let x = (index as u32 % cols) * TILE;
    let y = (index as u32 / cols) * TILE;
    (x, y, TILE.min(width - x), TILE.min(height - y))
}

fn tile_hashes(rgb: &RgbImage) -> Vec<u64> {
    let (width, height) = rgb.dimensions();
    let (cols, rows) = tile_grid(width, height);
    let raw = rgb.as_raw();
    let stride = width as usize * 3;
    (0..(cols * rows) as usize)
        .map(|index| {
            let (x, y, w, h) = tile_rect(index, width, height);
            let mut hasher = DefaultHasher::new();
            for row in y..y + h {
                let start = row as usize * stride + x as usize * 3;
                hasher.write(&raw[start..start + w as usize * 3]);
            }
            hasher.finish()
        })
        .collect()
}

/// Which tiles to send, remembering what went. A tile goes when its pixels
/// changed, or when it last went blurrier than `quality` (the sharp picture
/// once things settle). More than half the tiles is one whole picture
/// instead: cheaper than many small ones.
#[allow(clippy::too_many_arguments)]
fn plan_tiles(
    state: &mut Option<TileState>,
    source: &str,
    hashes: Vec<u64>,
    width: u32,
    height: u32,
    quality: u8,
    full: bool,
    now: Instant,
) -> TilePlan {
    if let Some(last) = state.as_mut().filter(|last| {
        !full
            && last.source == source
            && last.width == width
            && last.height == height
            && last.tiles.len() == hashes.len()
            && now.duration_since(last.full_at) < FULL_EVERY
    }) {
        let changed: Vec<usize> = (0..hashes.len())
            .filter(|&index| {
                let (old, sent) = last.tiles[index];
                old != hashes[index] || sent < quality
            })
            .collect();
        if changed.len() * 2 <= hashes.len() {
            for &index in &changed {
                last.tiles[index] = (hashes[index], quality);
            }
            return TilePlan::Tiles(changed);
        }
    }
    *state = Some(TileState {
        source: source.to_string(),
        width,
        height,
        tiles: hashes.into_iter().map(|hash| (hash, quality)).collect(),
        full_at: now,
    });
    TilePlan::Whole
}

/// One changed piece of the picture: where it goes, and a small JPEG.
#[derive(Serialize)]
pub struct Tile {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
    /// Plain base64 JPEG, no `data:` prefix (the phone adds it).
    pub data: String,
}

/// The tiles that changed since the last call for this source.
#[derive(Serialize)]
pub struct ScreenTiles {
    pub source: String,
    pub width: u32,
    pub height: u32,
    /// True when `tiles` is one piece covering the whole picture.
    pub full: bool,
    pub tiles: Vec<Tile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pointer: Option<Pointer>,
}

/// The parts of a source that changed since the last call, as small JPEGs.
/// The whole picture comes on the first call, every 10 s, on a source or size
/// switch, and when `full` asks for it.
#[tauri::command]
pub async fn screen_tiles(
    source: Option<String>,
    max_width: Option<u32>,
    quality: Option<u8>,
    full: Option<bool>,
) -> Result<ScreenTiles, String> {
    let want = source.unwrap_or_default();
    let max_width = max_width.unwrap_or(1280).clamp(480, 2560);
    let quality = quality.unwrap_or(60).clamp(30, 90);
    let full = full.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || capture_tiles(&want, max_width, quality, full))
        .await
        .map_err(|error| error.to_string())?
}

fn capture_tiles(want: &str, max_width: u32, quality: u8, full: bool) -> Result<ScreenTiles, String> {
    let grabbed = grab(want)?;
    let pointer = cursor_now().and_then(|at| pointer_over(at, grabbed.rect));
    let rgb = scale_rgb(grabbed.image, max_width);
    let (width, height) = rgb.dimensions();
    let plan = plan_tiles(
        &mut TILE_STATE.lock().unwrap(),
        &grabbed.id,
        tile_hashes(&rgb),
        width,
        height,
        quality,
        full,
        Instant::now(),
    );
    let (whole, tiles) = match plan {
        TilePlan::Whole => (
            true,
            vec![Tile {
                x: 0,
                y: 0,
                w: width,
                h: height,
                data: jpeg(&rgb, quality)?,
            }],
        ),
        TilePlan::Tiles(indexes) => {
            let mut tiles = Vec::with_capacity(indexes.len());
            for index in indexes {
                let (x, y, w, h) = tile_rect(index, width, height);
                let piece = image::imageops::crop_imm(&rgb, x, y, w, h).to_image();
                tiles.push(Tile {
                    x,
                    y,
                    w,
                    h,
                    data: jpeg(&piece, quality)?,
                });
            }
            (false, tiles)
        }
    };
    Ok(ScreenTiles {
        source: grabbed.id,
        width,
        height,
        full: whole,
        tiles,
        pointer,
    })
}

