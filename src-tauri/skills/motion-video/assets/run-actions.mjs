import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OPS = {
  click: ["x", "y"],
  dclick: ["x", "y"],
  hover: ["x", "y"],
  drag: ["x1", "y1", "x2", "y2"],
  scroll: ["x", "y", "n"],
  type: ["text"],
  key: ["keys"],
  wait: ["s"],
};
// A phone has no pointer to hover with, and no wheel to scroll.
const ADB_UNSUPPORTED = new Set(["hover"]);
const MAX_SHOTS = 12;
const MAX_STEPS = 200;

export function readActions(file) {
  if (!existsSync(file)) throw new Error(`no action script at ${file}`);
  return JSON.parse(readFileSync(file, "utf8"));
}

export function validateActions(doc, { inventory = null, size = null, backend = "desktop" } = {}) {
  const errors = [];
  if (!doc || !Array.isArray(doc.shots) || !doc.shots.length) return ["the script needs a non-empty shots array"];
  if (doc.shots.length > MAX_SHOTS) errors.push(`${doc.shots.length} shots - a take is one or two shots; split the film into takes (max ${MAX_SHOTS})`);
  const ids = new Set();
  const features = new Set((inventory?.features ?? []).map((f) => f.id));
  doc.shots.forEach((shot, s) => {
    const where = `shot ${shot.id ?? s + 1}`;
    if (typeof shot.id !== "string" || !/^[A-Za-z0-9_-]{1,24}$/.test(shot.id)) errors.push(`${where}: id must be 1-24 letters, digits, - or _`);
    else if (ids.has(shot.id)) errors.push(`${where}: id is used twice`);
    else ids.add(shot.id);
    if (!shot.feature) errors.push(`${where}: no feature - every shot shows one inventory feature`);
    else if (inventory && !features.has(shot.feature)) errors.push(`${where}: feature ${shot.feature} is not in the inventory`);
    if (!Array.isArray(shot.steps) || !shot.steps.length) { errors.push(`${where}: no steps`); return; }
    if (shot.steps.length > MAX_STEPS) errors.push(`${where}: ${shot.steps.length} steps (max ${MAX_STEPS})`);
    shot.steps.forEach((step, i) => {
      const at = `${where} step ${i + 1}`;
      const fields = OPS[step?.do];
      if (!fields) { errors.push(`${at}: unknown step "${step?.do}" - use ${Object.keys(OPS).join(", ")}`); return; }
      if (ADB_UNSUPPORTED.has(step.do) && backend === "adb") { errors.push(`${at}: "${step.do}" does not exist on a phone - tap or swipe instead`); return; }
      for (const field of fields) {
        const value = step[field];
        if (field === "text" || field === "keys") {
          if (typeof value !== "string" || !value) errors.push(`${at}: "${field}" must be text`);
        } else if (typeof value !== "number" || !Number.isFinite(value)) errors.push(`${at}: "${field}" must be a number`);
      }
      if (step.do === "type" && step.text?.length > 300) errors.push(`${at}: typed text over 300 characters`);
      if (step.do === "key" && !/^[A-Za-z0-9+ ]{1,40}$/.test(step.keys ?? "")) errors.push(`${at}: keys "${step.keys}" has characters a key press cannot use`);
      if (step.do === "wait" && (step.s < 0 || step.s > 30)) errors.push(`${at}: wait ${step.s}s is outside 0-30`);
      if ("zoom" in step && step.zoom !== false && !(typeof step.zoom === "number" && step.zoom >= 1 && step.zoom <= 3)) errors.push(`${at}: zoom must be 1-3, or false to keep the camera out`);
      if (size) {
        const [w, h] = size;
        for (const [xf, yf] of [["x", "y"], ["x1", "y1"], ["x2", "y2"]]) {
          if (xf in step && (step[xf] < 0 || step[xf] >= w)) errors.push(`${at}: ${xf}=${step[xf]} is outside the captured ${w}px width`);
          if (yf in step && (step[yf] < 0 || step[yf] >= h)) errors.push(`${at}: ${yf}=${step[yf]} is outside the captured ${h}px height`);
        }
      }
    });
  });
  return errors;
}

// The log is the film's timing: one JSON line per step, in epoch seconds.
export function logStep(logFile, entry) {
  appendFileSync(logFile, JSON.stringify({ t: Number((Date.now() / 1000).toFixed(3)), ...entry }) + "\n");
}

