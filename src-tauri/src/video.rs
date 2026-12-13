//! Seeing a video: probe the file, sample evenly spaced frames across a
//! window, and tile them into one contact sheet a model can look at in a
//! single image.
//!
//! Speed is the point. Frames are pulled with a fast seek, one small ffmpeg
//! process per frame, and the sheet is written next to a cache key so a second
//! look at the same clip and window costs nothing. No frame ever reaches the
//! model on its own: a dozen stills in one picture read as one image and one
//! bill, which is what lets every model "watch" a clip in a single step.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Frames in one sheet. Past a dozen the tiles stop carrying readable detail.
pub const MAX_FRAMES: usize = 12;
/// What a short clip gets when the caller does not say.
const SHORT_FRAMES: usize = 8;
/// What a longer window gets.
const LONG_FRAMES: usize = 12;
/// A window this long or shorter samples with one decode pass.
const SHORT_SPAN_MS: u64 = 45_000;
pub const TILE_WIDTH: u32 = 480;
/// Space between tiles, in pixels.
const GAP: u32 = 6;
/// One ffprobe run may take this long before it is killed.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// One frame may take this long before it is killed.
const FRAME_TIMEOUT: Duration = Duration::from_secs(45);

/// What the user reads when no ffmpeg is installed. The tool result carries it
/// and the model relays it; plain and complete, with this system's one-line fix.
#[cfg(target_os = "windows")]
pub const INSTALL_HINT: &str = "watching a video needs the free ffmpeg tool, and this PC does not have it yet. \
     Install it once with `winget install --id Gyan.FFmpeg -e --accept-source-agreements`, then ask again.";
#[cfg(target_os = "macos")]
pub const INSTALL_HINT: &str = "watching a video needs the free ffmpeg tool, and this Mac does not have it yet. \
     Install it once with `brew install ffmpeg`, then ask again.";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub const INSTALL_HINT: &str = "watching a video needs the free ffmpeg tool, and this computer does not have it yet. \
     Install it once with your package manager (on Ubuntu or Mint: `sudo apt install ffmpeg`), then ask again.";

/// What ffprobe reports about the file.
#[derive(Debug, Clone, PartialEq)]
pub struct VideoProbe {
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
}

/// Which frames a sheet holds: a window of the clip, evenly sampled.
#[derive(Debug, Clone, PartialEq)]
pub struct FramePlan {
    pub start_ms: u64,
    pub end_ms: u64,
    pub count: usize,
}

impl FramePlan {
    /// The sampling for a clip, or for a window inside it.
    ///
    /// Without a frame count a short window gets `SHORT_FRAMES` and a long one
    /// `LONG_FRAMES`; either way the count is capped at `MAX_FRAMES`. A window
    /// that starts past the end of the clip is refused rather than clamped, so
    /// a wrong timestamp is visible in the result instead of silently showing
    /// the last second again.
    pub fn for_window(
        duration_ms: u64,
        start: Option<u64>,
        end: Option<u64>,
        frames: Option<usize>,
    ) -> Result<Self> {
        let duration = duration_ms.max(1);
        let start_ms = start.unwrap_or(0);
        if start_ms >= duration {
            bail!("the start is past the end of the clip");
        }
        let end_ms = end.unwrap_or(duration).min(duration);
        if end_ms <= start_ms {
            bail!("the end must come after the start");
        }
        let span = end_ms - start_ms;
        let count = match frames {
            Some(count) => count.clamp(1, MAX_FRAMES),
            None if span <= SHORT_SPAN_MS => SHORT_FRAMES.min(MAX_FRAMES),
            None => LONG_FRAMES.min(MAX_FRAMES),
        };
        Ok(Self {
            start_ms,
            end_ms,
            count,
        })
    }

    /// Tiles stacked vertically. Sheets stay landscape: at most three rows,
    /// which also keeps the widest sheet (four tiles) under 1920 pixels.
    pub fn rows(&self) -> usize {
        self.count.div_ceil(4).clamp(1, 3)
    }

