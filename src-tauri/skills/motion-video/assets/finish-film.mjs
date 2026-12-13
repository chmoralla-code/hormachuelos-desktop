// finish-film.mjs - everything after the scene is written, as one command:
// scene gate, claims gate, beats, sound mix, render, level, size, hardware
// decode, brief check, score and the measured report. It stops at the first
// gate that refuses, and prints
// that gate's own words - so one run either hands over a scored film or says
// exactly what to fix.
//
//   node finish-film.mjs --run video/run-<id>                      the final film
//   node finish-film.mjs --run video/run-<id> --draft              a quick look first
//   node finish-film.mjs --run video/run-<id> --scene other.html --music video/music/beatbox-remix.mp3 --music-start 4
//
// Reads <run>/brief.json for the length, the shape and the music (its music
// slot names a built-in track or "none"), <run>/inventory.json for the claims
// gate, and <run>/scene.html unless --scene says otherwise. Writes
// <run>/mix.wav, <run>/beats.json, <run>/film.mp4 (draft.mp4 for --draft) and
// <run>/score.json - and <run>/vo.wav and vo.json when the brief has a voice.
//
// --draft renders half size at 15 fps and stops after the render: watch it,
// fix what reads wrong, then run without --draft. A draft is never scored and
// never handed over.
//
// Every refusal ends on one NEXT STEP line: the one fix to make first, with
// the shot it falls in and the FILM entry to change when the scene keeps a
// shot list. The same is kept in <run>/next-step.json.
//
// Exit 0 only when the final film passed every gate and scored 9 or more.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
import { fileURLToPath } from "node:url";
import { firstFix, nextStep as describeNextStep, scoreFix } from "./next-step.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
// --fresh-beats is kept as a no-op flag: the beats are always found afresh now.
const FLAGS = new Set(["draft", "no-claims", "fresh-beats"]);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
  const key = arg.slice(2);
  opts[key] = FLAGS.has(key) ? true : argv[++i];
}
if (!opts.run || !existsSync(opts.run)) die("usage: node finish-film.mjs --run video/run-<id> [--draft] [--scene f.html] [--music f.mp3 --music-start S] [--fps 30|60] [--workers N]");

const run = path.resolve(opts.run);
const inRun = (name) => path.join(run, name);
// Last run's next step and shot list describe a scene that may have changed.
for (const stale of ["next-step.json", "shot-times.json"]) rmSync(inRun(stale), { force: true });

// The fix to make first, in the shot it falls in (from the list the scene
// gate wrote): printed last, and kept for the run.
function nextStep(gate, fix) {
  const plan = existsSync(inRun("shot-times.json")) ? JSON.parse(readFileSync(inRun("shot-times.json"), "utf8")) : null;
  const { line, record } = describeNextStep(gate, fix, plan);
  writeFileSync(inRun("next-step.json"), JSON.stringify(record, null, 2));
  console.error(`\n${line}`);
}
// A refusal finish-film makes itself: its words are the next step.
// `stopped`: a check of the rendered film, which names itself before its next step.
const refuse = (gate, message, { stopped = false } = {}) => {
  if (stopped) console.error(`\nfinish-film stopped at "${gate}": ${message}`);
  nextStep(gate, message);
  process.exit(1);
};
// FILM.speed / the brief's speed slot as four numbers, as motion.js M.speeds reads them.
const SPEED_PARTS = ["text", "elements", "transitions", "typing"];
const speedsOf = (v) => Object.fromEntries(SPEED_PARTS.map((k) => {
  const n = Number(v && typeof v === "object" ? v[k] : v);
  return [k, n > 0 ? Math.min(3, Math.max(0.5, n)) : 1];
}));
const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
const brief = read(inRun("brief.json"));
if (!brief) die(`no brief in ${opts.run} - run make-brief.mjs first (see SKILL.md, "The brief")`);
const scene = path.resolve(opts.scene ?? inRun("scene.html"));
if (!existsSync(scene)) die(`no scene at ${path.relative(process.cwd(), scene)} - write it first (or pass --scene)`);

