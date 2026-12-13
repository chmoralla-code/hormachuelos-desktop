// score-video.mjs - rates a finished render out of 10, from the pixels and
// the sound the viewer actually gets. Run it after `verify ... ok`:
//
//   node score-video.mjs promo.mp4 [--beats beats.json] [--vertical] [--look kinetic]
//
// It scores eight things and prints what to fix, with timestamps:
//   hook      - does something move in the first second?
//   motion    - is every second alive, or do stretches sit still?
//   pacing    - how long does each shot hold? (promo sweet spot 0.6-2.2s)
//   frame     - is there something big to look at? Empty space is fine
//               around one clear subject; small things in a void are not
//   edges     - is text or UI sliced off at the left/right edge?
//   variety   - do the shots look different, or is it one layout on repeat?
//   sync      - do the cuts land on the music's beats? (needs --beats)
//   sound     - is there a soundtrack, at a sane loudness, unclipped?
//
// The overall score is a weighted mean. 9.0 or more passes; below that the
// "fix" lines say which seconds to rework before rendering again. A hard
// fault - edges under 9, variety under 7, or a blank stretch of half a second
// or more - holds the overall under 9, so energy elsewhere cannot average a
// cropped, repetitive or gapped film into a pass. Frame
// use is weighed, never a cap: a dark or airy site is flat by design, and
// chasing that number once cost a run its whole step budget (Oct 18).
//
// --look kinetic judges the kinetic film, which never parks: pacing becomes
// cuts per 10s (8-20, not the promo's 0.6-2.2s shots), and a ninth score,
// kinetic, is the share of still frames before the end card. Over 25% still,
// or one hold longer than 0.6s, caps the film below 9 like the faults above.
//
// --look library judges a library-film.html film, where each shot carries one
// line of the story and its own motion: shots average 0.8-3.2s (not 0.6-2.2s)
// and a long shot is one over 4.2s.
// Writes
// score.json beside the video. Needs only ffmpeg/ffprobe (same search as
// render-video.mjs).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
let file = null;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) { file = arg; continue; }
  const key = arg.slice(2);
  if (key === "vertical") opts.vertical = true;
  else if (key === "require") opts.require = Number(argv[++i]);
  else opts[key] = argv[++i];
}
if (!file || !existsSync(file)) die("usage: node score-video.mjs video.mp4 [--beats beats.json] [--vertical] [--speed N]");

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

const ffmpeg = needTool("ffmpeg");
const ffprobe = needTool("ffprobe");

// -- what the file is.
const probe = JSON.parse(spawnSync(ffprobe, ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], { encoding: "utf8" }).stdout || "{}");
const video = (probe.streams ?? []).find((s) => s.codec_type === "video");
const hasAudio = (probe.streams ?? []).some((s) => s.codec_type === "audio");
if (!video) die("no video stream in " + file);
const duration = Number(probe.format?.duration ?? video.duration ?? 0);
const width = Number(video.width), height = Number(video.height);

// -- frames: small greyscale copies, 10 per second.
const FPS = 10;
const SW = 72;
const SH = Math.max(2, Math.round((SW * height) / width / 2) * 2);
const frameSize = SW * SH;
const raw = await new Promise((resolve, reject) => {
  const proc = spawn(ffmpeg, ["-v", "error", "-i", file, "-vf", `fps=${FPS},scale=${SW}:${SH}:flags=area,format=gray`, "-f", "rawvideo", "-"]);
  const chunks = [];
  proc.stdout.on("data", (c) => chunks.push(c));
  proc.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error("ffmpeg could not decode the frames"))));
});
const frames = [];
for (let off = 0; off + frameSize <= raw.length; off += frameSize) frames.push(raw.subarray(off, off + frameSize));
if (frames.length < 3) die("too few frames to judge");

// Change between neighbouring frames, 0..1.
const diffs = [0];
for (let i = 1; i < frames.length; i++) {
  const a = frames[i - 1], b = frames[i];
  let sum = 0;
  for (let p = 0; p < frameSize; p++) sum += Math.abs(a[p] - b[p]);
  diffs.push(sum / frameSize / 255);
}
const tOf = (i) => i / FPS;

