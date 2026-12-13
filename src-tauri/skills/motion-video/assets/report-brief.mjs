// report-brief.mjs - the end-of-film report: every detail the video was asked
// for, marked passed or failed from what the gates and the score measured. A
// detail nobody measured is shown as "not checked", never as passed.
//
//   node report-brief.mjs --run video/run-<id> [--score path/to/score.json]
//
// Reads the run folder: gates.json (check-take, check-claims, check-brief),
// brief.json (what was asked), score.json (score-video), retake-round-*.json.
// Prints a list to paste into the answer as it is. Exit 0 when every detail
// passed, 1 when any failed or was not checked.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
  opts[arg.slice(2)] = argv[++i];
}
if (!opts.run || !existsSync(opts.run)) die("usage: node report-brief.mjs --run video/run-<id> [--score score.json]");
const runDir = path.resolve(opts.run);
const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

const gates = read(path.join(runDir, "gates.json")) ?? {};
const brief = read(path.join(runDir, "brief.json"));
// score-video writes score.json beside the film; the film normally sits in the run folder.
const scoreFile = opts.score ?? [path.join(runDir, "score.json"),
  ...readdirSync(runDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(runDir, d.name, "score.json"))]
  .find(existsSync);
const score = scoreFile ? read(scoreFile) : null;
const retakes = readdirSync(runDir).filter((f) => /^retake-round-\d+\.json$/.test(f)).length;
const slot = (key) => brief?.slots?.[key]?.value;

const rows = [];
const add = (label, state, detail) => rows.push({ label, state, detail });
const fromGate = (label, name) => {
  const gate = gates[name];
  if (!gate) add(label, null, "not checked");
  else add(label, gate.pass, gate.detail);
};

const length = slot("duration"), shape = slot("shape");
fromGate(`Length ${length ? `${length}s` : "?"}, shape ${shape ?? "?"}`, "brief");
fromGate("Fresh take, real product, no old footage", "take");
fromGate("Every card and caption names a real feature", "claims");
if (slot("voice") === true) fromGate("Voiceover recorded and mixed in", "voice");

const s = score?.scores ?? null;
if (!s) add("Motion in the first second", null, "not checked (no score)");
else add("Motion in the first second", s.hook >= 9, `hook ${s.hook}/10`);

if (slot("music") === "none") add("No music", true, "as asked");
else if (!s) add("Cuts land on the music's beat", null, "not checked (no score)");
else if (s.sync === null || s.sync === undefined) add("Cuts land on the music's beat", null, "not checked (scored without --beats)");
else add("Cuts land on the music's beat", s.sync >= 9, `${Math.round((score.facts?.beats_on_cut ?? 0) * 100)}% of cuts on a beat`);

const lufs = score?.facts?.loudness_lufs, peak = score?.facts?.peak_dbfs;
if (lufs === null || lufs === undefined) add("Loudness about -14 LUFS, no clipping", null, "not checked");
else add("Loudness about -14 LUFS, no clipping", Math.abs(lufs + 14) <= 2 && (peak ?? 0) <= -1, `${lufs} LUFS, peak ${peak} dBFS`);

const bar = score?.require ?? 9;
if (!score) add(`Score ${bar}/10 or more`, null, "not scored");
else add(`Score ${bar}/10 or more`, score.overall >= bar, `${score.overall}/10`);
add("At most two retake rounds", retakes <= 2, `${retakes} round(s)`);

const mark = (state) => (state === true ? "✓" : state === false ? "✗" : "–");
console.log("Video details, as measured:");
for (const r of rows) console.log(`${mark(r.state)} ${r.label} - ${r.detail}`);
const failed = rows.filter((r) => r.state === false).length;
const unchecked = rows.filter((r) => r.state === null).length;
console.log(`${rows.length - failed - unchecked} passed, ${failed} failed, ${unchecked} not checked${score ? ` - score ${score.overall}/10` : ""}`);
process.exit(failed || unchecked ? 1 : 0);
