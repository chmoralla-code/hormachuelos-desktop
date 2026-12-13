// detect-beats.mjs - analyzes a music track and writes beats.json: the tempo,
// the beat grid, note onsets, and a per-second energy curve. Snapping cuts,
// wipes and SFX cues to beats_sec is what makes a film groove instead of
// just being timed.
//
//   node detect-beats.mjs track.mp3 -o beats.json
//   node detect-beats.mjs track.mp3 --print
//   node detect-beats.mjs track.mp3 --start 6.48 -o beats.json   times on the film's clock
//
// Zero dependencies beyond ffmpeg (same requirement as render-video.mjs).
// `reliable` is false on calm/unmetered music: then pace by the `energy`
// curve's phrase changes, never hard-cut to the imposed grid.
import { execFileSync } from "node:child_process";
import { writeFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

const die = (m) => { console.error(m); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
let input = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--print") { opts.print = "1"; continue; }
  if (a.startsWith("--") || a === "-o") opts[a.replace(/^-+/, "")] = argv[++i];
  else input = a;
}
if (!input) die("usage: node detect-beats.mjs <audio file> -o beats.json [--start S] [--print]");
if (!existsSync(input)) die(`file not found: ${input}`);

const SR = 22050, HOP = 512, FRAME = 1024;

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

// ---------- decode to mono f32 via ffmpeg ----------
let pcm;
try {
  pcm = execFileSync(needTool("ffmpeg"), [
    "-v", "error", "-i", input, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-",
  ], { maxBuffer: 1 << 30 });
} catch {
  die("ffmpeg failed to decode the file - is ffmpeg on PATH?");
}
const y = new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 4));
const duration = y.length / SR;
if (duration < 1) die("audio is shorter than a second");

// ---------- small radix-2 FFT ----------
// makeFFT(n): fill .re with n samples; power() transforms them and returns
// |X|^2 for the bins 0..n/2.
function makeFFT(n) {
  const bits = Math.round(Math.log2(n));
  const cosT = new Float64Array(n / 2), sinT = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cosT[i] = Math.cos((2 * Math.PI * i) / n); sinT[i] = -Math.sin((2 * Math.PI * i) / n); }
  const bitrev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1);
    bitrev[i] = r;
  }
  const re = new Float64Array(n), xr = new Float64Array(n), xi = new Float64Array(n);
  const power = () => {
    for (let i = 0; i < n; i++) { xr[i] = re[bitrev[i]]; xi[i] = 0; }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step, wr = cosT[k], wi = sinT[k];
          const a = i + j, b = i + j + half;
          const tr = xr[b] * wr - xi[b] * wi, ti = xr[b] * wi + xi[b] * wr;
          xr[b] = xr[a] - tr; xi[b] = xi[a] - ti;
          xr[a] += tr; xi[a] += ti;
        }
      }
    }
    const out = new Float64Array(n / 2 + 1);
    for (let i = 0; i <= n / 2; i++) out[i] = xr[i] * xr[i] + xi[i] * xi[i];
    return out;
  };
  return { re, power };
}
// caller fills `sig`; spectrum() returns the magnitudes
const fftFlux = makeFFT(FRAME);
const sig = fftFlux.re;
function spectrum() {
  const power = fftFlux.power();
  const mag = new Float32Array(FRAME / 2);
  for (let i = 0; i < FRAME / 2; i++) mag[i] = Math.sqrt(power[i]);
  return mag;
}
// ---------- per-frame novelty: spectral flux + energy ----------
const nFrames = Math.max(1, Math.floor((y.length - FRAME) / HOP));
const flux = new Float32Array(nFrames);
const rms = new Float32Array(nFrames);
let prev = new Float32Array(FRAME / 2);
for (let f = 0; f < nFrames; f++) {
  const off = f * HOP;
  let e2 = 0;
  for (let i = 0; i < FRAME; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)); // hann
    sig[i] = y[off + i] * w;
    e2 += y[off + i] * y[off + i];
  }
  const mag = spectrum();
  let d = 0;
  for (let i = 0; i < mag.length; i++) d += Math.max(0, mag[i] - prev[i]);
  flux[f] = d;
  rms[f] = Math.sqrt(e2 / FRAME);
  prev = mag;
}
const frameSec = HOP / SR;

// normalize flux
let fmax = 0;
for (const v of flux) fmax = Math.max(fmax, v);
if (fmax > 0) for (let i = 0; i < nFrames; i++) flux[i] /= fmax;

