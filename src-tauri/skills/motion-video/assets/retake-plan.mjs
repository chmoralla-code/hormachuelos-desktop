// retake-plan.mjs - turns a failing score into the list of shots to record
// again, so a fix re-shoots only what the score named, not the whole film.
//
//   node retake-plan.mjs score.json --shots shots.json --round 1
//
// shots.json is the film's timeline: each shot with its id and its start and
// end in seconds on the finished film:
//   { "shots": [ { "id": "S1", "feature": "F3", "start": 0, "end": 4.5 }, ... ] }
//
// Every fix line that names a time is matched to the shot that covers it. A fix
// with no time (a loudness or format note) is listed for the render step, not for
// a retake. Two retake rounds are the limit: after round 2 the plan refuses, and
// the film is handed over with its measured score and the fix lines still open.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
let scoreFile = null;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) { scoreFile = arg; continue; }
  opts[arg.slice(2)] = argv[++i];
}
if (!scoreFile || !existsSync(scoreFile) || !opts.shots || !existsSync(opts.shots)) {
  die("usage: node retake-plan.mjs score.json --shots shots.json --round 1|2");
}
const round = Number(opts.round ?? 1);
const MAX_RETAKE_ROUNDS = 2;

const score = JSON.parse(readFileSync(scoreFile, "utf8"));
const shots = JSON.parse(readFileSync(opts.shots, "utf8")).shots ?? [];

// "4.0s" and "4.0s-6.5s" are the times score-video.mjs writes into its fix lines.
function timesIn(line) {
  const spans = [];
  const range = /(\d+(?:\.\d+)?)s\s*-\s*(\d+(?:\.\d+)?)s/.exec(line);
  if (range) return [[Number(range[1]), Number(range[2])]];
  for (const m of line.matchAll(/(\d+(?:\.\d+)?)s\b/g)) spans.push([Number(m[1]), Number(m[1])]);
  return spans;
}

function planRetakes({ fixes, shots, round }) {
  if (round > MAX_RETAKE_ROUNDS) {
    return { refuse: `already ${MAX_RETAKE_ROUNDS} retake rounds - hand the film over with its measured score and these open fixes` };
  }
  const retake = new Map();
  const notShot = [];
  for (const line of fixes) {
    const spans = timesIn(line);
    if (!spans.length) { notShot.push(line); continue; }
    let matched = false;
    for (const [a, b] of spans) {
      for (const shot of shots) {
        // A fix covers the shot if they overlap, with half a second of slack at the edges.
        if (a <= shot.end + 0.5 && b >= shot.start - 0.5) {
          matched = true;
          if (!retake.has(shot.id)) retake.set(shot.id, { shot, because: [] });
          retake.get(shot.id).because.push(line);
        }
      }
    }
    if (!matched) notShot.push(`${line}  (no shot covers this time)`);
  }
  return { retake: [...retake.values()], notShot };
}

if (!score.fix) die(`${scoreFile} has no fix list - score the film first (score-video.mjs)`);
if (score.pass) {
  console.log(`score ${score.overall}/10 passes - nothing to retake.`);
  process.exit(0);
}
const plan = planRetakes({ fixes: score.fix, shots, round });
if (plan.refuse) {
  console.error(`retake-plan: ${plan.refuse}`);
  process.exit(4);
}
console.log(`retake-plan: round ${round} of ${MAX_RETAKE_ROUNDS}, score ${score.overall}/10`);
for (const { shot, because } of plan.retake) {
  console.log(`  retake ${shot.id} (${shot.start}s-${shot.end}s, feature ${shot.feature ?? "?"})`);
  for (const line of because) console.log(`         because ${line}`);
}
for (const line of plan.notShot) console.log(`  render  ${line}`);
if (!plan.retake.length) console.log("  no shot to retake - the open fixes are for the render step");
const out = path.join(path.dirname(path.resolve(scoreFile)), `retake-round-${round}.json`);
writeFileSync(out, JSON.stringify({ round, score: score.overall, retake: plan.retake.map((r) => r.shot.id), render: plan.notShot }, null, 2));
console.log(`wrote ${out}`);
