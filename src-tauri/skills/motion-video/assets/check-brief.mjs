// check-brief.mjs - the finished film must be the film the brief describes:
// the shape the user asked for (or was told it would get), about the length, and
// a soundtrack when the brief has music or sound effects.
//
//   node check-brief.mjs promo.mp4 --brief video/run-<id>/brief.json
//
// FAIL (exit 1) when:
//   shape     the film's size is not the brief's (1080x1920, 1920x1080, 1080x1080)
//   length    more than 15% (and at least 2s) away from the brief's length
//   sound     no audio stream although the brief has music or sound effects
//   voice     the brief asks for a voiceover, and the run has no mixed vo.json
//             (make-voice.mjs records it, mix-audio.mjs --voice mixes it in)
// Run it after render-video.mjs and before score-video.mjs: a film of the wrong
// shape is not worth scoring.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

// ---- tools: ffmpeg and ffprobe on Windows, macOS and Linux.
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

const die = (message) => { console.error(message); process.exit(1); };

// The verdict is kept in the run folder's gates.json, for report-brief.mjs.
function recordGate(runDir, name, pass, detail) {
  if (!runDir || !existsSync(runDir)) return;
  const file = path.join(runDir, "gates.json");
  let gates = {};
  try { gates = JSON.parse(readFileSync(file, "utf8")); } catch { /* first gate of the run */ }
  gates[name] = { pass, detail, at: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(gates, null, 2));
}
const argv = process.argv.slice(2);
const opts = {};
let file = null;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) { file = arg; continue; }
  opts[arg.slice(2)] = argv[++i];
}
if (!file || !existsSync(file) || !opts.brief || !existsSync(opts.brief)) die("usage: node check-brief.mjs film.mp4 --brief brief.json");

const brief = JSON.parse(readFileSync(opts.brief, "utf8"));
const probe = spawnSync(needTool("ffprobe"), ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file], { encoding: "utf8" });
if (probe.status !== 0) die(`ffprobe could not read ${file}: ${(probe.stderr || "").trim()}`);
const info = JSON.parse(probe.stdout);
const video = (info.streams ?? []).find((s) => s.codec_type === "video");
const hasAudio = (info.streams ?? []).some((s) => s.codec_type === "audio");
const duration = Number(info.format?.duration ?? 0);

const fails = [];
const want = brief.size ?? {};
if (!video || video.width !== want.width || video.height !== want.height) {
  fails.push(`shape: the film is ${video?.width ?? "?"}x${video?.height ?? "?"}, the brief says ${want.width}x${want.height}`);
}
const length = Number(brief.slots?.duration?.value);
if (length) {
  const slack = Math.max(2, length * 0.15);
  if (Math.abs(duration - length) > slack) fails.push(`length: the film runs ${duration.toFixed(1)}s, the brief says about ${length}s`);
}
const wantsSound = brief.slots?.music?.value !== "none" || brief.slots?.sfx?.value === true;
if (wantsSound && !hasAudio) fails.push("sound: the brief has music or sound effects, and the film has no soundtrack");

// The voiceover: make-voice.mjs writes vo.json, mix-audio.mjs --voice marks it mixed.
const runDir = path.dirname(path.resolve(opts.brief));
let voiceNote = null;
if (brief.slots?.voice?.value === true) {
  const voFile = path.join(runDir, "vo.json");
  const vo = existsSync(voFile) ? JSON.parse(readFileSync(voFile, "utf8")) : null;
  const lines = Array.isArray(vo?.lines) ? vo.lines.length : 0;
  let fail = null;
  if (!lines) fail = "voice: the brief asks for a voiceover, and no voice was recorded - add vo lines to the shots and run make-voice.mjs (finish-film does both)";
  else if (!vo.mixed) fail = "voice: the voiceover was recorded but not mixed in - run mix-audio.mjs with --voice vo.wav";
  else if (!hasAudio) fail = "voice: the film has no soundtrack, so the voiceover is missing";
  if (fail) fails.push(fail);
  voiceNote = fail ?? `${lines} line(s), ${vo.voice}`;
  recordGate(runDir, "voice", !fail, voiceNote);
}

recordGate(
  runDir,
  "brief",
  fails.length === 0,
  fails.length ? fails.join("; ") : `${video.width}x${video.height}, ${duration.toFixed(1)}s, ${hasAudio ? "with" : "without"} sound`,
);
if (fails.length) {
  console.error("check-brief FAILED - the film is not the one the brief describes:");
  for (const f of fails) console.error(`  fail  ${f}`);
  console.error("Fix the render, or - if the user changed their mind - update the brief with make-brief.mjs --set.");
  process.exit(1);
}
console.log(`check-brief: ok - ${video.width}x${video.height}, ${duration.toFixed(1)}s, ${hasAudio ? "with" : "without"} sound${voiceNote ? `, voiceover ${voiceNote}` : ""}, as the brief says`);
