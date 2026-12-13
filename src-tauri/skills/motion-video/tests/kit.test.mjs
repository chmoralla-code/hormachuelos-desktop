// kit.test.mjs - the motion-video kit's own checks. Run from the skill folder:
//
//   node --test tests/
//
// Needs ffmpeg and ffprobe on PATH. The web recording test also needs Chrome
// and playwright-core (it reuses ads/node_modules through a junction, so the
// kit itself ships without node_modules); it is skipped when either is missing.
// The desktop and phone recorders need a screen or a phone, so they are not run
// here - see references/recipe-desktop.md and recipe-apk.md for the manual pass.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { adbArgs, validateActions, webKeys } from "../assets/run-actions.mjs";
import { buildStory, buildZoom, readLog } from "../assets/take-track.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.resolve(here, "..", "assets");
const tmp = mkdtempSync(path.join(os.tmpdir(), "motion-kit-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const run = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", shell: false, ...options });
const script = (name, args, options) => run(process.execPath, [path.join(kit, name), ...args], options);
const has = (command) => run(command, ["-version"]).status === 0 || run(command, ["--version"]).status === 0;
const ffmpegOk = has("ffmpeg") && has("ffprobe");
const chromeFound = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome"].some((p) => existsSync(p));
const junctionTarget = path.resolve(here, "..", "..", "..", "..", "ads", "node_modules");

// A small test video: moving picture (testsrc) unless a solid colour is asked
// for, with a tone unless audio is off. `volume` drops the tone, for a near-silent mix.
function makeVideo(file, { color = null, seconds = 6, audio = true, volume = null } = {}) {
  const args = ["-y", "-hide_banner", "-loglevel", "error"];
  args.push("-f", "lavfi", "-i", color ? `color=c=${color}:s=320x240:d=${seconds}:r=30` : `testsrc=size=320x240:rate=30:duration=${seconds}`);
  if (audio) {
    args.push("-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`);
    if (volume) args.push("-af", `volume=${volume}`);
  }
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", file);
  const result = run("ffmpeg", args);
  assert.equal(result.status, 0, result.stderr);
}

function projectFixture(name) {
  const root = path.join(tmp, name);
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "README.md"), [
    "# Split Windows",
    "",
    "## Features",
    "",
    "- Split any window into panes side by side",
    "- Broadcast one command to every terminal pane",
    "- Save and restore the whole workspace",
    "",
    "## Install",
    "",
    "- Run the installer",
  ].join("\n"));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "split-windows", description: "Split your terminal and apps into panes" }, null, 2));
  writeFileSync(path.join(root, "src", "app.ts"), [
    'const keys = { palette: "Ctrl+K", broadcast: "Ctrl+Shift+B" };',
    'export const launcher = { label: "Open the launcher" };',
    'export const theme = { title: "Theme color" };',
  ].join("\n"));
  return root;
}

// ---- inventory.mjs

test("inventory lists README bullets, shortcuts and labels, each with a source", () => {
  const root = projectFixture("inventory-ok");
  const out = path.join(tmp, "inventory-ok.json");
  const result = script("inventory.mjs", [root, "--out", out, "--brand", "SPLIT WINDOWS"]);
  assert.equal(result.status, 0, result.stderr);
  const inventory = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(inventory.brand, "SPLIT WINDOWS");
  const names = inventory.features.map((f) => f.name);
  assert.ok(names.includes("Split any window into panes side by side"));
  assert.ok(inventory.features.some((f) => f.shortcut === "Ctrl+K" && f.source.startsWith("src/app.ts:1")));
  assert.ok(inventory.features.some((f) => f.label === "Open the launcher"));
  assert.ok(inventory.features.every((f) => /^F\d+$/.test(f.id) && f.source), "every feature has an id and a source");
});

test("inventory refuses to call a project with fewer than three features usable", () => {
  const root = path.join(tmp, "inventory-empty");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "README.md"), "# Nothing yet\n");
  const result = script("inventory.mjs", [root, "--out", path.join(tmp, "empty.json")]);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /at least three/);
});

// ---- check-claims.mjs