// The template rule: the scene is the brief's template with only its FILM
// block filled. A scene written from scratch is refused here, before anything
// renders - on 2026-10-19 a run hand-wrote one and never used a look. The
// user's own design (look "reference" or "custom") is the scene library,
// library-film.html, styled to it through FILM.style: hand-written scenes
// from scene-starter.html scored 9.8 and still read as slow and unclear (Nov 1).
const TEMPLATES = { kinetic: "kinetic-promo.html", film: "kinetic-promo.html", story: "story-promo.html", tour: "site-promo.html", darklight: "darklight-promo.html", reference: "library-film.html", custom: "library-film.html" };
const look = brief.slots?.look?.value;
if (look && !(look in TEMPLATES)) die(`the brief's look "${look}" is not one make-brief knows - run make-brief.mjs again`);
// v2 is the same template on pure white, in the file beside it.
const templateName = TEMPLATES[look] && brief.slots?.version?.value === "v2" ? TEMPLATES[look].replace(/\.html$/, "-v2.html") : TEMPLATES[look];
if (templateName) {
  const templateFile = [path.join(here, templateName), path.join(run, "..", templateName)].find((f) => existsSync(f));
  // Without the template there is nothing to hold the scene to: a moved or
  // renamed template let a hand-written scene through (Nov 2).
  if (!templateFile) refuse("template", `the brief's template video/${templateName} is missing - save the kit again (use_skill motion-video, save to video/) and copy ${templateName} to the scene, never move it`);
  // Everything but the FILM block, with line ends and trailing spaces evened out.
  const frame = (html) => {
    const lines = html.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd());
    const start = lines.findIndex((l) => /^\s*const FILM = \{/.test(l));
    const end = start < 0 ? -1 : lines.findIndex((l, i) => i > start && /^\s*\};\s*$/.test(l));
    return start < 0 || end < 0 ? null : [...lines.slice(0, start), "<FILM>", ...lines.slice(end + 1)];
  };
  const want = frame(readFileSync(templateFile, "utf8"));
  const have = frame(readFileSync(scene, "utf8"));
  const copy = `copy video/${templateName} to ${path.relative(process.cwd(), scene)} and fill only its FILM block`;
  if (want && !have) refuse("template", `the scene is not built on the brief's template (no FILM block) - ${copy}.${TEMPLATES[look] === "library-film.html" ? " The user's design goes in FILM.style (colours, type, word motion, cuts, texture)." : " If the user gave their own design (pictures, videos, or a described look), run make-brief.mjs with --refs or their full message instead."}`);
  if (want) {
    const at = want.findIndex((line, i) => line !== have[i]);
    if (at >= 0 || have.length !== want.length) {
      const i = at >= 0 ? at : Math.min(want.length, have.length);
      refuse("template", `the scene changed the template outside its FILM block (first difference near: ${JSON.stringify((have[i] ?? "<end>").trim().slice(0, 100))}) - ${copy}; the template's layouts, timing and sound come from that code.`);
    }
  }
  // The kinetic film is the kinetic template at its faster pace: whips, colour
  // flips, counter zooms and motion blur all hang on that one FILM line.
  const html = readFileSync(scene, "utf8").replace(/\r\n?/g, "\n");
  const filmBlock = html.slice(html.indexOf("const FILM = {"), html.indexOf("\n};", html.indexOf("const FILM = {")));
  if (look === "film" && !/^\s*pace:\s*"film"/m.test(filmBlock)) {
    refuse("template", `the brief's look is the kinetic film, but the scene's FILM block does not set pace: "film" - add that line to FILM (it turns on the whips, colour flips, counter zooms and motion blur)`);
  }
  // The speed the user asked for (the brief's speed slot) only happens when
  // FILM carries it: the template reads FILM.speed and nothing else.
  if (brief.slots?.speed) {
    const raw = filmBlock.match(/^\s*speed:\s*(\{[^}]*\}|[\d.]+)/m)?.[1];
    const film = raw?.startsWith("{") ? Object.fromEntries([...raw.matchAll(/(\w+)\s*:\s*([\d.]+)/g)].map(([, k, n]) => [k, n])) : raw;
    const want = speedsOf(brief.slots.speed.value), have = speedsOf(film);
    if (SPEED_PARTS.some((k) => Math.abs(want[k] - have[k]) > 1e-6)) {
      refuse("speed", `the brief's speed is ${JSON.stringify(brief.slots.speed.value).replace(/"/g, "")}, the scene's FILM block says ${raw ?? "nothing (speed 1)"} - put speed: ${JSON.stringify(brief.slots.speed.value).replace(/"/g, "")} in FILM`);
    }
  }
  // The template lays everything out at FILM's width and height, while the
  // render films the brief's size: a 4K brief over a 1080p FILM filled only
  // the top-left quarter of every frame (Oct 29), and no later gate saw it.
  const [filmW, filmH] = [/\bwidth:\s*(\d+)/, /\bheight:\s*(\d+)/].map((re) => Number(filmBlock.match(re)?.[1]));
  if (filmW && filmH && brief.size && (filmW !== brief.size.width || filmH !== brief.size.height)) {
    refuse("size", `the scene's FILM block is ${filmW}x${filmH}, the brief is ${brief.size.width}x${brief.size.height} - set FILM's width and height to the brief's size; the template lays everything out at FILM's size, so any other size films only part of the frame`);
  }
  // The render films the brief's length and the template spreads its shots
  // over FILM.end: a longer end cuts the end card and its call to action off
  // the film, a shorter one leaves the last seconds still.
  const filmEnd = Number(filmBlock.match(/\bend:\s*([\d.]+)/)?.[1]);
  const length = Number(opts.duration ?? brief.slots?.duration?.value);
  if (filmEnd && length && Math.abs(filmEnd - length) > 0.05) {
    refuse("length", `the scene's FILM block says end: ${filmEnd}, the brief is ${length}s - set end: ${length} in FILM so the shots and the end card fit the film`);
  }
}