    /// Tiles side by side, filled in reading order.
    pub fn columns(&self) -> usize {
        self.count.div_ceil(self.rows().max(1)).max(1)
    }

    /// One timestamp per frame: frame `i` sits at `start + i * span / count`.
    pub fn timestamps(&self) -> Vec<u64> {
        let span = self.end_ms.saturating_sub(self.start_ms);
        let count = self.count.max(1) as u64;
        (0..self.count)
            .map(|index| self.start_ms + span * index as u64 / count)
            .collect()
    }

    /// The frame times as one line the model can quote: "frame 1 = 0.0s, ...".
    pub fn legend(&self) -> String {
        self.timestamps()
            .iter()
            .enumerate()
            .map(|(index, ms)| format!("frame {} = {}", index + 1, stamp(*ms)))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// A moment as a plain reading: "0.0s" under a minute, "1:30.5" past it.
pub fn stamp(ms: u64) -> String {
    let seconds = ms as f64 / 1000.0;
    if seconds >= 60.0 {
        let minutes = (seconds / 60.0).floor() as u64;
        format!("{minutes}:{:04.1}s", seconds - minutes as f64 * 60.0)
    } else {
        format!("{seconds:.1}s")
    }
}

/// A time argument: plain seconds (`12`, `12.5`) or a clock reading (`1:30`,
/// `0:02.5`, `1:02:03`). Missing or null means "not given".
pub fn parse_time(value: Option<&Value>) -> Result<Option<u64>> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let seconds = match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => parse_clock(text),
        _ => None,
    };
    let Some(seconds) = seconds else {
        bail!("times are seconds like 12.5 or a clock reading like 1:30");
    };
    if !seconds.is_finite() || seconds < 0.0 {
        bail!("a time cannot be negative");
    }
    Ok(Some((seconds * 1000.0).round() as u64))
}

fn parse_clock(text: &str) -> Option<f64> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let parts: Vec<&str> = text.split(':').collect();
    if parts.len() > 3 {
        return None;
    }
    let mut total = 0.0f64;
    for (index, part) in parts.iter().enumerate() {
        let value: f64 = part.trim().parse().ok()?;
        if value < 0.0 {
            return None;
        }
        // Only the last part may carry a fraction; the ones before it are
        // whole minutes, so "1:30.5" works and "1.5:30" does not.
        let last = index + 1 == parts.len();
        if !last && (value.fract() != 0.0 || value >= 60.0) {
            return None;
        }
        total = total * 60.0 + value;
    }
    Some(total)
}

/// The frame rate ffprobe reports, "30000/1001" or a plain number.
fn parse_rate(text: &str) -> Option<f64> {
    if let Some((numerator, denominator)) = text.split_once('/') {
        let numerator = numerator.trim().parse::<f64>().ok()?;
        let denominator = denominator.trim().parse::<f64>().ok()?;
        if denominator == 0.0 {
            return None;
        }
        let value = numerator / denominator;
        return (value > 0.0).then_some(value);
    }
    text.trim().parse::<f64>().ok().filter(|value| *value > 0.0)
}

/// Read one ffprobe report. Kept pure so the parsing can be tested against a
/// captured report instead of a real file.
pub fn parse_probe(json: &str) -> Result<VideoProbe> {
    let value: Value = serde_json::from_str(json).context("ffprobe returned no readable report")?;
    let streams = value
        .get("streams")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let video = streams
        .iter()
        .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("video"))
        .ok_or_else(|| anyhow!("the file holds no video stream"))?;
    let width = video.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
    let height = video.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
    let fps = video
        .get("avg_frame_rate")
        .and_then(Value::as_str)
        .and_then(parse_rate)
        .or_else(|| {
            video
                .get("r_frame_rate")
                .and_then(Value::as_str)
                .and_then(parse_rate)
        })
        .unwrap_or(0.0);
    let seconds = value
        .get("format")
        .and_then(|format| format.get("duration"))
        .and_then(Value::as_str)
        .and_then(|text| text.parse::<f64>().ok())
        .or_else(|| {
            video
                .get("duration")
                .and_then(Value::as_str)
                .and_then(|text| text.parse::<f64>().ok())
        });
    let duration_ms = seconds
        .map(|seconds| (seconds.max(0.0) * 1000.0).round() as u64)
        .filter(|ms| *ms > 0)
        .ok_or_else(|| anyhow!("the clip's length could not be read"))?;
    let has_audio = streams
        .iter()
        .any(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("audio"));
    Ok(VideoProbe {
        duration_ms,
        width,
        height,
        fps,
        has_audio,
    })
}