function writeInventory(features) {
  const file = path.join(tmp, `inv-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ brand: "SPLIT WINDOWS", features }));
  return file;
}

test("claims gate fails a line the product does not back, and passes the ones it does", () => {
  const inventory = writeInventory([
    { id: "F1", name: "Split any window into panes side by side", source: "README.md:4" },
    { id: "F2", name: "Broadcast one command to every terminal pane", source: "README.md:5" },
  ]);
  const scene = path.join(tmp, "claims-bad.html");
  writeFileSync(scene, `<h1>Split any window into panes</h1>\n<p>Reply to one pane from the chat</p>`);
  const bad = script("check-claims.mjs", [scene, "--inventory", inventory]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Reply to one pane/);

  const honest = path.join(tmp, "claims-good.html");
  writeFileSync(honest, `<h1>Split any window into panes</h1>\n<p>Broadcast one command to every terminal pane</p>`);
  const good = script("check-claims.mjs", [honest, "--inventory", inventory]);
  assert.equal(good.status, 0, good.stderr);
});

test("a cited line passes by its inventory id, and an unknown id fails", () => {
  const inventory = writeInventory([
    { id: "F1", name: "Split any window", source: "README.md:4" },
    { id: "F2", name: "Save the workspace", source: "README.md:6" },
  ]);
  const cited = path.join(tmp, "claims-cited.html");
  writeFileSync(cited, `<span data-cite="F2">Restores the whole layout after a restart</span>`);
  assert.equal(script("check-claims.mjs", [cited, "--inventory", inventory]).status, 0);

  const unknown = path.join(tmp, "claims-unknown.html");
  writeFileSync(unknown, `<span data-cite="F9">Restores the whole layout after a restart</span>`);
  const result = script("check-claims.mjs", [unknown, "--inventory", inventory]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no inventory feature with id F9/);
});

// ---- run-actions.mjs (validation and the adb mapping; no device needed)

const inventoryDoc = { features: [{ id: "F1" }, { id: "F2" }] };
const goodScript = {
  shots: [{ id: "S1", feature: "F1", steps: [{ do: "click", x: 100, y: 40 }, { do: "type", text: "echo hello" }, { do: "key", keys: "ctrl+t" }, { do: "wait", s: 1 }] }],
};

test("a valid script passes, and each mistake is named", () => {
  assert.deepEqual(validateActions(goodScript, { inventory: inventoryDoc, size: [1920, 1080] }), []);
  const bad = {
    shots: [
      { id: "S1", feature: "F7", steps: [{ do: "click", x: 5000, y: 10 }] },
      { id: "S1", steps: [{ do: "teleport" }, { do: "type" }, { do: "wait", s: 99 }] },
    ],
  };
  const problems = validateActions(bad, { inventory: inventoryDoc, size: [1920, 1080] }).join("\n");
  assert.match(problems, /feature F7 is not in the inventory/);
  assert.match(problems, /outside the captured 1920px width/);
  assert.match(problems, /id is used twice/);
  assert.match(problems, /unknown step "teleport"/);
  assert.match(problems, /"text" must be text/);
  assert.match(problems, /wait 99s is outside 0-30/);
  assert.match(problems, /no feature/);
});

test("a phone cannot hover", () => {
  const doc = { shots: [{ id: "S1", feature: "F1", steps: [{ do: "hover", x: 1, y: 1 }] }] };
  assert.deepEqual(validateActions(doc, { backend: "desktop" }), []);
  assert.match(validateActions(doc, { backend: "adb" })[0], /does not exist on a phone/);
});

test("adb steps become input commands the phone understands", () => {
  assert.deepEqual(adbArgs({ do: "click", x: 10.4, y: 20 }), [["shell", "input", "tap", 10, 20]]);
  assert.deepEqual(adbArgs({ do: "type", text: "a b&c" }), [["shell", "input", "text", "a%sb\\&c"]]);
  assert.deepEqual(adbArgs({ do: "key", keys: "back" }), [["shell", "input", "keyevent", "KEYCODE_BACK"]]);
  // [shell, input, swipe, x1, y1, x2, y2, ms]: a positive notch swipes up the screen.
  const up = adbArgs({ do: "scroll", x: 500, y: 1000, n: 2 })[0];
  assert.equal(up[3], 500);
  assert.equal(up[5], 500);
  assert.ok(up[6] < 1000, "the swipe ends above where it starts");
});

test("web key chords become Playwright names", () => {
  assert.equal(webKeys("ctrl+t"), "Control+t");
  assert.equal(webKeys("ctrl+shift+b"), "Control+Shift+b");
  assert.equal(webKeys("esc"), "Escape");
});

test("run-actions dry run logs every step in order and moves nothing", () => {
  const actions = path.join(tmp, "dry-actions.json");
  writeFileSync(actions, JSON.stringify(goodScript));
  const runDir = path.join(tmp, "run-dry");
  const result = script("run-actions.mjs", [actions, "--run", runDir, "--backend", "web", "--dry"]);
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(path.join(runDir, "actions.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.do), ["shot_start", "click", "type", "key", "wait", "shot_end"]);
  assert.ok(lines.every((l) => l.dry === true));
});

// ---- take-track.mjs and the drawn pointer (motion.js)

// motion.js is a browser script; its pure parts run in a bare context.
const sandbox = { window: {} };
vm.runInNewContext(readFileSync(path.join(kit, "motion.js"), "utf8"), sandbox);
const M = sandbox.window.M;

test("the device pick is seeded, suits the screen's shape and never repeats the last one", () => {
  const wide = M.devicePool(1600, 900, { still: true });
  assert.deepEqual([...M.devicePool(400, 860)], ["phone", "tablet"]);
  assert.ok(wide.includes("layers") && !wide.includes("callouts"));
  assert.ok(!M.devicePool(1600, 900).includes("layers"), "a clip cannot be layered");
  assert.ok(M.devicePool(1600, 900, { notes: [{ text: "x" }] }).includes("callouts"));
  const picks = Array.from({ length: 12 }, (_, i) => M.devicePick("Acme", i, wide));
  assert.deepEqual(picks, Array.from({ length: 12 }, (_, i) => M.devicePick("Acme", i, wide)), "same seed, same film");
  assert.ok(new Set(picks).size > 2, "a film uses several devices");
  assert.notDeepEqual(picks, Array.from({ length: 12 }, (_, i) => M.devicePick("Other", i, wide)), "a new seed rerolls");
  for (let i = 0; i < 50; i++) assert.notEqual(M.devicePick("Acme", i, wide, "monitor"), "monitor");
});

test("the log lands on the take's clock and the recording's pixels", () => {
  const lines = [
    { t: 100.5, do: "shot_start", shot: "S1" },
    { t: 102, shot: "S1", do: "click", x: 100, y: 50, zoom: 2 },
    { t: 104, shot: "S1", do: "type", text: "hi", start: 103.2, end: 103.4 },
    { t: 105, shot: "S1", do: "key", k: "ctrl+t" },
    { t: 106, shot: "S1", do: "type", text: "abcd" },
  ];
  const ev = readLog(lines, { start: 100, scale: [1.25, 1.25] });
  assert.deepEqual(ev.map((e) => e.do), ["click", "type", "key", "type"]);
  assert.deepEqual([ev[0].t, ev[0].x, ev[0].y, ev[0].zoom], [2, 125, 62.5, 2]);
  assert.deepEqual([ev[1].start, ev[1].end], [3.2, 3.4]);
  assert.equal(ev[2].keys, "ctrl+t");
  assert.equal(ev[3].start, 5.72, "web typing starts 70ms a letter before its log line");
});

test("the camera pushes in before a click, holds near it, pans far, and pulls out to scroll or rest", () => {
  const rec = [1920, 1080];
  const cam = (keys, t) => M.zoomAt({ rec, zoom: keys }, t);
  const keys = buildZoom([
    { t: 2, do: "click", x: 400, y: 300 },
    { t: 2.8, do: "click", x: 450, y: 320 },
    { t: 3.6, do: "click", x: 1500, y: 900 },
    { t: 5, do: "scroll", x: 900, y: 500, n: 3 },
    { t: 7, do: "click", x: 900, y: 500 },
  ], { rec });
  assert.equal(cam(keys, 0.5).zoom, 1);
  const in1 = cam(keys, 1.9);
  assert.ok(in1.zoom > 1.75 && in1.x === 400, "settled on the first target before the press");
  assert.deepEqual(cam(keys, 2.7), cam(keys, 2.0), "a target already in the middle of the view moves nothing");
  const pan = cam(keys, 3.5);
  assert.equal(pan.x, 1500);
  assert.ok(Math.abs(pan.zoom - in1.zoom) < 1e-9, "a far target pans at the same zoom");
  assert.equal(cam(keys, 4.95).zoom, 1, "out before the page scrolls");
  assert.ok(cam(keys, 6.9).zoom > 1);
  assert.equal(cam(keys, 7 + 1.2 + 0.8 + 0.01).zoom, 1, "out again once nothing happens");
  for (let i = 1; i < keys.length; i++) assert.ok(keys[i].t >= keys[i - 1].t, "keys run forward in time");
});

test("the take becomes one story shot per scripted shot, trimmed to its action", () => {
  const story = buildStory([
    { t: 4, do: "click", shot: "S1", x: 1, y: 1 },
    { t: 6, do: "type", shot: "S1", text: "hi", start: 5, end: 6 },
    { t: 20, do: "drag", shot: "S2", x1: 1, y1: 1, x2: 5, y2: 5 },
    { t: 22, do: "key", shot: "S2", keys: "enter" },
  ]);
  assert.deepEqual(story.map((s) => [s.shot, s.in, s.out, s.steps]), [["S1", 3.4, 6.8, 2], ["S2", 18.8, 22.8, 2]]);
});

test("the push stops where the recording's pixels would go soft, and a step can keep the camera out", () => {
  const soft = buildZoom([{ t: 2, do: "click", x: 300, y: 300 }], { rec: [1280, 720], outW: 1920 });
  assert.ok(Math.max(...soft.map((k) => k.zoom)) <= (2 * 1280) / 1920 + 1e-9);
  const out = buildZoom([{ t: 2, do: "click", x: 300, y: 300, zoom: false }], { rec: [1920, 1080] });
  assert.ok(out.every((k) => k.zoom === 1));
  assert.match(validateActions({ shots: [{ id: "S1", feature: "F1", steps: [{ do: "click", x: 1, y: 1, zoom: 9 }] }] })[0], /zoom must be 1-3/);
});

test("the drawn pointer glides in, presses, types, shows the shortcut and rests out of sight", () => {
  const track = { rec: [1920, 1080], device: "desktop", events: [
    { t: 2, do: "click", x: 600, y: 400 },
    { t: 3.5, do: "type", text: "hello", start: 2.6, end: 3.5 },
    { t: 4, do: "key", keys: "ctrl+shift+b" },
    { t: 5, do: "drag", x1: 600, y1: 400, x2: 1000, y2: 400 },
    { t: 12, do: "dclick", x: 300, y: 300 },
  ] };
  const at = (t) => M.pointerState(track, t);
  assert.equal(at(0.5).opacity, 0, "nothing on screen before the first move");
  const press = at(2);
  assert.deepEqual([press.x, press.y], [600, 400]);
  assert.equal(press.shape, "hand");
  assert.equal(press.rings.length, 1);
  assert.ok(at(2.06).scale < 1, "the press squashes it");
  assert.equal(at(3).shape, "ibeam");
  assert.ok(at(3).glow.opacity > 0.9);
  assert.deepEqual([...at(4.2).keys.caps], ["Ctrl", "Shift", "B"]);
  const mid = at(4.7);
  assert.ok(mid.x > 600 && mid.x < 1000 && mid.trail.length > 2, "a drag leaves a trail");
  assert.equal(at(9).opacity, 0, "hidden after two idle seconds");
  assert.deepEqual([at(9).x, at(9).y], [1000, 400], "and parked where it stopped");
  assert.equal(at(12).rings.length, 2, "a double click rings twice");
  assert.deepEqual({ ...M.zoomAt({ rec: [1920, 1080], zoom: [] }, 3) }, { x: 960, y: 540, zoom: 1 });
});

test("the film turns on the drop: the nearest cut moves onto it, never squeezing a shot", () => {
  assert.deepEqual([...M.dropCut([0, 3, 6, 9], 5.2)], [0, 3, 5.2, 9]);
  assert.deepEqual([...M.dropCut([0, 3, 6, 9], 3.3, 0.6)], [0, 3.3, 6, 9]);
  assert.deepEqual([...M.dropCut([0, 3, 6, 9], 12)], [0, 3, 6, 9], "out of reach");
  assert.deepEqual([...M.dropCut([0, 3, 3.4, 9], 3.2, 0.6)], [0, 3, 3.4, 9], "would leave a shot under 0.6s");
  const blur = M.cutBlur([0, 3, 6]);
  assert.ok(blur.speed(3.02) > 0.8 && blur.speed(4.5) === 0, "blur only around the cuts");
});

test("the end card keeps 2.8s, and type kicks on the beat then settles", () => {
  assert.deepEqual([...M.endHold([0, 4, 8, 13], 15)], [0, 4, 8, 12.2]);
  assert.deepEqual([...M.endHold([0, 4, 8, 11], 15)], [0, 4, 8, 11], "already long enough");
  assert.deepEqual([...M.endHold([0, 4, 14.5], 15)], [0, 4, 12.2]);
  assert.deepEqual([...M.endHold([0, 13, 14.5], 15)], [0, 13, 14.2], "the shot before keeps 1.2s");
  assert.deepEqual([...M.endHold([0, 13.5, 14], 15)], [0, 13.5, 14], "never moves a cut later");
  assert.ok(M.beatPulse(2, [1, 2, 3], 0.02) > 1.019, "full kick on the beat");
  assert.equal(M.beatPulse(2.5, [1, 2, 3], 0.02), 1, "settled between beats");
  assert.equal(M.beatPulse(0.5, [1, 2], 0.02), 1, "nothing before the first beat");
});

test("on a phone a finger lands on each tap and lifts between them", () => {
  const track = { rec: [1080, 2400], device: "adb", events: [
    { t: 2, do: "click", x: 200, y: 600 },
    { t: 5, do: "click", x: 800, y: 1800 },
  ] };
  const at = (t) => M.pointerState(track, t);
  assert.equal(at(2).shape, "touch");
  assert.deepEqual([at(2).x, at(2).y], [200, 600]);
  assert.equal(at(3.5).opacity, 0, "lifted between taps");
  assert.deepEqual([at(4.95).x, at(4.95).y], [800, 1800], "no travel: it lands on the next tap");
});

// ---- retake-plan.mjs

test("retake plan re-shoots only the shots a fix names, and refuses a third round", () => {
  const score = path.join(tmp, "score.json");
  writeFileSync(score, JSON.stringify({
    overall: 7.4, pass: false, require: 9,
    fix: [
      "motion: 9.0s-10.5s sits still - push the camera, move a layer, or cut sooner",
      "sound: loudness -20 LUFS, peak -3 dBFS - aim for about -14 LUFS",
    ],
  }));
  const shots = path.join(tmp, "shots.json");
  writeFileSync(shots, JSON.stringify({ shots: [
    { id: "S1", feature: "F1", start: 0, end: 4 },
    { id: "S2", feature: "F2", start: 4, end: 8.5 },
    { id: "S3", feature: "F3", start: 8.5, end: 12.5 },
  ] }));
  const plan = script("retake-plan.mjs", [score, "--shots", shots, "--round", "1"]);
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /retake S3/);
  assert.doesNotMatch(plan.stdout, /retake S1/);
  assert.match(plan.stdout, /render  sound/);
  const third = script("retake-plan.mjs", [score, "--shots", shots, "--round", "3"]);
  assert.equal(third.status, 4);
});

// ---- check-take.mjs (real footage, generated here)

// A run folder with a take path in it, created now - so a take written after
// this call is newer than its run, as a real one is.
const takeRun = (name) => {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  return { dir, take: path.join(dir, "take.mp4") };
};

test("a fresh take with motion and a tone passes the footage gate", { skip: !ffmpegOk }, () => {
  const { dir, take } = takeRun("take-good");
  makeVideo(take, { seconds: 6 });
  writeFileSync(path.join(dir, "take.json"), JSON.stringify({ window_title: "Test App - Notepad" }));
  const result = script("check-take.mjs", [take, "--run", dir, "--app", "Test App"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /app in frame: Test App - Notepad/);
});

test("the footage gate refuses an old take, black frames, a frozen picture and near silence", { skip: !ffmpegOk }, () => {
  // The take was recorded an hour ago, but its run folder was made just now:
  // this is the reuse the gate exists for.
  const old = takeRun("take-old-run");
  makeVideo(old.take, { seconds: 6 });
  const hourAgo = new Date(Date.now() - 3600_000);
  utimesSync(old.take, hourAgo, hourAgo);
  const oldResult = script("check-take.mjs", [old.take, "--run", old.dir]);
  assert.equal(oldResult.status, 1);
  assert.match(oldResult.stderr, /OLD recording/);

  const black = takeRun("take-black");
  makeVideo(black.take, { color: "black", seconds: 6, audio: false });
  assert.match(script("check-take.mjs", [black.take, "--run", black.dir]).stderr, /black frames/);

  const frozen = takeRun("take-frozen");
  makeVideo(frozen.take, { color: "red", seconds: 6, audio: false });
  assert.match(script("check-take.mjs", [frozen.take, "--run", frozen.dir]).stderr, /frozen picture/);

  const quiet = takeRun("take-quiet");
  makeVideo(quiet.take, { seconds: 6, volume: "-50dB" });
  assert.match(script("check-take.mjs", [quiet.take, "--run", quiet.dir]).stderr, /near silence/);
});

test("a recording that never finalized is refused, not built on", { skip: !ffmpegOk }, () => {
  const { dir, take } = takeRun("take-broken");
  writeFileSync(take, Buffer.alloc(4096, 7));
  const result = script("check-take.mjs", [take, "--run", dir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /will not open/);
});

// ---- record-take.mjs refusals (nothing is recorded)

test("a run folder that already holds a take is refused, so old footage is never reused", () => {
  const dir = path.join(tmp, "run-has-take");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "take.mp4"), "old");
  const actions = path.join(tmp, "refuse-actions.json");
  writeFileSync(actions, JSON.stringify(goodScript));
  const result = script("record-take.mjs", ["--run", dir, "--backend", "desktop", "--actions", actions, "--no-actions"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already holds a take/);
});

test("a script that fails validation records nothing", () => {
  const dir = path.join(tmp, "run-bad-script");
  const actions = path.join(tmp, "bad-actions.json");
  writeFileSync(actions, JSON.stringify({ shots: [{ id: "S1", steps: [{ do: "click", x: 1, y: 1 }] }] }));
  const result = script("record-take.mjs", ["--run", dir, "--backend", "desktop", "--actions", actions, "--no-actions"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /nothing was started/);
  assert.equal(existsSync(path.join(dir, "take.mp4")), false);
});

test("the phone backend says so when no phone answers", { skip: spawnSync("adb", ["version"]).status !== 0 }, () => {
  const dir = path.join(tmp, "run-no-phone");
  const actions = path.join(tmp, "phone-actions.json");
  writeFileSync(actions, JSON.stringify({ shots: [{ id: "S1", feature: "F1", steps: [{ do: "click", x: 10, y: 10 }] }] }));
  const result = script("record-take.mjs", ["--run", dir, "--backend", "adb", "--actions", actions, "--serial", "no-such-phone", "--size", "1080x2400"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no phone answers/);
  assert.equal(existsSync(path.join(dir, "take.mp4")), false);
});

// ---- web recording, end to end (a real page, a real browser)

test("the web recorder films a page while its steps run, and the take passes the gate", { skip: !ffmpegOk || !chromeFound || !existsSync(junctionTarget), timeout: 180_000 }, () => {
  // A copy of the kit with playwright-core reachable: a junction to ads/node_modules.
  const copy = path.join(tmp, "kit-copy");
  cpSync(kit, copy, { recursive: true });
  symlinkSync(junctionTarget, path.join(copy, "node_modules"), "junction");
  const page = path.join(tmp, "page.html");
  // A button to click, and a block that keeps moving so the picture is never
  // frozen (a still page for several seconds is refused by the gate, rightly).
  writeFileSync(page, `<!doctype html><title>Test page</title><style>@keyframes mv{to{transform:translateX(560px)}}</style>
    <body style="margin:0;background:#fff">
    <button id="go" style="position:absolute;left:100px;top:100px;width:200px;height:80px">Go</button>
    <div style="position:absolute;left:0;top:300px;width:40px;height:40px;background:#c00;animation:mv 1s linear infinite"></div>
    <script>document.getElementById("go").onclick=()=>document.body.style.background="#ddd";</script></body>`);
  const actions = path.join(tmp, "web-actions.json");
  writeFileSync(actions, JSON.stringify({ shots: [{ id: "S1", feature: "F1", steps: [
    { do: "wait", s: 1 }, { do: "hover", x: 200, y: 140 }, { do: "click", x: 200, y: 140 }, { do: "wait", s: 4 }, { do: "scroll", x: 300, y: 300, n: 1 },
  ] }] }));
  const runDir = path.join(tmp, "run-web");
  const result = run(process.execPath, [path.join(copy, "record-take.mjs"), "--run", runDir, "--backend", "web",
    "--actions", actions, "--url", pathToFileURL(page).href, "--size", "640x480", "--app", "Test page"], { encoding: "utf8", timeout: 170_000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const meta = JSON.parse(readFileSync(path.join(runDir, "take.json"), "utf8"));
  assert.equal(meta.window_title, "Test page");
  assert.equal(meta.status, "recorded");
  assert.ok(existsSync(path.join(runDir, "take.mp4")));
  assert.match(result.stdout, /passed the footage gate/);
});

// ---- make-brief.mjs and check-brief.mjs

const briefInventory = () => writeInventory([
  { id: "F1", kind: "shortcut", name: "Ctrl+Shift+B shortcut", shortcut: "Ctrl+Shift+B", source: "app.tsx:3" },
  { id: "F2", kind: "label", name: "Broadcast typing", label: "Broadcast typing", source: "app.tsx:9" },
  { id: "F3", kind: "label", name: "Add a pane", label: "Add a pane", source: "app.tsx:4" },
]);
const readBrief = (dir) => JSON.parse(readFileSync(path.join(dir, "brief.json"), "utf8"));
const questionsOf = (stdout) => {
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith("QUESTIONS: "));
  const body = line.slice("QUESTIONS: ".length);
  return body === "none" ? [] : JSON.parse(body);
};

test("a clear prompt keeps the user's words, fills the rest, and asks nothing", () => {
  const dir = path.join(tmp, "brief-clear");
  const result = script("make-brief.mjs", ["--run", dir, "--inventory", briefInventory(), "--kind", "desktop",
    "--prompt", "Record a new take of SPLIT WINDOWS, 15s vertical, no music, show broadcast typing"]);
  assert.equal(result.status, 0, result.stderr);
  const brief = readBrief(dir);
  assert.deepEqual(brief.slots.duration, { value: 15, from: "you" });
  assert.deepEqual(brief.slots.shape, { value: "vertical", from: "you" });
  assert.deepEqual(brief.slots.music, { value: "none", from: "you" });
  assert.deepEqual(brief.slots.fresh_take, { value: true, from: "you" });
  assert.equal(brief.slots.features.from, "you");
  assert.deepEqual(brief.slots.features.value.map((f) => f.id), ["F2"]);
  assert.equal(brief.slots.sfx.from, "default");
  assert.deepEqual(brief.size, { width: 1080, height: 1920 });
  assert.deepEqual(questionsOf(result.stdout), []);
  assert.match(result.stdout, /\| Length \| 15s \| \|/);
});

test("the brief reads '30-second', and setting up the shot is not a feature request", () => {
  const dir = path.join(tmp, "brief-setup");
  const inventory = writeInventory([
    { id: "F1", kind: "label", name: "Maximize", label: "Maximize", source: "app.tsx:1" },
    { id: "F2", kind: "label", name: "Broadcast typing: one command goes to every shell", label: "Broadcast typing: one command goes to every shell", source: "app.tsx:2" },
    { id: "F3", kind: "label", name: "Add a pane", label: "Add a pane", source: "app.tsx:3" },
    { id: "F4", kind: "label", name: "Close pane", label: "Close pane", source: "app.tsx:4" },
    { id: "F5", kind: "label", name: "Rename pane", label: "Rename pane", source: "app.tsx:5" },
  ]);
  const result = script("make-brief.mjs", ["--run", dir, "--inventory", inventory, "--kind", "desktop",
    "--prompt", "Maximize SPLIT WINDOWS on the second monitor, broadcast echo hello to both panes, then build the 30-second vertical video"]);
  assert.equal(result.status, 0, result.stderr);
  const brief = readBrief(dir);
  assert.deepEqual(brief.slots.duration, { value: 30, from: "you" });
  // "pane" is on three labels, so it is not distinctive; "broadcast" is.
  assert.deepEqual(brief.slots.features.value.map((f) => f.id), ["F2"]);
});

test("a thin prompt gets defaults and at most two questions, each with a recommended answer", () => {
  const dir = path.join(tmp, "brief-thin");
  const result = script("make-brief.mjs", ["--run", dir, "--prompt", "make a motion video"]);
  assert.equal(result.status, 0, result.stderr);
  const questions = questionsOf(result.stdout);
  assert.ok(questions.length >= 1 && questions.length <= 2);
  assert.equal(questions[0].header, "Which product");
  for (const q of questions.filter((q) => q.options.length)) assert.equal(q.options.filter((o) => o.recommended).length, 1);
  const brief = readBrief(dir);
  assert.equal(brief.slots.duration.from, "default");
  assert.equal(brief.slots.duration.value, 30);
});

test("the chat's Video details count by their flags, never by loose words", () => {
  const dir = path.join(tmp, "brief-details");
  const prompt = ["\"Test\" make a promo", "", "Video details (each one is checked, and reported at the end):",
    "- Load the motion-video skill ... Check the order with review-scene.mjs --grid story, then finish with finish-film.mjs.",
    "- Length: 20s. Shape: square 1080x1080. Run make-brief.mjs with --set duration=20 --set shape=square.",
    "- Take fresh pictures of the real product now (capture-site, capture-apk or capture-desktop); do not reuse old footage.",
    "- Music: the built-in \"Funk parade\" track - save it and run make-brief.mjs with --set music=funk-parade.mp3, with the cuts landing on its beat.",
    "- No sound effects. Run make-brief.mjs with --set sfx=no."].join("\n");
  const result = script("make-brief.mjs", ["--run", dir, "--prompt", prompt]);
  assert.equal(result.status, 0, result.stderr);
  const brief = readBrief(dir);
  assert.deepEqual(brief.slots.shape, { value: "square", from: "you" }, "\"--grid story\" is not the vertical shape");
  assert.deepEqual(brief.slots.duration, { value: 20, from: "you" });
  assert.deepEqual(brief.slots.music, { value: "funk-parade.mp3", from: "you" });
  assert.deepEqual(brief.slots.sfx, { value: false, from: "you" });
  assert.notEqual(brief.slots.kind?.value, "apk", "\"capture-apk\" is not a phone app");
});

test("answers are the user's own, survive a re-run, and keep the picked track", () => {
  const dir = path.join(tmp, "brief-answers");
  script("make-brief.mjs", ["--run", dir, "--inventory", briefInventory(), "--kind", "web", "--prompt", "make an ad for my site"]);
  const first = readBrief(dir);
  assert.equal(first.questions[0].header, "Video shape", "the shape is the one costly guess");
  const answered = script("make-brief.mjs", ["--run", dir, "--inventory", briefInventory(), "--set", "shape=landscape"]);
  assert.equal(answered.status, 0, answered.stderr);
  const second = readBrief(dir);
  assert.deepEqual(second.slots.shape, { value: "landscape", from: "you" });
  assert.deepEqual(second.size, { width: 1920, height: 1080 });
  assert.deepEqual(second.slots.music, first.slots.music, "the random track did not change");
  assert.deepEqual(second.questions, []);
  // A later correction keeps the earlier answer.
  script("make-brief.mjs", ["--run", dir, "--set", "duration=20"]);
  const third = readBrief(dir);
  assert.equal(third.slots.shape.value, "landscape");
  assert.deepEqual(third.slots.duration, { value: 20, from: "you" });
});

test("with no music asked for, a short film gets the house track and a long one a 90s track", () => {
  const short = path.join(tmp, "brief-house-track");
  script("make-brief.mjs", ["--run", short, "--kind", "web", "--prompt", "\"Test\" 30s vertical ad"]);
  assert.deepEqual(readBrief(short).slots.music.value, "geometric-motion.mp3");
  assert.equal(readBrief(short).slots.music.from, "default");
  const long = path.join(tmp, "brief-long-track");
  script("make-brief.mjs", ["--run", long, "--kind", "web", "--prompt", "\"Test\" 60s vertical ad"]);
  assert.match(readBrief(long).slots.music.value, /^(boom-bap-90s|beatbox-remix|mic-check-freestyle)\.mp3$/);
});

test("the brief picks the template: kinetic by default, story for an app, or the user's word", () => {
  const look = (name, kind, prompt) => {
    const dir = path.join(tmp, `brief-look-${name}`);
    const result = script("make-brief.mjs", ["--run", dir, "--kind", kind, "--prompt", prompt]);
    assert.equal(result.status, 0, result.stderr);
    return { slot: readBrief(dir).slots.look, template: result.stdout.match(/^TEMPLATE: (\S+)/m)?.[1] };
  };
  assert.deepEqual(look("web", "web", "\"Test\" 20s vertical ad"),
    { slot: { value: "kinetic", from: "default", why: readBrief(path.join(tmp, "brief-look-web")).slots.look.why }, template: "video/kinetic-promo.html" });
  assert.equal(look("apk", "apk", "\"Test\" 20s vertical ad").template, "video/story-promo.html");
  assert.deepEqual(look("calm", "web", "\"Test\" calm 20s ad").slot, { value: "story", from: "you" });
  assert.equal(look("ig", "apk", "\"Test\" 20s instagram story, launch hype").slot.value, "kinetic");
  assert.equal(look("tour", "web", "\"Test\" product tour, 20s").template, "video/site-promo.html");
  assert.equal(look("darklight", "web", "\"Test\" 30s ad. Style: dark to light - a dark wall of floating windows").template, "video/darklight-promo.html");
  // The look picker's bundled dark-to-light picture is that template, not a design to copy by hand.
  const picked = path.join(tmp, "dark-to-light.jpg");
  writeFileSync(picked, "jpg");
  const dir = path.join(tmp, "brief-look-picked");
  const result = script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 30s ad", "--refs", picked]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readBrief(dir).slots.look.value, "darklight");
  assert.equal(readBrief(dir).slots.refs, undefined);
});

test("the score fails a film with a blank second in it, however busy the rest is", () => {
  const dir = path.join(tmp, "score-blank");
  mkdirSync(dir, { recursive: true });
  const film = path.join(dir, "film.mp4");
  const made = spawnSync("ffmpeg", ["-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=2",
    "-f", "lavfi", "-i", "color=c=0xe6dcf8:s=360x640:r=30:d=1",
    "-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=2",
    "-filter_complex", "[0][1][2]concat=n=3:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", film]);
  if (made.status !== 0) return; // no ffmpeg on this machine: nothing to score
  script("score-video.mjs", [film, "--vertical"]);
  const score = JSON.parse(readFileSync(path.join(dir, "score.json"), "utf8"));
  assert.equal(score.facts.blank_spans.length, 1);
  assert.ok(score.facts.blank_spans[0][0] >= 1.9 && score.facts.blank_spans[0][1] <= 3.1, JSON.stringify(score.facts.blank_spans));
  assert.ok(score.overall < 9);
  assert.ok(score.fix.some((line) => line.startsWith("blank:")));
});

test("the dark-to-light template captions the feature in focus and fits every focused window in the frame", () => {
  const html = readFileSync(path.join(kit, "darklight-promo.html"), "utf8");
  // The caption is read from the shot's own feature, never from a parallel list.
  assert.match(html, /shot\.kind === "focus" \? \{ kicker: shot\.item\.kicker, title: shot\.item\.title \}/);
  // The focus target undoes the wall's offset, so a window lands where it is seen.
  assert.match(html, /const wantX = \(W \+ 2 \* INSET\) \/ 2;/);
});

test("pasted pictures or videos, or a described design, are the user's own look; nothing less leaves the templates", () => {
  const brief = (name, args) => {
    const dir = path.join(tmp, `brief-own-${name}`);
    const result = script("make-brief.mjs", ["--run", dir, "--kind", "web", ...args]);
    return { result, slots: result.status === 0 ? readBrief(dir).slots : null };
  };
  // The chat's attachment note, as the app writes it.
  const note = "\n\n[Attached files]\n- ref ad.mp4 (video, video/mp4, 4.0 MB) at C:\\Users\\me\\ref ad.mp4 - saved on disk. Watch it.\n" +
    "- beat.mp3 (audio, audio/mpeg, 2.0 MB) at C:\\Users\\me\\beat.mp3 - saved on disk; you cannot listen to it.\n";
  const pasted = brief("pasted", ["--prompt", "\"Test\" 20s ad like this one" + note]);
  assert.deepEqual(pasted.slots.look, { value: "reference", from: "you" });
  assert.deepEqual(pasted.slots.refs.value, ["C:\\Users\\me\\ref ad.mp4"]);
  assert.deepEqual(pasted.slots.music, { value: "C:\\Users\\me\\beat.mp3", from: "you" });
  assert.match(pasted.result.stdout, /TEMPLATE: video\/library-film\.html .*ref ad\.mp4/);
  // The details list's music_start cuts the song's intro; finish-film reads it from the brief.
  const trimmed = brief("trimmed", ["--prompt", "\"Test\" 20s ad\n\nVideo details (each one is checked)\n- Start the music 4s in: run make-brief.mjs with --set music_start=4."]);
  assert.deepEqual(trimmed.slots.music_start, { value: 4, from: "you" });
  assert.match(trimmed.result.stdout, /\| Music starts at \| 4s \|/);
  // Their own screenshots are shots to fill a template with, not a design.
  const shots = brief("shots", ["--prompt", "\"Test\" 20s ad, these are my app's screenshots" + note.replace("video, video/mp4", "image, image/png")]);
  assert.equal(shots.slots.look.value, "kinetic");
  const described = brief("described", ["--prompt", "\"Test\" 20s ad: neon gradient on a black background, glitch transitions, retro font"]);
  assert.deepEqual(described.slots.look, { value: "custom", from: "you" });
  // One colour word is not a design; the "Video details" list is the app's, not the user's.
  const thin = brief("thin", ["--prompt", "\"Test\" 20s ad with a dark background\n\nVideo details (each one is checked, and reported at the end):\n- Sound effects on every cut, click and keystroke, glitch transitions, retro font."]);
  assert.equal(thin.slots.look.value, "kinetic");
  // The model cannot leave the templates on its own say-so.
  assert.match(brief("escape", ["--prompt", "\"Test\" 20s ad", "--set", "look=custom"]).result.stderr, /look=custom needs/);
  assert.match(brief("escape2", ["--prompt", "\"Test\" 20s ad", "--set", "look=reference"]).result.stderr, /look=reference needs/);
});

test("finish-film refuses a template whose code changed outside the FILM block", () => {
  const dir = path.join(tmp, "template-rule");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 20s vertical ad"]);
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  writeFileSync(path.join(dir, "scene.html"), template.replace("const W = FILM.width", "const W = 1080 || FILM.width"));
  const changed = script("finish-film.mjs", ["--run", dir]);
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /changed the template outside its FILM block .*const W = 1080/);
  assert.match(changed.stderr, /copy video\/kinetic-promo\.html/);
});

test("the film must match the brief's shape, length and sound", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "brief-check");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 6s square video"]);
  const brief = path.join(dir, "brief.json");
  // makeVideo is 320x240: wrong shape for a square brief.
  const wrong = path.join(dir, "wrong.mp4");
  makeVideo(wrong, { seconds: 6 });
  const bad = script("check-brief.mjs", [wrong, "--brief", brief]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /shape: the film is 320x240, the brief says 1080x1080/);

  const right = path.join(dir, "right.mp4");
  const made = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=1080x1080:rate=30:duration=6",
    "-f", "lavfi", "-i", "sine=duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", right]);
  assert.equal(made.status, 0, made.stderr);
  const good = script("check-brief.mjs", [right, "--brief", brief]);
  assert.equal(good.status, 0, good.stderr);
});

test("a film sliced at the edges and stuck on one layout is capped below the bar, a framed one is not", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "score-faults");
  const film = (name, source, filter = null) => {
    mkdirSync(path.join(dir, name), { recursive: true });
    const file = path.join(dir, name, "film.mp4");
    const made = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", source,
      "-f", "lavfi", "-i", "sine=duration=10", ...(filter ? ["-vf", filter] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", file]);
    assert.equal(made.status, 0, made.stderr);
    script("score-video.mjs", [file]);
    return JSON.parse(readFileSync(path.join(dir, name, "score.json"), "utf8"));
  };
  const checker = "color=c=black:s=540x960:r=30:d=10,format=gray,geq=lum='if(mod(floor((X+T*60)/10)+floor(Y/14)\\,2)\\,235\\,25)'";
  const sliced = film("bleed", checker);
  assert.ok(sliced.scores.edges < 7, `edges ${sliced.scores.edges}`);
  assert.ok(sliced.overall <= 8.5);
  assert.ok(sliced.fix.some((line) => line.startsWith("edges: text or UI runs off")));
  assert.ok(sliced.fix.some((line) => line.startsWith("capped: ") && line.includes("edges")));

  const whole = film("framed", checker, "scale=420:746,pad=540:960:60:107:color=0x111111");
  assert.equal(whole.scores.edges, 10);

  // testsrc holds one layout for the whole film: every second looks alike.
  const repeat = film("repeat", "testsrc=size=540x960:rate=30:duration=10");
  assert.ok(repeat.scores.variety < 7, `variety ${repeat.scores.variety}`);
  assert.ok(repeat.fix.some((line) => line.startsWith("variety: ")));
  assert.ok(repeat.overall <= 8.5);

  // Empty space is fine around one big subject; a small thing in a void is weak.
  const dark = "color=c=0x0b0a08:s=540x960:r=30:d=10";
  const big = film("big-subject", dark, "drawbox=x=70:y=330:w=400:h=300:color=white:t=6");
  assert.equal(big.scores.frame, 10, `frame ${big.scores.frame}`);
  const small = film("small-thing", dark, "drawbox=x=255:y=470:w=30:h=16:color=white:t=fill");
  assert.ok(small.scores.frame < 3, `frame ${small.scores.frame}`);
  assert.ok(small.fix.some((line) => line.startsWith("frame: ") && line.includes("nothing big to look at")));
});

test("the end report marks each detail from what was measured, and never passes an unchecked one", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "report");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 6s square video"]);
  const film = path.join(dir, "film.mp4");
  run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=1080x1080:rate=30:duration=6",
    "-f", "lavfi", "-i", "sine=duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", film]);
  assert.equal(script("check-brief.mjs", [film, "--brief", path.join(dir, "brief.json")]).status, 0);
  writeFileSync(path.join(dir, "score.json"), JSON.stringify({
    overall: 9.3, pass: true, require: 9, scores: { hook: 9.5, sync: 8.1 },
    facts: { beats_on_cut: 0.62, loudness_lufs: -14.2, peak_dbfs: -1.5 }, fix: [],
  }));
  const report = script("report-brief.mjs", ["--run", dir]);
  assert.equal(report.status, 1, "a failed and two unchecked details mean not all passed");
  assert.match(report.stdout, /✓ Length 6s, shape square - 1080x1080/);
  assert.match(report.stdout, /– Fresh take, real product, no old footage - not checked/);
  assert.match(report.stdout, /– Every card and caption names a real feature - not checked/);
  assert.match(report.stdout, /✓ Motion in the first second - hook 9.5\/10/);
  assert.match(report.stdout, /✗ Cuts land on the music's beat - 62% of cuts on a beat/);
  assert.match(report.stdout, /✓ Loudness about -14 LUFS/);
  assert.match(report.stdout, /✓ Score 9\/10 or more - 9.3\/10/);
  assert.match(report.stdout, /5 passed, 1 failed, 2 not checked/);
});

// ---- the kinetic film: never parked, its own brief look, a playable 4K file

test("the kinetic look fails a film that parks before the end card; the promo look only reports it", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "score-kinetic");
  const film = (name, offset) => {
    mkdirSync(path.join(dir, name), { recursive: true });
    const file = path.join(dir, name, "film.mp4");
    const source = `color=c=black:s=540x960:r=30:d=10,format=gray,geq=lum='if(mod(floor((X+${offset})/10)+floor(Y/14)\\,2)\\,235\\,25)'`;
    const made = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", source, "-f", "lavfi", "-i", "sine=duration=10",
      "-vf", "scale=420:746,pad=540:960:60:107:color=0x111111", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", file]);
    assert.equal(made.status, 0, made.stderr);
    return file;
  };
  const score = (file, look) => {
    script("score-video.mjs", [file, ...(look ? ["--look", look] : [])]);
    return JSON.parse(readFileSync(path.join(path.dirname(file), "score.json"), "utf8"));
  };
  // Stops dead from 3s to 4.5s.
  const parked = film("parked", "60*(min(T\\,3)+max(0\\,T-4.5))");
  const kinetic = score(parked, "kinetic");
  assert.equal(kinetic.look, "kinetic");
  assert.ok(kinetic.facts.longest_hold_sec >= 1.2 && kinetic.facts.longest_hold_sec <= 1.6, `hold ${kinetic.facts.longest_hold_sec}`);
  assert.ok(kinetic.fix.some((line) => line.startsWith("hold: the picture parks for")));
  assert.ok(kinetic.fix.some((line) => line.startsWith("capped: ") && line.includes("hold")));
  assert.ok(kinetic.overall <= 8.5);
  // The promo look measures the same hold, and gates nothing on it.
  const promo = score(parked);
  assert.equal(promo.look, "promo");
  assert.equal(promo.scores.kinetic, null);
  assert.equal(promo.facts.longest_hold_sec, kinetic.facts.longest_hold_sec);
  assert.ok(!promo.fix.some((line) => /^(hold|still):/.test(line)));
  // Half a second moving, half a second held: no hold over 0.6s, but half the frames are still.
  const stepping = score(film("stepping", "60*(floor(T)*0.5+min(T-floor(T)\\,0.5))"), "kinetic");
  assert.ok(stepping.facts.longest_hold_sec <= 0.6, `hold ${stepping.facts.longest_hold_sec}`);
  assert.ok(stepping.facts.still_frame_share > 0.25, `still ${stepping.facts.still_frame_share}`);
  assert.ok(stepping.fix.some((line) => line.startsWith("still: ")));
  assert.ok(!stepping.fix.some((line) => line.startsWith("hold: ")));
  assert.ok(stepping.overall <= 8.5);
  // Never parked.
  const moving = score(film("moving", "60*T"), "kinetic");
  assert.ok(moving.facts.longest_hold_sec <= 0.1 && moving.facts.still_frame_share <= 0.05, JSON.stringify(moving.facts));
  assert.equal(moving.scores.kinetic, 10);
  assert.ok(!moving.fix.some((line) => /^(hold|still):/.test(line)));
});

test("the brief picks the kinetic film by its words, and 4K doubles the frame", () => {
  const brief = (name, prompt) => {
    const dir = path.join(tmp, `brief-film-${name}`);
    const result = script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", prompt]);
    assert.equal(result.status, 0, result.stderr);
    return { ...readBrief(dir), stdout: result.stdout };
  };
  const film = brief("film", "\"Test\" 20s vertical kinetic film in 4K, whip pans");
  assert.deepEqual(film.slots.look, { value: "film", from: "you" });
  assert.deepEqual(film.slots.resolution, { value: "4k", from: "you" });
  assert.deepEqual(film.size, { width: 2160, height: 3840 });
  assert.match(film.stdout, /^TEMPLATE: video\/kinetic-promo\.html - the kinetic film: put pace: "film" in its FILM block - put speed: /m);
  // "kinetic" alone is still the launch look, in HD.
  const launch = brief("launch", "\"Test\" 20s vertical kinetic launch");
  assert.equal(launch.slots.look.value, "kinetic");
  assert.equal(launch.slots.resolution.from, "default");
  assert.deepEqual(launch.size, { width: 1080, height: 1920 });
  assert.match(launch.stdout, /^TEMPLATE: video\/kinetic-promo\.html - put speed: /m);
});

test("finish-film refuses a kinetic-film scene left at the launch pace", () => {
  const dir = path.join(tmp, "film-pace");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 20s vertical kinetic film"]);
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  writeFileSync(path.join(dir, "scene.html"), template);
  const launch = script("finish-film.mjs", ["--run", dir]);
  assert.equal(launch.status, 1);
  assert.match(launch.stderr, /does not set pace: "film"/);
  writeFileSync(path.join(dir, "scene.html"), template.replace('pace: "launch"', 'pace: "film"'));
  assert.doesNotMatch(script("finish-film.mjs", ["--run", dir]).stderr, /does not set pace/);
});

test("a refusal ends on one NEXT STEP, kept in next-step.json", () => {
  const dir = path.join(tmp, "next-step");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 20s vertical kinetic film"]);
  writeFileSync(path.join(dir, "scene.html"), readFileSync(path.join(kit, "kinetic-promo.html"), "utf8"));
  const refused = script("finish-film.mjs", ["--run", dir]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /NEXT STEP \(template\): the brief's look is the kinetic film/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "next-step.json"), "utf8")).gate, "template");
});

test("the next step is the fault that caps the film, else the lowest score, in the shot it falls in", async () => {
  const { firstFix, nextStep, scoreFix, timeOf } = await import(pathToFileURL(path.join(kit, "next-step.mjs")).href);
  const plan = [
    { shot: 1, t0: 0, t1: 1.2, entry: "FILM.shots[0]", layout: "word", words: "Hello" },
    { shot: 2, t0: 1.2, t1: 3, entry: "FILM.shots[1]", layout: "tilt", words: "What it does" },
  ];
  const score = { scores: { hook: 9.5, motion: 7.1, pacing: 6, edges: 6.8 }, fix: [
    "motion: 0.2s-0.9s sits still - push the camera, move a layer, or cut sooner",
    "pacing: one shot holds 3.4s (1.2s-4.6s) - split it or cut on the next beat",
    "edges: text or UI runs off the left/right edge in 12% of the film (worst at 1.6s) - fit the screen inside the frame",
    "capped: edges - the film fails until that is fixed, however high the rest scores",
  ] };
  // The cap wins over the lower pacing score; without it, the lowest score does.
  assert.match(scoreFix(score), /^edges:/);
  assert.match(scoreFix({ ...score, fix: score.fix.slice(0, 2) }), /^pacing:/);
  // A length is not a moment: the range's start is.
  assert.equal(timeOf(score.fix[1]), 1.2);
  const step = nextStep("score", scoreFix(score), plan);
  assert.match(step.line, /^NEXT STEP \(score\): edges: .* - in shot 2, FILM\.shots\[1\] \(tilt "What it does"\)$/);
  assert.deepEqual(step.record, { gate: "score", fix: score.fix[2], at: 1.6, shot: 2, entry: "FILM.shots[1]", layout: "tilt" });
  // A gate's own "next" line wins over its first "fail".
  assert.equal(firstFix("check FAILED:\n  fail  a\n  fail  b\n  next  b"), "b");
});

test("save-block refuses a block a later film could not render, before any gate runs", () => {
  const dir = path.join(tmp, "save-block");
  mkdirSync(dir, { recursive: true });
  const block = path.join(dir, "block.html");
  const contract = "<script>window.ready = Promise.resolve(); window.seek = (t) => {};</script>";
  const args = ["--name", "split-title", "--about", "A title split in two by a wipe", "--duration", "4"];
  writeFileSync(block, `<script src="https://cdn.example.com/x.js"></script><img src="shots/home.png">${contract}`);
  const refused = script("save-block.mjs", [block, ...args]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /loads from the network/);
  assert.match(refused.stderr, /files a later film will not have: shots\/home\.png/);
  writeFileSync(block, `<script src="../motion.js"></script><img src="images/card-01.jpg">`);
  assert.match(script("save-block.mjs", [block, ...args]).stderr, /not on the scene contract/);
  assert.match(script("save-block.mjs", [block, "--name", "Split Title", "--about", "x", "--duration", "4"]).stderr, /--name "Split Title"/);
  assert.equal(existsSync(path.join(dir, "block-split-title")), false, "nothing is written for a refused block");
});

test("finish-film refuses a 4K brief whose FILM block is still 1080p", () => {
  const dir = path.join(tmp, "film-size");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 20s vertical kinetic film in 4K"]);
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8").replace('pace: "launch"', 'pace: "film"').replace("speed: 1,", "speed: 1.25,");
  writeFileSync(path.join(dir, "scene.html"), template);
  const small = script("finish-film.mjs", ["--run", dir]);
  assert.equal(small.status, 1);
  assert.match(small.stderr, /FILM block is 1080x1920, the brief is 2160x3840/);
  writeFileSync(path.join(dir, "scene.html"), template.replace("width: 1080, height: 1920", "width: 2160, height: 3840"));
  assert.doesNotMatch(script("finish-film.mjs", ["--run", dir]).stderr, /FILM block is/);
});

test("the brief carries the speed asked for, and shots shorten with it", () => {
  const brief = (name, prompt, extra = []) => {
    const dir = path.join(tmp, `brief-speed-${name}`);
    const result = script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", prompt, ...extra]);
    assert.equal(result.status, 0, result.stderr);
    return { ...readBrief(dir), stdout: result.stdout };
  };
  const plain = brief("plain", "\"Test\" 20s vertical kinetic launch");
  assert.deepEqual(plain.slots.speed, { value: 1.25, from: "default", why: plain.slots.speed.why });
  assert.match(plain.stdout, /^TEMPLATE: .*put speed: 1\.25 in its FILM block, and give it one shot per ~1\.0s/m);
  const twice = brief("twice", "\"Test\" 20s vertical kinetic launch, 2x faster");
  assert.equal(twice.slots.speed.value, 2);
  assert.match(twice.stdout, /one shot per ~0\.6s \(about 33 shots\)/, "2x is twice the cuts of 1x");
  assert.equal(twice.shot_seconds, 0.6, "finish-film holds the scene to it");
  assert.equal(brief("dark", "\"Test\" 20s vertical ad", ["--set", "look=darklight"]).shot_seconds, null, "darklight plans its own shots");
  const each = brief("each", "\"Test\" 20s vertical kinetic launch", ["--set", "speed=text=1,elements=1.5,transitions=2,typing=1.25"]);
  assert.deepEqual(each.slots.speed.value, { text: 1, elements: 1.5, transitions: 2, typing: 1.25 });
});

test("finish-film refuses a scene whose FILM speed is not the brief's", () => {
  const dir = path.join(tmp, "film-speed");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 20s vertical kinetic launch"]);
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  writeFileSync(path.join(dir, "scene.html"), template);
  const slow = script("finish-film.mjs", ["--run", dir]);
  assert.equal(slow.status, 1);
  assert.match(slow.stderr, /the brief's speed is 1\.25, the scene's FILM block says 1/);
  writeFileSync(path.join(dir, "scene.html"), template.replace("speed: 1,", "speed: 1.25,"));
  assert.doesNotMatch(script("finish-film.mjs", ["--run", dir]).stderr, /brief's speed/);
});

test("finish-film refuses a fast film with too few shots: the moves finish early and every shot sits", () => {
  // A kit whose scene gate passes and lists `STUB_SHOTS` shots over the film.
  const stubKit = path.join(tmp, "kit-pace");
  cpSync(kit, stubKit, { recursive: true });
  writeFileSync(path.join(stubKit, "check-scene.mjs"), [
    'import { writeFileSync } from "node:fs";',
    "const argv = process.argv.slice(2), n = Number(process.env.STUB_SHOTS);",
    'writeFileSync(argv[argv.indexOf("--shots-out") + 1], JSON.stringify(Array.from({ length: n }, (_, i) => ({ shot: i + 1, t0: (20 * i) / n, t1: (20 * (i + 1)) / n }))));',
  ].join("\n"));
  const dir = path.join(tmp, "film-pace");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "scene.html"), "<!doctype html>");
  writeFileSync(path.join(dir, "brief.json"), JSON.stringify({
    slots: { duration: { value: 20 }, music: { value: "none" }, sfx: { value: false } }, size: { width: 320, height: 240 }, shot_seconds: 0.6,
  }));
  const finish = (shots) => run(process.execPath, [path.join(stubKit, "finish-film.mjs"), "--run", dir, "--no-claims", "--draft"], { env: { ...process.env, STUB_SHOTS: String(shots) } });
  const few = finish(12);
  assert.equal(few.status, 1);
  assert.match(few.stderr, /the brief's speed asks for about 33 shots \(one per ~0\.6s over 20s\), the scene has 12 - add shots/);
  assert.doesNotMatch(finish(30).stderr, /brief's speed asks/, "near the count passes");
});

test("darklight cuts more often as its elements speed rises, still on whole beats", () => {
  const html = readFileSync(path.join(kit, "darklight-promo.html"), "utf8");
  const run = html.slice(html.indexOf("const beatRun"), html.indexOf("function plan()"));
  const beatRun = (speed) => new Function("SP", `${run}; return beatRun;`)({ elements: speed });
  const mean = (speed) => { const next = beatRun(speed)(2); const b = Array.from({ length: 40 }, next); assert.ok(b.every((n) => Number.isInteger(n) && n >= 1)); return b.reduce((a, n) => a + n, 0) / b.length; };
  assert.equal(mean(1), 2);
  assert.equal(mean(1.25), 1.6);
  assert.equal(mean(2), 1);
});

// ---- the voiceover: make-brief's narrator, make-voice's room check, the duck, the gate
test("a voiceover in the words picks the narrator and asks for vo lines in the shots", () => {
  const brief = (name, prompt, extra = []) => {
    const dir = path.join(tmp, `brief-voice-${name}`);
    const result = script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", prompt, ...extra]);
    assert.equal(result.status, 0, result.stderr);
    return { ...readBrief(dir), stdout: result.stdout };
  };
  const female = brief("female", "\"Test\" 20s vertical launch with a female voiceover");
  assert.deepEqual(female.slots.narrator, { value: "en-US-AriaNeural", from: "you" });
  assert.match(female.stdout, /^TEMPLATE: .*a short vo: "\.\.\." line on each shot/m);
  const plain = brief("plain", "\"Test\" 20s vertical launch with narration");
  assert.equal(plain.slots.narrator.value, "en-US-AndrewNeural");
  assert.equal(plain.slots.narrator.from, "default");
  const set = brief("set", "\"Test\" 20s vertical launch", ["--set", "voice=yes", "--set", "narrator=female"]);
  assert.equal(set.slots.narrator.value, "en-US-AriaNeural");
  const none = brief("none", "\"Test\" 20s vertical launch");
  assert.equal(none.slots.narrator, undefined);
  assert.doesNotMatch(none.stdout, /vo: "/);
});

test("make-voice refuses a voiced film with no lines, and a line too late to be heard", () => {
  const lines = (name, list) => {
    const file = path.join(tmp, `vo-${name}.json`);
    writeFileSync(file, JSON.stringify(list));
    return script("make-voice.mjs", ["--lines", file, "--len", "6", "--out", path.join(tmp, `vo-${name}.wav`)]);
  };
  const empty = lines("empty", [{ t: 1, text: "   " }]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no shot has a vo line/);
  const late = lines("late", [{ t: 5.8, text: "Too late" }]);
  assert.equal(late.status, 1);
  assert.match(late.stderr, /too close to the film's end/);
});

const ttsReady = ["python", "py", "python3"].some((cmd) => run(cmd, ["-c", "import edge_tts"]).status === 0);
test("make-voice names the words to cut when a line runs past its room", { skip: !ttsReady || !ffmpegOk, timeout: 120_000 }, (t) => {
  const file = path.join(tmp, "vo-long.json");
  writeFileSync(file, JSON.stringify([
    { t: 0, text: "This line is far too long to fit inside the half second it is given before the next one" },
    { t: 0.6, text: "Next" },
  ]));
  const result = script("make-voice.mjs", ["--lines", file, "--len", "4", "--out", path.join(tmp, "vo-long.wav")]);
  if (/needs the internet/.test(result.stderr)) return t.skip("edge-tts is offline");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cut it to about \d+ words?,/);
});

test("make-voice times every word for the captions, in vo.json and vo.js", { skip: !ttsReady || !ffmpegOk, timeout: 120_000 }, (t) => {
  const dir = path.join(tmp, "vo-words");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "lines.json");
  writeFileSync(file, JSON.stringify([{ t: 0, text: "Ship your site in a minute." }, { t: 3, text: "Every window, faster." }]));
  const result = script("make-voice.mjs", ["--lines", file, "--len", "6", "--out", path.join(dir, "vo.wav")]);
  if (/needs the internet/.test(result.stderr)) return t.skip("edge-tts is offline");
  assert.equal(result.status, 0, result.stderr);
  const { lines } = JSON.parse(readFileSync(path.join(dir, "vo.json"), "utf8"));
  assert.deepEqual(lines.map((l) => l.words.length), [6, 3]);
  for (const line of lines) {
    const times = line.words.map((w) => w.t);
    assert.deepEqual(times, [...times].sort((a, b) => a - b), "the words in the order said");
    assert.ok(times[0] >= line.start && times[0] < line.start + 0.2, `the first word starts with the line (${times[0]} at ${line.start})`);
    assert.ok(times.at(-1) + line.words.at(-1).d <= line.start + line.dur + 0.15, "the last word ends with the speech");
  }
  const js = readFileSync(path.join(dir, "vo.js"), "utf8");
  assert.match(js, /^window\.VO_WORDS = \[\{"text":"Ship your site in a minute\.","start":0\.12,"words":\[\{"w":"Ship"/);
});

test("the mix ducks the music under the voice and marks the voice mixed; check-brief needs it", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "voice-mix");
  script("make-brief.mjs", ["--run", dir, "--kind", "web", "--prompt", "\"Test\" 6s square video with a voiceover"]);
  // A stand-in voice: a tone that speaks from 1s to 2.5s.
  const vo = path.join(dir, "vo.wav");
  const made = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=6",
    "-af", "volume='between(t,1,2.5)':eval=frame", "-ac", "1", "-ar", "44100", vo]);
  assert.equal(made.status, 0, made.stderr);
  const voJson = path.join(dir, "vo.json");
  writeFileSync(voJson, JSON.stringify({ voice: "en-US-AndrewNeural", rate: "+12%", len: 6, lines: [{ t: 0.9, start: 1, dur: 1.5, room: 4.7, text: "Hello" }] }));

  const film = path.join(dir, "film.mp4");
  assert.equal(run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=1080x1080:rate=30:duration=6",
    "-f", "lavfi", "-i", "sine=duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", film]).status, 0);
  const brief = path.join(dir, "brief.json");
  const unmixed = script("check-brief.mjs", [film, "--brief", brief]);
  assert.equal(unmixed.status, 1);
  assert.match(unmixed.stderr, /voice: the voiceover was recorded but not mixed in/);

  const mixed = script("mix-audio.mjs", ["--len", "6", "--voice", vo, "--out", path.join(dir, "mix.wav")]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.stdout, /voice: 1\.\ds of speech, music -5 dB/);
  assert.equal(JSON.parse(readFileSync(voJson, "utf8")).mixed, "mix.wav");
  const ok = script("check-brief.mjs", [film, "--brief", brief]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /voiceover 1 line\(s\), en-US-AndrewNeural/);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "gates.json"), "utf8")).voice.pass, true);
});

test("the music stays heard: a track with one hot peak is set by its loudness, and dense effects sit under it", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "music-bed");
  mkdirSync(dir, { recursive: true });
  // A quiet tone with one loud spike: peak-normalising this sank the bed.
  const track = path.join(dir, "spiky.wav");
  const made = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", "aevalsrc=0.08*sin(2*PI*220*t)+if(between(t\\,3\\,3.01)\\,0.95\\,0):d=8", "-ac", "2", "-ar", "44100", track]);
  assert.equal(made.status, 0, made.stderr);
  // A stamp, a whoosh and a riser on every half second: far louder than the bed.
  const cues = path.join(dir, "cues.json");
  writeFileSync(cues, JSON.stringify(Array.from({ length: 14 }, (_, i) => ({ t: 0.5 + i * 0.5, kind: ["stamp", "whoosh", "riser"][i % 3] }))));
  const mixed = script("mix-audio.mjs", ["--len", "8", "--music", track, "--cues", cues, "--out", path.join(dir, "mix.wav")]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.stdout, /effects -\d+\.\d dB, to sit under the music/);
  const share = Number(mixed.stdout.match(/music: (\d+)% of the sound/)?.[1]);
  assert.ok(share >= 50, `music is only ${share}% of the sound`);
});

test("the music holds its breath into the drop, then comes back whole", { skip: !ffmpegOk }, () => {
  const dir = path.join(tmp, "mix-breath");
  mkdirSync(dir, { recursive: true });
  const track = path.join(dir, "tone.wav");
  const made = run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.2*sin(2*PI*220*t):d=7", "-ac", "2", "-ar", "44100", track]);
  assert.equal(made.status, 0, made.stderr);
  const cues = path.join(dir, "cues.json");
  writeFileSync(cues, JSON.stringify([{ t: 4, kind: "breath", len: 0.6 }]));
  const out = path.join(dir, "mix.wav");
  const mixed = script("mix-audio.mjs", ["--len", "6", "--music", track, "--cues", cues, "--out", out]);
  assert.equal(mixed.status, 0, mixed.stderr);
  const pcm = run("ffmpeg", ["-v", "error", "-i", out, "-ac", "1", "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 1 << 26 }).stdout;
  const s = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
  const rms = (a, b) => { let n = 0, k = 0; for (let i = Math.round(a * 44100); i < Math.round(b * 44100); i++, k++) n += s[i] * s[i]; return Math.sqrt(n / k); };
  assert.ok(rms(3.65, 3.95) < 0.5 * rms(2, 3), "dips before the drop");
  assert.ok(rms(4.05, 4.5) > 0.85 * rms(2, 3), "whole again on it");
  assert.equal(M.sizeWhooshes([{ t: 2, kind: "whoosh" }, { t: 5, kind: "whoosh" }], [0, 2, 2.5, 5], 8)[0].size, 0.6, "a snap cut gets a short whoosh");
  assert.equal(M.sizeWhooshes([{ t: 5, kind: "whoosh" }], [0, 5], 8)[0].size, 1.4, "a long move a long one");
});

test("finish-film stops a film encoded past H.264 Level 5.2, and passes one at it", { skip: !ffmpegOk }, () => {
  // A kit whose scene gate passes and whose renderer writes a clip at the level (and pixel format) asked for.
  const stubKit = path.join(tmp, "kit-level");
  cpSync(kit, stubKit, { recursive: true });
  writeFileSync(path.join(stubKit, "check-scene.mjs"), "process.exit(0);\n");
  writeFileSync(path.join(stubKit, "render-video.mjs"), [
    'import { spawnSync } from "node:child_process";',
    "const argv = process.argv.slice(2), at = (flag) => argv[argv.indexOf(flag) + 1];",
    'const made = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=${at("--width")}x${at("--height")}:rate=30:duration=${at("--duration")}`,',
    '  "-c:v", "libx264", "-level:v", process.env.STUB_LEVEL, "-pix_fmt", process.env.STUB_PIX ?? "yuv420p", at("--out")], { stdio: "inherit" });',
    "process.exit(made.status);",
  ].join("\n"));
  const runDir = path.join(tmp, "run-level");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(path.join(runDir, "scene.html"), "<!doctype html>");
  writeFileSync(path.join(runDir, "brief.json"), JSON.stringify({
    slots: { duration: { value: 1 }, music: { value: "none" }, sfx: { value: false } }, size: { width: 320, height: 240 },
  }));
  const finish = (level, pix) => run(process.execPath, [path.join(stubKit, "finish-film.mjs"), "--run", runDir, "--no-claims"], { env: { ...process.env, STUB_LEVEL: level, STUB_PIX: pix } });
  const tooHigh = finish("6.0");
  assert.equal(tooHigh.status, 1, tooHigh.stdout + tooHigh.stderr);
  assert.match(tooHigh.stdout, /h264 level 6\.0, 320x240/);
  assert.match(tooHigh.stdout, /FAIL +level/);
  assert.match(tooHigh.stderr, /stopped at "level"/);
  const capped = finish("5.2");
  assert.match(capped.stdout, /ok +level/, capped.stdout + capped.stderr);
  assert.match(capped.stdout, /ok +size/);
  assert.match(capped.stdout, /ok +hardware decode/);
  // 4:4:4 colour is within the level, but hardware decoders refuse it.
  if (/cannot play|no hardware decoder check/.test(capped.stdout)) return; // no hardware decoder on this machine
  const full = finish("5.2", "yuv444p");
  assert.match(full.stdout, /refuses the film/, full.stdout + full.stderr);
  assert.match(full.stderr, /stopped at "hardware decode"/);
});

