// inventory.mjs - lists what a product actually says and does, with a source
// for each line, so the claims gate and the shot list have something real to
// check against.
//
//   node inventory.mjs <project-dir> --out video/run-<id>/inventory.json [--brand "SPLIT WINDOWS"] [--kind desktop|apk|web]
//   node inventory.mjs https://example.com --out video/run-<id>/inventory.json [--brand "Example"]
//   node inventory.mjs video/run-<id>/shots --out video/run-<id>/inventory.json --brand "Shelby" --kind apk
//
// What it reads (every feature keeps the file:line it came from):
//   README.md             bullet points and section headings
//   package.json          name, description (the brand, unless --brand is given)
//   source files          keyboard shortcuts ("Ctrl+K") and UI labels (label: "...")
//   AndroidManifest.xml   the app label; res/values/strings.xml for APKs
//   *.html                the title, meta description and h1/h2 headings of websites
//   a live address        the rendered page in a browser: title, description,
//                         h1-h3, buttons, and the short lines that carry a number
//                         (prices, stats) - each sourced to the address
//   a shots folder        the words capture-apk.mjs / capture-desktop.mjs read off
//                         the product's own screens (<screen>.words.json) - for an
//                         installed app whose source is not on this PC
//
// A line with no source is never written, so every entry can be traced back.
// Fewer than three features is reported loudly: the shot list needs at least
// three, and the honest fix is to write the missing ones by hand with a source.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = {};
let dir = null;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) { dir = arg; continue; }
  opts[arg.slice(2)] = argv[++i];
}
const isUrl = /^https?:\/\//i.test(dir ?? "");
if (!dir || (!isUrl && !existsSync(dir))) die("usage: node inventory.mjs <project-dir> --out inventory.json [--brand NAME] [--kind desktop|apk|web]");
const root = path.resolve(dir);
const outFile = path.resolve(opts.out ?? "inventory.json");