const duration = Number(opts.duration ?? brief.slots?.duration?.value);
if (!Number.isFinite(duration) || duration <= 0) die("the brief has no length - set it with make-brief.mjs --set duration=<seconds>");
const width = Number(brief.size?.width ?? 1080);
const height = Number(brief.size?.height ?? 1920);
const vertical = height > width;
const draft = Boolean(opts.draft);
// --fps 60 for smoother motion (screen tours, fast whips); 30 is the default.
const fps = String(opts.fps ?? 30);
if (!["30", "60"].includes(fps)) die("--fps takes 30 or 60");

// The music: --music wins, then the brief's slot. A bare track name is looked
// for where use_skill saves it (video/music/) and in the kit itself.
function findMusic() {
  if (opts.music) return opts.music === "none" ? null : path.resolve(opts.music);
  const slot = brief.slots?.music?.value;
  if (!slot || slot === "none") return null;
  const name = String(slot);
  const spots = [name, inRun(name), inRun(path.join("music", name)), path.join(run, "..", "music", name), path.join(here, "music", name), path.join(here, "..", "music", name)];
  const found = spots.find((spot) => existsSync(spot));
  if (!found) die(`the brief's music "${name}" is not saved yet - save it with use_skill (file music/${name}) or pass --music <file>`);
  return path.resolve(found);
}
const music = findMusic();
// The brief's music_start cuts an intro (a channel's jingle) off the song's start.
const musicStart = String(opts["music-start"] ?? brief.slots?.music_start?.value ?? 0);
const sfx = brief.slots?.sfx?.value !== false;

const steps = [];
function step(label, script, args, { optional = false, informational = false, live = false } = {}) {
  const started = Date.now();
  console.log(`\n== ${label}`);
  // A gate's output is read for its next step; the render streams its progress live.
  const result = spawnSync(process.execPath, [path.join(here, script), ...args], live
    ? { stdio: "inherit", cwd: run }
    : { stdio: ["inherit", "pipe", "pipe"], cwd: run, encoding: "utf8", maxBuffer: 1 << 26 });
  if (!live) { process.stdout.write(result.stdout ?? ""); process.stderr.write(result.stderr ?? ""); }
  const seconds = ((Date.now() - started) / 1000).toFixed(0);
  const ok = result.status === 0;
  // The report exits 1 when a detail failed; that is its finding, not a broken step.
  steps.push({ label, ok: ok || informational, seconds });
  if (!ok && !optional) {
    summary();
    console.error(`\nfinish-film stopped at "${label}" (exit ${result.status}). Fix what it printed above, then run finish-film again.`);
    refuse(label, live ? `${label} failed - fix what it printed above` : firstFix(`${result.stdout}\n${result.stderr}`));
  }
  return ok;
}
function summary() {
  console.log("\n== finish-film");
  for (const s of steps) console.log(`  ${s.ok ? "ok  " : "FAIL"}  ${s.label} (${s.seconds}s)`);
}