// Cuts and transitions. A hard cut is one big jump between neighbours; a
// wipe or fade spreads the same change over a few frames, so the frame is
// also compared with the one half a second back, and the peak of that
// change marks the transition.
const CUT = 0.09;
const WINDOW = Math.round(FPS / 2);
const span = (a, b) => {
  let sum = 0;
  for (let p = 0; p < frameSize; p++) sum += Math.abs(frames[a][p] - frames[b][p]);
  return sum / frameSize / 255;
};
const change = frames.map((_, i) => (i < WINDOW ? 0 : span(i, i - WINDOW)));
const cuts = [];
for (let i = 1; i < frames.length; i++) {
  const hard = diffs[i] >= CUT;
  // A window that spans a hard cut already shows that cut's change; it is
  // not a second transition (the push or slam after a cut used to count).
  let spansCut = false;
  for (let k = Math.max(1, i - WINDOW); k <= i; k++) if (diffs[k] >= CUT) spansCut = true;
  const peak = !spansCut && change[i] >= 0.1 && change[i] >= (change[i - 1] ?? 0) && change[i] >= (change[i + 1] ?? 0);
  if (!hard && !peak) continue;
  // A wipe's peak sits mid-move; its cut time is the middle of the window.
  const t = hard ? tOf(i) : tOf(i - WINDOW / 2);
  if (cuts.length === 0 || t - cuts[cuts.length - 1] > 0.35) cuts.push(Math.max(0, t));
}

// Per-second motion, without the cut spikes, which are not "movement".
const seconds = Math.max(1, Math.floor(duration));
const perSecond = [];
for (let s = 0; s < seconds; s++) {
  const span = diffs.slice(s * FPS + 1, (s + 1) * FPS + 1).filter((d) => d < CUT);
  perSecond.push(span.length ? span.reduce((x, y) => x + y, 0) / span.length : 0);
}
const STILL = 0.0015; // below this a second reads as a held frame
// The last two seconds may hold on purpose (the end card breathes).
const judged = perSecond.slice(0, Math.max(1, seconds - 2));
const stillSeconds = judged.map((m, s) => ({ s, m })).filter(({ m }) => m < STILL).map(({ s }) => s);
const meanMotion = judged.reduce((x, y) => x + y, 0) / judged.length;

// Frame use: share of 6x6 blocks that are flat (no detail) in sampled frames.
function flatShare(frame) {
  const B = 6;
  let flat = 0, total = 0;
  for (let by = 0; by + B <= SH; by += B) {
    for (let bx = 0; bx + B <= SW; bx += B) {
      let sum = 0, sq = 0;
      for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) {
        const v = frame[(by + y) * SW + bx + x];
        sum += v; sq += v * v;
      }
      const n = B * B, mean = sum / n, sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
      total++;
      if (sd < 2.2) flat++;
    }
  }
  return flat / total;
}
// A clear subject: the bounding box of the biggest connected patch of detail,
// as a share of the frame. Empty space is fine when one thing - a huge word,
// a phone, one screen - holds the eye: the 10/10 reference films leave half
// the frame empty and still read well (Oct 19, five samples: subject 0.54-0.80,
// empty 0.25-0.46). Small text alone in a big frame measures about 0.02.
function subjectShare(frame) {
  const B = 3, GW = Math.floor(SW / B), GH = Math.floor(SH / B);
  const busy = new Uint8Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    let sum = 0, sq = 0;
    for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) {
      const v = frame[(gy * B + y) * SW + gx * B + x];
      sum += v; sq += v * v;
    }
    const n = B * B;
    if (Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2)) >= 2.2) busy[gy * GW + gx] = 1;
  }
  const seen = new Uint8Array(GW * GH);
  let best = 0;
  for (let k = 0; k < busy.length; k++) {
    if (!busy[k] || seen[k]) continue;
    let x0 = GW, y0 = GH, x1 = -1, y1 = -1;
    const stack = [k];
    seen[k] = 1;
    while (stack.length) {
      const c = stack.pop(), cx = c % GW, cy = (c - cx) / GW;
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
        const nk = ny * GW + nx;
        if (busy[nk] && !seen[nk]) { seen[nk] = 1; stack.push(nk); }
      }
    }
    best = Math.max(best, ((x1 - x0 + 1) * (y1 - y0 + 1)) / (GW * GH));
  }
  return best;
}
const SUBJECT = 0.08, EMPTY = 0.4;
const sampleEvery = Math.max(1, Math.floor(frames.length / 40));
const flats = [];
for (let i = 0; i < frames.length; i += sampleEvery) {
  const share = flatShare(frames[i]), subject = subjectShare(frames[i]);
  // Weak: mostly empty AND nothing big enough to hold the eye.
  flats.push({ t: tOf(i), share, subject, weak: share > EMPTY && subject < SUBJECT });
}
const meanFlat = flats.reduce((x, f) => x + f.share, 0) / flats.length;
const weakFrames = flats.filter((f) => f.weak);
const weakShare = weakFrames.length / flats.length;

