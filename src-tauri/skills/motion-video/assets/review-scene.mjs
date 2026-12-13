// review-scene.mjs - the look-back pass: one contact-sheet PNG of evenly
// spaced (or chosen) frames, so the whole film gets judged in a single image
// instead of a dozen files. The review step is what catches the weakest beat
// before the MP4 is delivered.
//
//   node review-scene.mjs scene.html --duration 26 --width 1080 --height 1920
//   node review-scene.mjs scene.html --duration 26 --grid 4x3
//   node review-scene.mjs scene.html --at 0,3.4,7.8,13,19,25
//   node review-scene.mjs scene.html --duration 30 --grid story
//
// Writes review/contact.png plus review/f-<t>.png per sampled frame. With
// --grid story (a scene that sets window.STORY, as library-film.html does) it
// is the storyboard instead: one frame per shot, late in the shot when its
// words have landed, in review/storyboard.png. ffmpeg required (same as
// render-video.mjs).
import { chromium } from "playwright-core";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";

const die = (m) => { console.error(m); process.exit(1); };
const opts = {};
let sceneFile = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) opts[a.slice(2)] = argv[++i];
  else sceneFile = a;
}
if (!sceneFile) die("usage: node review-scene.mjs scene.html --duration S [--width W --height H --grid CxR | --at t,t,...]");
if (!existsSync(sceneFile)) die(`scene file not found: ${sceneFile}`);
const width = Number(opts.width ?? 1920);
const height = Number(opts.height ?? 1080);
const duration = Number(opts.duration);
if (!Number.isFinite(duration) || duration <= 0) die("a review needs --duration <seconds>");
const storyboard = opts.grid === "story";
let [cols, rows] = storyboard ? [4, 1] : (opts.grid ?? "4x3").split("x").map(Number);
let times = opts.at
  ? opts.at.split(",").map(Number).filter((t) => Number.isFinite(t))
  : Array.from({ length: cols * rows }, (_, i) => Number(((i + 0.5) * duration / (cols * rows)).toFixed(2)));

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
const executablePath = needBrowser(opts.chrome);

mkdirSync("review", { recursive: true });
const browser = await chromium.launch({ executablePath, args: ["--allow-file-access-from-files", "--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width, height } });
await page.goto(pathToFileURL(path.resolve(sceneFile)).href);
await page.evaluate(() => window.ready);
const canSeek = await page.evaluate(() => typeof window.seek === "function");
if (!canSeek) die("the scene does not define window.seek(t)");
if (storyboard) {
  const shots = await page.evaluate(() => window.STORY?.shots ?? []);
  if (!shots.length) die("--grid story needs a scene that sets window.STORY (library-film.html)");
  times = shots.map((s) => Number((s.t0 + 0.72 * (s.t1 - s.t0)).toFixed(2)));
  cols = Math.min(4, times.length);
  rows = Math.ceil(times.length / cols);
}

const frames = [];
for (const t of times) {
  await page.evaluate((t) => window.seek(t), t);
  await page.evaluate(async () => {
    for (const v of document.querySelectorAll("video")) {
      for (let i = 0; i < 80 && (v.readyState < 2 || v.seeking); i++) await new Promise((r) => setTimeout(r, 25));
    }
  });
  await page.waitForTimeout(120);
  const file = `review/f-${String(t).replace(".", "_")}.png`;
  await page.screenshot({ path: file });
  frames.push(file);
  console.log(file);
}
await browser.close();

// assemble the contact sheet with ffmpeg's tile filter
const concat = frames.map((f) => `file '${path.resolve(f).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n");
writeFileSync("review/frames.txt", concat + "\n");
const contact = storyboard ? "review/storyboard.png" : "review/contact.png";
const r = spawnSync(needTool("ffmpeg"), [
  "-v", "error", "-y",
  "-f", "concat", "-safe", "0", "-i", "review/frames.txt",
  "-vf", `scale=${Math.round(width / cols)}:-1,tile=${cols}x${rows}`,
  "-frames:v", "1", contact,
], { encoding: "utf8" });
if (r.status !== 0) die(`ffmpeg tile failed: ${r.stderr}`);
console.log(storyboard
  ? `${contact} - one frame per shot (${times.length}). Read it as the story: does each frame say one new thing, in order, and end on where to get it?`
  : `${contact} - ${times.length} frames in one image. Look at it before rendering; fix the weakest cell and re-shoot.`);