// ---- the fast path: parallel render, site capture, finish-film

// A copy of the kit that can load playwright-core (a junction to
// ads/node_modules), made once and shared by the browser tests below.
let browserKit = null;
function kitWithBrowser() {
  if (browserKit) return browserKit;
  browserKit = path.join(tmp, "kit-browser");
  cpSync(kit, browserKit, { recursive: true });
  symlinkSync(junctionTarget, path.join(browserKit, "node_modules"), "junction");
  return browserKit;
}
const browserReady = ffmpegOk && chromeFound && existsSync(junctionTarget);
const kitScript = (name, args, options = {}) => run(process.execPath, [path.join(kitWithBrowser(), name), ...args], { timeout: 280_000, ...options });

// A small scene that is a pure function of t: a bar sweeping, a counter and a
// colour that changes every second, so any frame out of place shows.
const sweepScene = (title = "Split any window into panes side by side") => `<!doctype html><html><head><style>
  html,body{margin:0;background:#101418}
  #stage{position:relative;width:540px;height:540px;overflow:hidden;background:#101418;font:700 34px system-ui;color:#fff}
  #bar{position:absolute;left:0;top:300px;width:120px;height:60px;background:#e44}
  #n{position:absolute;left:40px;top:60px}
  #t{position:absolute;left:40px;top:160px;font-size:26px;width:460px}
</style></head><body><div id="stage"><div id="bar"></div><div id="n"></div><div id="t">${title}</div></div>
<script>
window.SFX = [{ t: 0.5, kind: "click", pan: 0 }];
window.ready = Promise.resolve();
window.seek = (t) => {
  document.getElementById("bar").style.transform = "translateX(" + (t * 140).toFixed(2) + "px)";
  document.getElementById("n").textContent = "frame " + Math.round(t * 30);
  document.getElementById("stage").style.background = ["#101418", "#182030", "#301818", "#183018"][Math.floor(t) % 4];
};
</script></body></html>`;