// adb arguments for one step (the phone's own input tools). Taps and swipes are
// in device pixels; text is escaped the way `input text` expects it.
export function adbArgs(step) {
  const r = (v) => Math.round(v);
  switch (step.do) {
    case "click": return [["shell", "input", "tap", r(step.x), r(step.y)]];
    case "dclick": return [["shell", "input", "tap", r(step.x), r(step.y)], ["shell", "input", "tap", r(step.x), r(step.y)]];
    case "drag": return [["shell", "input", "swipe", r(step.x1), r(step.y1), r(step.x2), r(step.y2), "400"]];
    case "scroll": {
      // A notch is a short swipe: down the screen for positive n, up for negative.
      const span = 240 * Math.abs(step.n);
      const y2 = step.n > 0 ? step.y - span : step.y + span;
      return [["shell", "input", "swipe", r(step.x), r(step.y), r(step.x), r(y2), "300"]];
    }
    case "type": return [["shell", "input", "text", step.text.replace(/ /g, "%s").replace(/[&|;<>()$`\\"'*?#~]/g, (c) => "\\" + c)]];
    case "key": return [["shell", "input", "keyevent", ADB_KEYS[step.keys.trim().toLowerCase()] ?? step.keys.toUpperCase().replace(/\s+/g, "_")]];
    case "wait": return [];
    default: return [];
  }
}
const ADB_KEYS = { back: "KEYCODE_BACK", home: "KEYCODE_HOME", enter: "KEYCODE_ENTER", recent: "KEYCODE_APP_SWITCH", menu: "KEYCODE_MENU" };

// Playwright's name for a key chord: "ctrl+shift+b" -> "Control+Shift+b".
export function webKeys(keys) {
  const names = { ctrl: "Control", control: "Control", alt: "Alt", shift: "Shift", cmd: "Meta", meta: "Meta", enter: "Enter", esc: "Escape", tab: "Tab", space: " " };
  return keys.split(/[+ ]+/).filter(Boolean).map((k) => {
    const lower = k.toLowerCase();
    if (names[lower]) return names[lower];
    return k.length === 1 ? k.toLowerCase() : k[0].toUpperCase() + k.slice(1).toLowerCase();
  }).join("+");
}

// Performs one step on a Playwright page. Coordinates are the viewport's CSS
// pixels, so they match the scene the film is cut from.
export async function webStep(page, step) {
  const glide = 0.35; // a visible, human-speed pointer move before each action
  switch (step.do) {
    case "click": await page.mouse.move(step.x, step.y, { steps: 18 }); await page.mouse.click(step.x, step.y); break;
    case "dclick": await page.mouse.move(step.x, step.y, { steps: 18 }); await page.mouse.dblclick(step.x, step.y); break;
    case "hover": await page.mouse.move(step.x, step.y, { steps: 18 }); break;
    case "drag":
      await page.mouse.move(step.x1, step.y1, { steps: 12 });
      await page.mouse.down();
      await page.mouse.move(step.x2, step.y2, { steps: 30 });
      await page.mouse.up();
      break;
    case "scroll": await page.mouse.move(step.x, step.y, { steps: 10 }); await page.mouse.wheel(0, step.n * 100); break;
    case "type": await page.keyboard.type(step.text, { delay: 70 }); break;
    case "key": await page.keyboard.press(webKeys(step.keys)); break;
    case "wait": break;
    default: throw new Error(`unknown step ${step.do}`);
  }
  if (step.do === "wait") await new Promise((resolve) => setTimeout(resolve, step.s * 1000));
  else await new Promise((resolve) => setTimeout(resolve, glide * 400));
}

// ---- CLI
const isMain = (() => {
  try { return fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? ""); } catch { return false; }
})();

if (isMain) {
  const argv = process.argv.slice(2);
  const opts = { dry: false };
  let file = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { file = arg; continue; }
    if (arg === "--dry") opts.dry = true;
    else opts[arg.slice(2)] = argv[++i];
  }
  const die = (message) => { console.error(message); process.exit(1); };
  if (!file || !opts.run) die("usage: node run-actions.mjs actions.json --run video/run-<id> --backend desktop|web|adb [--origin x,y] [--serial id] [--size WxH] [--inventory f] [--dry]");
  const backend = opts.backend ?? "desktop";
  const doc = readActions(file);
  const inventory = opts.inventory ? JSON.parse(readFileSync(opts.inventory, "utf8")) : null;
  const size = opts.size ? opts.size.split("x").map(Number) : null;
  const problems = validateActions(doc, { inventory, size, backend });
  if (problems.length) {
    console.error("run-actions: the script is not safe to perform:");
    for (const p of problems) console.error(`  fail  ${p}`);
    process.exit(1);
  }
  const shots = doc.shots.length, steps = doc.shots.reduce((n, s) => n + s.steps.length, 0);
  console.log(`run-actions: ${shots} shot(s), ${steps} step(s) - valid for ${backend}`);
  const run = path.resolve(opts.run);
  mkdirSync(run, { recursive: true });
  const logFile = path.join(run, "actions.log");

  if (backend !== "desktop" || opts.dry) {
    // Nothing is driven here: the script was valid, and the log shows what would run.
    for (const shot of doc.shots) {
      logStep(logFile, { do: "shot_start", shot: shot.id, dry: true });
      for (const step of shot.steps) logStep(logFile, { shot: shot.id, ...step, dry: true });
      logStep(logFile, { do: "shot_end", shot: shot.id, dry: true });
    }
    console.log(`run-actions: logged ${steps} step(s) to ${logFile}${backend !== "desktop" ? " (web and adb steps run inside record-take.mjs)" : ""}`);
    process.exit(0);
  }

  const python = opts.python ?? process.env.HM_PYTHON ?? "python";
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "desk-actions.py");
  const result = spawnSync(python, [script, path.resolve(file), "--origin", opts.origin ?? "0,0", "--log", logFile], { stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`run-actions: the desktop run stopped (exit ${result.status}). The take is not usable; record again.`);
    process.exit(result.status ?? 1);
  }
  console.log(`run-actions: performed ${steps} step(s), logged to ${logFile}`);
}
