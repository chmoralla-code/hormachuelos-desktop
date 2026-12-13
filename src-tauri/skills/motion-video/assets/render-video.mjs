// Renders a "seekable scene" HTML file to MP4: seeks the page frame by frame,
// screenshots each frame and pipes the JPEGs into ffmpeg. The scene must
// expose window.ready (a Promise) and window.seek(t) - see the motion-video
// skill for the contract.
//
//   node render-video.mjs scene.html --out out.mp4 --width 1080 --height 1920 --duration 23 --fps 30
//   node render-video.mjs scene.html --out out.mp4 --duration 12 --audio mix.wav --audio vo.mp3
//   node render-video.mjs scene.html --stills 2,8,19      PNG stills -> stills/
//   node render-video.mjs scene.html --verify out.mp4 --duration 23   check an existing render
//   node render-video.mjs scene.html --out draft.mp4 --duration 23 --draft   quick look
//
// Speed: the frames are split across --workers browser tabs (default: up to
// 4, by CPU count) that render side by side into segments, joined without
// re-encoding at the end - the same frames as one tab, a few times faster.
// --draft renders half size at 15 fps with a fast encode for a quick watch;
// never hand a draft over - render the final without it.
//
// Motion blur is opt-in per scene: a scene that sets
//   window.motionBlur = { samples: 16, shutter: 0.5, speed: (t) => 0..1, cuts: [s, ...] }
// gets each frame as the average of up to `samples` sub-frames spread over
// the shutter (a share of the frame's interval: 0.5 is a 180° shutter),
// opened toward 1 as speed(t) nears 1 - a whip or a zoom smears, a slow push
// does not. The sub-frames never cross a cut in `cuts`. Drafts and stills stay sharp.
//
// Frames bigger than 1080p are encoded at H.264 Level 5.2, the most phones,
// TVs and browsers decode, at a bitrate capped to keep the file under 1 GB;
// a size or frame rate past the level is refused.
//
// After a render it verifies the MP4 (playable header, duration, a decoded
// frame, audible audio when --audio was given). --no-verify skips the check.
import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, openSync, readSync, closeSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };

// -- args: one positional scene file, every --flag takes a value, --audio
//    repeats; --no-verify takes no value.
const opts = {};
const audio = [];
let sceneFile = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--no-verify") { opts["no-verify"] = "1"; continue; }
  if (arg === "--draft") { opts.draft = "1"; continue; }
  if (!arg.startsWith("--")) { sceneFile = arg; continue; }
  const value = argv[++i];
  if (arg === "--audio") audio.push(value);
  else opts[arg.slice(2)] = value;
}
const width = Number(opts.width ?? 1920);
const height = Number(opts.height ?? 1080);
const draft = Boolean(opts.draft);
// A draft is half the pixels each way and at most 15 fps: about an eighth of
// the work, enough to judge timing and layout.
const fps = draft ? Math.min(15, Number(opts.fps ?? 30)) : Number(opts.fps ?? 30);
const scale = draft ? 0.5 : 1;
const duration = Number(opts.duration);
const stills = opts.stills?.split(",").map(Number).filter((t) => Number.isFinite(t));
const out = opts.out;
const verifyOnly = opts.verify;                 // check an existing file and stop

// ---- the run-folder rule
// Every run writes into its own video/run-<id>/. A scene that reaches outside
// it is pulling in footage from an earlier run, which is how a film ends up
// advertising yesterday's build. Pass --allow-outside deliberately when the
// project genuinely shares an asset (a logo, the app's own icon).
if (opts.run && sceneFile && !opts["allow-outside"]) {
  const runDir = path.resolve(opts.run);
  if (!existsSync(runDir)) {
    console.error(`the run folder does not exist: ${opts.run} - create video/run-<id>/ and work inside it`);
    process.exit(1);
  }
  const sceneDir = path.dirname(path.resolve(sceneFile));
  if (!sceneDir.startsWith(runDir)) {
    console.error(`the scene lives outside this run's folder (${path.relative(runDir, sceneDir) || "elsewhere"}). ` +
      `Copy it into ${opts.run} or pass --allow-outside. A film built from an earlier run's files is the failure this rule exists to stop.`);
    process.exit(1);
  }
}
const wantVerify = !stills && !opts["no-verify"];

