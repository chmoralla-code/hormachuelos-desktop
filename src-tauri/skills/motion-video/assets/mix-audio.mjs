// mix-audio.mjs - builds the final soundtrack for a motion-video render:
// a music bed faded in and out, with synthesized UI effects (click, hover,
// keystroke, whoosh, stamp, pencil) placed at cue times and stereo-panned.
//
//   node mix-audio.mjs --len 23 --music track.mp3 --music-start 22 --cues cues.json --out mix.wav
//   node mix-audio.mjs --len 23 --cues-from scene.html --out mix.wav
//   node mix-audio.mjs --len 23 --music track.mp3 --cues-from scene.html --voice vo.wav --out mix.wav
//
// cues.json is [{ "t": 1.2, "kind": "click", "pan": -0.2 }, ...]. --cues-from
// reads the `window.SFX = [...]` array out of a scene file so cues travel
// with the scene. All synthesis is local - no files to download. --voice adds
// make-voice.mjs's track on top: while it speaks the music dips about 5 dB and
// the effects about 3 dB, easing back in the gaps.
//
// The music is the bed and stays heard: it is set by its loudness, the
// effects' loud moments are held to the music's usual level, and the voice
// sits about 6 dB over it. The log's "music: N%" line is how much of the
// sound between the voice lines is the music.
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, unlinkSync, readdirSync } from "node:fs";
import path from "node:path";

const RATE = 44100;
const die = (m) => { console.error(m); process.exit(1); };

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg.startsWith("--")) opts[arg.slice(2)] = argv[++i];
}
const LEN = Number(opts.len);
if (!Number.isFinite(LEN) || LEN <= 0) die("usage: node mix-audio.mjs --len S [--music f.mp3 --music-start S] [--cues f.json | --cues-from scene.html] [--voice vo.wav] --out mix.wav");
const OUT = opts.out ?? "mix.wav";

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

// ---------- cues ----------
let cues = [];
if (opts.cues) {
  cues = JSON.parse(readFileSync(opts.cues, "utf8"));
} else if (opts["cues-from"]) {
  const html = readFileSync(opts["cues-from"], "utf8");
  const m = html.match(/window\.SFX\s*=\s*(\[[\s\S]*?\])\s*;/);
  // SFX is a JS literal in the scene (unquoted keys), so evaluate rather
  // than JSON.parse it - this file only ever reads the user's own scene.
  try {
    if (!m) throw new Error("not a literal");
    cues = new Function(`return ${m[1]}`)();
    // An empty literal is filled as the scene builds (library-film.html pushes each cue).
    if (!cues.length) throw new Error("filled at run time");
  } catch {
    // The cues are computed from the scene's own data (a beat grid, the
    // shot list), so they only exist once the scene has run: load it
    // headless and read the resolved window.SFX.
    cues = await cuesFromRunningScene(opts["cues-from"]);
  }
}

async function cuesFromRunningScene(sceneFile) {
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    die("window.SFX is computed, so the scene must run to read it - npm i playwright-core here, or pass --cues cues.json");
  }
  const { pathToFileURL } = await import("node:url");
  const executablePath = needBrowser(opts.chrome);
  const browser = await chromium.launch({ executablePath, args: ["--allow-file-access-from-files"] });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.resolve(sceneFile)).href);
    await page.evaluate(() => window.ready);
    return await page.evaluate(() => (Array.isArray(window.SFX) ? window.SFX : []));
  } finally {
    await browser.close();
  }
}

// ---------- the mix buffers ----------
const N = Math.ceil(LEN * RATE);
const L = new Float32Array(N);
const R = new Float32Array(N);
// The effects build on their own, so they can be set against the music before the sum.
const SL = new Float32Array(N);
const SR = new Float32Array(N);

