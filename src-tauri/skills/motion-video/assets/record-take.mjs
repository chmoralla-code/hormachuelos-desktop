import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adbArgs, logStep, readActions, validateActions, webStep } from "./run-actions.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
const FLAGS = new Set(["no-actions"]);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
  opts[arg.slice(2)] = FLAGS.has(arg.slice(2)) ? true : argv[++i];
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const epoch = () => Number((Date.now() / 1000).toFixed(3));

const backend = opts.backend;
if (!["desktop", "web", "adb"].includes(backend) || !opts.run || !opts.actions) {
  die("usage: node record-take.mjs --run video/run-<id> --backend desktop|web|adb --actions actions.json [--app NAME] [...]");
}
const runDir = path.resolve(opts.run);
const takeFile = path.join(runDir, "take.mp4");
const takeJson = path.join(runDir, "take.json");
const logFile = path.join(runDir, "actions.log");
mkdirSync(runDir, { recursive: true });
if (existsSync(takeFile)) {
  die(`${opts.run} already holds a take (take.mp4). A new take needs a new run folder: video/run-<new id>/. Old footage is never reused.`);
}

const doc = readActions(opts.actions);
const size = opts.size ? opts.size.split("x").map(Number) : null;
const crop = opts.crop ? opts.crop.split(":").map(Number) : null; // w:h:x:y in pyautogui pixels
// The script's coordinates are in the captured area's own units: the logical
// size when --size is given (a screen scaled above 100% has fewer of them than
// its recording has pixels), otherwise the crop's pixels.
const captured = size ?? (crop ? [crop[0], crop[1]] : null);
const inventory = opts.inventory ? JSON.parse(readFileSync(opts.inventory, "utf8")) : null;
const problems = validateActions(doc, { inventory, size: captured, backend });
if (problems.length) {
  console.error("record-take: the script is not safe to record - nothing was started:");
  for (const p of problems) console.error(`  fail  ${p}`);
  process.exit(1);
}
const steps = doc.shots.reduce((n, s) => n + s.steps.length, 0);
console.log(`record-take: ${backend}, ${doc.shots.length} shot(s), ${steps} step(s) into ${opts.run}`);

// take.json is written at several points during a take; each write keeps what
// the earlier ones recorded (the window title is read once, at the start).
function writeMeta(meta) {
  const previous = existsSync(takeJson) ? JSON.parse(readFileSync(takeJson, "utf8")) : {};
  writeFileSync(takeJson, JSON.stringify({ ...previous, backend, app: opts.app ?? null, file: "take.mp4", ...meta }, null, 2));
}

function runCheck() {
  const check = path.join(here, "check-take.mjs");
  const args = [check, takeFile, "--run", runDir];
  if (opts.app) args.push("--app", opts.app);
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  return result.status ?? 1;
}

function ffmpegPath() {
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", [process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"], { encoding: "utf8" });
  if (probe.status === 0) return probe.stdout.split(/\r?\n/)[0].trim();
  die("ffmpeg is needed to record a take (install it, or put it on PATH)");
}

// ---- desktop: ddagrab of one screen (cropped to the product's window), while
// desk-actions.py performs the script on that same screen.
async function desktop() {
  const ffmpeg = ffmpegPath();
  const idx = opts["output-idx"] ?? "0";
  const filters = [`ddagrab=output_idx=${idx}:framerate=30`, "hwdownload", "format=bgra"];
  if (crop) filters.push(`crop=${crop[0]}:${crop[1]}:${crop[2]}:${crop[3]}`);
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-filter_complex", filters.join(","),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", takeFile];
  const ff = spawn(ffmpeg, args, { stdio: ["pipe", "inherit", "inherit"] });
  const exited = new Promise((resolve) => ff.on("close", (code) => resolve(code)));
  await sleep(2500); // ffmpeg's start-up stall: the first frame lands after ~2s
  const startEpoch = epoch();
  // The window title is what the agent read from desktop_windows just before
  // recording. check-take compares the app name against it, not against the
  // name the agent meant to film.
  writeMeta({ start_epoch: startEpoch, output_idx: Number(idx), crop, origin: opts.origin ?? "0,0", window_title: opts["window-title"] ?? null, status: "recording" });

  let actionsOk = true;
  if (opts["no-actions"]) {
    await sleep(Number(opts.seconds ?? 5) * 1000);
  } else {
    const python = opts.python ?? process.env.HM_PYTHON ?? "python";
    const deskScript = path.join(here, "desk-actions.py");
    const result = spawnSync(python, [deskScript, path.resolve(opts.actions), "--origin", opts.origin ?? "0,0", "--log", logFile], { stdio: "inherit" });
    actionsOk = result.status === 0;
  }
  await sleep(1000); // the last frame of the last action stays on the take
  ff.stdin.write("q");
  ff.stdin.end();
  const code = await Promise.race([exited, sleep(60000).then(() => "timeout")]);
  if (code === "timeout") die("the recorder did not stop within 60s - the take may not have finalized. Do not build on it; record again.");
  return { startEpoch, actionsOk, ffmpegCode: code };
}

