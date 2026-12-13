// cut-silences.mjs - jump-cut the dead air out of a talking video.
// Finds silences with ffmpeg's silencedetect, keeps the speech (with a little
// breathing room), and renders one tight video. Audio and video stay in sync.
//
//   node cut-silences.mjs in.mp4 out.mp4 [--noise -32dB] [--min 0.6] [--pad 0.15] [--dry]
//     --noise   below this loudness counts as silence (default -32dB; raise to -28dB for noisy rooms)
//     --min     shortest silence to cut, in seconds (default 0.6 - shorter pauses are natural rhythm)
//     --pad     speech kept on each side of a cut, in seconds (default 0.15)
//     --dry     only print what would be kept and cut
//
// Needs ffmpeg and ffprobe on PATH. Node 18+, no dependencies.
import { execFileSync, spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const positional = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && ["--noise", "--min", "--pad"].includes(args[i - 1])));
const [input, output] = positional;
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
if (!input || (!output && !args.includes("--dry"))) {
  console.error("usage: node cut-silences.mjs in.mp4 out.mp4 [--noise -32dB] [--min 0.6] [--pad 0.15] [--dry]");
  process.exit(1);
}
const noise = opt("noise", "-32dB"), minSilence = Number(opt("min", 0.6)), pad = Number(opt("pad", 0.15));

const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", input]).toString().trim());
const hasVideo = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=index", "-of", "csv=p=0", input]).toString().trim() !== "";

// silencedetect reports on stderr
const log = spawnSync("ffmpeg", ["-hide_banner", "-i", input, "-af", `silencedetect=noise=${noise}:d=${minSilence}`, "-vn", "-f", "null", "-"], { encoding: "utf8" }).stderr;

const silences = [];
let start = null;
for (const line of log.split(/\r?\n/)) {
  const s = line.match(/silence_start: (-?[\d.]+)/);
  const e = line.match(/silence_end: ([\d.]+)/);
  if (s) start = Math.max(0, Number(s[1]));
  if (e && start !== null) { silences.push([start, Number(e[1])]); start = null; }
}
if (start !== null) silences.push([start, duration]);

// keep = everything that is not silence, padded
const keep = [];
let cursor = 0;
for (const [a, b] of silences) {
  const end = Math.min(duration, a + pad), next = Math.max(0, b - pad);
  if (end > cursor) keep.push([cursor, end]);
  cursor = Math.max(cursor, next);
}
if (cursor < duration) keep.push([cursor, duration]);
const segments = keep.filter(([a, b]) => b - a > 0.05);
const kept = segments.reduce((sum, [a, b]) => sum + b - a, 0);
console.log(`${silences.length} silences found; keeping ${segments.length} parts: ${kept.toFixed(1)}s of ${duration.toFixed(1)}s (${(duration - kept).toFixed(1)}s cut)`);
segments.forEach(([a, b]) => console.log(`  keep ${a.toFixed(2)} - ${b.toFixed(2)}`));
if (args.includes("--dry")) process.exit(0);
if (!segments.length) { console.error("nothing left to keep - lower --noise (e.g. -40dB)"); process.exit(1); }

// one filter graph: trim each kept part, concat them
const parts = segments.map(([a, b], i) =>
  (hasVideo ? `[0:v]trim=${a.toFixed(3)}:${b.toFixed(3)},setpts=PTS-STARTPTS[v${i}];` : "") +
  `[0:a]atrim=${a.toFixed(3)}:${b.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st=${Math.max(0, b - a - 0.02).toFixed(3)}:d=0.02[a${i}];`).join("");
const inputsList = segments.map((_, i) => (hasVideo ? `[v${i}][a${i}]` : `[a${i}]`)).join("");
const graph = `${parts}${inputsList}concat=n=${segments.length}:v=${hasVideo ? 1 : 0}:a=1${hasVideo ? "[v]" : ""}[a]`;
const ffArgs = ["-hide_banner", "-v", "error", "-y", "-i", input, "-filter_complex", graph];
if (hasVideo) ffArgs.push("-map", "[v]", "-c:v", "libx264", "-crf", "18", "-preset", "fast", "-pix_fmt", "yuv420p");
ffArgs.push("-map", "[a]", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", output);
execFileSync("ffmpeg", ffArgs, { stdio: "inherit" });
console.log(`wrote ${output}`);
