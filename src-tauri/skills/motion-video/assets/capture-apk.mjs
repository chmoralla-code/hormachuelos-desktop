// capture-apk.mjs - the APK twin of capture-site.mjs: screens and crops of a
// real Android app, found by the app's own words through uiautomator, never
// by guessed coordinates.
//
//   node capture-apk.mjs --serial <id> --run video/run-<id> --name catalog
//   node capture-apk.mjs --serial <id> --run video/run-<id> --name pricing --tap "Services" --scroll-to "Starting rate" --find "Starting rate"
//   node capture-apk.mjs --serial <id> --run video/run-<id> --name home --inventory video/run-<id>/inventory.json
//
// Order of work: --tap (each, in order: tap the element showing those words,
// then wait), --scroll-to (swipe until the words are on screen, 8 swipes at
// most), then the capture: <name>.png is the whole screen, and every --find
// phrase (and each inventory feature's label) found on screen gets a crop of
// the card or row that holds it - <name>-<words>.png. Everything lands in
// <run>/shots/ and in shots/manifest.json, the same manifest capture-site.mjs
// writes, so a web and an app film are built the same way. Words not on the
// screen are listed as missing, never guessed.
//
// Needs adb (USB debugging on, or an emulator) and ffmpeg for the crops.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---- uiautomator dump -> a flat list of nodes with their parent index
export function parseUiDump(xml) {
  const nodes = [];
  const stack = [];
  const attr = (tag, name) => {
    const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
    return m ? m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      // uiautomator writes emoji as numeric references (the screen shows the emoji).
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec))) : "";
  };
  for (const m of xml.matchAll(/<node\b[^>]*?(\/?)>|<\/node>/g)) {
    if (m[0] === "</node>") { stack.pop(); continue; }
    const tag = m[0];
    const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attr(tag, "bounds"));
    const node = {
      index: nodes.length,
      parent: stack.length ? stack[stack.length - 1] : -1,
      text: attr(tag, "text"),
      desc: attr(tag, "content-desc"),
      id: attr(tag, "resource-id"),
      cls: attr(tag, "class"),
      clickable: attr(tag, "clickable") === "true",
      scrollable: attr(tag, "scrollable") === "true",
      box: b ? { x: +b[1], y: +b[2], w: +b[3] - +b[1], h: +b[4] - +b[2] } : { x: 0, y: 0, w: 0, h: 0 },
    };
    nodes.push(node);
    if (!m[1]) stack.push(node.index);
  }
  return nodes;
}

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

// The node whose own words hold the phrase: an exact match first, then the
// shortest text that contains it (the label itself, not a whole paragraph).
export function findNode(nodes, phrase) {
  const want = norm(phrase);
  if (!want) return null;
  const said = (n) => norm(n.text) || norm(n.desc);
  const shown = nodes.filter((n) => n.box.w > 0 && n.box.h > 0 && said(n));
  return shown.find((n) => said(n) === want)
    ?? shown.filter((n) => said(n).includes(want)).sort((a, b) => said(a).length - said(b).length)[0]
    ?? null;
}

// The card or row around a node: climb while the parent still fits well inside
// the screen, and stop at the first clickable or framed-size block.
export function cardAround(nodes, node, [screenW, screenH]) {
  let pick = node;
  for (let i = node.parent; i >= 0; i = nodes[i].parent) {
    const p = nodes[i];
    const wholeScreen = p.box.h > screenH * 0.8 || (p.box.w > screenW * 0.98 && p.box.h > screenH * 0.5);
    if (wholeScreen) break;
    pick = p;
    if ((p.clickable || p.box.h >= screenH * 0.12) && p.box.w >= screenW * 0.4) break;
  }
  // A lone line is too thin to show: pad it into a band.
  const box = { ...pick.box };
  if (box.h < screenH * 0.06) {
    const grow = Math.round(screenH * 0.03);
    box.y = Math.max(0, box.y - grow);
    box.h = Math.min(screenH - box.y, box.h + grow * 2);
    box.x = 0; box.w = screenW;
  }
  return box;
}

const center = (box) => [Math.round(box.x + box.w / 2), Math.round(box.y + box.h / 2)];
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "screen";