// ---------- onset picking: adaptive threshold + refractory ----------
const onsets = [];
const WIN = Math.round(1.0 / frameSec);
for (let i = 1; i < nFrames - 1; i++) {
  if (flux[i] <= flux[i - 1] || flux[i] < flux[i + 1]) continue; // local peak
  const a = Math.max(0, i - WIN), b = Math.min(nFrames, i + WIN);
  let m = 0, c = 0;
  for (let j = a; j < b; j++) { m += flux[j]; c++; }
  const mean = m / c;
  if (flux[i] < mean * 1.35 || flux[i] < 0.08) continue;
  const t = i * frameSec;
  if (onsets.length && t - onsets[onsets.length - 1] < 0.1) {
    if (flux[i] > flux[Math.round(onsets[onsets.length - 1] / frameSec)]) onsets[onsets.length - 1] = t;
    continue;
  }
  onsets.push(t);
}

// ---------- the beat: librosa's beat_track (0.10), ported ----------
// The old fixed grid agreed with librosa on a third of the beats (Nov 2): its
// tempo came in steps of ~2.5% and one rigid grid drifts off the music within
// seconds. librosa lets each beat land on the music's own onsets, at a cost
// for straying from the tempo (Ellis 2007), so the beats follow the track.
const N_FFT = 2048, N_MELS = 128;
const melFrames = 1 + Math.floor(y.length / HOP);
// Log-mel onset strength (librosa.onset.onset_strength): a centred, zero-padded
// STFT, a Slaney mel bank, power in dB held to 80 dB under the peak, then the
// rise of each band from the frame before, averaged over the bands.
const onsetEnv = (() => {
  const bins = N_FFT / 2 + 1;
  const hz2mel = (f) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
  const mel2hz = (m) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));
  const top = hz2mel(SR / 2);
  const edges = Array.from({ length: N_MELS + 2 }, (_, k) => mel2hz((top * k) / (N_MELS + 1)));
  const bank = edges.slice(0, N_MELS).map((lo, m) => {
    const mid = edges[m + 1], hi = edges[m + 2], norm = 2 / (hi - lo);
    const w = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      const f = (b * SR) / N_FFT;
      w[b] = Math.max(0, Math.min((f - lo) / (mid - lo), (hi - f) / (hi - mid))) * norm;
    }
    let first = 0, last = bins - 1;
    while (first < bins && !w[first]) first++;
    while (last > first && !w[last]) last--;
    return { w, first, last };
  });
  const window = Float32Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT));
  const fft = makeFFT(N_FFT);
  const db = new Float32Array(melFrames * N_MELS);
  let peak = -Infinity;
  for (let t = 0; t < melFrames; t++) {
    const start = t * HOP - N_FFT / 2;
    for (let i = 0; i < N_FFT; i++) { const s = start + i; fft.re[i] = s >= 0 && s < y.length ? y[s] * window[i] : 0; }
    const power = fft.power();
    for (let m = 0; m < N_MELS; m++) {
      const { w, first, last } = bank[m];
      let e = 0;
      for (let b = first; b <= last; b++) e += w[b] * power[b];
      const v = 10 * Math.log10(Math.max(1e-10, e));
      db[t * N_MELS + m] = v;
      if (v > peak) peak = v;
    }
  }
  for (let i = 0; i < db.length; i++) db[i] = Math.max(db[i], peak - 80);
  // Each rise sits on the frame it rises into. librosa also shifts it n_fft /
  // (2 hop) frames later, which put its beats ~33 ms after the drum hits here
  // (Nov 2, all eight tracks): a cut must land on the hit, not after it.
  const env = new Float32Array(melFrames);
  const shift = 1;
  for (let t = shift; t < melFrames; t++) {
    const k = t - shift + 1;
    let s = 0;
    for (let m = 0; m < N_MELS; m++) s += Math.max(0, db[k * N_MELS + m] - db[(k - 1) * N_MELS + m]);
    env[t] = s / N_MELS;
  }
  return env;
})();
const fps = SR / HOP;
// Tempo (librosa.feature.tempo): the autocorrelation of each 8 s hann window
// of the onset strength, each held to its own peak, averaged over the track,
// then weighed by a log-normal prior around 120 bpm.
const bpm = (() => {
  const win = Math.floor((8 * SR) / HOP), half = Math.floor(win / 2), n = onsetEnv.length;
  const pad = new Float32Array(n + 2 * half);
  for (let i = 0; i < half; i++) {
    pad[i] = (onsetEnv[0] * i) / half;
    pad[n + 2 * half - 1 - i] = (onsetEnv[n - 1] * i) / half;
  }
  pad.set(onsetEnv, half);
  const hann = Float32Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win));
  const mean = new Float64Array(win), frame = new Float32Array(win), ac = new Float64Array(win);
  for (let t = 0; t < n; t++) {
    for (let i = 0; i < win; i++) frame[i] = pad[t + i] * hann[i];
    let top = 0;
    for (let k = 0; k < win; k++) {
      let s = 0;
      for (let i = 0; i + k < win; i++) s += frame[i] * frame[i + k];
      ac[k] = s;
      top = Math.max(top, Math.abs(s));
    }
    if (top > 1e-30) for (let k = 0; k < win; k++) mean[k] += ac[k] / top;
    else for (let k = 0; k < win; k++) mean[k] += ac[k];
  }
  let best = 0, bestScore = -Infinity;
  for (let k = 1; k < win; k++) {
    const tempo = (60 * fps) / k;
    if (tempo >= 320) continue;
    const score = Math.log1p((1e6 * mean[k]) / n) - 0.5 * Math.log2(tempo / 120) ** 2;
    if (score > bestScore) { bestScore = score; best = k; }
  }
  return best ? (60 * fps) / best : 0;
})();
const interval = bpm ? 60 / bpm : 0;
// The beats (librosa.beat.__beat_tracker): the onset strength smoothed around
// each frame, then dynamic programming - each beat picks the earlier beat that
// best pays off its own score against straying from the tempo.
const beats = (() => {
  if (!bpm || !onsetEnv.some((v) => v > 0)) return [];
  const n = onsetEnv.length, period = Math.round((60 * fps) / bpm), TIGHT = 100;
  let m = 0;
  for (const v of onsetEnv) m += v;
  m /= n;
  let sd = 0;
  for (const v of onsetEnv) sd += (v - m) ** 2;
  sd = Math.sqrt(sd / (n - 1)) || 1;
  const local = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = -period; j <= period; j++) {
      const k = i + j;
      if (k >= 0 && k < n) s += (onsetEnv[k] / sd) * Math.exp(-0.5 * ((j * 32) / period) ** 2);
    }
    local[i] = s;
  }
  // numpy rounds a half to even
  const halfEven = (v) => { const r = Math.round(v); return Math.abs(v % 1) === 0.5 && r % 2 ? r - 1 : r; };
  const lo = -2 * period, hi = -halfEven(period / 2), span = hi - lo + 1;
  const txwt = Float64Array.from({ length: span }, (_, j) => -TIGHT * Math.log(-(lo + j) / period) ** 2);
  const cum = new Float64Array(n), back = new Int32Array(n);
  let maxLocal = 0;
  for (const v of local) maxLocal = Math.max(maxLocal, v);
  let first = true;
  for (let i = 0; i < n; i++) {
    const zPad = Math.max(0, Math.min(-(lo + i), span));
    let best = -Infinity, at = 0;
    for (let j = 0; j < span; j++) {
      const c = txwt[j] + (j >= zPad ? cum[i + lo + j] : 0);
      if (c > best) { best = c; at = j; }
    }
    cum[i] = local[i] + best;
    if (first && local[i] < 0.01 * maxLocal) back[i] = -1;
    else { back[i] = i + lo + at; first = false; }
  }
  // The last beat: the last local peak of the running score above half its median peak.
  const peaks = [];
  for (let i = 0; i < n; i++) if ((i === 0 ? false : cum[i] > cum[i - 1]) && (i === n - 1 || cum[i] >= cum[i + 1])) peaks.push(i);
  if (!peaks.length) return [];
  const sorted = peaks.map((i) => cum[i]).sort((a, b) => a - b);
  const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const tail = peaks.filter((i) => cum[i] * 2 > med).pop() ?? peaks[peaks.length - 1];
  const path = [tail];
  while (back[path[path.length - 1]] >= 0) path.push(back[path[path.length - 1]]);
  path.reverse();
  // Trim the weak beats at either end, as librosa does.
  const at = path.map((f) => local[f]);
  const smooth = at.map((v, k) => 0.5 * (at[k - 1] ?? 0) + v + 0.5 * (at[k + 1] ?? 0));
  const floor = 0.5 * Math.sqrt(smooth.reduce((a, v) => a + v * v, 0) / smooth.length);
  const valid = smooth.map((v, k) => (v > floor ? k : -1)).filter((k) => k >= 0);
  const kept = valid.length ? path.slice(valid[0], valid[valid.length - 1]) : [];
  return kept.map((f) => Number(((f * HOP) / SR).toFixed(3)));
})();
// ---------- energy curve: per-second RMS, normalized ----------
const perSec = Math.round(1 / frameSec);
const energy = [];
for (let s = 0; s < Math.ceil(duration); s++) {
  let m = 0, c = 0;
  for (let f = s * perSec; f < Math.min(nFrames, (s + 1) * perSec); f++) { m += rms[f]; c++; }
  energy.push(Number((c ? m / c : 0).toFixed(4)));
}
const emax = Math.max(...energy, 1e-9);
const energyNorm = energy.map((v) => Number((v / emax).toFixed(3)));