const size = ["--width", String(width), "--height", String(height)];
// The product's name lets the look check ask for it big on the end card.
const brand = String(brief.slots?.product?.value ?? "").trim();
step("scene gate", "check-scene.mjs", [scene, "--duration", String(duration), ...size, ...(brand ? ["--brand", brand] : []), "--shots-out", inRun("shot-times.json")]);
// The speed is mostly the cutting: at 2x the moves finish in half the time, and
// with the same few shots each one then sits still until its cut - 2x read as
// 1.25x (Nov 2, Nov 5). The brief says how long a shot runs at this speed.
{
  const plan = read(inRun("shot-times.json"));
  const each = Number(brief.shot_seconds);
  if (Array.isArray(plan) && plan.length && each > 0) {
    const want = Math.round(duration / each);
    if (plan.length < Math.floor(want * 0.75)) {
      refuse("pace", `the brief's speed asks for about ${want} shots (one per ~${each}s over ${duration}s), the scene has ${plan.length} - add shots to FILM.shots, one new thing each, or each shot finishes its moves early and sits still until the cut`);
    }
  }
}
if (!opts["no-claims"]) {
  const inventory = inRun("inventory.json");
  if (!existsSync(inventory)) die("no inventory.json in the run - the claims gate needs it (inventory.mjs makes it)");
  step("claims gate", "check-claims.mjs", [scene, "--inventory", inventory, "--run", run]);
}

const audio = [];
let beats = null;
// A voiceover the brief asks for is made from the scene's vo lines and mixed
// in with the music ducked under it; make-voice stops on a scene with none.
const voiced = brief.slots?.voice?.value === true;
if (voiced) {
  step("voice", "make-voice.mjs", [
    "--scene", scene, "--len", String(duration), "--out", inRun("vo.wav"),
    "--voice", String(brief.slots?.narrator?.value ?? "en-US-AndrewNeural"),
    "--speed", String(speedsOf(brief.slots?.speed?.value).elements),
  ]);
}
if (music || sfx || voiced) {
  if (music) {
    beats = inRun("beats.json");
    // Always afresh: beats.json does not say which track it came from, and an
    // old one kept the cuts (and the sync score) on another track's grid.
    // On the film's clock: the song plays from musicStart, so its beats do too.
    step("beats", "detect-beats.mjs", [music, "--start", musicStart, "-o", beats]);
  }
  step("sound mix", "mix-audio.mjs", [
    "--len", String(duration),
    ...(music ? ["--music", music, "--music-start", musicStart] : []),
    ...(sfx ? ["--cues-from", scene] : []),
    ...(voiced ? ["--voice", inRun("vo.wav")] : []),
    "--out", inRun("mix.wav"),
  ]);
  audio.push("--audio", inRun("mix.wav"));
}

const film = inRun(draft ? "draft.mp4" : "film.mp4");
step(draft ? "render (draft)" : "render", "render-video.mjs", [
  scene, "--out", film, "--duration", String(duration), ...size, "--fps", fps, "--run", run,
  ...audio, ...(draft ? ["--draft"] : []), ...(opts.workers ? ["--workers", opts.workers] : []),
], { live: true });
if (draft) {
  summary();
  console.log(`\ndraft: ${path.relative(process.cwd(), film)} - watch it (watch_video), fix the scene, then run without --draft for the film itself.`);
  process.exit(0);
}

