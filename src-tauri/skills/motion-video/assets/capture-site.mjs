// capture-site.mjs - every picture a website film needs, in one command: the
// hero, the whole page as one tall PNG (for scroll shots), and one crisp crop
// per feature, found by the feature's own words rather than by guessed pixels.
//
//   node capture-site.mjs --url https://example.com --run video/run-<id> --inventory video/run-<id>/inventory.json
//   node capture-site.mjs --url http://localhost:5173 --run video/run-<id> --find "Pricing" --find "Start free"
//   node capture-site.mjs --url https://example.com/app --run video/run-<id> --phone --prefix app
//
// Options:
//   --inventory f      find each feature's label (and its `strings`) on the page
//   --find "text"      a phrase to crop around; repeats
//   --viewport WxH     desktop viewport in CSS px (default 1440x1000)
//   --phone            a phone viewport instead (412x915 at 3x)
//   --scale N          pixel density (default 2; phone 3)
//   --storage k=v      set a localStorage key before the page loads (a site's own
//                      "onboarded" or "dismissed" flag); repeats
//   --prefix name      file-name prefix for this page (default: the page path)
//   --no-full          skip the full-page PNG
//
// Writes into <run>/shots/: <prefix>-hero.png, <prefix>-full.png, one
// <prefix>-<feature>.png per phrase found, and manifest.json listing each file
// with the words it was found by, its size and the page it came from - the
// manifest is the shot list's source and the claims gate's evidence. Phrases
// that are not on the page are listed as missing, never guessed at.
//
// Gates are handled like a visitor would: buttons such as "Got it", "Close",
// "Dismiss", "No thanks", "Skip" and cookie "Reject"/"Decline"/"Necessary only"
// are pressed; "Accept" is never pressed for the user. Chat bubbles, back-to-top
// buttons and other floating widgets are hidden so they cover no crop.
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = { find: [], storage: [] };
const FLAGS = new Set(["phone", "no-full"]);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
  const key = arg.slice(2);
  if (FLAGS.has(key)) { opts[key] = true; continue; }
  const value = argv[++i];
  if (key === "find" || key === "storage") opts[key].push(value);
  else opts[key] = value;
}
if (!opts.url || !opts.run) die("usage: node capture-site.mjs --url <address> --run video/run-<id> [--inventory f] [--find text ...] [--phone] [--viewport WxH]");
if (!existsSync(opts.run)) die(`the run folder does not exist: ${opts.run}`);