// ---------- reliability: real beats carry above-average onset strength ----------
const onsetRate = onsets.length / duration;
let envMax = 0, meanEnv = 0;
for (const v of onsetEnv) { envMax = Math.max(envMax, v); meanEnv += v; }
meanEnv /= (onsetEnv.length || 1) * (envMax || 1);
let beatStrength = 0;
for (const b of beats) beatStrength += onsetEnv[Math.round((b * SR) / HOP)] ?? 0;
beatStrength /= (beats.length || 1) * (envMax || 1);
const reliable = bpm > 0 && onsetRate > 0.7 && beats.length > 0 && beatStrength > meanEnv * 1.15;
// ---------- key moments: biggest energy jumps (drops / surges) ----------
const key_moments = [];
for (let s = 1; s < energyNorm.length; s++) {
  const d = energyNorm[s] - energyNorm[s - 1];
  if (Math.abs(d) > 0.22) key_moments.push({ t: s, kind: d > 0 ? "surge" : "drop" });
}

// ---------- the drop: the beat where the track gets loudest fastest ----------
// Four beats after against four before, measured against the track's loud
// level (its 90th-percentile second), landing where the music is near full
// and not in the opening seconds - so a swell or an intro hit is not the drop.
// The film turns here: its biggest cut lands on drop_sec.
const loud = energy.slice().sort((x, y) => x - y)[Math.floor(energy.length * 0.9)] || 1e-9;
const levelOf = (a, b) => {
  const f0 = Math.max(0, Math.floor(a / frameSec)), f1 = Math.min(nFrames, Math.ceil(b / frameSec));
  let m = 0;
  for (let f = f0; f < f1; f++) m += rms[f];
  return f1 > f0 ? m / (f1 - f0) / loud : 0;
};
let drop_sec = null;
{
  const span = 4 * (interval || 0.5);
  let best = 0.3;
  for (const b of beats.length ? beats : energy.map((_, s) => s)) {
    if (b < Math.max(span, duration * 0.08) || b > duration - span) continue;
    const after = levelOf(b, b + span), jump = after - levelOf(b - span, b);
    if (jump > best && after > 0.8) { best = jump; drop_sec = Number(b.toFixed(3)); }
  }
}