// H.264 past Level 5.2 does not play on most phones, TVs and browsers, and a
// 4K encode at a slower preset signals 6.0. render-video caps it at 5.2; this
// proves the file says so before anything is scored.
const MAX_BYTES = 1e9; // sites and apps refuse or re-squash bigger uploads
// The platform's own decoder, the one phones, TVs and browsers lean on.
// ffmpeg quietly falls back to software when it refuses a stream, and logs it.
const HWACCEL = { win32: ["d3d11va", "d3d11"], darwin: ["videotoolbox", "videotoolbox_vld"], linux: ["vaapi", "vaapi"] }[process.platform];
function hardwareDecodes(file) {
  const r = spawnSync(needTool("ffmpeg"), ["-hide_banner", "-nostats", "-v", "verbose", "-hwaccel", HWACCEL[0], "-i", file, "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 26 });
  const log = r.stderr ?? "";
  return r.status === 0 && !/Failed setup for format/.test(log) && log.includes(`pix_fmt: ${HWACCEL[1]}`);
}
{
  const started = Date.now();
  const probe = spawnSync(needTool("ffprobe"), ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,level,width,height,r_frame_rate", "-of", "json", film], { encoding: "utf8" });
  const video = JSON.parse(probe.stdout || "{}").streams?.[0];
  const ok = video?.codec_name === "h264" && video.level > 0 && video.level <= 52;
  console.log(`\n== level\n${video ? `${video.codec_name} level ${(video.level / 10).toFixed(1)}, ${video.width}x${video.height}` : "no video stream"}`);
  steps.push({ label: "level", ok, seconds: ((Date.now() - started) / 1000).toFixed(0) });
  if (!ok) {
    summary();
    refuse("level", `the film must be H.264 at Level 5.2 or lower to play everywhere - render it with render-video.mjs, which encodes 4K at 5.2 (3840x2160 at 30 fps at most).`, { stopped: true });
  }
  const bytes = statSync(film).size;
  console.log(`\n== size\n${(bytes / 1e6).toFixed(0)} MB`);
  steps.push({ label: "size", ok: bytes <= MAX_BYTES, seconds: "0" });
  if (bytes > MAX_BYTES) {
    summary();
    refuse("size", `the film is ${(bytes / 1e6).toFixed(0)} MB, over 1 GB - render it with render-video.mjs, which caps the bitrate to stay under.`, { stopped: true });
  }
  const decodeStarted = Date.now();
  let decoded = true, note = "no hardware decoder check on this platform";
  if (HWACCEL) {
    decoded = hardwareDecodes(film);
    note = `plays on the ${HWACCEL[0]} hardware decoder`;
    if (!decoded) {
      // A plain clip the same size and rate tells a weak decoder from a bad file.
      const clip = inRun("hw-probe.mp4");
      spawnSync(needTool("ffmpeg"), ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${video.width}x${video.height}:r=${video.r_frame_rate}`, "-t", "1",
        "-c:v", "libx264", "-preset", "ultrafast", "-level:v", (video.level / 10).toFixed(1), "-pix_fmt", "yuv420p", clip]);
      decoded = !hardwareDecodes(clip);
      rmSync(clip, { force: true });
      note = decoded ? `skipped: this PC's ${HWACCEL[0]} decoder cannot play ${video.width}x${video.height} at all` : `the ${HWACCEL[0]} hardware decoder refuses the film`;
    }
  }
  console.log(`\n== hardware decode\n${note}`);
  steps.push({ label: "hardware decode", ok: decoded, seconds: ((Date.now() - decodeStarted) / 1000).toFixed(0) });
  if (!decoded) {
    summary();
    refuse("hardware decode", `phones and TVs decode video in hardware, and this PC's decoder refuses the film while it plays a plain clip the same size - render it with render-video.mjs (H.264 High at Level 5.2, yuv420p).`, { stopped: true });
  }
}

step("brief check", "check-brief.mjs", [film, "--brief", inRun("brief.json")]);
// The kinetic film is judged as one: never parked, 8-20 cuts per 10s. A
// library film holds each shot long enough to say its one line.
const scored = step("score", "score-video.mjs", [
  film, ...(beats ? ["--beats", beats] : []), ...(vertical ? ["--vertical"] : []),
  ...(look === "film" ? ["--look", "kinetic"] : TEMPLATES[look] === "library-film.html" ? ["--look", "library"] : []), "--require", "9",
  // A faster film cuts more often: the pacing bands move with its speed.
  ...(brief.slots?.speed ? ["--speed", String(speedsOf(brief.slots.speed.value).elements)] : []),
], { optional: true });
step("report", "report-brief.mjs", ["--run", run, "--score", inRun("score.json")], { optional: true, informational: true });
summary();
const score = read(inRun("score.json"));
if (!scored) {
  console.log(`\nscore ${score?.overall ?? "?"}/10 - below 9. Fix the seconds the score names in the scene, then run finish-film again (two rounds at most; retake-plan.mjs when the footage itself is the problem).`);
  nextStep("score", scoreFix(score));
  process.exit(2);
}
console.log(`\nfilm: ${path.relative(process.cwd(), film)} - score ${score?.overall ?? "?"}/10. Watch it once (watch_video), then hand it over with the report above.`);