// ---- CLI
const isMain = (() => { try { return fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? ""); } catch { return false; } })();
if (isMain) {
  const die = (message) => { console.error(message); process.exit(1); };
  const argv = process.argv.slice(2);
  const opts = { find: [], tap: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
    const key = arg.slice(2);
    const value = argv[++i];
    if (key === "find" || key === "tap") opts[key].push(value);
    else opts[key] = value;
  }
  if (!opts.serial || !opts.run || !opts.name) die("usage: node capture-apk.mjs --serial <id> --run video/run-<id> --name <screen> [--tap words ...] [--scroll-to words] [--find words ...] [--inventory f]");
  if (!existsSync(opts.run)) die(`the run folder does not exist: ${opts.run}`);
  const adb = (args, options = {}) => spawnSync("adb", ["-s", opts.serial, ...args], { maxBuffer: 64 * 1024 * 1024, ...options });
  const state = adb(["get-state"], { encoding: "utf8" });
  if (state.status !== 0 || state.stdout.trim() !== "device") die(`no phone answers as ${opts.serial} (adb says: ${(state.stderr || state.stdout || "nothing").trim()}). Connect it with USB debugging on, or start the emulator.`);
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  const size = /(\d+)x(\d+)/.exec(adb(["shell", "wm", "size"], { encoding: "utf8" }).stdout ?? "");
  const screen = size ? [Number(size[1]), Number(size[2])] : [1080, 2400];
  const dump = () => {
    adb(["shell", "uiautomator", "dump", "/sdcard/window_dump.xml"], { encoding: "utf8" });
    const xml = adb(["exec-out", "cat", "/sdcard/window_dump.xml"], { encoding: "utf8" }).stdout ?? "";
    if (!xml.includes("<node")) die("uiautomator returned no screen - unlock the phone and keep the app in front, then try again");
    return parseUiDump(xml);
  };

  for (const words of opts.tap) {
    const node = findNode(dump(), words);
    if (!node) die(`nothing on screen says "${words}" - capture the screen first (no --tap) and read its manifest for the words that are there`);
    const [x, y] = center(node.box);
    adb(["shell", "input", "tap", String(x), String(y)]);
    console.log(`  tapped "${words}" at ${x},${y}`);
    sleep(1500);
  }
  if (opts["scroll-to"]) {
    let found = findNode(dump(), opts["scroll-to"]);
    for (let i = 0; i < 8 && !found; i++) {
      const [w, h] = screen;
      adb(["shell", "input", "swipe", String(w / 2), String(h * 0.75), String(w / 2), String(h * 0.3), "350"]);
      sleep(900);
      found = findNode(dump(), opts["scroll-to"]);
    }
    if (!found) die(`"${opts["scroll-to"]}" never came on screen after 8 swipes`);
    // Bring it to the upper third, so the card under it is whole.
    const [, y] = center(found.box);
    if (y > screen[1] * 0.6) { adb(["shell", "input", "swipe", String(screen[0] / 2), String(y), String(screen[0] / 2), String(screen[1] * 0.35), "500"]); sleep(900); }
  }

  const shotsDir = path.join(opts.run, "shots");
  mkdirSync(shotsDir, { recursive: true });
  const manifestFile = path.join(shotsDir, "manifest.json");
  const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : { items: [], missing: [] };
  manifest.missing ??= [];
  const capturedAt = new Date().toISOString();
  const nodes = dump();
  const png = adb(["exec-out", "screencap", "-p"]).stdout;
  if (!png?.length || png.readUInt32BE(0) !== 0x89504e47) die("screencap returned no picture - is the screen on?");
  const base = slug(opts.name);
  const full = path.join(shotsDir, `${base}.png`);
  writeFileSync(full, png);
  const record = (name, file, extra) => {
    const sha1 = createHash("sha1").update(readFileSync(file)).digest("hex");
    manifest.items = manifest.items.filter((item) => item.name !== name).concat({ name, file: path.relative(opts.run, file).replace(/\\/g, "/"), serial: opts.serial, capturedAt, sha1, ...extra });
    console.log(`  ${path.relative(opts.run, file)}  ${extra.size?.join("x") ?? ""}${extra.text ? `  "${extra.text}"` : ""}`);
  };
  record(base, full, { kind: "screen", size: screen });

  const targets = opts.find.map((text) => ({ text }));
  if (opts.inventory) {
    const inventory = JSON.parse(readFileSync(opts.inventory, "utf8"));
    for (const f of inventory.features ?? []) if (f.label || f.name) targets.push({ text: f.label ?? f.name, feature: f.id, quiet: !opts.find.length });
  }
  for (const target of targets) {
    const node = findNode(nodes, target.text);
    if (!node) {
      if (!target.quiet) { manifest.missing.push({ text: target.text, screen: base }); console.log(`  missing: "${target.text}" is not on this screen`); }
      continue;
    }
    const box = cardAround(nodes, node, screen);
    const file = path.join(shotsDir, `${base}-${slug(target.text)}.png`);
    const crop = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", full, "-vf", `crop=${box.w}:${box.h}:${box.x}:${box.y}`, file]);
    if (crop.status !== 0) { console.log(`  could not crop "${target.text}" (${crop.stderr})`); continue; }
    record(`${base}-${slug(target.text)}`, file, { kind: "crop", feature: target.feature, text: node.text || node.desc, size: [box.w, box.h] });
  }
  // Every word on this screen, for the inventory and the next --find.
  const words = [...new Set(nodes.map((n) => n.text || n.desc).filter((s) => s && s.length >= 3))];
  writeFileSync(path.join(shotsDir, `${base}.words.json`), JSON.stringify(words, null, 1));
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  console.log(`capture-apk: ${base} - ${words.length} on-screen text(s) listed in shots/${base}.words.json`);
}