// The scene library filled for a 3s square film: a product shot, then the end card.
const libraryScene = (title = "Split any window into panes side by side") => {
  const html = readFileSync(path.join(kit, "library-film.html"), "utf8").replace(/\r\n?/g, "\n");
  const start = html.indexOf("const FILM = {"), end = html.indexOf("\n};", start) + 3;
  return html.slice(0, start) + `const FILM = {
  width: 1080, height: 1080, end: 3,
  speed: 1.25,
  brand: "Split Windows", address: "split.example",
  shots: [
    { scene: "product", img: "shot.png", title: ${JSON.stringify(title)}, feature: "F1" },
    { scene: "end", tagline: "Split any window", cta: "Split any window" },
  ],
};` + html.slice(end);
};

const frameCount = (file) => Number(run("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file]).stdout.trim().replace(/,$/, ""));
const sizeOf = (file) => run("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height,r_frame_rate", "-of", "csv=p=0", file]).stdout.trim().replace(/,$/, "");

test("the renderer splits the frames across tabs and the joined film holds every frame in order", { skip: !browserReady, timeout: 600_000 }, () => {
  const dir = path.join(tmp, "workers");
  mkdirSync(dir, { recursive: true });
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, sweepScene());
  const one = path.join(dir, "one.mp4");
  const three = path.join(dir, "three.mp4");
  const common = ["--width", "540", "--height", "540", "--duration", "3", "--fps", "30"];
  const single = kitScript("render-video.mjs", [scene, "--out", one, ...common, "--workers", "1"]);
  assert.equal(single.status, 0, single.stdout + single.stderr);
  const split = kitScript("render-video.mjs", [scene, "--out", three, ...common, "--workers", "3"]);
  assert.equal(split.status, 0, split.stdout + split.stderr);
  assert.match(split.stdout, /on 3 workers/);
  assert.match(split.stdout, /verify .*three\.mp4: ok/);
  assert.equal(frameCount(one), 90);
  assert.equal(frameCount(three), 90);
  // Same frames: only the encoder's rounding may differ, never a frame out of
  // place (a shifted frame here drops PSNR far below 35).
  const psnr = run("ffmpeg", ["-hide_banner", "-i", one, "-i", three, "-lavfi", "[0:v][1:v]psnr=stats_file=-", "-f", "null", "-"]);
  const worst = Math.min(...[...psnr.stdout.matchAll(/psnr_avg:(\S+)/g)].map((m) => (m[1] === "inf" ? 99 : Number(m[1]))));
  assert.ok(worst > 35, `worst frame PSNR ${worst}`);

  const draft = path.join(dir, "draft.mp4");
  const quick = kitScript("render-video.mjs", [scene, "--out", draft, ...common, "--draft"]);
  assert.equal(quick.status, 0, quick.stdout + quick.stderr);
  assert.equal(sizeOf(draft), "270,270,15/1");
  assert.equal(frameCount(draft), 45);
});

