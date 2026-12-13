// make-voice.mjs - the voiceover: every vo line in the scene recorded with a
// free Microsoft neural voice (edge-tts), trimmed, checked against the room it
// has, and laid on one track at its shot's cut.
//
//   node make-voice.mjs --scene scene.html --len 20 --out vo.wav [--voice en-US-AriaNeural] [--speed 1.25]
//   node make-voice.mjs --lines lines.json --len 20 --out vo.wav
//
// The scene's window.VO is [{ t, text }]: each line starts at t (its shot's
// cut, plus a breath) and may run until the next line starts, or the film
// ends. A line longer than its room stops the run with the words to cut, so a
// voice never talks over the next line or past the end card. --speed is the
// elements speed: a faster film is read a little faster, never past +20%.
//
// Writes vo.wav (mono, the film's length), vo.json beside it (the voice,
// the rate and every line's start, length, room and word times) and vo.js
// (the word times, for the scene's captions). mix-audio.mjs --voice mixes
// the voice in with the music ducked under it. edge-tts needs the internet and
// Python with the edge-tts package (pip install edge-tts).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const RATE = 44100;
/** A breath after the cut before the line starts. */
const LEAD = 0.12;
/** The last line ends this long before the film does: the end card breathes. */
const TAIL = 0.3;
/** Speech is normalised to this peak; the mix sets the music under it. */
const PEAK = 0.89;
const die = (m) => { console.error(m); process.exit(1); };

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg.startsWith("--")) opts[arg.slice(2)] = argv[++i];
}
const LEN = Number(opts.len);
const OUT = path.resolve(opts.out ?? "vo.wav");
if (!Number.isFinite(LEN) || LEN <= 0 || (!opts.scene && !opts.lines)) {
  die("usage: node make-voice.mjs (--scene scene.html | --lines lines.json) --len S --out vo.wav [--voice en-US-AndrewNeural] [--speed 1.25]");
}
const VOICE = opts.voice ?? "en-US-AndrewNeural";
const speed = Number(opts.speed ?? 1);
// sqrt of the speed: 1.25x reads +12%, 2x would be +41% and is held at +20%.
const ratePct = Math.max(0, Math.min(20, Math.round((Math.sqrt(speed > 0 ? speed : 1) - 1) * 100)));
const RATE_ARG = `+${ratePct}%`;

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

// ---- the lines: from a file, or the scene's resolved window.VO
async function linesFromScene(sceneFile) {
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    die("window.VO is computed, so the scene must run to read it - npm i playwright-core here, or pass --lines lines.json");
  }
  const { pathToFileURL } = await import("node:url");
  const browser = await chromium.launch({ executablePath: needBrowser(opts.chrome), args: ["--allow-file-access-from-files"] });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.resolve(sceneFile)).href);
    await page.evaluate(() => window.ready);
    return await page.evaluate(() => (Array.isArray(window.VO) ? window.VO : null));
  } finally {
    await browser.close();
  }
}
const raw = opts.lines ? JSON.parse(readFileSync(opts.lines, "utf8")) : await linesFromScene(opts.scene);
if (!raw) die("the scene has no window.VO - copy the template again: every template lists its vo lines there");
const lines = raw
  .map((line) => ({ t: Number(line.t), text: String(line.text ?? "").replace(/\s+/g, " ").trim() }))
  .filter((line) => Number.isFinite(line.t) && line.text)
  .sort((a, b) => a.t - b.t);
if (!lines.length) die('the brief asks for a voiceover, and no shot has a vo line - add vo: "..." to the shots it speaks over (see the template\'s header)');
const late = lines.find((line) => line.t + LEAD >= LEN - TAIL);
if (late) die(`the vo line "${late.text}" starts at ${late.t}s, too close to the film's end (${LEN}s) to be heard - put it on an earlier shot`);
lines.forEach((line, i) => {
  line.start = Number((line.t + LEAD).toFixed(3));
  line.room = Number(((lines[i + 1]?.t ?? LEN - TAIL) - line.start).toFixed(3));
});

// ---- edge-tts: a Python that has it, run as a module (the edge-tts command
// is often not on PATH on Windows)
function findPython() {
  for (const cmd of [process.env.MOTION_PYTHON, "python", "py", "python3"].filter(Boolean)) {
    const probe = spawnSync(cmd, ["-c", "import edge_tts"], { encoding: "utf8" });
    if (probe.status === 0) return cmd;
  }
  return null;
}
const python = findPython();
if (!python) die("edge-tts not found - install it once with: pip install edge-tts (or set MOTION_PYTHON to a Python that has it)");