/// Find the user's ffmpeg: PATH first, then the places an install usually
/// lands on this system. Nothing is bundled, so a machine without it gets the
/// plain install hint instead of a failed run.
pub fn find_ffmpeg() -> Option<PathBuf> {
    on_path("ffmpeg").or_else(|| {
        known_installs()
            .into_iter()
            .find(|candidate| candidate.is_file())
    })
}

/// The ffprobe that belongs to `ffmpeg`; it ships beside it in every build.
pub fn find_ffprobe(ffmpeg: &Path) -> Option<PathBuf> {
    let sibling = ffmpeg.with_file_name(format!("ffprobe{}", std::env::consts::EXE_SUFFIX));
    if sibling.is_file() {
        return Some(sibling);
    }
    on_path("ffprobe")
}

fn on_path(name: &str) -> Option<PathBuf> {
    // "ffmpeg.exe" on Windows, plain "ffmpeg" on Linux and macOS.
    let executable = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(&executable))
        .find(|candidate| candidate.is_file())
}

fn known_installs() -> Vec<PathBuf> {
    if !cfg!(target_os = "windows") {
        // A Mac app opened from Finder does not get Homebrew's folder on PATH.
        return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/snap/bin"]
            .iter()
            .map(|dir| Path::new(dir).join("ffmpeg"))
            .collect();
    }
    let mut candidates = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        candidates.push(
            local
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("ffmpeg.exe"),
        );
        // The winget package keeps its binaries one version folder down.
        let packages = local.join("Microsoft").join("WinGet").join("Packages");
        if let Ok(entries) = std::fs::read_dir(packages) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !name.starts_with("gyan.ffmpeg") {
                    continue;
                }
                if let Ok(inner) = std::fs::read_dir(entry.path()) {
                    for folder in inner.flatten() {
                        candidates.push(folder.path().join("bin").join("ffmpeg.exe"));
                    }
                }
            }
        }
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        candidates.push(PathBuf::from(profile).join("scoop").join("shims").join("ffmpeg.exe"));
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        candidates.push(
            PathBuf::from(program_files)
                .join("ffmpeg")
                .join("bin")
                .join("ffmpeg.exe"),
        );
    }
    candidates.push(PathBuf::from(r"C:\ffmpeg\bin\ffmpeg.exe"));
    candidates
}

#[cfg_attr(not(target_os = "windows"), allow(unused_variables))]
fn hidden(command: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Ask ffprobe about the file.
pub fn probe(ffprobe: &Path, file: &Path, cancel: &Arc<AtomicBool>) -> Result<VideoProbe> {
    let mut command = Command::new(ffprobe);
    command
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_streams",
            "-show_format",
        ])
        .arg(file)
        .stdin(Stdio::null());
    hidden(&mut command);
    let output = run_with_timeout(command, PROBE_TIMEOUT, cancel)
        .context("ffprobe could not be started")?;
    if !output.status.success() {
        bail!(
            "the file could not be read as a video: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    parse_probe(&String::from_utf8_lossy(&output.stdout))
}

/// Pull the planned frames and tile them into one sheet at `out`.
///
/// Frames land in a scratch folder beside the sheet and are cleaned up after
/// tiling; the cache is the sheet itself, so a second look reads one file.
pub fn render_sheet(
    ffmpeg: &Path,
    file: &Path,
    plan: &FramePlan,
    out: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<()> {
    let scratch = out.with_extension("frames");
    if scratch.is_dir() {
        let _ = std::fs::remove_dir_all(&scratch);
    }
    std::fs::create_dir_all(&scratch).context("could not make room for the frames")?;
    let result = (|| -> Result<()> {
        let mut frames = Vec::with_capacity(plan.count);
        for (index, at_ms) in plan.timestamps().iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                bail!("cancelled");
            }
            let frame = scratch.join(format!("frame-{:02}.jpg", index + 1));
            extract_frame(ffmpeg, file, *at_ms, &frame, cancel)?;
            frames.push(frame);
        }
        compose_sheet(&frames, plan.columns(), plan.rows(), out)
    })();
    let _ = std::fs::remove_dir_all(&scratch);
    result
}