test("capture-site crops a feature by its words, gets past a gate without accepting, and lists what is missing", { skip: !browserReady, timeout: 200_000 }, () => {
  const runDir = path.join(tmp, "run-capture");
  mkdirSync(runDir, { recursive: true });
  const page = path.join(tmp, "site.html");
  writeFileSync(page, `<!doctype html><title>Test site</title><body style="margin:0;font:18px system-ui;background:#fff">
    <header style="position:fixed;top:0;left:0;right:0;height:60px;background:#222;color:#fff">Brand</header>
    <section style="padding:120px 40px;height:700px;background:#f4f4f4"><h1>Make anything</h1></section>
    <section style="padding:60px 40px;height:900px">
      <div style="width:280px;padding:24px;border:1px solid #ccc;border-radius:12px;background:#fff">
        <h3>Pro plan</h3><p>Everything in Plus, five times the usage.</p><button>Choose Pro</button>
      </div>
    </section>
    <div id="cookies" style="position:fixed;left:0;right:0;bottom:0;padding:20px;background:#333;color:#fff">
      We use cookies. <button onclick="document.title='accepted';this.parentNode.remove()">Accept all</button>
      <button onclick="this.parentNode.remove()">Reject all</button></div>
    <div style="position:fixed;right:20px;bottom:90px;width:60px;height:60px;border-radius:30px;background:#0a0">chat</div>
  </body>`);
  const result = kitScript("capture-site.mjs", ["--url", pathToFileURL(page).href, "--run", runDir, "--viewport", "800x600", "--scale", "1",
    "--prefix", "home", "--find", "Pro plan", "--find", "Words that are not there"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1 gate button\(s\) pressed/);
  const manifest = JSON.parse(readFileSync(path.join(runDir, "shots", "manifest.json"), "utf8"));
  const names = manifest.items.map((item) => item.name);
  assert.deepEqual(names.sort(), ["home-full", "home-hero", "home-pro-plan"]);
  assert.ok(manifest.items.every((item) => item.title === "Test site"), "Accept was never pressed");
  const crop = manifest.items.find((item) => item.name === "home-pro-plan");
  assert.equal(crop.text, "Pro plan");
  // The card, not the whole band: about 330px wide with its padding and border.
  assert.ok(crop.size[0] > 250 && crop.size[0] < 400, `crop ${crop.size}`);
  assert.deepEqual(manifest.missing.map((m) => m.text), ["Words that are not there"]);
});

test("finish-film runs every gate in order, renders, scores, and stops at the first refusal", { skip: !browserReady, timeout: 600_000 }, () => {
  const runDir = path.join(tmp, "run-finish");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(path.join(runDir, "inventory.json"), JSON.stringify({ brand: "SPLIT WINDOWS", features: [
    { id: "F1", name: "Split any window into panes side by side", source: "README.md:4" },
  ] }));
  const prompt = "\"Split Windows\" 3s square video without music, no sound effects";
  const brief = kitScript("make-brief.mjs", ["--run", runDir, "--kind", "web", "--prompt", prompt]);
  assert.equal(brief.status, 0, brief.stdout + brief.stderr);
  // A hand-made scene is not the brief's template: refused before anything runs.
  writeFileSync(path.join(runDir, "scene.html"), sweepScene());
  const handMade = kitScript("finish-film.mjs", ["--run", runDir]);
  assert.equal(handMade.status, 1);
  assert.match(handMade.stderr, /not built on the brief's template/);
  // With the user's own reference picture, the design is theirs: the scene library styled to it.
  const ref = path.join(runDir, "their-ad.png");
  writeFileSync(ref, "png");
  const theirs = kitScript("make-brief.mjs", ["--run", runDir, "--kind", "web", "--prompt", prompt, "--refs", ref]);
  assert.equal(theirs.status, 0, theirs.stdout + theirs.stderr);
  assert.match(theirs.stdout, /TEMPLATE: video\/library-film\.html - the user's own design: set FILM\.style .*their-ad\.png/);
  assert.match(kitScript("finish-film.mjs", ["--run", runDir]).stderr, /not built on the brief's template .*FILM\.style/);
  for (const file of ["motion.js", "fonts.js"]) cpSync(path.join(kit, file), path.join(runDir, file));
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x600", "-frames:v", "1", path.join(runDir, "shot.png")]);
  // A claim the product does not make stops the run before anything renders.
  writeFileSync(path.join(runDir, "scene.html"), libraryScene("Reply to one pane from the chat"));
  const refused = kitScript("finish-film.mjs", ["--run", runDir]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /stopped at "claims gate"/);
  assert.ok(!existsSync(path.join(runDir, "film.mp4")));

  writeFileSync(path.join(runDir, "scene.html"), libraryScene());
  const draft = kitScript("finish-film.mjs", ["--run", runDir, "--draft"]);
  assert.equal(draft.status, 0, draft.stdout + draft.stderr);
  assert.equal(sizeOf(path.join(runDir, "draft.mp4")).split(",").slice(0, 2).join("x"), "540x540", "a draft is half the brief's 1080 square");
  assert.ok(!existsSync(path.join(runDir, "score.json")), "a draft is never scored");

  const final = kitScript("finish-film.mjs", ["--run", runDir]);
  // A three-second test card cannot reach 9: the run ends scored, with exit 2.
  assert.equal(final.status, 2, final.stdout + final.stderr);
  assert.match(final.stdout, /ok +render/);
  assert.match(final.stdout, /ok +brief check/);
  assert.match(final.stdout, /FAIL +score/);
  assert.match(final.stdout, /ok +report/, "the report is a finding, not a failed step");
  assert.match(final.stdout, /below 9/);
  assert.ok(existsSync(path.join(runDir, "film.mp4")));
  assert.ok(existsSync(path.join(runDir, "score.json")));
});

test("a library film tells a story: one thing per shot, closing on the end card", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "story-gate");
  mkdirSync(dir, { recursive: true });
  for (const file of ["motion.js", "fonts.js"]) cpSync(path.join(kit, file), path.join(dir, file));
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x600", "-frames:v", "1", path.join(dir, "shot.png")]);
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, libraryScene().replace('{ scene: "end", tagline: "Split any window", cta: "Split any window" }', '{ scene: "title", title: "Split any window into panes side by side" }'));
  const result = kitScript("check-scene.mjs", [scene, "--duration", "3", "--width", "1080", "--height", "1080"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /story: the last shot is not an end card/);
  assert.match(result.stderr, /story: "Split any window into panes side by side" is said twice/);
  // Its cues are pushed as it builds (window.SFX = [] in the source), so the mixer runs it to read them.
  writeFileSync(scene, libraryScene());
  const mixed = kitScript("mix-audio.mjs", ["--len", "3", "--cues-from", scene, "--out", path.join(dir, "mix.wav")]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.stdout, /placed [1-9]\d* effects/);
});

test("the story gate fails two titles that say nearly the same thing, and a product shot too short to read", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "look-story");
  mkdirSync(dir, { recursive: true });
  for (const file of ["motion.js", "fonts.js"]) cpSync(path.join(kit, file), path.join(dir, file));
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x600", "-frames:v", "1", path.join(dir, "shot.png")]);
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, libraryScene().replace('{ scene: "end"', '{ scene: "split", img: "shot.png", title: "Split any window into side-by-side panes" },\n    { scene: "end"'));
  const result = kitScript("check-scene.mjs", [scene, "--duration", "3", "--width", "1080", "--height", "1080"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /story: "Split any window into panes side by side" and "Split any window into side-by-side panes" say nearly the same thing/);
  assert.match(result.stderr, /look: shot 2 \(split\) shows the product for only 0\.\ds/);
});

