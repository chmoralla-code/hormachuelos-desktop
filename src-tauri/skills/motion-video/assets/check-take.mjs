// check-take.mjs - the footage gate. Runs on a recording BEFORE the scene is
// built, and refuses a take that would make a dishonest or unusable film.
//
//   node check-take.mjs take.mp4 --run video/run-<id> --app "SPLIT WINDOWS"
//
// FAIL (exit 1) when:
//   fresh      the file is older than the run folder - the "never reuse an
//              old recording" rule, made mechanical
//   readable   it has no moov atom (a recording killed before it finalized;
//              this is what a take cut short looks like)
//   duration   under 4s (nothing happened) or over 150s (a whole session)
//   frozen     more than 2s with no picture change
//   black      a black stretch of any length
//   silent     a soundtrack whose peak sits under -30 dBFS
//
// WARN (listed, judged by the reader) when:
//   app        the window title recorded in take.json does not name the --app
//              product, or no title was recorded - the agent must look at the
//              take and confirm the right program is in frame
//   audio      no audio stream at all (fine when the scene adds its own bed)
//
// The app-in-frame check is a title match, not OCR: OCR misreads UI text and
// costs a second per frame. record-take.mjs writes the title it read from the
// desktop, browser or phone into take.json; this gate reads it from there.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

// The verdict is kept in the run folder's gates.json, for report-brief.mjs.
function recordGate(runDir, name, pass, detail) {
  if (!runDir || !existsSync(runDir)) return;
  const file = path.join(runDir, "gates.json");
  let gates = {};
  try { gates = JSON.parse(readFileSync(file, "utf8")); } catch { /* first gate of the run */ }
  gates[name] = { pass, detail, at: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(gates, null, 2));
}

const die = (m) => { console.error(m); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
let file = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) { file = a; continue; }
  opts[a.slice(2)] = argv[++i];
}
if (!file || !existsSync(file)) die("usage: node check-take.mjs take.mp4 --run video/run-<id> [--app <name>]");