// --start S: the film plays the song from S (the brief's music_start), so every
// time is given on the film's clock - FILM.beats is beats_sec as it stands, and
// a beat on the trimmed song's first attack is the film's first frame.
const start = Math.max(0, Number(opts.start) || 0);
const shift = (t) => Number((t - start).toFixed(3));
const later = (list) => list.filter((t) => t >= start - 0.03).map((t) => Math.max(0, shift(t)));
const filmDrop = drop_sec != null && drop_sec - start > 0.5 ? shift(drop_sec) : null;
const out = {
  bpm: Number(bpm.toFixed(1)),
  beat_interval: Number(interval.toFixed(4)),
  beat_strength: Number(beatStrength.toFixed(3)),
  beats_sec: later(beats),
  onsets: later(onsets),
  energy: energyNorm.slice(Math.round(start)),
  key_moments: key_moments.filter((k) => k.t >= start).map((k) => ({ ...k, t: shift(k.t) })),
  drop_sec: filmDrop,
  duration_sec: Number((duration - start).toFixed(3)),
  reliable,
  ...(start ? { music_start: start } : {}),
};

if (opts.o || opts.out) {
  writeFileSync(opts.o ?? opts.out, JSON.stringify(out, null, 1) + "\n");
  // One line even when writing a file: the grid's reliability decides how
  // the film is cut, so it should not hide inside the JSON.
  console.log(`wrote ${opts.o ?? opts.out}: bpm ${out.bpm}, ${out.beats_sec.length} beats${start ? ` on the film's clock (song from ${start}s)` : ""}, reliable grid: ${reliable}`);
}
if (opts.print || !(opts.o || opts.out)) {
  console.log(`bpm ${out.bpm}  interval ${out.beat_interval}s  beats ${out.beats_sec.length}  onsets ${out.onsets.length}  energy/sec [${out.energy.slice(0, 12).join(", ")}...]`);
  console.log(`reliable grid: ${reliable}${reliable ? "" : " - calm/unmetered music: pace by the energy curve, never hard-cut to this grid"}`);
  if (out.drop_sec != null) console.log(`drop: ${out.drop_sec}s`);
  if (out.key_moments.length) console.log("key moments:", out.key_moments.map((k) => `${k.kind}@${k.t}s`).join("  "));
}