// ---- web: Playwright records the page while the steps run on it.
async function web() {
  const { chromium } = await import("playwright-core");
  const chrome = opts.chrome ?? process.env.CHROME ?? [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((p) => existsSync(p));
  if (!chrome) die("no Chrome found: pass --chrome <path> or set CHROME");
  if (!opts.url) die("the web backend needs --url");
  const [w, h] = size ?? [1920, 1080];
  const rawDir = path.join(runDir, "raw");
  mkdirSync(rawDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: chrome, args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext({ viewport: { width: w, height: h }, recordVideo: { dir: rawDir, size: { width: w, height: h } } });
  const page = await context.newPage();
  const startEpoch = epoch();
  writeMeta({ start_epoch: startEpoch, url: opts.url, viewport: [w, h], status: "recording" });
  await page.goto(opts.url, { waitUntil: "load" });
  await sleep(800);
  writeMeta({ start_epoch: startEpoch, url: opts.url, viewport: [w, h], window_title: await page.title(), status: "recording" });
  for (const shot of doc.shots) {
    logStep(logFile, { do: "shot_start", shot: shot.id });
    for (const step of shot.steps) {
      logStep(logFile, { shot: shot.id, ...step });
      await webStep(page, step);
    }
    logStep(logFile, { do: "shot_end", shot: shot.id });
  }
  await sleep(800);
  const video = page.video();
  await context.close(); // finalizes the page recording
  await browser.close();
  const raw = await video.path();
  const transcode = spawnSync(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-i", raw,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", takeFile], { stdio: "inherit" });
  if (transcode.status !== 0) die("the recorded page would not transcode - the take is not usable");
  return { startEpoch, actionsOk: true, ffmpegCode: 0 };
}

// ---- adb: the phone's own screenrecord, while the taps and swipes run on it.
async function adb() {
  if (!opts.serial) die("the adb backend needs --serial <device id> (see `adb devices`)");
  const adbRun = (args, options = {}) => spawnSync("adb", ["-s", opts.serial, ...args], { encoding: "utf8", ...options });
  const state = spawnSync("adb", ["-s", opts.serial, "get-state"], { encoding: "utf8" });
  if (state.status !== 0 || state.stdout.trim() !== "device") {
    die(`no phone answers as ${opts.serial} (adb says: ${(state.stderr || state.stdout || "nothing").trim()}). Connect it with USB debugging on, then try again.`);
  }
  const remote = "/sdcard/hm-take.mp4";
  const rec = spawn("adb", ["-s", opts.serial, "shell", "screenrecord", "--time-limit", "170", "--bit-rate", "12000000", remote], { stdio: "ignore" });
  const exited = new Promise((resolve) => rec.on("close", (code) => resolve(code)));
  await sleep(1500);
  const startEpoch = epoch();
  // The foreground window on the phone, read from the phone itself.
  const focus = adbRun(["shell", "dumpsys", "window", "windows"]);
  const focusLine = (focus.stdout ?? "").split(/\r?\n/).find((l) => l.includes("mCurrentFocus")) ?? "";
  writeMeta({ start_epoch: startEpoch, device: opts.serial, remote, window_title: focusLine.trim() || null, status: "recording" });
  for (const shot of doc.shots) {
    logStep(logFile, { do: "shot_start", shot: shot.id });
    for (const step of shot.steps) {
      logStep(logFile, { shot: shot.id, ...step });
      if (step.do === "wait") { await sleep(step.s * 1000); continue; }
      for (const args of adbArgs(step)) adbRun(args);
      await sleep(350);
    }
    logStep(logFile, { do: "shot_end", shot: shot.id });
  }
  await sleep(800);
  // SIGINT lets screenrecord write the file's index; a plain kill leaves it unreadable.
  adbRun(["shell", "killall", "-2", "screenrecord"]);
  const code = await Promise.race([exited, sleep(20000).then(() => "timeout")]);
  if (code === "timeout") die("screenrecord did not stop on the phone - the take may be unreadable. Record again.");
  const pulled = adbRun(["pull", remote, takeFile]);
  adbRun(["shell", "rm", remote]);
  if (pulled.status !== 0) die(`could not pull the take from the phone: ${(pulled.stderr || "").trim()}`);
  return { startEpoch, actionsOk: true, ffmpegCode: 0 };
}

let outcome;
if (backend === "desktop") outcome = await desktop();
else if (backend === "web") outcome = await web();
else outcome = await adb();

if (!outcome.actionsOk) {
  writeMeta({ status: "actions-failed", end_epoch: epoch() });
  console.error("record-take: the actions did not finish on the desktop; the take is not usable. Record again.");
  process.exit(1);
}
writeMeta({ start_epoch: outcome.startEpoch, end_epoch: epoch(), status: "recorded", size: captured, ...(backend === "desktop" ? { origin: opts.origin ?? "0,0", crop } : {}) });
console.log(`record-take: wrote ${takeFile}`);
const gate = runCheck();
if (gate !== 0) {
  console.error("record-take: the take did not pass the footage gate - see above. Record again; a scene cannot repair it.");
  process.exit(gate);
}
console.log("record-take: the take passed the footage gate.");