test("the beat finder finds the drop where quiet kicks turn loud", { skip: !ffmpegOk, timeout: 60_000 }, () => {
  const wav = path.join(tmp, "drop.wav");
  assert.equal(run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='(if(lt(t,6),0.15,0.9))*sin(2*PI*60*t)*exp(-30*mod(t,0.5))+0.05*sin(2*PI*440*t)':s=44100:d=12", wav]).status, 0);
  const out = path.join(tmp, "drop.json");
  assert.equal(script("detect-beats.mjs", [wav, "-o", out]).status, 0);
  const { drop_sec } = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(Math.abs(drop_sec - 6) < 0.15, `drop at ${drop_sec}`);
});

test("the beat finder finds the tempo and lands each beat on its hit", { skip: !ffmpegOk, timeout: 120_000 }, () => {
  const dir = path.join(tmp, "beats");
  mkdirSync(dir, { recursive: true });
  // 20 s of a kick on every beat at 124 bpm, the first at 0.3 s, over quiet noise.
  const rate = 22050, len = 20, period = 60 / 124, first = 0.3;
  const bytes = rate * len * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + bytes, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(bytes, 40);
  let seed = 7;
  const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (let n = 0; n < rate * len; n++) {
    const t = n / rate, k = Math.floor((t - first) / period), d = t - first - k * period;
    let v = noise() * 0.02;
    if (k >= 0) v += Math.sin(2 * Math.PI * 60 * d) * Math.exp(-d * 30) * 0.7 + noise() * Math.exp(-d * 200) * 0.6;
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + n * 2);
  }
  const track = path.join(dir, "kick.wav"), out = path.join(dir, "beats.json");
  writeFileSync(track, wav);
  const found = run(process.execPath, [path.join(kit, "detect-beats.mjs"), track, "-o", out]);
  assert.equal(found.status, 0, found.stderr);
  const beats = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(beats.reliable, "a steady kick is a reliable beat");
  assert.ok(Math.abs(beats.bpm - 124) < 2, `bpm ${beats.bpm}`);
  const inner = beats.beats_sec.filter((b) => b > 1 && b < len - 1);
  assert.ok(inner.length > 30, `${inner.length} beats`);
  for (const b of inner) {
    const off = Math.abs(b - (first + Math.round((b - first) / period) * period));
    assert.ok(off < 0.03, `the beat at ${b}s is ${Math.round(off * 1000)} ms off its kick`);
  }
});

test("the 3D shots pass the scene gate, and turn into flat scenes when three.js is missing", { skip: !browserReady, timeout: 600_000 }, () => {
  const film = readFileSync(path.join(kit, "library-film.html"), "utf8").replace(/\r\n?/g, "\n");
  const start = film.indexOf("const FILM = {"), end = film.indexOf("\n};", start) + 3;
  const scene = film.slice(0, start) + `const FILM = {
  width: 960, height: 540, end: 6,
  brand: "Split Windows", address: "split.example",
  shots: [
    { scene: "title", title: "Split any window" },
    { scene: "device", img: "shot.png", title: "Panes side by side", caption: "One window" },
    { scene: "gallery", title: "Every layout you keep", items: [{ img: "shot.png" }, { img: "tall.png" }] },
    { scene: "end", tagline: "Split Windows", cta: "Get it free" },
  ],
};` + film.slice(end);
  const stills = [];
  for (const three of [true, false]) {
    const dir = path.join(tmp, three ? "three-d" : "three-d-flat");
    mkdirSync(dir, { recursive: true });
    for (const file of ["motion.js", "fonts.js", ...(three ? ["three.min.js"] : [])]) cpSync(path.join(kit, file), path.join(dir, file));
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x600", "-frames:v", "1", path.join(dir, "shot.png")]);
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=400x900", "-frames:v", "1", path.join(dir, "tall.png")]);
    writeFileSync(path.join(dir, "scene.html"), scene);
    const size = ["--duration", "6", "--width", "960", "--height", "540"];
    const gate = kitScript("check-scene.mjs", [path.join(dir, "scene.html"), ...size]);
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
    const shot = kitScript("review-scene.mjs", [path.join(dir, "scene.html"), ...size, "--at", "1.9", "--grid", "1x1"], { cwd: dir });
    assert.equal(shot.status, 0, shot.stdout + shot.stderr);
    stills.push(readFileSync(path.join(dir, "review", "f-1_9.png")));
  }
  assert.notDeepEqual(stills[0], stills[1], "with three.js beside it the device shot is drawn in 3D");
});

// ---- capture-apk.mjs: words on an app screen -> the card that holds them