// A stem's level: the RMS of each 50ms window it sounds in, sorted. Mono when b is left out.
const WIN = Math.round(0.05 * RATE);
function levels(a, b = a) {
  const out = [];
  for (let s = 0; s + WIN <= a.length; s += WIN) {
    let e = 0;
    for (let i = s; i < s + WIN; i++) e += a[i] * a[i] + b[i] * b[i];
    const rms = Math.sqrt(e / (2 * WIN));
    if (rms > 1e-4) out.push(rms);
  }
  return out.sort((x, y) => x - y);
}
const quantile = (list, q) => (list.length ? list[Math.min(list.length - 1, Math.floor(q * list.length))] : 0);
// The bed's level, -18 dBFS RMS: the music's usual window, which the effects may reach and the voice tops.
const BED_RMS = 0.126;
let musicLevel = 0;

// ---------- music bed ----------
if (opts.music) {
  if (!existsSync(opts.music)) die(`music file not found: ${opts.music}`);
  const start = Number(opts["music-start"] ?? 0);
  const buf = execFileSync(needTool("ffmpeg"), [
    "-v", "error", "-ss", String(start), "-t", String(LEN + 1),
    "-i", opts.music, "-ac", "2", "-ar", String(RATE), "-f", "f32le", "-",
  ], { maxBuffer: 1 << 30 });
  const music = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  for (let i = 0; i < N; i++) {
    const a = i * 2, b = i * 2 + 1;
    L[i] = a < music.length ? music[a] : 0;
    R[i] = b < music.length ? music[b] : 0;
  }
  // Bring the bed to one level by its loudness, not its peak: geometric-motion
  // peaks over 0 dBFS, and peak-normalising sank it until the voice and the
  // effects buried it (a 30s film whose music was 17% of its sound, Nov 1).
  // At most +21.6 dB, so a near-silent file stays near-silent and is refused below.
  let sum = 0;
  for (let i = 0; i < N; i++) sum += L[i] * L[i] + R[i] * R[i];
  const rms = Math.sqrt(sum / (2 * N));
  const gain = rms > 0 ? Math.min(BED_RMS / rms, 12) : 1;
  for (let i = 0; i < N; i++) { L[i] *= gain; R[i] *= gain; }
  // The music check: a bed that is near-silent even after peak normalising
  // (a quiet file with one loud spot, or plain silence) leaves the ad with
  // effects and no music - the mix would still hit -14 LUFS on the clicks
  // alone. Refuse it here, where it can still be fixed.
  let energy = 0;
  for (let i = 0; i < N; i++) energy += L[i] * L[i] + R[i] * R[i];
  const rmsDb = 10 * Math.log10(energy / (2 * N) + 1e-12);
  if (rmsDb < -32) {
    die(`the music bed is almost silent (${rmsDb.toFixed(1)} dBFS RMS after normalising) - pick another track, or make one: node make-bed.mjs --len ${LEN} --out bed.wav`);
  }
  // A de-click, not a fade: the song starts on its first hit with the film's
  // first frame (make-brief's music_start), and a 0.45s fade swallowed that hit.
  const fi = Math.round(0.012 * RATE);
  for (let i = 0; i < fi; i++) { const g = i / fi; L[i] *= g; R[i] *= g; }
  const fo = Math.round(Math.min(2.2, LEN / 4) * RATE);
  for (let i = 0; i < fo; i++) { const g = Math.pow(i / fo, 1.4), j = N - 1 - i; L[j] *= g; R[j] *= g; }
  musicLevel = quantile(levels(L, R), 0.5);
  console.log(`music bed from ${start}s at bed level`);
} else {
  console.log(`no --music: this mix has effects only. Every ad needs a bed - make one with: node make-bed.mjs --len ${LEN} --out bed.wav`);
}