if (!sceneFile && !verifyOnly) die("usage: node render-video.mjs scene.html --out out.mp4 --duration S [--width W --height H --fps N --audio f] | --stills t,t,... | --verify out.mp4 --duration S");
if (sceneFile && !existsSync(sceneFile)) die(`scene file not found: ${sceneFile}`);
if (!stills && !verifyOnly && (!out || !Number.isFinite(duration) || duration <= 0)) {
  die("a render needs --out <file.mp4> and --duration <seconds> (or pass --stills for PNG frames)");
}
for (const file of audio) if (!existsSync(file)) die(`audio file not found: ${file}`);

// ---- tools: ffmpeg, ffprobe and a Chromium on Windows, macOS and Linux.
// The same block sits in every kit script (each runs standalone), so they
// all find the same programs. PATH first, then where installs usually land.
function findTool(name) {
  const win = process.platform === "win32";
  const exe = win ? `${name}.exe` : name;
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
  }
  const spots = [];
  if (win) {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      spots.push(path.join(local, "Microsoft", "WinGet", "Links", exe));
      const packages = path.join(local, "Microsoft", "WinGet", "Packages");
      try {
        for (const entry of readdirSync(packages)) {
          if (!entry.toLowerCase().startsWith("gyan.ffmpeg")) continue;
          for (const folder of readdirSync(path.join(packages, entry))) spots.push(path.join(packages, entry, folder, "bin", exe));
        }
      } catch { /* no winget packages on this PC */ }
    }
    if (process.env.USERPROFILE) spots.push(path.join(process.env.USERPROFILE, "scoop", "shims", exe));
    if (process.env.ProgramFiles) spots.push(path.join(process.env.ProgramFiles, "ffmpeg", "bin", exe));
    spots.push(`C:/ffmpeg/bin/${exe}`);
  } else {
    spots.push(`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`, `/snap/bin/${name}`);
  }
  return spots.find((spot) => existsSync(spot)) ?? null;
}
function needTool(name) {
  const found = findTool(name);
  if (found) return found;
  const how = process.platform === "win32" ? "winget install --id Gyan.FFmpeg -e --accept-source-agreements"
    : process.platform === "darwin" ? "brew install ffmpeg" : "sudo apt install ffmpeg (or your distro's package)";
  console.error(`${name} not found - install ffmpeg (${how}), then run this again`);
  process.exit(1);
}
function findBrowser(override) {
  const home = process.env.HOME ?? "";
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    override,
    process.env.CHROME_PATH,
    // Windows: Chrome, then Edge (on every Windows 10/11). Edge WebView2 is
    // not a fallback - it cannot be launched as a browser on its own.
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    local && `${local}/Google/Chrome/Application/chrome.exe`,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    home && `${home}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ];
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  // Linux: the usual names, on PATH or in the usual folders
  if (process.platform !== "win32") {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "brave-browser"]) {
      const found = findTool(name);
      if (found) return found;
    }
  }
  return null;
}
function needBrowser(override) {
  const found = findBrowser(override);
  if (found) return found;
  console.error("no Chrome, Edge or Chromium found - install one, or pass --chrome <path> / set CHROME_PATH");
  process.exit(1);
}

// -- the post-render check: proves the MP4 is a real playable file, not just
//    bytes on disk. Catches the classic failure - a truncated or corrupt
//    file that "wrote fine" but will not open.
function verify(file, expectSeconds, expectAudio) {
  const problems = [];
  const head = Buffer.alloc(16);
  try {
    const fd = openSync(file, "r");
    readSync(fd, head, 0, 16, 0);
    closeSync(fd);
  } catch (err) {
    die(`verify: cannot read ${file}: ${err.message}`);
  }
  if (!head.slice(4, 8).toString("latin1").includes("ftyp")) {
    problems.push("missing the MP4 ftyp header - the file is not a playable video");
  }
  const probe = spawnSync(needTool("ffprobe"), [
    "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file,
  ], { encoding: "utf8" });
  const seconds = Number((probe.stdout ?? "").trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    problems.push("ffprobe cannot read a duration - the file will not open");
  } else if (Number.isFinite(expectSeconds) && Math.abs(seconds - expectSeconds) > 1.0) {
    problems.push(`duration ${seconds.toFixed(1)}s is off the expected ${expectSeconds.toFixed(1)}s`);
  }
  // one frame must decode
  const frame = spawnSync(needTool("ffmpeg"), ["-v", "error", "-i", file, "-frames:v", "1", "-f", "null", "-"], { encoding: "utf8" });
  if (frame.status !== 0) problems.push("no video frame decodes");
  // an audio stream exists and is not silent
  const streams = spawnSync(needTool("ffprobe"), [
    "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file,
  ], { encoding: "utf8" });
  const hasAudio = (streams.stdout ?? "").includes("audio");
  if (expectAudio && !hasAudio) {
    problems.push("no audio stream - --audio inputs were given but the file is silent");
  } else if (hasAudio) {
    const vol = spawnSync(needTool("ffmpeg"), ["-i", file, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
    const mean = /mean_volume:\s*(-?[\d.]+)/.exec(vol.stderr ?? "");
    if (!mean || Number(mean[1]) < -70) problems.push("the audio track is silent");
  }
  if (problems.length) {
    console.error(`verify ${file} FAILED:`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`verify ${file}: ok (${seconds.toFixed(1)}s${hasAudio ? ", audio heard" : ""})`);
}

if (verifyOnly) {
  verify(verifyOnly, duration, audio.length > 0);
  process.exit(0);
}

let ffmpegPath = null;

// -- ffmpeg must exist before a frame is rendered.
if (!stills) {
  ffmpegPath = needTool("ffmpeg");
}

const executablePath = needBrowser(opts.chrome);
// An --out into a folder that does not exist yet (renders/, out/) is made,
// rather than failing after the browser has started.
if (out) mkdirSync(path.dirname(path.resolve(out)), { recursive: true });

// -- load the scene and wait for its own ready promise.
const browser = await chromium.launch({ executablePath, args: ["--allow-file-access-from-files", "--autoplay-policy=no-user-gesture-required"] });

async function openScene() {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("page error:", error.message));
  await page.goto(pathToFileURL(path.resolve(sceneFile)).href);
  await page.evaluate(() => window.ready);
  const canSeek = await page.evaluate(() => typeof window.seek === "function");
  if (!canSeek) die("the scene does not define window.seek(t) - see the motion-video skill for the scene contract");
  return page;
}

// One round trip per frame: seek, then - for scenes holding <video> (the
// site-tour pattern, or films playing inside frames) - wait until every seek
// has presented; readyState alone passes while a seek is mid-air.
const seekAndSettle = (page, t) => page.evaluate(async (t) => {
  window.seek(t);
  for (const v of document.querySelectorAll("video")) {
    for (let i = 0; i < 80 && (v.readyState < 2 || v.seeking); i++) await new Promise((r) => setTimeout(r, 25));
  }
}, t);

// The sub-frame times of each frame from..to-1, read from the scene's
// window.motionBlur (null when it has none). Runs in the page. A window that
// would cross a cut is moved off it, not shrunk: the fastest frame of a whip
// sits right at the cut, and shrinking there is what would leave it sharp.
function planBlur({ from, to, fps, duration }) {
  const blur = window.motionBlur;
  if (!blur) return null;
  const unit = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const subs = Math.max(2, Math.min(16, Math.round(Number(blur.samples) || 6)));
  const base = unit(blur.shutter ?? 0.5);
  const speed = (t) => (typeof blur.speed === "function" ? unit(blur.speed(t)) : 0);
  const cuts = [0, ...(blur.cuts ?? []).map(Number).filter((c) => c > 0 && c < duration), duration].sort((a, b) => a - b);
  const times = [];
  for (let frame = from; frame < to; frame++) {
    const t = frame / fps, half = 0.5 / fps;
    // The fastest moment anywhere in the frame's interval opens the shutter.
    const fast = Math.max(speed(t - half), speed(t), speed(t + half));
    const width = (base + (1 - base) * fast) / fps;
    let shot = 0;
    while (shot < cuts.length - 2 && cuts[shot + 1] <= t) shot++;
    const c0 = cuts[shot], c1 = cuts[shot + 1];
    let a = t - width / 2, z = t + width / 2;
    if (a < c0) { a = c0; z = Math.min(c1, c0 + width); }
    if (z > c1) { z = c1; a = Math.max(c0, c1 - width); }
    // Distinct instants go where the motion is: a whip gets them all (fewer
    // step into visible ghosts), a slow frame a quarter. Repeats keep the mean even.
    const k = Math.max(1, Math.min(subs, Math.round(subs * (z - a) * fps * (0.25 + 0.75 * fast))));
    const at = Array.from({ length: k }, (_, j) => a + ((j + 0.5) * (z - a)) / k);
    times.push(Array.from({ length: subs }, (_, j) => at[Math.floor((j * k) / subs)]));
  }
  return { subs, times };
}

// The DevTools capture skips Playwright's per-shot waits; the pixels are the
// same. Falls back to page.screenshot where the protocol call is refused.
async function frameGrabber(page) {
  let cdp = null;
  try { cdp = await page.context().newCDPSession(page); } catch { /* not Chromium */ }
  return async () => {
    if (cdp) {
      try {
        const shot = await cdp.send("Page.captureScreenshot", {
          // Quality 100: at 92 small type picked up block noise before x264 even saw it.
          format: "jpeg", quality: draft ? 85 : 100, optimizeForSpeed: true,
          ...(scale !== 1 ? { clip: { x: 0, y: 0, width, height, scale } } : {}),
        });
        return Buffer.from(shot.data, "base64");
      } catch { cdp = null; }
    }
    if (scale !== 1) die("a draft needs the DevTools capture, which this browser refused - render without --draft");
    return page.screenshot({ type: "jpeg", quality: draft ? 85 : 100 });
  };
}

const name = path.basename(sceneFile, path.extname(sceneFile));
if (stills) {
  // -- stills: one PNG per listed time, for cheap beat checks.
  const page = await openScene();
  mkdirSync("stills", { recursive: true });
  for (const t of stills) {
    await seekAndSettle(page, t);
    await page.waitForTimeout(180);
    const file = path.join("stills", `${name}-${t}.png`);
    await page.screenshot({ path: file });
    console.log(file);
  }
} else {
  // -- render: each worker streams JPEG frames of its own stretch into its
  //    own ffmpeg, writing a video-only segment; the segments are then joined
  //    without re-encoding and the audio inputs muxed on top.
  const totalFrames = Math.round(duration * fps);
  const cpus = os.availableParallelism?.() ?? os.cpus().length;
  const autoWorkers = Math.max(1, Math.min(4, Math.floor(cpus / 3)));
  const asked = Number(opts.workers ?? autoWorkers);
  const workers = Math.max(1, Math.min(Number.isFinite(asked) ? Math.floor(asked) : 1, 8, Math.ceil(totalFrames / 30)));
  const work = mkdtempSync(path.join(os.tmpdir(), "render-"));
  const cleanup = () => { try { rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ } };
  const started = Date.now();
  let done = 0;
  let failed = null;

  const encodeArgs = draft
    ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]
    : ["-c:v", "libx264", "-preset", "slow", "-crf", "17", "-tune", "animation"];
  // Past 1080p, Level 5.2 (macroblock limits from the H.264 spec, Table A-1).
  const blocks = Math.ceil((width * scale) / 16) * Math.ceil((height * scale) / 16);
  if (blocks > 8704) {
    if (blocks > 36864 || blocks * fps > 2073600) {
      await browser.close();
      die(`${width}x${height} at ${fps} fps is past H.264 Level 5.2 (4K at 60 fps), which most players cannot decode - render 3840x2160 at 30 fps or smaller`);
    }
    // Under 1 GB at any length (finish-film checks it): each segment holds to
    // maxrate x its length plus one buffer, the audio on top; never past the
    // level's own 240 Mbit/s.
    const maxrate = Math.floor(Math.min(240e6, (0.95 * 8e9) / (duration + workers) - 256e3) / 1000);
    encodeArgs.push("-level:v", "5.2", "-maxrate", `${maxrate}k`, "-bufsize", `${maxrate}k`);
  }

  async function renderSegment(index, from, to) {
    const page = await openScene();
    const grab = await frameGrabber(page);
    const blur = draft ? null : await page.evaluate(planBlur, { from, to, fps, duration });
    const subs = blur?.subs ?? 1;
    if (blur && index === 0) console.log(`motion blur: up to ${subs} sub-frames a frame`);
    const file = path.join(work, `seg-${index}.mp4`);
    const ffmpeg = spawn(ffmpegPath, [
      "-v", "error", "-y",
      "-f", "image2pipe", "-framerate", String(fps * subs), "-c:v", "mjpeg", "-i", "-",
      // Blur: each run of `subs` sub-frames is averaged and kept as one frame.
      // yuv420p needs an even width and height: an odd size gets one black
      // pixel of padding instead of a refused encode.
      "-vf", [
        ...(blur ? [`tmix=frames=${subs}`, `select='eq(mod(n\\,${subs})\\,${subs - 1})'`, `setpts=N/(${fps}*TB)`] : []),
        "pad=ceil(iw/2)*2:ceil(ih/2)*2",
      ].join(","),
      ...(blur ? ["-r", String(fps)] : []),
      ...encodeArgs, "-pix_fmt", "yuv420p", "-an",
      file,
    ], { stdio: ["pipe", "inherit", "inherit"] });
    // Watch for ffmpeg ending from the start: if it stops mid-render (a bad
    // argument, a full disk), the frame loop must stop too instead of waiting
    // forever on a pipe nobody reads.
    let ffmpegExit = null;
    const exited = new Promise((resolve) => {
      ffmpeg.on("close", (code) => { ffmpegExit = code ?? 1; resolve(ffmpegExit); });
      ffmpeg.on("error", (err) => { ffmpegExit = 1; console.error(`ffmpeg could not start: ${err.message}`); resolve(1); });
    });
    ffmpeg.stdin.on("error", () => { /* EPIPE after ffmpeg exits - reported below */ });
    for (let frame = from; frame < to; frame++) {
      if (ffmpegExit !== null || failed) break;
      let shotAt = null, jpeg = null;
      for (const t of blur ? blur.times[frame - from] : [frame / fps]) {
        if (t !== shotAt) { await seekAndSettle(page, t); jpeg = await grab(); shotAt = t; }
        if (!ffmpeg.stdin.write(jpeg)) await Promise.race([new Promise((resolve) => ffmpeg.stdin.once("drain", resolve)), exited]);
      }
      done++;
      if (done % 90 === 0) console.log(`frame ${done}/${totalFrames} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
    }
    ffmpeg.stdin.end();
    const code = await exited;
    await page.context().close();
    if (code !== 0 && !failed) failed = `ffmpeg stopped early (exit ${code}) - its error is printed above`;
    return file;
  }

  const per = Math.ceil(totalFrames / workers);
  const ranges = [];
  for (let from = 0; from < totalFrames; from += per) ranges.push([from, Math.min(totalFrames, from + per)]);
  console.log(`rendering ${totalFrames} frames${draft ? " (draft: half size, 15 fps)" : ""} on ${ranges.length} worker${ranges.length > 1 ? "s" : ""}`);
  let segments = [];
  try {
    segments = await Promise.all(ranges.map(([from, to], index) => renderSegment(index, from, to)));
  } catch (err) {
    failed = failed ?? err.message;
  }
  if (failed) {
    await browser.close();
    cleanup();
    die(`${failed}; nothing was written to ${out}`);
  }

  // Join: the segments share one encoder setup, so they concatenate as they
  // are; the audio inputs ride on top exactly as a single-tab render had them.
  const list = path.join(work, "segments.txt");
  writeFileSync(list, segments.map((file) => `file '${file.replace(/\\/g, "/")}'`).join("\n"));
  const join = spawnSync(ffmpegPath, [
    "-v", "error", "-y",
    "-f", "concat", "-safe", "0", "-i", list,
    ...audio.flatMap((file) => ["-i", file]),
    "-c:v", "copy",
    // 256k, not 192k: at 192k the AAC encoder overshot sharp clicks by up to
    // 2.7 dB (mix -2.6 dBFS true peak, film +0.1); at 256k it holds the mix's peak.
    ...(audio.length ? ["-c:a", "aac", "-b:a", "256k", "-shortest"] : ["-an"]),
    "-movflags", "+faststart",
    out,
  ], { stdio: ["ignore", "inherit", "inherit"] });
  cleanup();
  if (join.status !== 0) {
    await browser.close();
    die(`joining the segments failed (exit ${join.status}) - its error is printed above; nothing was written to ${out}`);
  }
  console.log(`wrote ${out} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
}
await browser.close();

if (wantVerify) verify(out, duration, audio.length > 0);