test("an app screen is read from its uiautomator dump, and a phrase crops its own card", async () => {
  const { parseUiDump, findNode, cardAround } = await import("../assets/capture-apk.mjs");
  const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" clickable="false" bounds="[0,0][1080,2400]">
  <node index="0" text="" resource-id="app:id/list" class="androidx.recyclerview.widget.RecyclerView" scrollable="true" clickable="false" bounds="[0,200][1080,2200]">
    <node index="0" text="" resource-id="app:id/card" class="android.view.ViewGroup" clickable="true" bounds="[40,240][1040,700]">
      <node index="0" text="Facebook Boosts" class="android.widget.TextView" clickable="false" bounds="[80,280][600,340]" />
      <node index="1" text="Starting rate PHP 25.16 per 1k" class="android.widget.TextView" clickable="false" bounds="[80,560][900,620]" />
    </node>
    <node index="1" text="" resource-id="app:id/card" class="android.view.ViewGroup" clickable="true" bounds="[40,740][1040,1200]">
      <node index="0" text="Instagram &amp; TikTok" class="android.widget.TextView" clickable="false" bounds="[80,780][700,840]" />
    </node>
  </node>
  <node index="1" text="&#128230;, Orders" content-desc="Orders" class="android.widget.Button" clickable="true" bounds="[300,2250][500,2400]" />
</node></hierarchy>`;
  const nodes = parseUiDump(xml);
  assert.equal(nodes.length, 8);
  const facebook = findNode(nodes, "facebook boosts");
  assert.equal(facebook.text, "Facebook Boosts");
  assert.equal(nodes[facebook.parent].id, "app:id/card");
  assert.equal(findNode(nodes, "Instagram & TikTok").box.y, 780, "entities are decoded");
  assert.equal(findNode(nodes, "orders").desc, "Orders", "content-desc counts as words");
  assert.equal(findNode(nodes, "📦, Orders").desc, "Orders", "emoji written as numeric references are decoded");
  assert.equal(findNode(nodes, "Twitter"), null);
  // The crop is the card, not the line and not the whole list.
  assert.deepEqual(cardAround(nodes, findNode(nodes, "Starting rate"), [1080, 2400]), { x: 40, y: 240, w: 1000, h: 460 });
});

// ---- capture-desktop.mjs: words in a window -> the panel that holds them

test("a desktop control is found by its words, a click needs the exact name, and a phrase crops its panel", async () => {
  const { findControl, panelAround } = await import("../assets/capture-desktop.mjs");
  const win = { x: 100, y: 50, w: 1600, h: 900 };
  const box = (x, y, w, h) => ({ x, y, w, h });
  const nodes = [
    { name: "Hormachuelos", type: "Window", parent: -1, box: box(100, 50, 1600, 900) },
    { name: "", type: "Pane", parent: 0, box: box(100, 90, 1600, 860) },
    { name: "Settings", type: "Pane", parent: 1, box: box(500, 150, 900, 500) },
    { name: "Model", type: "Text", parent: 2, box: box(540, 200, 120, 30) },
    { name: "Clear formatting (Ctrl+Space)", type: "Button", parent: 1, box: box(120, 60, 30, 30) },
    { name: "Bold (Ctrl+B)", type: "Button", parent: 1, box: box(160, 60, 30, 30) },
    { name: "Formatting", type: "Button", parent: 1, box: box(3000, 60, 30, 30), off: true },
    { name: "Ln 3, Col 1", type: "Text", parent: 1, box: box(110, 920, 90, 20) },
    { name: "", type: "List", parent: 1, box: box(500, 660, 1150, 290) },
    { name: "Themes", type: "ListItem", parent: 8, box: box(500, 700, 1150, 90) },
  ];
  assert.equal(findControl(nodes, "model", win).name, "Model");
  // A hidden control, or one outside the window, is never picked - a click there lands on another program.
  assert.equal(findControl(nodes, "Formatting", win).name, "Clear formatting (Ctrl+Space)", "a find may take the nearest holder");
  assert.equal(findControl(nodes, "Formatting", win, { exact: true }), null, "a click may not");
  assert.equal(findControl(nodes, "Bold", win, { exact: true }).name, "Bold (Ctrl+B)", "the shortcut hint is not part of the name");
  // The crop is the settings pane, in window pixels.
  assert.deepEqual(panelAround(nodes, findControl(nodes, "Model", win), win), { x: 400, y: 100, w: 900, h: 500 });
  // A row of a list is its own card - not the whole list, which runs off the window here.
  assert.deepEqual(panelAround(nodes, findControl(nodes, "Themes", win), win), { x: 400, y: 650, w: 1150, h: 90 });
  // A lone status line becomes a band across the window.
  const band = panelAround(nodes, findControl(nodes, "Ln 3", win), win);
  assert.equal(band.x, 0); assert.equal(band.w, 1600);
  assert.ok(band.y < 870 && band.y + band.h <= 900);
});

// ---- check-scene.mjs: the same moment twice must paint the same picture

test("the scene gate fails a seek that carries state, and passes a pure one", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "determinism");
  mkdirSync(dir, { recursive: true });
  const pure = path.join(dir, "pure.html");
  writeFileSync(pure, sweepScene());
  const ok = kitScript("check-scene.mjs", [pure, "--duration", "3", "--width", "540", "--height", "540"]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // Each seek pushes the bar further: going back to a moment shows it somewhere else.
  const drifting = path.join(dir, "drift.html");
  writeFileSync(drifting, sweepScene().replace('window.seek = (t) => {', 'let pushed = 0;\nwindow.seek = (t) => {\n  pushed += 40;')
    .replace('"translateX(" + (t * 140).toFixed(2) + "px)"', '"translateX(" + (pushed % 400) + "px)"'));
  const bad = kitScript("check-scene.mjs", [drifting, "--duration", "3", "--width", "540", "--height", "540"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout + bad.stderr, /paints differently the second time/);
});

test("the look check fails words cut off by the frame, and asks for the brand big at the end", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "look");
  mkdirSync(dir, { recursive: true });
  const args = (file, brand) => [file, "--duration", "3", "--width", "540", "--height", "540", "--brand", brand];
  // One line far too wide for the frame, held the whole film.
  const wide = path.join(dir, "wide.html");
  writeFileSync(wide, sweepScene("Panes").replace("#t{position:absolute;left:40px;top:160px;font-size:26px;width:460px}", "#t{position:absolute;left:40px;top:160px;font-size:120px;white-space:nowrap}")
    .replace("<div id=\"t\">Panes</div>", "<div id=\"t\">Panes side by side</div>"));
  const cut = kitScript("check-scene.mjs", args(wide, "Panes"));
  assert.equal(cut.status, 1, cut.stdout + cut.stderr);
  assert.match(cut.stdout + cut.stderr, /words cut off by the frame edge at 0\.\ds: "Panes side by side"/);
  // Fits, but the brand is only 16px (the bar is 4% of 540): warned, not failed. At 60px it passes clean.
  const small = path.join(dir, "small-brand.html");
  writeFileSync(small, sweepScene("Panes").replace("font-size:26px;width:460px", "font-size:16px;width:460px"));
  const warned = kitScript("check-scene.mjs", args(small, "Panes"));
  assert.equal(warned.status, 0, warned.stdout + warned.stderr);
  assert.match(warned.stdout, /does not show "Panes" big/);
  const shown = path.join(dir, "big-brand.html");
  writeFileSync(shown, sweepScene("Panes").replace("font-size:26px;width:460px", "font-size:60px;width:460px"));
  const clean = kitScript("check-scene.mjs", args(shown, "Panes"));
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.doesNotMatch(clean.stdout, /does not show/);
});

test("the look check fails words under a phone app's buttons in a vertical film, and only there", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "safe-zone");
  mkdirSync(dir, { recursive: true });
  const gate = (top, w, h) => {
    const file = path.join(dir, `at-${top}-${w}.html`);
    writeFileSync(file, sweepScene("Panes").replace("width:540px;height:540px", `width:${w}px;height:${h}px`).replace("left:40px;top:160px", `left:40px;top:${top}px`));
    return kitScript("check-scene.mjs", [file, "--duration", "3", "--width", String(w), "--height", String(h)]);
  };
  // 880 of 960: in the bottom band, where the caption and music bar sit.
  const low = gate(880, 540, 960);
  assert.equal(low.status, 1, low.stdout + low.stderr);
  assert.match(low.stdout + low.stderr, /words under the app's buttons at 0\.\ds: "Panes"/);
  const middle = gate(400, 540, 960);
  assert.equal(middle.status, 0, middle.stdout + middle.stderr);
  assert.doesNotMatch(gate(480, 960, 540).stdout, /under the app's buttons/, "a landscape film has no app buttons on it");
});

// ---- motion blur and the kinetic film's pace

test("motion blur smears the fastest frame at a cut, never blends across it, and leaves slow frames sharp", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "blur");
  mkdirSync(dir, { recursive: true });
  // A cut at 0.48s from white to black, off the frame grid so frame 14's open
  // shutter would reach past it; a bar racing at 900px/s; the shutter shut (0)
  // except from 0.4s to 0.6s around the cut (speed 1).
  const scene = (blur) => `<!doctype html><html><head><style>
    html,body{margin:0;background:#000}
    #stage{position:relative;width:540px;height:540px;overflow:hidden;background:#fff}
    #bar{position:absolute;left:0;top:200px;width:60px;height:100px;background:#000}
  </style></head><body><div id="stage"><div id="bar"></div></div><script>
  window.SFX = [];
  window.ready = Promise.resolve();
  ${blur ? "window.motionBlur = { samples: 8, shutter: 0, cuts: [0.48], speed: (t) => (t >= 0.4 && t < 0.6 ? 1 : 0) };" : ""}
  window.seek = (t) => {
    const after = t >= 0.48;
    document.getElementById("stage").style.background = after ? "#000" : "#fff";
    const bar = document.getElementById("bar");
    bar.style.background = after ? "#fff" : "#000";
    bar.style.transform = "translateX(" + (20 + 900 * (after ? t - 0.48 : t)).toFixed(2) + "px)";
  };
  </script></body></html>`;
  const render = (name, blur) => {
    const file = path.join(dir, `${name}.mp4`);
    writeFileSync(path.join(dir, `${name}.html`), scene(blur));
    const result = kitScript("render-video.mjs", [path.join(dir, `${name}.html`), "--out", file, "--width", "540", "--height", "540", "--duration", "1", "--fps", "30"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return { file, stdout: result.stdout };
  };
  // Grey pixels along the bar's row (a smear), and the mean of a row above it (the ground).
  const look = (file, n) => {
    const raw = run("ffmpeg", ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${n}),format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 24 }).stdout;
    const row = (y) => [...raw.subarray(y * 540, (y + 1) * 540)];
    return { smear: row(250).filter((v) => v > 40 && v < 215).length, ground: row(50).reduce((a, b) => a + b, 0) / 540 };
  };
  const blurred = render("blur", true);
  assert.match(blurred.stdout, /motion blur: up to 8 sub-frames a frame/);
  assert.equal(frameCount(blurred.file), 30);
  assert.equal(sizeOf(blurred.file), "540,540,30/1");
  const atCut = look(blurred.file, 15);
  assert.ok(atCut.smear > 20, `the frame at the cut is sharp: ${atCut.smear} grey pixels`);
  assert.ok(atCut.ground < 15, `the frame at the cut blends in the shot before it: ground ${atCut.ground}`);
  assert.ok(look(blurred.file, 14).ground > 240, "the last frame before the cut blends in the next shot");
  assert.ok(look(blurred.file, 5).smear < 6, "a frame with the shutter shut is smeared");
  // Without window.motionBlur the same frame is sharp.
  const sharp = render("sharp", false);
  assert.doesNotMatch(sharp.stdout, /motion blur/);
  assert.ok(look(sharp.file, 15).smear < 6);
});

test("render-video encodes past 1080p at H.264 Level 5.2, and refuses past 4K at 60 fps", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "level");
  mkdirSync(dir, { recursive: true });
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, `<!doctype html><html><body style="margin:0;background:#222"><script>
  window.SFX = []; window.ready = Promise.resolve();
  window.seek = (t) => { document.body.style.background = "rgb(" + Math.round(40 + 400 * t) + ",60,90)"; };
  </script></body></html>`);
  const render = (width, height, fps, name) => kitScript("render-video.mjs", [scene, "--out", path.join(dir, `${name}.mp4`), "--width", String(width), "--height", String(height), "--duration", "0.2", "--fps", String(fps), "--workers", "1"]);
  const big = render(2560, 1440, 30, "big");
  assert.equal(big.status, 0, big.stdout + big.stderr);
  const level = run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=level", "-of", "default=nw=1:nk=1", path.join(dir, "big.mp4")], { encoding: "utf8" }).stdout.trim();
  assert.equal(level, "52");
  const past = render(4096, 2304, 60, "past");
  assert.notEqual(past.status, 0);
  assert.match(past.stdout + past.stderr, /past H\.264 Level 5\.2/);
});

test("a cutout takes away the backdrop flooded in from the border, and keeps the product's own white", () => {
  const w = 12, h = 12, data = new Uint8ClampedArray(w * h * 4).fill(255);
  const paint = (x, y, [r, g, b]) => data.set([r, g, b, 255], (y * w + x) * 4);
  for (let y = 3; y < 9; y++) for (let x = 3; x < 9; x++) paint(x, y, [220, 30, 40]);
  paint(5, 5, [255, 255, 255]); // a white logo inside the product
  const cleared = M.knockout({ data, width: w, height: h });
  const alpha = (x, y) => data[(y * w + x) * 4 + 3];
  assert.equal(alpha(0, 0), 0, "the backdrop goes");
  assert.equal(alpha(5, 5), 255, "white inside the product stays");
  assert.ok(alpha(3, 3) > 0 && alpha(6, 6) === 255, "the product stays");
  assert.ok(Math.abs(cleared - 108 / 144) < 1e-9);
});

test("the kinetic showreel blocks pass the scene gate: cutout, split-flap, clip grid, reply box, circle wipe", { skip: !browserReady || !ffmpegOk, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "showreel");
  mkdirSync(path.join(dir, "shots"), { recursive: true });
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=white:s=600x400,format=rgb24,geq=r='if(lt(((X-300)/200)^2+((Y-200)/90)^2\\,1)\\,30\\,255)':g='if(lt(((X-300)/200)^2+((Y-200)/90)^2\\,1)\\,60\\,255)':b='if(lt(((X-300)/200)^2+((Y-200)/90)^2\\,1)\\,200\\,255)'", "-frames:v", "1", path.join(dir, "shots", "shoe.png")]);
  for (const name of ["a", "b"]) run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=320x200:r=30`, "-t", "2", "-pix_fmt", "yuv420p", path.join(dir, "shots", `${name}.mp4`)]);
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  const start = template.indexOf("const FILM = {"), end = template.indexOf("\n};", start) + 3;
  const film = `const FILM = {
  width: 540, height: 960, end: 8,
  brand: "SPLIT", address: "split.example",
  shots: [
    { layout: "cutout", img: "shots/shoe.png", title: "Split" },
    { layout: "stat", count: 560, flap: true, caption: "Panes" },
    { layout: "reel", clips: ["shots/a.mp4", "shots/b.mp4"], title: "Made with Split", accent: "Split" },
    { layout: "compose", title: "Your window", prompt: "@split tile my windows on split.example", handle: "@split", in: "circle" },
    { layout: "end", tagline: "Split any window" },
  ],
};`;
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, template.slice(0, start) + film + template.slice(end));
  const gate = kitScript("check-scene.mjs", [scene, "--duration", "8", "--width", "540", "--height", "960"]);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
});

test("the kinetic film blocks pass the scene gate: strike, graph, progress, chain, notes, hero, fly, rewind, the press on the drop", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "film-blocks");
  mkdirSync(dir, { recursive: true });
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  const start = template.indexOf("const FILM = {"), end = template.indexOf("\n};", start) + 3;
  const film = `const FILM = {
  width: 540, height: 960, end: 24, pace: "film",
  brand: "SPLIT", address: "split.example",
  cuts: [0, 0.8, 4.4, 6.4, 8.2, 10.4, 13.2, 15, 17, 19.4, 21],
  drop: 15,
  shots: [
    { layout: "word", title: "Ship" },
    { layout: "strike", words: ["Timelines.", "Plugins.", "Render farms."] },
    { layout: "graph", points: [2, 3, 5, 4, 9, 14], count: 14, suffix: "x", caption: "Faster renders" },
    { layout: "progress", title: "Rendered here", label: "Rendering" },
    { layout: "chain", words: ["Brief", "Code", "Film"] },
    { layout: "notes", words: ["Hotter orange", "Cut the intro", "More punch"] },
    { layout: "compose", title: "Your window", prompt: "@split tile my windows on split.example", handle: "@split" },
    { layout: "hero", kicker: "Made with", title: "SPLIT", caption: "in one window" },
    { layout: "fly", words: ["Camera", "flies", "through", "type."] },
    { layout: "rewind" },
    { layout: "end", tagline: "Split any window" },
  ],
};`;
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, template.slice(0, start) + film + template.slice(end));
  const gate = kitScript("check-scene.mjs", [scene, "--duration", "24", "--width", "540", "--height", "960"]);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
});

test("FILM.cut crosses the cuts of every template with a panel that covers the frame on the cut, and a typo fails", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "cover-cuts");
  mkdirSync(path.join(dir, "shots"), { recursive: true });
  // Seeks each cut a panel crosses: on the cut it covers the frame; mid-shot it is gone.
  const probe = path.join(kitWithBrowser(), "probe-cuts.mjs");
  writeFileSync(probe, `import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
const browser = await chromium.launch({ executablePath: ${JSON.stringify(["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome"].find((p) => existsSync(p)))}, args: ["--allow-file-access-from-files"] });
const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(pathToFileURL(process.argv[2]).href);
const cuts = await page.evaluate(async () => {
  await window.ready;
  const times = typeof CUTS !== "undefined" ? CUTS : SHOTS.map((s) => s.t0);
  const layer = document.querySelector(".cover-cut"), panel = layer.firstElementChild, stage = layer.parentElement.getBoundingClientRect();
  return times.map((c, i) => ({ c, i, kind: cover.kinds[i] })).filter((x) => x.kind !== "cut").map(({ c, i, kind }) => {
    window.seek(c);
    const r = panel.getBoundingClientRect(), shown = getComputedStyle(layer).display !== "none";
    const covers = shown && getComputedStyle(panel).opacity === "1" && r.left <= stage.left + 1 && r.right >= stage.right - 1;
    window.seek(c + Math.min(0.5, ((times[i + 1] ?? c + 1) - c) / 2));
    return { kind, covers, gone: getComputedStyle(layer).display === "none" };
  });
}).catch((e) => e.message);
console.log(JSON.stringify({ cuts, errors }));
await browser.close();
`);
  const withCut = (file, cut) => {
    const html = readFileSync(path.join(kit, file), "utf8");
    for (const name of new Set(html.slice(html.indexOf("const FILM = {"), html.indexOf("\n};", html.indexOf("const FILM = {"))).match(/shots\/[\w.-]+\.png/g) ?? [])) {
      if (!existsSync(path.join(dir, name))) run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=0x2050c0:s=800x500", "-frames:v", "1", path.join(dir, name)]);
    }
    const scene = path.join(dir, `${file.replace(".html", "")}-${cut.length}.html`);
    writeFileSync(scene, html.replace("const FILM = {", `const FILM = {\n  cut: ${JSON.stringify(cut)},`));
    const out = kitScript("probe-cuts.mjs", [scene]);
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  for (const file of ["kinetic-promo.html", "story-promo.html", "site-promo.html", "darklight-promo.html"]) {
    const { cuts, errors } = withCut(file, ["wipe", "flash", "iris"]);
    assert.deepEqual(errors, [], file);
    assert.ok(Array.isArray(cuts) && cuts.length >= 2, `${file}: ${JSON.stringify(cuts)}`);
    assert.deepEqual(new Set(cuts.map((x) => x.kind)), new Set(["wipe", "flash", "iris"]), file);
    for (const x of cuts) assert.ok(x.covers && x.gone, `${file}: ${JSON.stringify(x)}`);
  }
  const typo = withCut("story-promo.html", ["wpie"]);
  assert.match(typo.errors.join(" "), /unknown cut "wpie"/);
});