function findTool(name) {
  const win = process.platform === "win32";
  const exe = win ? `${name}.exe` : name;
  const probe = spawnSync(win ? "where" : "which", [exe], { encoding: "utf8" });
  if (probe.status === 0) return probe.stdout.split(/\r?\n/)[0].trim();
  const guesses = win
    ? [`C:\\ffmpeg\\bin\\${exe}`, path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Links", exe)]
    : ["/usr/bin/" + name, "/usr/local/bin/" + name, "/opt/homebrew/bin/" + name];
  return guesses.find((g) => existsSync(g)) ?? null;
}
const ffmpeg = findTool("ffmpeg");
const ffprobe = findTool("ffprobe");
if (!ffmpeg || !ffprobe) die("ffmpeg and ffprobe are needed for the footage gate");

const fails = [], warns = [], notes = [];
const abs = path.resolve(file);

// ---- fresh: newer than the run folder that is claiming it
if (opts.run) {
  const runDir = path.resolve(opts.run);
  if (!existsSync(runDir)) fails.push(`the run folder does not exist: ${opts.run}`);
  else {
    const takeMs = statSync(abs).mtimeMs;
    const runMs = statSync(runDir).birthtimeMs || statSync(runDir).mtimeMs;
    if (takeMs < runMs - 2000) {
      const mins = Math.round((runMs - takeMs) / 60000);
      fails.push(`this take is ${mins} min older than the run folder - it is an OLD recording. Record a fresh one; never build a film on footage from an earlier run`);
    } else notes.push(`fresh: recorded ${Math.round((Date.now() - takeMs) / 60000)} min ago, inside this run`);
  }
}

// ---- readable: ffprobe must parse it (a killed capture has no moov atom)
const probe = spawnSync(ffprobe, ["-v", "error", "-show_entries", "format=duration,size:stream=codec_type", "-of", "json", abs], { encoding: "utf8" });
let duration = 0, streams = [];
try {
  const j = JSON.parse(probe.stdout || "{}");
  duration = Number(j.format?.duration ?? 0);
  streams = (j.streams ?? []).map((s) => s.codec_type);
} catch { /* handled below */ }
if (probe.status !== 0 || !duration) {
  fails.push(`the file will not open (${(probe.stderr || "").split("\n")[0].trim() || "no duration"}) - a recording stopped before it finalized leaves no moov atom; record again`);
}

// ---- duration window
if (duration) {
  if (duration < 4) fails.push(`only ${duration.toFixed(1)}s long - the app did nothing worth filming`);
  else if (duration > 150) fails.push(`${Math.round(duration)}s long - film one shot per take (a 5-20s clip), not a whole session`);
  else notes.push(`duration: ${duration.toFixed(1)}s`);
}

// ---- app in frame: the window title the recorder read while it was running
// (take.json, written by record-take.mjs). The name the agent meant to film is
// not evidence on its own, so it is never matched against itself.
if (opts.app) {
  const want = String(opts.app).toLowerCase();
  let seen = "";
  const takeJson = path.join(opts.run ? path.resolve(opts.run) : path.dirname(abs), "take.json");
  if (existsSync(takeJson)) {
    try {
      seen = String(JSON.parse(readFileSync(takeJson, "utf8")).window_title ?? "");
    } catch { /* an unreadable take.json leaves the title unknown */ }
  }
  if (!seen) {
    warns.push(`no window title was recorded for this take, so "${opts.app}" is not confirmed in frame. LOOK at the take before building on it`);
  } else if (!seen.toLowerCase().includes(want)) {
    warns.push(`the recorded window is "${seen}", which does not name "${opts.app}". LOOK at the take - it may be the wrong program`);
  } else notes.push(`app in frame: ${seen}`);
}

// ---- frozen / black, from ffmpeg's own detectors
const det = spawnSync(ffmpeg, ["-hide_banner", "-i", abs, "-vf", "freezedetect=n=-60dB:d=2,blackdetect=d=0.3:pic_th=0.98", "-an", "-f", "null", "-"], { encoding: "utf8" });
const err = det.stderr ?? "";
for (const m of err.matchAll(/freeze_start:\s*([\d.]+)/g)) fails.push(`frozen picture from ${Number(m[1]).toFixed(1)}s for over 2s - the app was idle or the capture stalled`);
for (const m of err.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)) fails.push(`black frames ${Number(m[1]).toFixed(1)}s-${Number(m[2]).toFixed(1)}s - the window was minimized, covered, or never drawn`);

// ---- audio: a near-silent track is a broken mix, not a quiet one
if (streams.includes("audio")) {
  const vol = spawnSync(ffmpeg, ["-hide_banner", "-i", abs, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  const peak = /max_volume:\s*(-?[\d.]+) dB/.exec(vol.stderr ?? "");
  const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(vol.stderr ?? "");
  if (peak) {
    const p = Number(peak[1]);
    if (p < -30) fails.push(`soundtrack peaks at ${p.toFixed(1)} dBFS - that is near silence. Fix the mix or record without audio on purpose`);
    else notes.push(`audio: peak ${p.toFixed(1)} dBFS, mean ${mean ? Number(mean[1]).toFixed(1) : "?"} dBFS`);
  }
} else notes.push("no audio stream - fine if the scene brings its own bed");

// ---- report
for (const n of notes) console.log(`  ok    ${n}`);
for (const w of warns) console.log(`  warn  ${w}`);
recordGate(opts.run && path.resolve(opts.run), "take", fails.length === 0, fails.length ? fails.join("; ") : notes.join("; "));
if (fails.length) {
  console.error("check-take FAILED:");
  for (const f of fails) console.error(`  fail  ${f}`);
  console.error("Record again. A scene cannot repair a bad take.");
  process.exit(1);
}
console.log(`check-take: ok (${path.basename(abs)})${warns.length ? " - read the warnings above before building" : ""}`);