/// One frame, at one moment: a fast seek, one frame out, scaled for a tile.
fn extract_frame(
    ffmpeg: &Path,
    file: &Path,
    at_ms: u64,
    out: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<()> {
    let mut command = Command::new(ffmpeg);
    command
        .arg("-y")
        .arg("-nostdin")
        .arg("-v")
        .arg("error")
        .arg("-ss")
        .arg(format!("{:.3}", at_ms as f64 / 1000.0))
        .arg("-i")
        .arg(file)
        .arg("-frames:v")
        .arg("1")
        .arg("-vf")
        .arg(format!("scale={TILE_WIDTH}:-2:flags=lanczos"))
        .arg("-q:v")
        .arg("4")
        .arg("-an")
        .arg("-sn")
        .arg(out)
        .stdin(Stdio::null());
    hidden(&mut command);
    let output = run_with_timeout(command, FRAME_TIMEOUT, cancel)
        .context("ffmpeg could not be started")?;
    if !output.status.success() || !out.is_file() {
        bail!(
            "no frame could be read at {}: {}",
            stamp(at_ms),
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

/// Tile frames left to right, top to bottom, on a dark background. The image
/// crate is already in the build for attachments, so no second encoder is
/// needed for the sheet.
fn compose_sheet(frames: &[PathBuf], columns: usize, rows: usize, out: &Path) -> Result<()> {
    let mut tiles = Vec::with_capacity(frames.len());
    for frame in frames {
        let image = image::open(frame)
            .with_context(|| format!("read {}", frame.display()))?
            .to_rgb8();
        tiles.push(image);
    }
    if tiles.is_empty() {
        bail!("no frames were extracted");
    }
    let tile_width = tiles.iter().map(|tile| tile.width()).max().unwrap_or(1);
    let tile_height = tiles.iter().map(|tile| tile.height()).max().unwrap_or(1);
    let columns = columns.clamp(1, tiles.len());
    let rows = rows.max(tiles.len().div_ceil(columns));
    let width = columns as u32 * tile_width + GAP * (columns as u32 + 1);
    let height = rows as u32 * tile_height + GAP * (rows as u32 + 1);
    let mut sheet = image::RgbImage::from_pixel(width, height, image::Rgb([14, 15, 17]));
    for (index, tile) in tiles.iter().enumerate() {
        let x = GAP + (index % columns) as u32 * (tile_width + GAP);
        let y = GAP + (index / columns) as u32 * (tile_height + GAP);
        image::imageops::overlay(&mut sheet, tile, x as i64, y as i64);
    }
    sheet
        .save(out)
        .with_context(|| format!("write {}", out.display()))?;
    Ok(())
}

/// Run a process to completion, killing it on the run's cancel flag or after
/// `limit`, and collect what it printed. The pipes are read only after the
/// process ends; ffmpeg is told to keep quiet (`-v error`), and a killed
/// process is waited on so no zombie is left behind.
fn run_with_timeout(mut command: Command, limit: Duration, cancel: &Arc<AtomicBool>) -> Result<Output> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().context("could not start the process")?;
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if cancel.load(Ordering::SeqCst) || started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            if cancel.load(Ordering::SeqCst) {
                bail!("cancelled");
            }
            bail!("the video tool took too long and was stopped");
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    if let Some(mut pipe) = child.stdout.take() {
        use std::io::Read;
        let _ = pipe.read_to_end(&mut stdout);
    }
    if let Some(mut pipe) = child.stderr.take() {
        use std::io::Read;
        let _ = pipe.read_to_end(&mut stderr);
    }
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