test("the kinetic window shows the screen through the word, then pushes in until the screen fills the frame", { skip: !browserReady || !ffmpegOk, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "window");
  mkdirSync(path.join(dir, "shots"), { recursive: true });
  // A solid blue screen: the share of blue in a frame is how much of the screen shows.
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=0x2050c0:s=800x500", "-frames:v", "1", path.join(dir, "shots", "screen.png")]);
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x200:r=30", "-t", "2", "-pix_fmt", "yuv420p", path.join(dir, "shots", "clip.mp4")]);
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  const start = template.indexOf("const FILM = {"), end = template.indexOf("\n};", start) + 3;
  const scene = (w, h) => {
    const file = path.join(dir, `scene-${w}.html`);
    writeFileSync(file, template.slice(0, start) + `const FILM = {
  width: ${w}, height: ${h}, end: 8, brand: "SPLIT", address: "split.example", cuts: [0, 2, 4, 6],
  shots: [
    { layout: "word", title: "Meet" },
    { layout: "window", title: "SPLIT", img: "shots/screen.png" },
    { layout: "window", title: "PANES", img: "shots/clip.mp4" },
    { layout: "end", tagline: "Split any window" },
  ],
};` + template.slice(end));
    return file;
  };
  for (const [w, h] of [[540, 960], [960, 540]]) {
    const gate = kitScript("check-scene.mjs", [scene(w, h), "--duration", "8", "--width", String(w), "--height", String(h)]);
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  }
  const shot = kitScript("render-video.mjs", [scene(540, 960), "--stills", "3,3.98", "--width", "540", "--height", "960"], { cwd: dir });
  assert.equal(shot.status, 0, shot.stdout + shot.stderr);
  const blue = (t) => {
    const raw = run("ffmpeg", ["-v", "error", "-i", path.join(dir, "stills", `scene-540-${t}.png`), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 1 << 26 }).stdout;
    let n = 0;
    for (let k = 0; k < raw.length; k += 3) if (raw[k + 2] > 150 && raw[k] < 90) n++;
    return n / (raw.length / 3);
  };
  const landed = blue(3), pushed = blue(3.98);
  assert.ok(landed > 0.02 && landed < 0.4, `landed, the screen shows only through the letters (${landed.toFixed(3)})`);
  assert.ok(pushed > 0.9, `at the end of the push the screen fills the frame (${pushed.toFixed(3)})`);
});

test("voiceover captions light each word as vo.js says it is spoken, inside the phone's safe area", { skip: !browserReady || !ffmpegOk, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "captions");
  mkdirSync(dir, { recursive: true });
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  const start = template.indexOf("const FILM = {"), end = template.indexOf("\n};", start) + 3;
  const scene = (name, extra = "") => {
    const file = path.join(dir, `${name}.html`);
    writeFileSync(file, template.slice(0, start) + `const FILM = {
  width: 540, height: 960, end: 6, brand: "SPLIT", address: "split.example", cuts: [0, 3],${extra}
  shots: [{ layout: "word", title: "Meet", vo: "Ship your site fast." }, { layout: "end", tagline: "Split any window" }],
};` + template.slice(end));
    return file;
  };
  // Before make-voice runs there is no vo.js: the words are spread, and the gate (safe area included) passes.
  const gate = kitScript("check-scene.mjs", [scene("spread"), "--duration", "6", "--width", "540", "--height", "960"]);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  // "site" said from 1.0s to 1.6s: lit (the accent behind it) then, and nothing lit before the line.
  writeFileSync(path.join(dir, "vo.js"), `window.VO_WORDS = ${JSON.stringify([{ text: "Ship your site fast.", start: 0.5,
    words: [{ w: "Ship", t: 0.5, d: 0.2 }, { w: "your", t: 0.75, d: 0.2 }, { w: "site", t: 1, d: 0.6 }, { w: "fast", t: 1.7, d: 0.4 }] }])};\n`);
  const lit = (name, t) => {
    const shot = kitScript("render-video.mjs", [path.join(dir, `${name}.html`), "--stills", String(t), "--width", "540", "--height", "960"], { cwd: dir });
    assert.equal(shot.status, 0, shot.stdout + shot.stderr);
    // The caption band (around 70% down), counting the accent's red.
    const raw = run("ffmpeg", ["-v", "error", "-i", path.join(dir, "stills", `${name}-${t}.png`), "-vf", "crop=540:120:0:612", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 1 << 24 }).stdout;
    let n = 0;
    for (let k = 0; k < raw.length; k += 3) if (raw[k] > 200 && raw[k + 1] < 100 && raw[k + 2] < 100) n++;
    return n;
  };
  scene("timed");
  assert.equal(lit("timed", 0.2), 0, "no caption before the line");
  assert.ok(lit("timed", 1.3) > 300, "the word being said is lit");
  scene("off", ` captions: false,`);
  assert.equal(lit("off", 1.3), 0, "captions: false leaves them out");
});

test("text glow: one filter on each light line, its halo in the ground's hue; dark text, pills, ghost text and fine print stay plain", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(tmp, "glow");
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(kit, "motion.js"), path.join(dir, "motion.js"));
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#000;color:#fff;font:700 40px Arial,sans-serif}
#stage{position:absolute;left:0;top:0;width:540px;height:540px;overflow:hidden;background:#000}
.p{position:absolute;left:0;right:0;height:108px}
#red{top:108px;background:#5a0d0d}
#lav{top:216px;background:#e9e0fb;color:#2a1a52}
#box{top:324px}
#gh{top:432px}
.t{position:absolute;left:30px;top:30px}
.fine{position:absolute;left:330px;top:40px;font-size:8px}
.pill{position:absolute;left:30px;top:20px;background:#333;border-radius:20px;padding:4px 14px}
.ghost{position:absolute;left:30px;top:20px;color:rgba(255,255,255,.06)}
#tight{position:absolute;left:280px;top:20px;overflow:hidden}
</style></head><body><div id="stage">
<div class="p" id="blk"><div class="t" id="word"></div><div class="fine" id="fine">fine print</div></div>
<div class="p" id="red"><div class="t" id="onred">On red</div></div>
<div class="p" id="lav"><div class="t" id="onlav">On lavender</div></div>
<div class="p" id="box"><div class="pill" id="pill">In a pill</div></div>
<div class="p" id="gh"><div class="ghost" id="ghost">GHOST</div><div id="tight"><div id="intight">Tight</div></div></div>
</div><script src="motion.js"></script><script>
const $ = (id) => document.getElementById(id);
for (const ch of "Split") { const s = document.createElement("span"); s.style.display = "inline-block"; s.textContent = ch; $("word").appendChild(s); }
// The template blurs a line in over its first second: the glow is added to that blur, never in its place.
// It also wipes the word under a mask for a moment the 0.25s read never lands on.
window.seek = (t) => {
  $("onred").style.filter = t < 1 ? "blur(" + ((1 - t) * 4).toFixed(2) + "px)" : "none";
  $("word").style.maskImage = t >= 0.3 && t < 0.45 ? "linear-gradient(90deg,#000 50%,transparent)" : "";
};
window.ready = (async () => {
  await document.fonts.ready;
  M.textGlow($("stage"), 2);
  const fail = (m) => { throw new Error("glow: " + m); };
  const shadows = (id) => [...$(id).style.filter.matchAll(/drop-shadow\\(rgba?\\(([^)]*)\\)/g)].map((m) => m[1].split(",").map(Number));
  // A split word glows as one line: one filter on the word, none on its letters.
  if (shadows("word").length !== 3) fail("the split word has no glow: " + $("word").style.filter);
  if ([...$("word").children].some((s) => s.style.filter)) fail("a letter carries its own glow");
  const [, black] = shadows("word");
  if (Math.max(...black.slice(0, 3)) - Math.min(...black.slice(0, 3)) > 12) fail("white on black is not a white halo: " + black);
  const [, red] = shadows("onred");
  if (!red || !(red[0] > red[1] + 60 && red[0] > red[2] + 60)) fail("the halo on dark red is not red: " + $("onred").style.filter);
  if (!$("onred").style.filter.startsWith("blur(")) fail("the template's blur was replaced: " + $("onred").style.filter);
  // In a clip with no ground of its own, tight round the letters, a glow could only end in a hard box.
  for (const id of ["onlav", "pill", "ghost", "fine", "intight"]) if ($(id).style.filter) fail(id + " glows: " + $(id).style.filter);
  window.seek(0.4);
  if ($("word").style.filter) fail("the masked word kept its glow, cut at its box: " + $("word").style.filter);
  window.seek(1.5);
  if (shadows("word").length !== 3) fail("the word did not get its glow back after the mask: " + $("word").style.filter);
  // Seek after seek, the glow stays three shadows (a chain that grew each frame stalled the render).
  for (let k = 0; k < 40; k++) window.seek((k % 8) / 4);
  window.seek(1.5);
  if (shadows("onred").length !== 3 || $("onred").style.filter.includes("blur")) fail("the glow did not hold after seeks: " + $("onred").style.filter);
  window.seek(0);
})();
</script></body></html>`);
  const result = kitScript("check-scene.mjs", [scene, "--duration", "2", "--width", "540", "--height", "540"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("backdrops: the user's pictures and clips go soft behind every shot with none of its own, never one twice in a row", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "backdrops");
  mkdirSync(path.join(dir, "media"), { recursive: true });
  mkdirSync(path.join(dir, "shots"), { recursive: true });
  const still = (file, source) => assert.equal(run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", source, "-frames:v", "1", file]).status, 0);
  still(path.join(dir, "media", "white.png"), "color=c=white:s=320x480");
  still(path.join(dir, "media", "busy.png"), "testsrc2=s=320x480");
  still(path.join(dir, "shots", "home.png"), "testsrc2=s=480x320");
  makeVideo(path.join(dir, "media", "clip.mp4"), { audio: false, seconds: 3 });
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  const start = template.indexOf("const FILM = {"), end = template.indexOf("\n};", start) + 3;
  const film = `const FILM = {
  width: 540, height: 960, end: 5, pace: "film",
  brand: "SPLIT", address: "split.example",
  media: ["media/white.png", "media/busy.png", "media/clip.mp4", "notes.txt"],
  shots: [
    { layout: "word", title: "Open" }, { layout: "word", title: "Split" }, { layout: "tilt", img: "shots/home.png", title: "Panes" },
    { layout: "stat", big: "3", count: 3, caption: "Panes" }, { layout: "word", title: "Broadcast", bg: false }, { layout: "end", tagline: "Split any window", bg: "media/white.png" },
  ],
};`;
  // Where each file landed, read in the page once it is built.
  const probe = `<script>window.ready = window.ready.then(() => {
  const at = [...document.querySelectorAll(".shot")].map((s) => s.querySelector("[data-media]")?.dataset.media ?? null);
  const fail = (m) => { throw new Error("backdrops: " + m + " " + JSON.stringify(at)); };
  if (!at[0] || !at[1] || !at[3]) fail("a shot with no picture of its own has no backdrop");
  if (at[2]) fail("the product's own screen got a backdrop");
  if (at[4]) fail("bg: false still has a backdrop");
  if (at[5] !== "media/white.png") fail("bg did not pin its file");
  if (at.includes("notes.txt")) fail("a file that is no picture was used");
  if (at.some((m, k) => m && m === at[k - 1])) fail("one file twice in a row");
});</script>`;
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, (template.slice(0, start) + film + template.slice(end)).replace("</body>", probe + "</body>"));
  const gate = kitScript("check-scene.mjs", [scene, "--duration", "5", "--width", "540", "--height", "960"]);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  // White words on a white picture: the picture is toned down under them, so they still read.
  const stills = kitScript("render-video.mjs", [scene, "--stills", "4.6", "--width", "540", "--height", "960"], { cwd: dir });
  assert.equal(stills.status, 0, stills.stdout + stills.stderr);
  const gray = run("ffmpeg", ["-v", "error", "-i", path.join(dir, "stills", "scene-4.6.png"), "-vf", "format=gray", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 24 }).stdout;
  const sorted = [...gray].sort((a, b) => a - b), ground = sorted[Math.floor(sorted.length / 2)];
  assert.ok(ground < 120, `the white picture under the end card's white words is not toned down: median grey ${ground}`);
});

test("the kinetic template at pace film passes the scene gate: whips, zooms and flips stay a pure function of time", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "film-pace");
  mkdirSync(dir, { recursive: true });
  const template = readFileSync(path.join(kit, "kinetic-promo.html"), "utf8");
  const start = template.indexOf("const FILM = {"), end = template.indexOf("\n};", start) + 3;
  const film = `const FILM = {
  width: 540, height: 960, end: 5, pace: "film",
  brand: "SPLIT", address: "split.example",
  shots: [
    { layout: "word", title: "Open" }, { layout: "word", title: "Split" }, { layout: "word", title: "Panes" },
    { layout: "stat", big: "3", count: 3, caption: "Panes" }, { layout: "word", title: "Broadcast" }, { layout: "end", tagline: "Split any window" },
  ],
};`;
  const scene = path.join(dir, "scene.html");
  writeFileSync(scene, template.slice(0, start) + film + template.slice(end));
  const gate = kitScript("check-scene.mjs", [scene, "--duration", "5", "--width", "540", "--height", "960"]);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  // A light palette: the second phrase sits on the ink ground (#111), and its
  // word must not take the ink too - it did, and the shot was a blank frame.
  const light = path.join(dir, "light.html");
  writeFileSync(light, template.slice(0, start) + film.replace('pace: "film",', 'pace: "film", palette: { bg: "#ffffff", ink: "#111111", accent: "#ff3b30" },') + template.slice(end));
  const stills = kitScript("render-video.mjs", [light, "--stills", "1.2,1.4", "--width", "540", "--height", "960"], { cwd: dir });
  assert.equal(stills.status, 0, stills.stdout + stills.stderr);
  for (const t of ["1.2", "1.4"]) {
    const gray = run("ffmpeg", ["-v", "error", "-i", path.join(dir, "stills", `light-${t}.png`), "-vf", "format=gray", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 24 }).stdout;
    let low = 255, high = 0;
    for (const v of gray) { low = Math.min(low, v); high = Math.max(high, v); }
    assert.ok(high - low > 100, `the word on the ink ground at ${t}s cannot be seen: grey ${low}-${high}`);
  }
});

test("a scene-gate failure names its shot and FILM entry, and the shot list is kept", { skip: !browserReady, timeout: 300_000 }, () => {
  const dir = path.join(kitWithBrowser(), "shot-named");
  mkdirSync(dir, { recursive: true });
  const scene = path.join(dir, "scene.html");
  // Shot 2's words run off the right edge from 1s on.
  writeFileSync(scene, `<!doctype html><html><head><style>
  html,body{margin:0;background:#101418}
  #stage{position:relative;width:540px;height:540px;overflow:hidden;background:#101418;font:700 40px system-ui;color:#fff}
  #w{position:absolute;top:200px;white-space:nowrap}
</style></head><body><div id="stage"><div id="w"></div></div>
<script>
const FILM = { shots: [{ layout: "word", title: "Inside" }, { layout: "word", title: "Sliced off the edge" }] };
const CUTS = [0, 1];
window.SFX = [];
window.ready = Promise.resolve();
window.seek = (t) => {
  const i = t >= 1 ? 1 : 0, w = document.getElementById("w");
  w.textContent = FILM.shots[i].title;
  w.style.left = (i ? 300 : 40) + t * 6 + "px";
  document.getElementById("stage").style.background = Math.floor(t * 4) % 2 ? "#141a20" : "#101418";
};
</script></body></html>`);
  const kept = path.join(dir, "shot-times.json");
  const gate = kitScript("check-scene.mjs", [scene, "--duration", "2", "--width", "540", "--height", "540", "--shots-out", kept]);
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stderr, /fail {2}words cut off by the frame edge at 1\.\ds \(shot 2, FILM\.shots\[1\], word "Sliced off the edge"\)/);
  assert.match(gate.stderr, /next {2}words cut off/);
  const plan = JSON.parse(readFileSync(kept, "utf8"));
  assert.deepEqual(plan.map((s) => [s.shot, s.t0, s.entry]), [[1, 0, "FILM.shots[0]"], [2, 1, "FILM.shots[1]"]]);
});
