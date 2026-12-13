// check-claims.mjs - the claims gate. Every word on a card or caption must
// trace to something the product actually says or does.
//
//   node check-claims.mjs scene.html --inventory video/run-<id>/inventory.json
//
// A film that invents a feature ("reply to one pane", "theme follows docked
// apps") is the worst failure this kit can produce: it renders, it can score
// 9, and it is a false ad. So every visible string is matched against the
// inventory - a feature name, a UI label, a shortcut, or a line of the
// product's own copy - and an unmatched string FAILS.
//
// How a string matches (any one is enough):
//   exact    the string appears in a feature name, label, shortcut or quote
//   token    every significant word of the string appears somewhere in the
//            inventory (so "Split any window" passes when the app says
//            "split" and "window")
//   cited    the shot carries an explicit source: the inventory entry id
//
// Words that are not claims - numbers, punctuation, the brand name, and the
// handful of connective words a headline needs - are ignored, so the gate
// does not drown in false positives.
//
// The scene is read statically: it looks at the strings a viewer can see
// (text nodes, data-copy attributes, title/subtitle fields in the beat
// table). It does not render, so run it beside check-scene.mjs, not instead.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const die = (m) => { console.error(m); process.exit(1); };

// The verdict is kept in the run folder's gates.json (--run, or the inventory's
// folder), for report-brief.mjs.
function recordGate(runDir, name, pass, detail) {
  if (!runDir || !existsSync(runDir)) return;
  const file = path.join(runDir, "gates.json");
  let gates = {};
  try { gates = JSON.parse(readFileSync(file, "utf8")); } catch { /* first gate of the run */ }
  gates[name] = { pass, detail, at: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(gates, null, 2));
}
const argv = process.argv.slice(2);
const opts = {};
let scene = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) { scene = a; continue; }
  opts[a.slice(2)] = argv[++i];
}
if (!scene || !existsSync(scene)) die("usage: node check-claims.mjs scene.html --inventory inventory.json");
if (!opts.inventory || !existsSync(opts.inventory)) {
  die("an inventory is required: --inventory <inventory.json> (built by inventory.mjs or written by hand with a source per feature)");
}

const inventory = JSON.parse(readFileSync(opts.inventory, "utf8"));
const entries = Array.isArray(inventory) ? inventory : (inventory.features ?? []);
if (!entries.length) die("the inventory lists no features - there is nothing to check the claims against");

// Everything the product is allowed to have said, flattened for matching.
const haystack = entries
  .flatMap((e) => [e.name, e.label, e.quote, e.shortcut, e.text, ...(e.labels ?? []), ...(e.strings ?? [])])
  .filter(Boolean)
  .join(" \n ")
  .toLowerCase();

// Connective tissue a headline may use without making a claim.
const FILLER = new Set(("a an the and or but for to of in on at by with from into over under " +
  "your you my our we it its this that these those is are was were be been being " +
  "every all any each one two three more most less than then now just only also " +
  "not no yes do does did can will would should could may might must have has had " +
  "up down out off back again here there when while as if so very too much many " +
  "make makes made get gets got go goes going run runs ran use uses used").split(" "));