// Blank: every frame, not a sample - a screen with next to nothing on it (a
// corner logo on a plain wash) held for half a second or more reads as a
// frozen or broken video. The frame score samples too sparsely to see one, and
// a 9.6 film shipped with 0.8s of empty lavender before its end card (Oct 20).
// A fade in the first or last half second is an opening or a close, not a gap.
const BLANK_SUBJECT = 0.03, BLANK_FLAT = 0.85, BLANK_RUN = 0.5;
const blankRuns = [];
let blankFrom = -1;
for (let i = 0; i <= frames.length; i++) {
  const t = tOf(i);
  const blank = i < frames.length && t >= 0.5 && t <= duration - 0.5
    && flatShare(frames[i]) > BLANK_FLAT && subjectShare(frames[i]) < BLANK_SUBJECT;
  if (blank && blankFrom < 0) blankFrom = i;
  if (!blank && blankFrom >= 0) {
    if ((i - blankFrom) / FPS >= BLANK_RUN) blankRuns.push({ t0: tOf(blankFrom), t1: t });
    blankFrom = -1;
  }
}

// A sharper look, 2 frames a second at 360px wide, for what the 72px frames
// blur away: text at the edges and the layout of each shot.
const LW = 360;
const LH = Math.max(2, Math.round((LW * height) / width / 2) * 2);
const LFPS = 2;
const largeRaw = await new Promise((resolve, reject) => {
  const proc = spawn(ffmpeg, ["-v", "error", "-i", file, "-vf", `fps=${LFPS},scale=${LW}:${LH}:flags=area,format=gray`, "-f", "rawvideo", "-"]);
  const chunks = [];
  proc.stdout.on("data", (c) => chunks.push(c));
  proc.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error("ffmpeg could not decode the frames"))));
});
const large = [];
for (let off = 0; off + LW * LH <= largeRaw.length; off += LW * LH) large.push(largeRaw.subarray(off, off + LW * LH));

// Edges: sharp detail (text, buttons, chips) in the outer 4px column means
// something runs off the frame. Soft gradients and stripes are not sharp.
function edgeShare(frame, x0) {
  const STRIP = 4, BH = 8;
  let sharp = 0, total = 0;
  for (let by = 0; by + BH <= LH; by += BH) {
    total++;
    let step = 0, sum = 0, sq = 0;
    for (let y = by; y < by + BH; y++) for (let x = x0; x < x0 + STRIP; x++) {
      const v = frame[y * LW + x];
      sum += v; sq += v * v;
      if (y + 1 < by + BH) step = Math.max(step, Math.abs(v - frame[(y + 1) * LW + x]));
      if (x + 1 < x0 + STRIP) step = Math.max(step, Math.abs(v - frame[y * LW + x + 1]));
    }
    const n = STRIP * BH, sd = Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
    if (step > 50 && sd > 18) sharp++;
  }
  return sharp / total;
}
const edgeFrames = large.map((frame, i) => ({ t: i / LFPS, share: Math.max(edgeShare(frame, 0), edgeShare(frame, LW - 4)) }));
const clipped = edgeFrames.filter((f) => f.share > 0.06);
const clippedShare = large.length ? clipped.length / large.length : 0;