// ---------- the voice: a ducking curve from its speech, the music under it ----------
// duck[i] is 1 while the voice speaks and 0 in its gaps, eased in over 40ms a
// beat before the first word and out over 350ms after the last, so the music
// never pumps between words.
let voice = null, duck = null;
if (opts.voice) {
  if (!existsSync(opts.voice)) die(`voice file not found: ${opts.voice} - make it with make-voice.mjs`);
  const buf = execFileSync(needTool("ffmpeg"), ["-v", "error", "-i", opts.voice, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
  voice = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  const BLOCK = Math.round(0.01 * RATE), AHEAD = 4;
  const blocks = Math.ceil(N / BLOCK);
  const speaking = new Uint8Array(blocks);
  for (let b = 0; b < blocks; b++) {
    let sum = 0;
    for (let i = b * BLOCK; i < Math.min(N, (b + 1) * BLOCK); i++) sum += i < voice.length ? voice[i] * voice[i] : 0;
    speaking[b] = Math.sqrt(sum / BLOCK) > 0.01 ? 1 : 0;
  }
  duck = new Float32Array(N);
  const up = 1 - Math.exp(-1 / (0.04 * RATE)), down = 1 - Math.exp(-1 / (0.35 * RATE));
  let g = 0;
  for (let i = 0; i < N; i++) {
    const target = speaking[Math.min(blocks - 1, Math.floor(i / BLOCK) + AHEAD)];
    g += (target - g) * (target > g ? up : down);
    duck[i] = g;
  }
  for (let i = 0; i < N; i++) { const m = 1 - 0.45 * duck[i]; L[i] *= m; R[i] *= m; }
  let spoken = 0;
  for (let b = 0; b < blocks; b++) spoken += speaking[b];
  console.log(`voice: ${(spoken * BLOCK / RATE).toFixed(1)}s of speech, music -5 dB and effects -3 dB under it`);
}

// ---------- effect synthesis (deterministic per seed) ----------
const rnd = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };

function click(seed = 1) {
  const n = Math.round(0.06 * RATE), r = rnd(seed), o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    o[i] = ((r() * 2 - 1) * Math.exp(-t * 190) * 0.42 + Math.sin(2 * Math.PI * 240 * t) * Math.exp(-t * 90) * 0.55 + Math.sin(2 * Math.PI * 2100 * t) * Math.exp(-t * 900) * 0.30) * 0.6;
  }
  return o;
}
function hover(seed = 7) {
  const n = Math.round(0.2 * RATE), r = rnd(seed), o = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    lp += (0.02 + 0.42 * Math.sin(Math.PI * p)) * ((r() * 2 - 1) - lp);
    o[i] = lp * Math.sin(Math.PI * p) ** 2 * 0.26;
  }
  return o;
}
function key(seed = 3) {
  const n = Math.round(0.05 * RATE), r = rnd(seed), o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    o[i] = ((r() * 2 - 1) * Math.exp(-t * 300) * 0.55 + Math.sin(2 * Math.PI * (900 + r() * 500) * t) * Math.exp(-t * 700) * 0.32) * 0.42;
  }
  return o;
}
function stamp(seed = 11) {
  const n = Math.round(0.5 * RATE), r = rnd(seed), o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    o[i] = (Math.sin(2 * Math.PI * 68 * t) * 0.8 + Math.sin(2 * Math.PI * 112 * t) * 0.34 + (r() * 2 - 1) * Math.exp(-t * 55) * 0.45) * Math.exp(-t * 11) * 0.6;
  }
  return o;
}
// size (0.6-1.4, M.sizeWhooshes): a snap cut gets a short whoosh, a long move a long one.
function whoosh(seed = 21, size = 1) {
  const n = Math.round(0.55 * Math.min(1.6, Math.max(0.4, size)) * RATE), r = rnd(seed), o = new Float32Array(n);
  let lp = 0, lp2 = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const c = 0.005 + 0.26 * p * p;
    lp += c * ((r() * 2 - 1) - lp); lp2 += c * (lp - lp2);
    o[i] = lp2 * Math.sin(Math.PI * p) ** 1.5 * 0.5;
  }
  return o;
}
function scratch(seed = 31) {
  const n = Math.round(0.14 * RATE), r = rnd(seed), o = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    lp += 0.35 * ((r() * 2 - 1) - lp);
    o[i] = (lp * 0.7 + (r() * 2 - 1) * 0.3) * Math.sin(Math.PI * p) ** 1.2 * 0.20;
  }
  return o;
}
function riser(seed = 41) {
  const n = Math.round(1.2 * RATE), r = rnd(seed), o = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    lp += (0.004 + 0.5 * p * p) * ((r() * 2 - 1) - lp);
    o[i] = lp * Math.sin(Math.PI * Math.min(1, p * 1.04)) ** 2 * 0.4;
  }
  return o;
}
function chime(seed = 51) {
  const n = Math.round(0.9 * RATE), r = rnd(seed), o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    o[i] = (Math.sin(2 * Math.PI * 880 * t) * 0.5 + Math.sin(2 * Math.PI * 1320 * t) * 0.28 + Math.sin(2 * Math.PI * 1760 * t) * 0.14) * Math.exp(-t * 5.5) * 0.6;
  }
  return o;
}