// Words without their punctuation, folded to a crude singular so "panes"
// matches "pane" and "windows" matches "window". A gate that fails on a
// plural teaches people to bypass it, which is worse than no gate.
// A full stop or dash closing a sentence is not part of the word ("tracking.").
const words = (s) => (s.toLowerCase().match(/[a-z0-9][a-z0-9+'.-]*/g) ?? []).map((w) => w.replace(/'/g, "").replace(/[.-]+$/, ""));
const singular = (w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const significant = (s) => words(s).filter((w) => w.length > 2 && !FILLER.has(w));

// Pull the strings a viewer actually reads out of the scene.
const src = readFileSync(scene, "utf8");
const claims = new Map(); // text -> where it was found
const add = (text, where) => {
  const clean = String(text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length >= 3 && !claims.has(clean)) claims.set(clean, where);
};
// Text nodes with letters in them (skips script/style bodies).
const html = src.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
for (const m of html.matchAll(/>([^<>{}]{3,200})</g)) add(m[1], "markup text");
// Attributes a scene starter uses for its own copy.
for (const m of src.matchAll(/data-(?:copy|text|label)\s*=\s*"([^"]{3,200})"/gi)) add(m[1], "data attribute");
// String literals assigned to copy-ish keys (title, sub, caption, kicker...).
for (const m of src.matchAll(/\b(?:title|sub|subtitle|caption|kicker|headline|label|copy|tagline)\s*:\s*"([^"]{3,200})"/gi)) add(m[1], "beat table");
for (const m of src.matchAll(/\b(?:title|sub|subtitle|caption|kicker|headline|label|copy|tagline)\s*:\s*`([^`$]{3,200})`/gi)) add(m[1], "beat table");
// site-promo.html's FILM keys: the big line, the body, the close, and lists of words.
for (const m of src.matchAll(/\b(?:big|body|cta|text|ghost|turn)\s*:\s*"([^"]{3,200})"/gi)) add(m[1], "FILM");
for (const m of src.matchAll(/\b(?:chips|words|sub|lines|pills)\s*:\s*\[([^\]]*)\]/gi)) {
  for (const s of m[1].matchAll(/"([^"]{3,200})"/g)) add(s[1], "FILM list");
}
for (const m of src.matchAll(/\bpairs\s*:\s*\[((?:\s*\[[^\]]*\]\s*,?)*)\]/gi)) {
  for (const s of m[1].matchAll(/"([^"]{3,200})"/g)) add(s[1], "FILM pairs");
}

const brand = new Set(words(inventory.brand ?? inventory.name ?? ""));
const failures = [], passes = [];

// Every inventory string, stemmed to single words, built once. A match never
// depends on case ("PowerShell" vs "powershell") or a plural ("panes" vs "pane").
const stemmedInventory = new Set(
  entries
    .flatMap((e) => [e.name, e.label, e.quote, e.shortcut, e.text, ...(e.labels ?? []), ...(e.strings ?? [])])
    .filter(Boolean)
    .flatMap((s) => words(s).map(singular))
);

// A line the shot cites by inventory id (`data-cite="F3"` on its element) is
// backed by that feature by declaration, so it needs no word matching. An id the
// inventory does not have is a failure in its own right.
const ids = new Set(entries.map((e) => e.id).filter(Boolean));
const cited = new Set();
for (const m of src.matchAll(/<([a-z0-9-]+)[^>]*data-cite="([^"]+)"[^>]*>([^<]{3,200})</gi)) {
  const text = m[3].replace(/\s+/g, " ").trim();
  if (!ids.has(m[2])) failures.push({ text, where: `data-cite="${m[2]}"`, missing: [`no inventory feature with id ${m[2]}`] });
  else { cited.add(text); passes.push([text, `cited ${m[2]}`]); }
}

for (const [text, where] of claims) {
  if (cited.has(text)) continue;
  const toks = significant(text).filter((w) => !brand.has(w));
  if (!toks.length) continue; // nothing claim-like (a number, a year, a stamp)
  if (haystack.includes(text.toLowerCase())) { passes.push([text, "exact"]); continue; }
  const missing = [...new Set(toks.map(singular))].filter((w) => !stemmedInventory.has(w));
  // A headline may add a word or two of its own ("side by side") without making
  // a new claim. One unsourced word in five is phrasing; two or more means the
  // line is saying something the product does not.
  const allowed = Math.floor(toks.length / 5);
  if (missing.length <= allowed) { passes.push([text, missing.length ? "words +" + missing.length + " phrasing" : "words"]); continue; }
  failures.push({ text, where, missing });
}

for (const [t, how] of passes) console.log(`  ok    [${how}] ${t}`);
recordGate(
  path.resolve(opts.run ?? path.dirname(opts.inventory)),
  "claims",
  failures.length === 0,
  failures.length ? `not backed: ${failures.map((f) => `"${f.text}"`).join(", ")}` : `${passes.length} lines, all backed by the inventory`,
);
if (failures.length) {
  console.error("check-claims FAILED - these lines are not backed by the inventory:");
  for (const f of failures) {
    console.error(`  fail  "${f.text}"  (${f.where})`);
    console.error(`        no source for: ${f.missing.join(", ")}`);
  }
  console.error("Either cut the line, or add the feature to the inventory with the file:line or screenshot that shows it.");
  process.exit(1);
}
console.log(`check-claims: ok - ${passes.length} visible strings, all traceable to ${entries.length} inventory features`);