// Variety: each second's coarse layout (a 9-wide grid of brightness,
// normalised so a colour wash does not hide a repeat), compared with every
// second at least 3s away. A share of near-identical pairs above 0.6 is one
// template on repeat.
function layout(frame) {
  const GW = 9, GH = Math.max(2, Math.round((GW * LH) / LW));
  const cells = [];
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    let sum = 0, n = 0;
    for (let y = Math.floor((gy * LH) / GH); y < Math.floor(((gy + 1) * LH) / GH); y += 2)
      for (let x = Math.floor((gx * LW) / GW); x < Math.floor(((gx + 1) * LW) / GW); x += 2) { sum += frame[y * LW + x]; n++; }
    cells.push(sum / Math.max(1, n));
  }
  const mean = cells.reduce((a, b) => a + b, 0) / cells.length;
  const sd = Math.sqrt(cells.reduce((a, b) => a + (b - mean) ** 2, 0) / cells.length) || 1;
  return cells.map((c) => (c - mean) / sd);
}
const layouts = large.filter((_, i) => i % LFPS === 1).map(layout);
let pairs = 0, alike = 0;
for (let i = 0; i < layouts.length; i++) for (let j = i + 3; j < layouts.length; j++) {
  const a = layouts[i], b = layouts[j];
  const corr = a.reduce((acc, x, k) => acc + x * b[k], 0) / a.length;
  pairs++;
  if (corr > 0.8) alike++;
}
const alikeShare = pairs ? alike / pairs : 0;

// Hook: real movement (or a cut) inside the first second.
const firstSecond = diffs.slice(1, FPS + 1);
// Thin bright things racing over a dark frame (light streaks, a dot) move a
// lot in one place but barely shift the whole-frame mean: also take the
// busiest 6x6 block, scaled so a strong local move counts like a broad one.
function localMotion(a, b) {
  let most = 0;
  for (let by = 0; by + 6 <= SH; by += 6) for (let bx = 0; bx + 6 <= SW; bx += 6) {
    let sum = 0;
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) { const p = (by + y) * SW + bx + x; sum += Math.abs(a[p] - b[p]); }
    most = Math.max(most, sum / 36 / 255);
  }
  return most;
}
let hookLocal = 0;
for (let i = 1; i <= Math.min(FPS, frames.length - 1); i++) hookLocal = Math.max(hookLocal, localMotion(frames[i - 1], frames[i]));
const hookMotion = Math.max(...firstSecond, hookLocal / 5);
const hookCut = cuts.some((t) => t <= 1.0);

// Shots.
const bounds = [0, ...cuts, duration];
const shots = [];
for (let i = 1; i < bounds.length; i++) shots.push({ t0: bounds[i - 1], t1: bounds[i], len: bounds[i] - bounds[i - 1] });
const meanShot = duration / shots.length;
const kinetic = opts.look === "kinetic";
const library = opts.look === "library";
// --speed (the brief's FILM.speed for its elements): a faster film cuts as
// much more often (make-brief's shot guidance), so every pacing band below
// moves with it. 1 is the bands as measured.
const pace = Math.min(3, Math.max(0.5, Number(opts.speed) || 1));
const SHOT_MIN = Math.max(0.5, (library ? 0.8 : 0.6) / pace), SHOT_MAX = (library ? 3.2 : 2.2) / pace;
const longShots = shots.filter((s, i) => s.len > (kinetic ? 2.0 : library ? 4.2 : 3.0) / pace && i !== shots.length - 1);

