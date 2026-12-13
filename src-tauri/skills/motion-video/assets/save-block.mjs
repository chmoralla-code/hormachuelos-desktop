// save-block.mjs - the door a block of the user's own goes through before it
// joins their library, so every later film can use it beside the built-in
// ones. It checks what a block must be - one scene on the contract, offline,
// carrying everything it shows - runs the scene gate on it, and draws a
// contact sheet to look at. Then use_skill save_block keeps it (the app asks
// the user first), and from then on `find` and `file: "blocks/<name>.html"`
// open it in any project.
//
//   node video/save-block.mjs video/run-<id>/block.html --name split-title --about "A title split in two by a wipe" --duration 4 [--width 1920 --height 1080] [--out <dir>]
//
// Writes <out>/block.html, block.json (what it is, its size and length, and
// the fingerprint the library checks) and sheet.png. <out> defaults to
// block-<name>/ beside the scene. Every word in it stays sample text: a film
// that uses it replaces all of them, as with a built-in block.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const die = (m) => { console.error(m); process.exit(1); };
const opts = {};
let sceneFile = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) opts[argv[i].slice(2)] = argv[++i];
  else sceneFile = argv[i];
}
const usage = 'usage: node save-block.mjs <block.html> --name <lower-case-name> --about "<what it shows, one line>" --duration S [--width W --height H] [--out <dir>]';
if (!sceneFile || !existsSync(sceneFile)) die(usage);
const name = String(opts.name ?? "");
// The library's rule for a name: what use_skill save_block accepts.
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 48) die(`--name "${name}": lower-case letters, digits and single hyphens, at most 48 - e.g. split-title`);
const about = String(opts.about ?? "").trim();
if (about.length < 12) die('--about: say in one line what the block shows and when to use it, e.g. "A title split in two by a wipe, for a chapter card"');
const duration = Number(opts.duration);
if (!(duration > 0 && duration <= 20)) die("--duration: the block's length in seconds, 20 at most - a block is one beat, not a film");
const width = Number(opts.width ?? 1920), height = Number(opts.height ?? 1080);
if (!(width >= 320 && height >= 320)) die("--width and --height: the frame the block is laid out for");

const html = readFileSync(sceneFile, "utf8");
const refuse = [];
if (html.length > 400_000) refuse.push(`it is ${Math.round(html.length / 1000)} KB - a block is one scene; keep it under 400 KB (no inlined pictures or fonts)`);
if (!/window\.seek\s*=/.test(html) || !/window\.ready\s*=/.test(html)) refuse.push("it is not on the scene contract - it must set window.ready and window.seek(t)");
// Offline, like every built-in block: a film renders with no network.
for (const remote of ['src="http', "src='http", "url(http", 'url("http', "url('http", 'from "http', "from 'http", 'href="http', "href='http", "import(\"http", "import('http"]) {
  if (html.includes(remote)) { refuse.push(`it loads from the network (${remote}...) - a block renders offline; inline it or use a kit file`); break; }
}
if (html.includes("data:font/")) refuse.push("it inlines a font - load assets/fonts.js instead, which holds the kit's fonts once");
// It carries everything it shows: only the kit's own files, and the numbered
// picture slots a film fills with the user's pictures, as built-in blocks do.
const KIT = new Set(["motion.js", "gsap.min.js", "fonts.js", "three.min.js", "gl-transitions.js", "vo.js"]);
const refs = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#]+)["']|url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => (m[1] ?? m[2]).trim());
// A path built in code ("${pic}") is the block's own slot, not a file it ships.
const outside = [...new Set(refs.filter((ref) => !/^(data:|blob:|#|about:|https?:)/.test(ref) && !ref.includes("${")
  && !KIT.has(ref.replace(/^(\.\.\/|\.\/)+/, ""))
  && !/^images\/card-\d+\.(jpe?g|png|webp)$/.test(ref)))];
if (outside.length) refuse.push(`it uses files a later film will not have: ${outside.slice(0, 4).join(", ")} - draw it in the block (SVG, CSS, canvas), or show the user's pictures through images/card-01.jpg, images/card-02.jpg slots`);
if (refuse.length) die(`save-block refused ${path.basename(sceneFile)}:\n${refuse.map((r) => `  fail  ${r}`).join("\n")}`);

// The scene gate, as for any film: deterministic, nothing cut off, no dead air.
console.log("== scene gate");
const gate = spawnSync(process.execPath, [path.join(here, "check-scene.mjs"), sceneFile, "--duration", String(duration), "--width", String(width), "--height", String(height)], { stdio: "inherit" });
if (gate.status !== 0) die("\nsave-block stopped at the scene gate - fix what it printed, then run save-block again.");

const out = path.resolve(opts.out ?? path.join(path.dirname(sceneFile), `block-${name}`));
mkdirSync(out, { recursive: true });
// The contact sheet: the user looks at it before the block is kept.
console.log("\n== contact sheet");
const review = spawnSync(process.execPath, [path.join(here, "review-scene.mjs"), path.resolve(sceneFile), "--duration", String(duration), "--width", String(width), "--height", String(height), "--grid", "3x2"], { stdio: "inherit", cwd: out });
if (review.status !== 0 || !existsSync(path.join(out, "review", "contact.png"))) die("\nsave-block could not draw the contact sheet - see review-scene's words above.");
renameSync(path.join(out, "review", "contact.png"), path.join(out, "sheet.png"));
rmSync(path.join(out, "review"), { recursive: true, force: true });

if (path.resolve(sceneFile) !== path.join(out, "block.html")) copyFileSync(sceneFile, path.join(out, "block.html"));
// The fingerprint is of the file the gate passed: an edit after this is refused by the library.
const sha256 = createHash("sha256").update(readFileSync(path.join(out, "block.html"))).digest("hex");
writeFileSync(path.join(out, "block.json"), JSON.stringify({ name, about, width, height, duration, sha256, gate: "check-scene", made: new Date().toISOString().slice(0, 10) }, null, 2));
const rel = (p) => path.relative(process.cwd(), p).replace(/\\/g, "/");
console.log(`\nblock ${name}: passed. Show the user ${rel(path.join(out, "sheet.png"))} (view_image), then keep it with use_skill {"name": "motion-video", "save_block": "${rel(out)}"} - the app asks them before it is saved.`);