const phone = Boolean(opts.phone);
const [vw, vh] = (opts.viewport ?? (phone ? "412x915" : "1440x1000")).split("x").map(Number);
const scale = Number(opts.scale ?? (phone ? 3 : 2));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "page";
const prefix = slug(opts.prefix ?? (new URL(opts.url).pathname.replace(/\//g, " ").trim() || (phone ? "phone" : "home")));
const shotsDir = path.join(opts.run, "shots");
mkdirSync(shotsDir, { recursive: true });

// What to look for: --find phrases, then each inventory feature's label and
// extra strings. Each target keeps the feature id it proves.
const targets = opts.find.map((text) => ({ id: slug(text), text }));
if (opts.inventory) {
  if (!existsSync(opts.inventory)) die(`inventory not found: ${opts.inventory}`);
  const inventory = JSON.parse(readFileSync(opts.inventory, "utf8"));
  for (const feature of inventory.features ?? []) {
    const words = [feature.label, ...(feature.strings ?? [])].filter((s) => typeof s === "string" && s.trim().length >= 3);
    if (words.length) targets.push({ id: slug(feature.id ?? feature.name), feature: feature.id, text: words[0], also: words.slice(1) });
  }
}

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
const context = await browser.newContext({
  viewport: { width: vw, height: vh }, deviceScaleFactor: scale,
  isMobile: phone, hasTouch: phone,
  reducedMotion: "reduce",
});
const storage = opts.storage.map((pair) => pair.split("=")).filter(([k]) => k);
if (storage.length) await context.addInitScript((pairs) => { for (const [k, v] of pairs) try { localStorage.setItem(k, v ?? "true"); } catch { /* storage refused */ } }, storage);
const page = await context.newPage();
const sleep = (ms) => page.waitForTimeout(ms);

try {
  await page.goto(opts.url, { waitUntil: "networkidle", timeout: 45000 });
} catch {
  // A page that keeps a socket open never goes idle; loaded is enough.
  await page.goto(opts.url, { waitUntil: "load", timeout: 60000 }).catch((err) => die(`the page would not load: ${err.message}`));
}
await sleep(1200);

// -- gates: press what a visitor presses to get the page itself.
const DISMISS = /^\s*(got it|ok(ay)?|close|dismiss|no,? thanks?|not now|maybe later|skip|continue to (the )?site|reject( all)?|decline( all)?|(use )?(only )?necessary( cookies)?( only)?|×|✕|x)\s*$/i;
async function dismissGates() {
  let pressed = 0;
  for (let round = 0; round < 4; round++) {
    const buttons = page.locator("button, [role=button], a[role=button], [aria-label*=close i], [aria-label*=dismiss i]");
    const count = Math.min(await buttons.count(), 200);
    let hit = false;
    for (let i = 0; i < count; i++) {
      const button = buttons.nth(i);
      const label = ((await button.innerText().catch(() => "")) || (await button.getAttribute("aria-label").catch(() => "")) || "").trim();
      if (!label || !DISMISS.test(label) || /accept|agree|allow/i.test(label)) continue;
      if (!(await button.isVisible().catch(() => false))) continue;
      // Only what floats over the page: a dialog, a fixed bar, an overlay.
      const floating = await button.evaluate((el) => {
        for (let node = el; node && node !== document.body; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.position === "fixed" || style.position === "sticky" || node.getAttribute("role") === "dialog" || node.tagName === "DIALOG" || node.getAttribute("aria-modal") === "true") return true;
        }
        return false;
      }).catch(() => false);
      if (!floating) continue;
      await button.click({ timeout: 1500 }).catch(() => {});
      pressed++; hit = true;
      await sleep(400);
    }
    if (!hit) break;
  }
  await page.keyboard.press("Escape").catch(() => {});
  return pressed;
}

// -- floating widgets: anything fixed that is not the page's own header bar.
async function hideFloaters() {
  return page.evaluate(() => {
    let hidden = 0;
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.position !== "fixed" || style.visibility === "hidden" || style.display === "none") continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const headerBar = r.top <= 2 && r.width >= innerWidth * 0.8 && r.height <= 140;
      if (headerBar) continue;
      el.style.setProperty("visibility", "hidden", "important");
      hidden++;
    }
    return hidden;
  });
}

const pressed = await dismissGates();
const hidden = await hideFloaters();
const title = await page.title();
const manifestFile = path.join(shotsDir, "manifest.json");
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : { items: [], missing: [] };
const capturedAt = new Date().toISOString();
const seen = new Set(manifest.items.map((item) => item.sha1));
const written = [];

async function save(name, buffer, extra) {
  const sha1 = createHash("sha1").update(buffer).digest("hex");
  if (seen.has(sha1)) { console.log(`  same picture as an earlier shot - skipped ${name}`); return false; }
  seen.add(sha1);
  const file = path.join(shotsDir, `${name}.png`);
  writeFileSync(file, buffer);
  const item = { name, file: path.relative(opts.run, file).replace(/\\/g, "/"), url: page.url(), title, viewport: [vw, vh], scale, capturedAt, sha1, ...extra };
  manifest.items = manifest.items.filter((old) => old.name !== name).concat(item);
  written.push(item);
  console.log(`  ${item.file}  ${extra.size?.join("x") ?? ""}${extra.text ? `  "${extra.text}"` : ""}`);
  return true;
}

console.log(`capture-site: ${title || opts.url} at ${vw}x${vh}@${scale}x - ${pressed} gate button(s) pressed, ${hidden} floating widget(s) hidden`);
await page.evaluate(() => window.scrollTo(0, 0));
await sleep(500);
await save(`${prefix}-hero`, await page.screenshot(), { kind: "hero", size: [vw * scale, vh * scale] });