// Never park. A frame that barely changes from the one before is still; the
// end card (from the last cut, at most the last 3s) may hold, nothing before
// it. Measured for every film, gated only for the kinetic look.
const STILL_FRAME = 0.0015;
const endCard = cuts.length ? Math.max(cuts[cuts.length - 1], duration - 3) : duration - 2;
let stillFrames = 0, judgedFrames = 0, streak = 0;
let hold = { len: 0, t0: 0 };
for (let i = 1; i < frames.length && tOf(i) < endCard; i++) {
  judgedFrames++;
  if (diffs[i] >= STILL_FRAME) { streak = 0; continue; }
  stillFrames++;
  streak++;
  if (streak > hold.len) hold = { len: streak, t0: tOf(i - streak) };
}
const stillShare = judgedFrames ? stillFrames / judgedFrames : 0;
const longestHold = hold.len / FPS;
const cutsPer10 = (cuts.length / duration) * 10;
const KINETIC_CUTS = [8 * pace, 20 * pace].map((n) => Math.round(n * 10) / 10), KINETIC_STILL = 0.25, KINETIC_HOLD = Math.round((0.6 / pace) * 100) / 100;

// Beat sync.
let syncShare = null;
if (opts.beats && !existsSync(opts.beats)) die(`beats file not found: ${opts.beats}`);
if (opts.beats) {
  const grid0 = JSON.parse(readFileSync(opts.beats, "utf8"));
  const beats = grid0.beats_sec ?? [];
  // A grid made with --start is on the film's clock already.
  const offset = grid0.music_start != null ? 0 : Number(opts["music-start"] ?? 0);
  const grid = beats.map((b) => b - offset).filter((b) => b >= 0 && b <= duration);
  if (grid.length && cuts.length) {
    const near = cuts.filter((c) => grid.some((b) => Math.abs(b - c) <= 0.1)).length;
    syncShare = near / cuts.length;
  }
}

