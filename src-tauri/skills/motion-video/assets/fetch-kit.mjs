// fetch-kit.mjs - copy the kit into a run folder once, so the model reads it
// from disk instead of calling use_skill again and again.
//
//   node fetch-kit.mjs --run video/run-<id>
//
// Why: `use_skill` injects the whole file into the conversation every time it
// is called. In the 2026-10 SPLIT WINDOWS runs the same eight files were
// opened 34 times across one project - roughly 200 KB of re-injected text and
// 34 round-trips - and every re-read invites the model to re-read the rules
// and re-plan. Copying them once leaves the run folder self-contained: the
// files are on disk, `read_file` is a cheap local read, and the gates can
// find their own inputs.
//
// Run it as the first step of every run. The kit it copies is the one running
// this script, so a run folder can never hold a stale renderer while a newer
// kit exists.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const die = (m) => { console.error(m); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) opts[argv[i].slice(2)] = argv[++i];
}
const here = path.dirname(fileURLToPath(import.meta.url));
const kitRoot = path.dirname(here);              // the motion-video skill folder
// --run is required. Defaulting to the current directory wrote kit copies into
// whatever folder the script happened to be run from (including a project
// root, where they show up as untracked files).
if (!opts.run) die("name the run folder: node fetch-kit.mjs --run video/run-<id>");
const runDir = path.resolve(opts.run);
if (!existsSync(kitRoot)) die(`cannot find the kit at ${kitRoot}`);

// The scripts and the runtime every run needs. References stay behind in the
// skill: they are read once, by path, and do not need copying.
const FILES = [
  "assets/motion.js",
  "assets/render-video.mjs",
  "assets/mix-audio.mjs",
  "assets/detect-beats.mjs",
  "assets/check-scene.mjs",
  "assets/check-take.mjs",
  "assets/check-claims.mjs",
  "assets/review-scene.mjs",
  "assets/score-video.mjs",
  "assets/make-shotlist.mjs",
  "assets/scene-starter.html",
];

mkdirSync(runDir, { recursive: true });
let copied = 0, missing = [];
for (const rel of FILES) {
  const from = path.join(kitRoot, rel);
  if (!existsSync(from)) { missing.push(rel); continue; }
  const to = path.join(runDir, path.basename(rel));
  copyFileSync(from, to);
  copied++;
}

// A package.json of its own, so `npm i` inside the run never walks up into the
// client's project and adds a dependency to their app (the failure the skill's
// workflow step 3 warns about).
const pkg = path.join(runDir, "package.json");
if (!existsSync(pkg)) {
  writeFileSync(pkg, JSON.stringify({ name: "motion-run", private: true, type: "module", version: "0.0.0" }, null, 2) + "\n");
}
console.log(`kit copied into ${runDir}`);
console.log(`  ${copied} files`);
for (const f of readdirSync(runDir).sort()) {
  const full = path.join(runDir, f);
  if (statSync(full).isFile()) console.log(`   ${f}`);
}
if (missing.length) console.log(`  warn  not found in the kit: ${missing.join(", ")}`);
console.log("\nFrom here on, read these local copies - do not call use_skill for a file that is already in this folder.");