// Folders that hold other people's code, build output or the film itself.
const SKIP = new Set(["node_modules", "dist", "build", "target", ".git", "out", "video", ".next", "vendor", "Pods", ".gradle", "gradle"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|vue|svelte|rs|kt|java|dart|swift|py|go|xml)$/i;
const MAX_FILE_BYTES = 400_000;

function* walk(folder, depth = 0) {
  if (depth > 7) return;
  for (const name of readdirSync(folder)) {
    if (SKIP.has(name) || name.startsWith(".")) continue;
    const full = path.join(folder, name);
    const info = statSync(full);
    if (info.isDirectory()) yield* walk(full, depth + 1);
    else if (info.size <= MAX_FILE_BYTES) yield full;
  }
}

const rel = (file) => path.relative(root, file).split(path.sep).join("/");
const linesOf = (file) => readFileSync(file, "utf8").split(/\r?\n/);
const tidy = (text) => text.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
const lineOf = (lines, pattern) => {
  const index = lines.findIndex((line) => pattern.test(line));
  return index < 0 ? 1 : index + 1;
};

const features = [];
const seen = new Set();
const add = (entry) => {
  const key = tidy(entry.name ?? entry.label ?? entry.shortcut ?? "").toLowerCase();
  if (!key || seen.has(key)) return;
  seen.add(key);
  features.push({ ...entry, name: tidy(entry.name ?? entry.label ?? entry.shortcut) });
};

// Kind order decides which features survive the cap: what the product says
// about itself first, then what its screens show.
const RANK = { feature: 0, section: 1, copy: 2, page: 3, shortcut: 4, label: 5 };

if (isUrl) {
  await inventoryOfUrl(dir);
  process.exit(0);
}
const wordFiles = statSync(root).isDirectory() ? readdirSync(root).filter((name) => name.endsWith(".words.json")) : [];
if (wordFiles.length) {
  inventoryOfScreens(wordFiles);
  process.exit(0);
}

// ---- README: the bullets are what the maker chose to say
const readmeName = ["README.md", "readme.md", "Readme.md", "README.txt"].find((n) => existsSync(path.join(root, n)));
let readmeLines = [];
if (readmeName) {
  const readme = path.join(root, readmeName);
  readmeLines = linesOf(readme);
  readmeLines.forEach((line, i) => {
    const bullet = /^\s*[-*]\s+(.{6,160})$/.exec(line);
    if (bullet) add({ kind: "feature", name: bullet[1], source: `${rel(readme)}:${i + 1}`, quote: tidy(bullet[1]) });
    const heading = /^#{2,3}\s+(.{3,80})$/.exec(line);
    if (heading) add({ kind: "section", name: heading[1], source: `${rel(readme)}:${i + 1}` });
  });
}

// ---- package.json: the brand and the one-line description
let brand = opts.brand;
const pkgFile = path.join(root, "package.json");
if (existsSync(pkgFile)) {
  const pkgLines = linesOf(pkgFile);
  try {
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
    brand ??= pkg.productName ?? pkg.name;
    if (pkg.description) add({ kind: "copy", name: pkg.description, source: `package.json:${lineOf(pkgLines, /"description"/)}` });
  } catch { /* a broken package.json is the project's problem, not the inventory's */ }
}

// ---- source: shortcuts and UI labels, each with its line
const SHORTCUT = /["'`]((?:Ctrl|Cmd|Alt|Shift|Meta|Win)(?:\+(?:Ctrl|Cmd|Alt|Shift|Meta|Win|[A-Za-z0-9]+|Esc|Enter|Tab|Space))+)["'`]/g;
const LABEL = /\b(?:label|title|heading|caption|tooltip|placeholder|aria-label)\s*[:=]\s*["'`]([^"'`$\n]{3,80})["'`]/gi;
const isWords = (text) => /\s/.test(text) || /^[A-Z]/.test(text);
for (const file of walk(root)) {
  if (!SOURCE.test(file) || rel(file).endsWith(".xml")) continue;
  const lines = linesOf(file);
  lines.forEach((line, i) => {
    const where = `${rel(file)}:${i + 1}`;
    for (const m of line.matchAll(SHORTCUT)) add({ kind: "shortcut", name: `${m[1]} shortcut`, shortcut: m[1], source: where });
    for (const m of line.matchAll(LABEL)) if (isWords(m[1])) add({ kind: "label", name: m[1], label: m[1], source: where });
  });
}

// ---- Android: the app label and its strings
const manifest = path.join(root, "app", "src", "main", "AndroidManifest.xml");
const manifestAlt = path.join(root, "AndroidManifest.xml");
const manifestFile = [manifest, manifestAlt].find(existsSync);
const stringsFile = [path.join(root, "app", "src", "main", "res", "values", "strings.xml"), path.join(root, "res", "values", "strings.xml")].find(existsSync);
if (stringsFile) {
  const lines = linesOf(stringsFile);
  const appName = lines.find((l) => /name="app_name"/.test(l));
  if (appName) {
    const value = />([^<]{2,60})</.exec(appName)?.[1];
    if (value) { brand ??= value; add({ kind: "copy", name: value, source: `${rel(stringsFile)}:${lineOf(lines, /app_name/)}` }); }
  }
  lines.forEach((line, i) => {
    const m = /<string name="([^"]+)">([^<]{3,120})</.exec(line);
    if (m && !/%|^app_name$/.test(m[1]) && isWords(m[2])) add({ kind: "copy", name: m[2], source: `${rel(stringsFile)}:${i + 1}` });
  });
}
if (manifestFile && !brand) brand = path.basename(root);

// ---- websites: the page's own headings and description
for (const name of readdirSync(root)) {
  if (!/\.html?$/i.test(name)) continue;
  const file = path.join(root, name);
  const lines = linesOf(file);
  lines.forEach((line, i) => {
    const where = `${name}:${i + 1}`;
    const title = /<title>([^<]{3,120})<\/title>/i.exec(line);
    if (title) add({ kind: "page", name: title[1], source: where });
    const meta = /<meta\s+name="description"\s+content="([^"]{3,240})"/i.exec(line);
    if (meta) add({ kind: "copy", name: meta[1], source: where });
    for (const h of line.matchAll(/<h[12][^>]*>([^<]{3,120})<\/h[12]>/gi)) add({ kind: "page", name: h[1], source: where });
  });
}

// ---- write: ids in a stable order, capped so the shot list stays readable
const ranked = features
  .map((f, order) => ({ ...f, order }))
  .sort((a, b) => (RANK[a.kind] ?? 9) - (RANK[b.kind] ?? 9) || a.order - b.order)
  .slice(0, 80)
  .map((f, i) => {
    const { order, ...entry } = f;
    return { id: `F${i + 1}`, ...entry };
  });

mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify({
  brand: brand ?? path.basename(root),
  kind: opts.kind ?? (manifestFile ? "apk" : existsSync(path.join(root, "index.html")) ? "web" : "desktop"),
  root: rel(root) || ".",
  features: ranked,
}, null, 2));

console.log(`inventory: ${ranked.length} features for "${brand ?? path.basename(root)}" -> ${outFile}`);
for (const f of ranked.slice(0, 12)) console.log(`  ${f.id.padEnd(4)} ${f.kind.padEnd(9)} ${f.name.slice(0, 70)}  (${f.source})`);
if (ranked.length < 3) {
  console.error(`only ${ranked.length} feature(s) found - the shot list needs at least three. Add the missing ones by hand to inventory.json, each with a source (file:line or a screenshot).`);
  process.exit(3);
}

// ---- a live address: what the rendered page says, in its own words. A site
// built in the browser (React and the like) has no headings in its HTML, so
// the page is opened the way a visitor sees it.
async function inventoryOfUrl(url) {
  const { chromium } = await import("playwright-core");
  const chrome = opts.chrome ?? process.env.CHROME_PATH ?? process.env.CHROME ?? [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ].find((p) => p && existsSync(p));
  if (!chrome) die("no Chrome or Edge found: pass --chrome <path>");
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
  } catch {
    await page.goto(url, { waitUntil: "load", timeout: 60000 }).catch((err) => die(`the page would not load: ${err.message}`));
  }
  // Lazy sections render as they scroll into view.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < Math.min(height, 20000); y += 800) { await page.evaluate((y) => window.scrollTo(0, y), y); await page.waitForTimeout(120); }
  const found = await page.evaluate(() => {
    const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
    const shown = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none"; };
    const out = [];
    out.push({ kind: "page", text: clean(document.title), where: "title" });
    const meta = document.querySelector('meta[name="description"]');
    if (meta) out.push({ kind: "copy", text: clean(meta.content), where: "meta description" });
    for (const h of document.querySelectorAll("h1, h2, h3")) if (shown(h)) out.push({ kind: h.tagName === "H3" ? "section" : "page", text: clean(h.innerText), where: h.tagName.toLowerCase() });
    for (const b of document.querySelectorAll("button, a[class*=btn], a[class*=button], [role=button]")) if (shown(b)) out.push({ kind: "label", text: clean(b.innerText), where: "button" });
    // Short lines with a number in them: prices, stats, plan names.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
      if (el.children.length > 3 || !shown(el)) continue;
      const text = clean(el.innerText);
      if (text.length >= 3 && text.length <= 90 && /\d/.test(text) && /[A-Za-z]{3,}/.test(text)) out.push({ kind: "copy", text, where: el.tagName.toLowerCase() });
    }
    return out;
  });
  await browser.close();
  for (const item of found) {
    if (item.text.length < 3 || item.text.length > 240) continue;
    add({ kind: item.kind, name: item.text, label: item.text, quote: item.text, source: `${url} (${item.where})` });
  }
  // On a live page the headings and buttons are what the site says about
  // itself; the lines with numbers back them up.
  const PAGE_RANK = { page: 0, section: 1, label: 2, copy: 3 };
  const ranked = features
    .map((f, order) => ({ ...f, order }))
    .sort((a, b) => (PAGE_RANK[a.kind] ?? 9) - (PAGE_RANK[b.kind] ?? 9) || a.order - b.order)
    .slice(0, 80)
    .map((f, i) => { const { order, ...entry } = f; return { id: `F${i + 1}`, ...entry }; });
  const brand = opts.brand ?? (found[0]?.text.split(/[—|-]/)[0].trim() || new URL(url).hostname);
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify({ brand, kind: opts.kind ?? "web", root: url, capturedAt: new Date().toISOString(), features: ranked }, null, 2));
  console.log(`inventory: ${ranked.length} features for "${brand}" -> ${outFile}`);
  for (const f of ranked.slice(0, 12)) console.log(`  ${f.id.padEnd(4)} ${f.kind.padEnd(9)} ${f.name.slice(0, 70)}`);
  if (ranked.length < 3) {
    console.error(`only ${ranked.length} feature(s) found - the shot list needs at least three. Add the missing ones by hand, each with a source.`);
    process.exit(3);
  }
}

// ---- a shots folder: the words the app's own screens show, each sourced to
// the screenshot it was read from. Only what was on screen - nothing inferred.
function inventoryOfScreens(files) {
  for (const file of files) {
    const screen = file.replace(/\.words\.json$/, "");
    const words = JSON.parse(readFileSync(path.join(root, file), "utf8"));
    for (const raw of words) {
      const text = tidy(String(raw));
      // Skip icons, the joined "count, label" accessibility strings and long paragraphs.
      if (!/[A-Za-z]{3,}/.test(text) || text.length > 120 || /^[^A-Za-z]*\d[^A-Za-z]*, /.test(text) || /^\p{Extended_Pictographic}+, /u.test(text)) continue;
      add({ kind: /\d/.test(text) ? "copy" : text.length <= 28 ? "label" : "section", name: text, label: text, quote: text, source: `shots/${screen}.png (on screen)` });
    }
  }
  const SCREEN_RANK = { label: 0, section: 1, copy: 2 };
  const ranked = features
    .map((f, order) => ({ ...f, order }))
    .sort((a, b) => (SCREEN_RANK[a.kind] ?? 9) - (SCREEN_RANK[b.kind] ?? 9) || a.order - b.order)
    .slice(0, 80)
    .map((f, i) => { const { order, ...entry } = f; return { id: `F${i + 1}`, ...entry }; });
  const brand = opts.brand ?? path.basename(path.dirname(root));
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify({ brand, kind: opts.kind ?? "apk", root: rel(root) || ".", capturedAt: new Date().toISOString(), features: ranked }, null, 2));
  console.log(`inventory: ${ranked.length} features for "${brand}" from ${files.length} screen(s) -> ${outFile}`);
  for (const f of ranked.slice(0, 12)) console.log(`  ${f.id.padEnd(4)} ${f.kind.padEnd(9)} ${f.name.slice(0, 70)}  (${f.source})`);
  if (ranked.length < 3) {
    console.error(`only ${ranked.length} feature(s) found - capture more screens (--tap) and run again.`);
    process.exit(3);
  }
}