const work = path.join(path.dirname(OUT), "vo-lines");
mkdirSync(work, { recursive: true });
const ffmpeg = needTool("ffmpeg");
// Edge pads each clip with silence; trimmed, a line's length is its speech.
const TRIM = "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse";
// The speech and, on stdout, when each word is said ([text, offset s, length s]),
// for the captions. An edge-tts before 7 has no boundary option and gives words anyway.
const SAY = `import asyncio, json, sys, edge_tts
text, voice, rate, out = sys.argv[1:5]
async def main():
    try: talk = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
    except TypeError: talk = edge_tts.Communicate(text, voice, rate=rate)
    words = []
    with open(out, "wb") as f:
        async for part in talk.stream():
            if part["type"] == "audio": f.write(part["data"])
            elif part["type"] == "WordBoundary": words.append([part["text"], part["offset"] / 1e7, part["duration"] / 1e7])
    print(json.dumps(words))
asyncio.run(main())`;

function record(line, index) {
  const mp3 = path.join(work, `line-${index + 1}.mp3`);
  let said = null;
  for (let attempt = 0; attempt < 2 && !said; attempt++) {
    said = spawnSync(python, ["-c", SAY, line.text, VOICE, RATE_ARG, mp3], { encoding: "utf8" });
    if (said.status !== 0 || !existsSync(mp3)) said = attempt ? said : null;
  }
  if (said.status !== 0 || !existsSync(mp3)) {
    const why = String(said.stderr || said.stdout || "").trim().split("\n").pop();
    die(`edge-tts could not say line ${index + 1} ("${line.text}") with ${VOICE} - it needs the internet: ${why}`);
  }
  let marks = [];
  try { marks = JSON.parse(said.stdout.trim().split("\n").pop()); } catch { /* no word times: the captions spread the words */ }
  const pcm = execFileSync(ffmpeg, ["-v", "error", "-i", mp3, "-af", TRIM, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  // The silence the trim took off the front: the word times move back by it.
  // shortcut: the first sample over -50 dB, not silenceremove's own detector; within ~20 ms, plenty for captions.
  const raw = execFileSync(ffmpeg, ["-v", "error", "-i", mp3, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  const all = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
  let lead = 0;
  while (lead < all.length && Math.abs(all[lead]) < 0.00316) lead++;
  return { samples: new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 4)), marks, lead: lead / RATE };
}

const clips = lines.map((line, i) => {
  const { samples, marks, lead } = record(line, i);
  line.dur = Number((samples.length / RATE).toFixed(3));
  line.words = marks.map(([w, t, d]) => ({ w, t: Number((line.start + Math.max(0, t - lead)).toFixed(3)), d: Number(d.toFixed(3)) }));
  console.log(`line ${i + 1} at ${line.start}s: ${line.dur}s of ${line.room}s - "${line.text}"`);
  return samples;
});

// ---- room: a line may not run into the next one, nor past the end card
const tooLong = lines.filter((line) => line.dur > line.room + 0.05);
if (tooLong.length) {
  console.error("make-voice: these lines are longer than their room:");
  for (const line of tooLong) {
    const words = line.text.split(" ").length;
    const fits = Math.max(1, Math.floor((line.room / line.dur) * words));
    console.error(`  "${line.text}" runs ${line.dur}s, with ${line.room}s before the next line - cut it to about ${fits} word${fits === 1 ? "" : "s"}, or move the next line to a later shot`);
  }
  die("Shorten those vo lines in the scene's FILM block, then run again.");
}

// ---- one track at the film's length, every line at its start
const N = Math.ceil(LEN * RATE);
const track = new Float32Array(N);
lines.forEach((line, i) => {
  const at = Math.round(line.start * RATE);
  clips[i].forEach((v, k) => { if (at + k < N) track[at + k] += v; });
});
let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(track[i]));
if (peak < 1e-4) die("the recorded voice is silent - check edge-tts with: python -m edge_tts --text test --write-media test.mp3");
const pcm = Buffer.alloc(N * 2);
for (let i = 0; i < N; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((track[i] * PEAK) / peak * 32767))), i * 2);
const header = Buffer.alloc(44);
header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
writeFileSync(OUT, Buffer.concat([header, pcm]));
const json = OUT.replace(/\.wav$/i, "") + ".json";
writeFileSync(json, JSON.stringify({ voice: VOICE, rate: RATE_ARG, len: LEN, lines: lines.map(({ t, start, dur, room, text, words }) => ({ t, start, dur, room, text, words })) }, null, 2));
// The scene's captions read the word times from vo.js beside it (a script, since a page on disk cannot fetch).
writeFileSync(path.join(path.dirname(OUT), "vo.js"), `window.VO_WORDS = ${JSON.stringify(lines.map(({ text, start, words }) => ({ text, start, words })))};\n`);
const spoken = lines.reduce((sum, line) => sum + line.dur, 0);
console.log(`wrote ${path.basename(OUT)}: ${lines.length} line(s), ${spoken.toFixed(1)}s of speech, ${VOICE} at ${RATE_ARG}`);