const make = { click, hover, key, stamp, whoosh, scratch, pencil: scratch, riser, chime, pop: click };
const GAIN = { click: 0.85, hover: 0.6, key: 0.5, stamp: 1.0, whoosh: 0.8, scratch: 0.85, riser: 0.9, chime: 0.8, pop: 0.8, pencil: 0.85 };

function place(t, samples, gain, pan = 0) {
  const start = Math.round(t * RATE);
  const gl = gain * (pan > 0 ? 1 - pan : 1);
  const gr = gain * (pan < 0 ? 1 + pan : 1);
  for (let i = 0; i < samples.length; i++) {
    const j = start + i;
    if (j < 0 || j >= N) continue;
    const under = duck ? 1 - 0.3 * duck[j] : 1;
    SL[j] += samples[i] * gl * under;
    SR[j] += samples[i] * gr * under;
  }
}

// A breath before the drop: the music dips to a third over `len` seconds and
// comes back whole on the cue, so the drop lands harder.
for (const cue of cues) {
  if (cue.kind !== "breath" || !Number.isFinite(cue.t)) continue;
  const len = Math.min(1.5, Math.max(0.1, Number(cue.len) || 0.5));
  const a = Math.max(0, Math.round((cue.t - len) * RATE)), b = Math.min(N, Math.round(cue.t * RATE));
  for (let i = a; i < b; i++) {
    const g = 1 - 0.66 * Math.sin((Math.PI / 2) * Math.min(1, (i - a) / (0.25 * (b - a) || 1)));
    L[i] *= g; R[i] *= g;
  }
  console.log(`breath: the music dips ${len}s into ${cue.t}s`);
}

let placed = 0;
const counts = {};
for (const cue of cues) {
  const fn = make[cue.kind];
  if (!fn || !Number.isFinite(cue.t)) continue;
  const seed = Math.floor(cue.t * 997) + 7;
  // a cue may carry pan (-1 left..1 right), or pos.x in pixels for auto-pan
  const pan = Number.isFinite(cue.pan) ? cue.pan
    : cue.pos ? Math.max(-0.5, Math.min(0.5, (cue.pos.x / 1080 - 0.5) * 0.7)) : 0;
  const size = Number.isFinite(cue.size) ? cue.size : 1;
  place(cue.t, fn(seed, size), (GAIN[cue.kind] ?? 0.7) * (cue.kind === "whoosh" ? 0.75 + 0.25 * size : 1), pan);
  counts[cue.kind] = (counts[cue.kind] || 0) + 1;
  placed++;
}
console.log(`placed ${placed} effects:`, JSON.stringify(counts));