if (!opts["no-full"]) {
  // Lazy images load as they scroll into view: walk the page once first.
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < pageHeight; y += Math.round(vh * 0.8)) { await page.evaluate((y) => window.scrollTo(0, y), y); await sleep(160); }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(600);
  await hideFloaters();
  const tallest = Math.min(pageHeight, 16000);
  const full = await page.screenshot({ fullPage: pageHeight <= 16000, clip: pageHeight > 16000 ? { x: 0, y: 0, width: vw, height: tallest } : undefined });
  await save(`${prefix}-full`, full, { kind: "full", size: [vw * scale, tallest * scale] });
}

// -- one crop per phrase: the smallest card-like block that holds the words.
manifest.missing = (manifest.missing ?? []).filter((m) => !targets.some((t) => t.id === m.id));
for (const target of targets) {
  let box = null;
  for (const text of [target.text, ...(target.also ?? [])]) {
    box = await page.evaluate(({ text, vw, vh }) => {
      const norm = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
      const want = norm(text);
      // The deepest visible element whose text holds the phrase.
      let best = null;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      for (let el = walker.nextNode(); el; el = walker.nextNode()) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        // textContent sees sections the browser has not laid out yet
        // (content-visibility); innerText sees the words as shown.
        if (!norm(el.textContent || "").includes(want) && !norm(el.innerText || "").includes(want)) continue;
        best = el; // deeper matches come later in document order
      }
      if (!best) return null;
      // Climb to the card: the largest ancestor that still fits the viewport
      // and does not span the whole page width like a section band.
      let pick = best;
      for (let node = best.parentElement; node && node !== document.body; node = node.parentElement) {
        const r = node.getBoundingClientRect();
        if (r.height > vh * 0.92 || r.width > vw * 0.96) break;
        pick = node;
        const style = getComputedStyle(node);
        const framed = style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.boxShadow !== "none" || parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderRadius) > 0;
        if (framed && r.width >= 200 && r.height >= 80) break;
      }
      // A heading or a single line is too thin to film: take the band of its
      // section from just above the words, at most one screen tall.
      let band = null;
      if (pick.getBoundingClientRect().height < 160) {
        for (let node = pick.parentElement; node && node !== document.body; node = node.parentElement) {
          if (node.getBoundingClientRect().height >= 320) { band = node; break; }
        }
      }
      if (band) {
        const top = pick.getBoundingClientRect().top + scrollY - 40;
        window.scrollTo(0, Math.max(0, top));
        const words = pick.getBoundingClientRect();
        const outer = band.getBoundingClientRect();
        const y = Math.max(0, words.top - 40);
        const bottom = Math.min(vh, outer.bottom, y + vh * 0.9);
        const x = Math.max(0, outer.left);
        return { x, y, width: Math.min(vw, outer.right) - x, height: bottom - y, found: text };
      }
      pick.scrollIntoView({ block: "center", behavior: "instant" });
      const r = pick.getBoundingClientRect();
      return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(vw, r.right) - Math.max(0, r.left), height: Math.min(vh, r.bottom) - Math.max(0, r.top), found: text };
    }, { text, vw, vh });
    if (box) break;
  }
  if (!box || box.width < 24 || box.height < 16) {
    manifest.missing.push({ id: target.id, feature: target.feature, text: target.text, url: page.url() });
    console.log(`  missing: "${target.text}" is not on this page`);
    continue;
  }
  await sleep(450);
  await hideFloaters();
  const clip = { x: box.x, y: box.y, width: box.width, height: box.height };
  const buffer = await page.screenshot({ clip });
  await save(`${prefix}-${target.id}`, buffer, { kind: "crop", feature: target.feature, text: box.found, size: [Math.round(box.width * scale), Math.round(box.height * scale)] });
}

writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
await browser.close();
console.log(`capture-site: ${written.length} new picture(s), ${manifest.missing.length} phrase(s) missing - ${path.relative(process.cwd(), manifestFile)}`);
if (!written.length) process.exit(1);