// Sound.
let loudness = null, peak = null;
if (hasAudio) {
  const er = spawnSync(ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8" }).stderr ?? "";
  const I = er.match(/I:\s+(-?[\d.]+) LUFS/g);
  const P = er.match(/Peak:\s+(-?[\d.]+) dBFS/g);
  if (I) loudness = Number(I[I.length - 1].match(/-?[\d.]+/)[0]);
  if (P) peak = Number(P[P.length - 1].match(/-?[\d.]+/)[0]);
}

// -- scores, each 0..10.
const clamp = (v) => Math.max(0, Math.min(10, v));
const score = {};
score.hook = clamp(hookCut ? 10 : (hookMotion / 0.015) * 10);
score.motion = clamp(Math.min(10, (meanMotion / 0.008) * 10) - stillSeconds.length * 1.0);
score.pacing = kinetic ? clamp(
  (cutsPer10 < KINETIC_CUTS[0] ? 10 - (KINETIC_CUTS[0] - cutsPer10) * 1.5
  : cutsPer10 > KINETIC_CUTS[1] ? 10 - (cutsPer10 - KINETIC_CUTS[1]) * 0.5 : 10) - longShots.length * 1.5
) : clamp(
  meanShot <= SHOT_MAX && meanShot >= SHOT_MIN ? 10 - longShots.length * 1.5
  : meanShot > SHOT_MAX ? 10 - (meanShot - SHOT_MAX) * 2.5 - longShots.length * 1.5
  : 10 - (SHOT_MIN - meanShot) * 10
);
// A tenth of the film may be weak (a breath before a reveal, a fade).
score.frame = clamp(10 - Math.max(0, weakShare - 0.1) * 20);
score.edges = clamp(10 - Math.max(0, clippedShare - 0.1) * 12);
score.variety = clamp(alikeShare <= 0.6 ? 10 : 10 - (alikeShare - 0.6) * 40);
score.sync = syncShare === null ? null : clamp(syncShare * 10 + 1);
score.sound = !hasAudio ? 0 : clamp(
  10
  - (loudness === null ? 3 : Math.max(0, Math.abs(loudness + 14) - 3) * 0.8)
  - (peak !== null && peak > -0.3 ? 2 : 0)
);
score.kinetic = !kinetic ? null : clamp(stillShare <= KINETIC_STILL ? 10 - stillShare * 4 : 9 - (stillShare - KINETIC_STILL) * 40);
const weights = { hook: 0.15, motion: 0.2, pacing: 0.15, frame: 0.1, edges: 0.1, variety: 0.1, sync: 0.1, sound: 0.1, kinetic: 0.15 };
let total = 0, weight = 0;
for (const [key, w] of Object.entries(weights)) {
  if (score[key] === null) continue;
  total += score[key] * w;
  weight += w;
}
let overall = total / weight;
const portrait = height > width;
if (opts.vertical && !portrait) overall -= 1;
// Hard faults the average may not hide. Text sliced by the frame edge fails
// below 9 (a 9.6 film shipped with edges at 8.4 - a quarter of it cut off at
// the left, Oct 20); one layout on repeat fails below 7; a blank stretch fails.
const HARD_FAULT = { edges: 9, variety: 7 };
const faults = Object.entries(HARD_FAULT).filter(([key, floor]) => score[key] < floor).map(([key]) => key);
if (blankRuns.length) faults.push("blank");
if (kinetic && longestHold > KINETIC_HOLD) faults.push("hold");
if (kinetic && stillShare > KINETIC_STILL) faults.push("still");
if (faults.length) overall = Math.min(overall, faults.some((key) => key !== "edges") ? 8.5 : 8.9);
overall = Math.round(clamp(overall) * 10) / 10;

// -- what to fix.
const fix = [];
const at = (t) => `${t.toFixed(1)}s`;
if (score.hook < 9) fix.push(`hook: the first second barely moves - open on motion or a hard cut, not a still title`);
if (stillSeconds.length) {
  const spans = [];
  for (const s of stillSeconds) {
    const last = spans[spans.length - 1];
    if (last && last[1] === s - 1) last[1] = s; else spans.push([s, s]);
  }
  for (const [a, b] of spans) fix.push(`motion: ${at(a)}-${at(b + 1)} sits still - push the camera, move a layer, or cut sooner`);
}
if (score.motion < 9 && !stillSeconds.length) fix.push(`motion: everything moves, but gently - bigger pushes, faster entrances`);
for (const s of longShots) fix.push(`pacing: one shot holds ${s.len.toFixed(1)}s (${at(s.t0)}-${at(s.t1)}) - split it or cut on the next beat`);
if (!kinetic && meanShot < SHOT_MIN) fix.push(`pacing: shots average ${meanShot.toFixed(2)}s - too frantic to read; hold the key frames longer`);
if (kinetic && cutsPer10 < KINETIC_CUTS[0]) fix.push(`pacing: ${cutsPer10.toFixed(1)} cuts per 10s - a kinetic film cuts ${KINETIC_CUTS[0]}-${KINETIC_CUTS[1]} times; split shots or cut on more beats`);
if (kinetic && cutsPer10 > KINETIC_CUTS[1]) fix.push(`pacing: ${cutsPer10.toFixed(1)} cuts per 10s - too frantic to read even for a kinetic film; merge shots`);
if (kinetic && longestHold > KINETIC_HOLD) fix.push(`hold: the picture parks for ${longestHold.toFixed(1)}s from ${at(hold.t0)} - before the end card nothing holds over ${KINETIC_HOLD}s; push, drift or whip out sooner`);
if (kinetic && stillShare > KINETIC_STILL) fix.push(`still: ${Math.round(stillShare * 100)}% of frames before the end card barely move (target under ${KINETIC_STILL * 100}%) - keep a push or drift on every shot`);
if (score.frame < 9) {
  const worst = [...weakFrames].sort((a, b) => a.subject - b.subject).slice(0, 3).map((f) => at(f.t)).join(", ");
  fix.push(`frame: ${Math.round(weakShare * 100)}% of the film is mostly empty with nothing big to look at (worst at ${worst}) - make one thing big (the product, a huge word), not more small things`);
}
if (score.edges < 9) {
  const worst = [...clipped].sort((a, b) => b.share - a.share).slice(0, 3).map((f) => at(f.t)).join(", ");
  fix.push(`edges: text or UI runs off the left/right edge in ${Math.round(clippedShare * 100)}% of the film (worst at ${worst}) - fit the screen inside the frame with a margin, or crop to a part that fits whole`);
}
if (score.variety < 9) fix.push(`variety: ${Math.round(alikeShare * 100)}% of shots share one layout - change the composition between beats (full-bleed, device mockup, split, close-up, type-only)`);
for (const run of blankRuns) fix.push(`blank: ${at(run.t0)}-${at(run.t1)} shows next to nothing - the next shot must already be on screen when the last one leaves (no empty gap before a card or the end)`);
if (faults.length) fix.push(`capped: ${faults.join(", ")} - the film fails until that is fixed, however high the rest scores`);
if (score.sync !== null && score.sync < 9) fix.push(`sync: only ${Math.round(syncShare * 100)}% of cuts land on a beat - snap cuts to beats_sec`);
if (score.sync === null) fix.push(`sync: not judged - pass --beats beats.json (from detect-beats.mjs) to check the cuts against the music`);
if (!hasAudio) fix.push(`sound: no soundtrack - every ad gets music (use a built-in track)`);
else if (score.sound < 9) fix.push(`sound: loudness ${loudness ?? "?"} LUFS, peak ${peak ?? "?"} dBFS - aim for about -14 LUFS with peaks under -0.3 dBFS`);
if (opts.vertical && !portrait) fix.push(`format: landscape ${width}x${height} - a phone/social ad should be 1080x1920`);

const result = {
  file: path.basename(file),
  look: kinetic ? "kinetic" : library ? "library" : "promo",
  overall,
  pass: overall >= 9,
  scores: Object.fromEntries(Object.entries(score).map(([k, v]) => [k, v === null ? null : Math.round(v * 10) / 10])),
  facts: {
    size: `${width}x${height}`,
    duration: Math.round(duration * 10) / 10,
    cuts: cuts.length,
    mean_shot_sec: Math.round(meanShot * 100) / 100,
    cuts_per_10s: Math.round(cutsPer10 * 10) / 10,
    still_frame_share: Math.round(stillShare * 100) / 100,
    longest_hold_sec: Math.round(longestHold * 10) / 10,
    still_seconds: stillSeconds,
    mean_motion: Math.round(meanMotion * 10000) / 10000,
    empty_frame_share: Math.round(meanFlat * 100) / 100,
    weak_frame_share: Math.round(weakShare * 100) / 100,
    edge_clipped_share: Math.round(clippedShare * 100) / 100,
    blank_spans: blankRuns.map((run) => [Math.round(run.t0 * 10) / 10, Math.round(run.t1 * 10) / 10]),
    alike_layout_share: Math.round(alikeShare * 100) / 100,
    beats_on_cut: syncShare === null ? null : Math.round(syncShare * 100) / 100,
    loudness_lufs: loudness,
    peak_dbfs: peak,
  },
  fix,
};
writeFileSync(path.join(path.dirname(path.resolve(file)), "score.json"), JSON.stringify(result, null, 2));

// A caller may set the bar higher or lower than the default 9. `--require 9`
// is what the pipeline uses: the run stops here, with a non-zero exit, rather
// than handing over a film the score already says is not ready.
const bar = Number.isFinite(opts.require) ? opts.require : 9;
result.require = bar;
result.pass = overall >= bar;
writeFileSync(path.join(path.dirname(path.resolve(file)), "score.json"), JSON.stringify(result, null, 2));
console.log(`score ${result.file}: ${overall}/10 ${result.pass ? "PASS" : `below ${bar} - rework before handing over`}`);
for (const [k, v] of Object.entries(result.scores)) console.log(`  ${k.padEnd(7)} ${v === null ? "  -" : String(v).padStart(4)}`);
for (const line of fix) console.log(`  fix  ${line}`);
if (!result.pass && Number.isFinite(opts.require)) process.exit(2);