// ---------- balance: the music stays the bed ----------
// The effects' loud moments (95th percentile window) may reach the music's
// usual level, never pass it, so a cut with an effect still lets the music
// through. The music's share is measured between the voice lines, before the sum.
if (musicLevel && placed) {
  const loud = quantile(levels(SL, SR), 0.95);
  if (loud > musicLevel) {
    const g = musicLevel / loud;
    for (let i = 0; i < N; i++) { SL[i] *= g; SR[i] *= g; }
    console.log(`effects ${(20 * Math.log10(g)).toFixed(1)} dB, to sit under the music`);
  }
}
if (musicLevel) {
  let musicEnergy = 0, effectEnergy = 0;
  for (let i = 0; i < N; i++) {
    if (duck && duck[i] > 0.1) continue;
    musicEnergy += L[i] * L[i] + R[i] * R[i];
    effectEnergy += SL[i] * SL[i] + SR[i] * SR[i];
  }
  console.log(`music: ${Math.round((100 * musicEnergy) / (musicEnergy + effectEnergy || 1))}% of the sound between the voice lines`);
}
for (let i = 0; i < N; i++) { L[i] += SL[i]; R[i] += SR[i]; }
// The voice's loud words (90th percentile window) sit 6 dB over the undipped
// music - 11 dB over the dipped bed under it; with no music, at a fixed 0.75.
let voiceGain = 0.75;
if (voice && musicLevel) {
  const spoken = quantile(levels(voice), 0.9);
  if (spoken > 0) voiceGain = Math.min(3, Math.max(0.3, (musicLevel * 10 ** (6 / 20)) / spoken));
}
if (voice) for (let i = 0; i < Math.min(N, voice.length); i++) { L[i] += voice[i] * voiceGain; R[i] += voice[i] * voiceGain; }

// ---------- master: limiter + soft clip ----------
let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const master = peak > 0.94 ? 0.94 / peak : 1;
let finalPeak = 0;
const pcm = Buffer.alloc(N * 4);
for (let i = 0; i < N; i++) {
  const l = Math.tanh(L[i] * master * 1.02), r = Math.tanh(R[i] * master * 1.02);
  finalPeak = Math.max(finalPeak, Math.abs(l), Math.abs(r));
  pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(l * 32767))), i * 4);
  pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(r * 32767))), i * 4 + 2);
}
const header = Buffer.alloc(44);
header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 4, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
writeFileSync(OUT, Buffer.concat([header, pcm]));

// ---------- loudness: social apps play at about -14 LUFS ----------
// Peak-normalising alone leaves a mix around -19 LUFS, so the ad sounds
// quieter than the one before it in the feed. --loudness off skips this.
// One-pass loudnorm only approaches its true-peak target and the AAC encode
// adds up to ~1.8 dB on sharp synthetic clicks (measured: mix -1.9, film -0.1),
// so a limiter at -3 dBFS keeps the film under -1. The limiter runs at 4x the
// rate: at 1x it only sees the samples, and the peaks between them (what AAC and
// players reconstruct) got through - a film measured -0.1 dBFS.
let loudnessNote = "";
if (opts.loudness !== "off") {
  const target = Number(opts.loudness ?? -14);
  const tmp = OUT.replace(/(\.wav)?$/i, ".loud.wav");
  try {
    execFileSync(needTool("ffmpeg"), ["-v", "error", "-y", "-i", OUT, "-af", `loudnorm=I=${target}:TP=-1.2:LRA=11,aresample=${RATE * 4},alimiter=limit=0.708:level=false,aresample=${RATE}`, "-ar", String(RATE), "-ac", "2", "-c:a", "pcm_s16le", tmp]);
    writeFileSync(OUT, readFileSync(tmp));
    unlinkSync(tmp);
    loudnessNote = `, levelled toward ${target} LUFS (score-video measures the film)`;
  } catch {
    loudnessNote = " (loudness pass skipped - ffmpeg failed)";
  }
}
console.log(`wrote ${OUT} ${LEN.toFixed(2)}s, peak ${finalPeak.toFixed(3)} before levelling${loudnessNote}`);
// check-brief reads this: a voice that was recorded but never mixed is no voiceover.
if (opts.voice) {
  const voJson = opts.voice.replace(/\.wav$/i, "") + ".json";
  if (existsSync(voJson)) {
    const vo = JSON.parse(readFileSync(voJson, "utf8"));
    writeFileSync(voJson, JSON.stringify({ ...vo, mixed: path.basename(OUT) }, null, 2));
  }
}
