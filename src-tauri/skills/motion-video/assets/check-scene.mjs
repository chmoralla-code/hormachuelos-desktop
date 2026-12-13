import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";

const die = (m) => { console.error(m); process.exit(1); };
const opts = {};
let sceneFile = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) opts[a.slice(2)] = argv[++i];
  else sceneFile = a;
}
if (!sceneFile) die("usage: node check-scene.mjs scene.html --duration S [--width W --height H]");
if (!existsSync(sceneFile)) die(`scene file not found: ${sceneFile}`);
const width = Number(opts.width ?? 1920);
const height = Number(opts.height ?? 1080);
const duration = Number(opts.duration ?? 10);

const fails = [], warns = [], notes = [];
const src = readFileSync(sceneFile, "utf8");
const lines = src.split("\n");

// ---------- length ----------
// The presets hold 15-30s for an ad and ~60s for a product demo. A scene past
// that is almost always beats padded out rather than cut, and a long ad loses
// viewers before the product shows. A hard stop: the fix is cheap, the cost of
// shipping it is not.
const LONGEST = 60;
if (duration > LONGEST) {
  const why = `scene is ${duration}s; an ad is 15-30s and a product demo up to ${LONGEST}s - cut beats rather than pad the timeline`;
  if (opts["allow-long"]) warns.push(`${why} (--allow-long given)`);
  else fails.push(`${why} (pass --allow-long if the length is deliberate)`);
}

// ---------- static lint ----------
const hit = (re) => {
  const out = [];
  lines.forEach((l, i) => { if (re.test(l)) out.push(i + 1); });
  return out;
};

if (!/window\.seek\s*=/.test(src)) warns.push("window.seek is not assigned literally - the runtime check will confirm it exists");
if (!/window\.ready\s*=/.test(src)) warns.push("window.ready is not assigned literally - the runtime check will confirm it exists");

for (const [name, re] of [
  ["Date.now()", /Date\.now\s*\(/],
  ["performance.now()", /performance\.now\s*\(/],
  ["setInterval()", /setInterval\s*\(/],
  ["setTimeout()", /setTimeout\s*\(/],
  ["requestAnimationFrame()", /requestAnimationFrame\s*\(/],
  ["unseeded Math.random()", /Math\.random\s*\(/],
]) {
  const at = hit(re);
  if (at.length) warns.push(`${name} at line ${at.join(", ")} - legal only if it never drives visible state under seek(t)`);
}

const ground = /(?:html|body|#stage|\.stage)\s*\{[^}]*background(-color)?\s*:\s*([^;}]+)/i.exec(src);
if (!ground) warns.push("no background declared on html/body/#stage - a mid-cut opacity window can flash the default white canvas");
else if (/rgba\s*\([^)]*,\s*0\s*\)|transparent/i.test(ground[2])) warns.push("the stage ground is transparent - declare an opaque color (the white-flash guard)");

if (!/window\.SFX\s*=\s*\[/.test(src)) warns.push("no window.SFX cue array - the film will be silent unless --audio carries a track");

// ---- tools: ffmpeg, ffprobe and a Chromium on Windows, macOS and Linux.
// The same block sits in every kit script (each runs standalone), so they
// all find the same programs. PATH first, then where installs usually land.
function findTool(name) {
  const win = process.platform === "win32";
  const exe = win ? `${name}.exe` : name;
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
  }
  const spots = [];
  if (win) {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      spots.push(path.join(local, "Microsoft", "WinGet", "Links", exe));
      const packages = path.join(local, "Microsoft", "WinGet", "Packages");
      try {
        for (const entry of readdirSync(packages)) {
          if (!entry.toLowerCase().startsWith("gyan.ffmpeg")) continue;
          for (const folder of readdirSync(path.join(packages, entry))) spots.push(path.join(packages, entry, folder, "bin", exe));
        }
      } catch { /* no winget packages on this PC */ }
    }
    if (process.env.USERPROFILE) spots.push(path.join(process.env.USERPROFILE, "scoop", "shims", exe));
    if (process.env.ProgramFiles) spots.push(path.join(process.env.ProgramFiles, "ffmpeg", "bin", exe));
    spots.push(`C:/ffmpeg/bin/${exe}`);
  } else {
    spots.push(`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`, `/snap/bin/${name}`);
  }
  return spots.find((spot) => existsSync(spot)) ?? null;
}
function needTool(name) {
  const found = findTool(name);
  if (found) return found;
  const how = process.platform === "win32" ? "winget install --id Gyan.FFmpeg -e --accept-source-agreements"
    : process.platform === "darwin" ? "brew install ffmpeg" : "sudo apt install ffmpeg (or your distro's package)";
  console.error(`${name} not found - install ffmpeg (${how}), then run this again`);
  process.exit(1);
}
function findBrowser(override) {
  const home = process.env.HOME ?? "";
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    override,
    process.env.CHROME_PATH,
    // Windows: Chrome, then Edge (on every Windows 10/11). Edge WebView2 is
    // not a fallback - it cannot be launched as a browser on its own.
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    local && `${local}/Google/Chrome/Application/chrome.exe`,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    home && `${home}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ];
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  // Linux: the usual names, on PATH or in the usual folders
  if (process.platform !== "win32") {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "brave-browser"]) {
      const found = findTool(name);
      if (found) return found;
    }
  }
  return null;
}
function needBrowser(override) {
  const found = findBrowser(override);
  if (found) return found;
  console.error("no Chrome, Edge or Chromium found - install one, or pass --chrome <path> / set CHROME_PATH");
  process.exit(1);
}
const executablePath = needBrowser(opts.chrome);

const browser = await chromium.launch({ executablePath, args: ["--allow-file-access-from-files", "--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width, height } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
await page.goto(pathToFileURL(path.resolve(sceneFile)).href);
try {
  await page.evaluate(() => window.ready);
} catch {
  fails.push("window.ready never resolved - the scene cannot render");
}
const canSeek = await page.evaluate(() => typeof window.seek === "function").catch(() => false);
if (!canSeek) fails.push("window.seek(t) is not a function");

// The shot list, when the scene keeps one: every template's FILM.shots with
// its CUTS, or darklight's planned SHOTS. A failure at a time then names the
// shot and the FILM entry to change, and --shots-out hands the list on to
// finish-film for the score's times.
const plan = await page.evaluate((end) => {
  /* global FILM, CUTS, SHOTS */
  const words = (s) => [s.title, s.big, s.caption, s.label, s.prompt, s.text, s.item?.title, s.item?.label].find((v) => typeof v === "string" && v.trim()) ?? "";
  try {
    if (typeof FILM !== "undefined" && Array.isArray(FILM.shots) && typeof CUTS !== "undefined") {
      return FILM.shots.map((s, i) => ({ shot: i + 1, t0: CUTS[i], t1: CUTS[i + 1] ?? end, entry: `FILM.shots[${i}]`, layout: s.layout ?? s.scene ?? "", words: words(s) }));
    }
    if (typeof SHOTS !== "undefined" && Array.isArray(SHOTS)) {
      const list = typeof FILM !== "undefined" && Array.isArray(FILM.features) ? FILM.features : [];
      return SHOTS.map((s, i) => ({ shot: i + 1, t0: s.t0, t1: s.t1, entry: list.includes(s.item) ? `FILM.features[${list.indexOf(s.item)}]` : null, layout: s.kind ?? "", words: words(s) }));
    }
  } catch { /* a scene of its own keeps no shot list */ }
  return null;
}, duration).catch(() => null);
const shotAt = (t) => plan?.findLast((s) => t >= s.t0 - 1e-6) ?? null;
// " (shot 4, FILM.shots[3], word "A BIG WORD")" - empty for a scene with no shot list.
const where = (t) => {
  const s = shotAt(t);
  return s ? ` (shot ${s.shot}${s.entry ? `, ${s.entry}` : ""}${s.layout ? `, ${s.layout}` : ""}${s.words ? ` "${s.words.slice(0, 40)}"` : ""})` : "";
};
if (opts["shots-out"] && plan) writeFileSync(opts["shots-out"], JSON.stringify(plan, null, 2));

// Two paints of one moment: the same picture, or a visible difference? Chromium
// re-rasters a frame a shade differently once big images have been through its
// cache (67 dB measured: a few pixels one level off), so byte equality alone
// failed sound scenes. A state bug moves or recolours something: far below 50 dB.
function samePicture(a, b) {
  if (a.equals(b)) return true;
  const dir = mkdtempSync(path.join(os.tmpdir(), "check-scene-"));
  try {
    writeFileSync(path.join(dir, "a.jpg"), a); writeFileSync(path.join(dir, "b.jpg"), b);
    const run = spawnSync(needTool("ffmpeg"), ["-hide_banner", "-i", path.join(dir, "a.jpg"), "-i", path.join(dir, "b.jpg"), "-lavfi", "psnr", "-f", "null", "-"], { encoding: "utf8" });
    const m = /average:(inf|[\d.]+)/.exec(run.stderr ?? "");
    return m ? m[1] === "inf" || Number(m[1]) >= 50 : false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function shot(t) {
  await page.evaluate((t) => window.seek(t), t);
  await page.evaluate(async () => {
    for (const v of document.querySelectorAll("video")) {
      for (let i = 0; i < 80 && (v.readyState < 2 || v.seeking); i++) await new Promise((r) => setTimeout(r, 25));
    }
  });
  await page.waitForTimeout(90);
  return page.screenshot({ type: "jpeg", quality: 60 });
}

if (canSeek) {
  // 1) determinism: seek t, move away, return - pixels must be identical.
  //    The flag --determinism 0 skips (scenes with legit random paint).
  if (opts.determinism !== "0") {
    // The very first paint after load settles text anti-aliasing a level or
    // two differently (invisible, but not byte-equal), so one throwaway frame
    // goes first - without it the starter scene itself failed this check.
    await shot(0);
    for (const t of [0.5, duration * 0.5, Math.max(0.5, duration - 0.6)]) {
      const a = await shot(t);
      await shot(Math.min(duration - 0.1, t + 0.37));
      const b = await shot(t);
      if (!samePicture(a, b)) fails.push(`seek(${t.toFixed(2)}) paints differently the second time - visible state depends on wall-clock or accumulated state`);
    }
  }
  // 2) dead-air scan: ~6 fps sweep, flag spans >1s where the frame barely moves.
  const step = 1 / 6;
  let prev = null;
  const gaps = [];
  let gapStart = null;
  for (let t = 0; t < duration; t += step) {
    const shotBuf = await shot(t);
    if (prev) {
      let diff = 0;
      const n = Math.min(shotBuf.length, prev.length, 40000);
      for (let i = 0; i < n; i += 7) diff += Math.abs(shotBuf[i] - prev[i]);
      diff /= Math.ceil(n / 7);
      if (diff < 1.2) { if (gapStart === null) gapStart = t; }
      else if (gapStart !== null) { if (t - gapStart > 1.0) gaps.push([gapStart, t]); gapStart = null; }
    }
    prev = shotBuf;
  }
  if (gapStart !== null && duration - gapStart > 1.0) gaps.push([gapStart, duration]);
  for (const [a, b] of gaps) warns.push(`dead air ${a.toFixed(1)}s-${b.toFixed(1)}s${where(a)}: nothing visibly moves - add a sustained-motion route (film-grammar.md) or cut the span`);

  // 3) look check, read from the page itself (no screenshots): words cut off by
  //    the frame edge, words too small to read on a phone, and the brand big on
  //    the end card. Faint text (ghost words, under 30% ink) and masked bands
  //    (a marquee fading out at the edges) run past the edge on purpose.
  const lookStep = 0.25;
  const times = [];
  for (let t = 0.1; t < duration; t += lookStep) times.push(Number(t.toFixed(2)));
  // The brand as a word of its own: the web address ("name.com") is not the brand.
  const brandSource = opts.brand ? `(^|[^\\p{L}\\p{N}.])${String(opts.brand).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}.])` : null;
  const look = await page.evaluate(({ times, W, H, brandSource }) => {
    const named = brandSource ? new RegExp(brandSource, "iu") : null;
    const alphaOf = (color) => {
      const m = /rgba?\(([^)]+)\)/.exec(color);
      if (!m) return 1;
      const parts = m[1].split(/[\s,/]+/).filter(Boolean);
      return parts.length > 3 ? parseFloat(parts[3]) : 1;
    };
    const covers = (r) => r.left <= 1 && r.top <= 1 && r.right >= W - 1 && r.bottom >= H - 1;
    return times.map((t) => {
      window.seek(t);
      const words = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const done = new Set();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent.trim();
        const el = node.parentElement;
        if (!text || !el || done.has(el) || el.closest("script,style,noscript")) continue;
        done.add(el);
        let ink = 1, masked = false, hidden = false;
        for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.display === "none" || cs.visibility === "hidden") { hidden = true; break; }
          ink *= parseFloat(cs.opacity);
          if ((cs.maskImage && cs.maskImage !== "none") || (cs.webkitMaskImage && cs.webkitMaskImage !== "none")) masked = true;
        }
        const cs = getComputedStyle(el);
        ink *= alphaOf(cs.color);
        if (hidden || ink < 0.3) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const r = range.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        // Clip by the boxes that hide overflow, except the stage itself.
        let x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom;
        for (let a = el; a && a !== document.body; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === "visible" && s.overflowY === "visible") continue;
          const b = a.getBoundingClientRect();
          if (covers(b)) continue;
          x0 = Math.max(x0, b.left); y0 = Math.max(y0, b.top); x1 = Math.min(x1, b.right); y1 = Math.min(y1, b.bottom);
        }
        if (x1 - x0 < 1 || y1 - y0 < 1 || x1 <= 0 || x0 >= W || y1 <= 0 || y0 >= H) continue;
        const scale = el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1;
        // A word built one letter per span is judged as the whole word.
        let unit = el;
        while (unit.textContent.trim().length <= 2 && unit.parentElement && unit.parentElement !== document.body) unit = unit.parentElement;
        const whole = document.createRange();
        whole.selectNodeContents(unit);
        const u = whole.getBoundingClientRect();
        words.push({
          text: text.slice(0, 48), size: parseFloat(cs.fontSize) * (scale || 1), cut: !masked && (x0 < -2 || x1 > W + 2), masked,
          unit: unit.textContent.trim().replace(/\s+/g, " ").slice(0, 48), box: [Math.max(0, u.left), Math.max(0, u.top), Math.min(W, u.right), Math.min(H, u.bottom)],
        });
      }
      // The brand is often built one letter per span (so each can slam in):
      // read whole elements for it, not text nodes.
      let brandSize = 0;
      if (named) {
        for (const node of document.querySelectorAll("body *")) {
          const text = node.textContent.trim();
          if (!text || text.length > 80 || !named.test(text) || node.closest("script,style,noscript")) continue;
          let ink = 1, hidden = false;
          for (let a = node; a && a !== document.documentElement; a = a.parentElement) {
            const cs = getComputedStyle(a);
            if (cs.display === "none" || cs.visibility === "hidden") { hidden = true; break; }
            ink *= parseFloat(cs.opacity);
          }
          const r = node.getBoundingClientRect();
          if (hidden || ink < 0.3 || r.width < 1 || r.right <= 0 || r.left >= W || r.bottom <= 0 || r.top >= H) continue;
          const scale = node.offsetHeight ? r.height / node.offsetHeight : 1;
          brandSize = Math.max(brandSize, parseFloat(getComputedStyle(node).fontSize) * (scale || 1));
        }
      }
      return { t, words, brandSize };
    });
  }, { times, W: width, H: height, brandSource });

  // Only what holds for half a second or more counts: a fly-in crosses the
  // edge, and a pop-in starts small, for a moment only.
  const held = (test, key = (w) => w.text) => {
    const runs = new Map(), found = new Map();
    for (const { t, words } of look) {
      const now = new Set(words.filter(test).map(key));
      for (const text of [...runs.keys()]) if (!now.has(text)) runs.delete(text);
      for (const text of now) {
        const since = runs.get(text) ?? t;
        runs.set(text, since);
        if (t - since >= 0.5 - 1e-6 && !found.has(text)) found.set(text, since);
      }
    }
    return [...found];
  };
  for (const [text, t] of held((w) => w.cut)) fails.push(`words cut off by the frame edge at ${t.toFixed(1)}s${where(t)}: "${text}" - shrink them, wrap them, or move them inside the frame`);
  // A vertical film plays under the app's own buttons (TikTok, Reels, Shorts):
  // the tabs on top, the caption and music bar at the bottom, the like and
  // share rail on the right. Words a quarter or more under them are covered.
  if (height > width) {
    const zones = [[0, 0, width, height * 0.06], [0, height * 0.8, width, height], [width * 0.88, height * 0.5, width, height * 0.8]];
    const under = ([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0) > 0
      ? zones.reduce((sum, [a, b, c, d]) => sum + Math.max(0, Math.min(x1, c) - Math.max(x0, a)) * Math.max(0, Math.min(y1, d) - Math.max(y0, b)), 0) / ((x1 - x0) * (y1 - y0))
      : 0;
    for (const [text, t] of held((w) => !w.masked && under(w.box) >= 0.25, (w) => w.unit).slice(0, 5)) fails.push(`words under the app's buttons at ${t.toFixed(1)}s${where(t)}: "${text}" - on a phone the top 6%, the bottom 20% and the right 12% of the lower half are covered; move them toward the middle`);
  }
  const short = Math.min(width, height);
  for (const [text, t] of held((w) => w.size < short * 0.012).slice(0, 5)) warns.push(`words too small to read on a phone at ${t.toFixed(1)}s${where(t)}: "${text}" - at least ${Math.ceil(short * 0.012)}px`);
  if (opts.brand) {
    const endCard = look.filter(({ t }) => t >= duration - 1.5);
    const shown = endCard.some(({ brandSize }) => brandSize >= short * 0.04);
    if (!shown) warns.push(`the end card does not show "${opts.brand}" big (at least ${Math.ceil(short * 0.04)}px) in the last 1.5s - close on the brand, unless a logo picture already does`);
  }
  if (pageErrors.length) fails.push(`page errors: ${[...new Set(pageErrors)].slice(0, 3).join(" | ")}`);
}

// 4) the story, for a scene that tells its shot list (library-film.html sets
//    window.STORY): it opens on what the product is, never says one thing
//    twice, shows the product working, and closes on where to get it.
const story = await page.evaluate(() => (window.STORY ? { ...window.STORY, vo: window.VO ?? [] } : null)).catch(() => null);
if (story?.shots?.length) {
  const shots = story.shots, first = shots[0], last = shots.at(-1);
  if (!["title", "product", "device", "gallery", "split"].includes(first.scene)) fails.push(`story: shot 1 is a ${first.scene} - open on a title or the product itself, so the viewer knows what this is`);
  if (last.scene !== "end") fails.push("story: the last shot is not an end card - close on the brand, the call to action and the address");
  else if (!last.cta || !story.address) fails.push("story: the end card needs a cta and the web address (FILM.address)");
  const twice = (key) => shots.map((s) => s[key]).filter((v, k, all) => v && all.indexOf(v) !== k);
  for (const title of new Set(twice("title"))) fails.push(`story: "${title}" is said twice - each shot says something new`);
  // Nearly twice: two titles made mostly of the same words say one thing. A
  // short tagline echoing a longer opener is a bookend, not a repeat.
  const STOP = new Set("a an and are as at be but by can for from get has have how in into is it its just more no not of on one or our so than that the their them then they this to up was we what when with you your".split(" "));
  const wordsOf = (text) => [...new Set(String(text).toLowerCase().replace(/[^\p{L}\p{N}%\s]/gu, " ").split(/\s+/).filter((w) => w && !STOP.has(w)))];
  const titled = [...new Set(shots.map((s) => s.title).filter(Boolean))].map((title) => ({ title, words: wordsOf(title) }));
  for (let a = 0; a < titled.length; a++) {
    for (let b = a + 1; b < titled.length; b++) {
      const A = titled[a].words, B = titled[b].words, most = Math.max(A.length, B.length);
      const shared = A.filter((w) => B.includes(w)).length;
      if (most && (most >= 2 ? shared / most >= 0.75 : A.join() === B.join())) fails.push(`story: "${titled[a].title}" and "${titled[b].title}" say nearly the same thing - each shot says something new`);
    }
  }
  const brandWords = new Set(wordsOf(story.brand ?? ""));
  const uses = new Map();
  for (const { words } of titled) for (const w of words) if (w.length >= 4 && !brandWords.has(w)) uses.set(w, (uses.get(w) ?? 0) + 1);
  for (const [w, n] of uses) if (n >= 3) warns.push(`story: "${w}" is in ${n} titles - say it once and let the pictures carry it`);
  for (const id of new Set(twice("feature"))) fails.push(`story: feature ${id} is shown twice - one shot per feature`);
  if (!shots.some((s) => s.product)) fails.push("story: no shot shows the product - add a product, split or terminal shot of the real thing");
  if (story.vo.length) {
    if (!first.vo) fails.push("story: the voice is silent on shot 1 - the first words heard say what this is");
    const most = Math.min(6, story.end / 3);
    const marks = [0, ...story.vo.map((l) => l.t).sort((a, b) => a - b), story.end];
    for (let k = 1; k < marks.length; k++) {
      if (marks[k] - marks[k - 1] > most) fails.push(`story: no voice line starts between ${marks[k - 1].toFixed(1)}s and ${marks[k].toFixed(1)}s - give a shot in that span a vo line (at most ${most.toFixed(1)}s apart)`);
    }
  }
  // A picture the viewer has to read: held long enough, and big enough in the
  // frame. Measured late in each shot, clipped by the boxes that hide overflow.
  const seen = await page.evaluate(({ shots, W, H }) => {
    const sections = [...document.querySelectorAll("#shots > section")];
    return shots.map((s, k) => {
      if (!sections[k]) return null;
      window.seek(s.t0 + (s.t1 - s.t0) * 0.75);
      let best = 0, any = false;
      for (const img of sections[k].querySelectorAll("img")) {
        if (!img.getClientRects().length) continue;
        any = true;
        const r = img.getBoundingClientRect();
        let x0 = Math.max(0, r.left), y0 = Math.max(0, r.top), x1 = Math.min(W, r.right), y1 = Math.min(H, r.bottom);
        for (let a = img.parentElement; a && a !== document.body; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
          const b = a.getBoundingClientRect();
          x0 = Math.max(x0, b.left); y0 = Math.max(y0, b.top); x1 = Math.min(x1, b.right); y1 = Math.min(y1, b.bottom);
        }
        best = Math.max(best, (Math.max(0, x1 - x0) * Math.max(0, y1 - y0)) / (W * H));
      }
      return any ? best : null;
    });
  }, { shots, W: width, H: height }).catch(() => []);
  // 1.2s at speed 1; a faster film asked for quicker reading, never under 0.8s.
  const least = Math.max(0.8, 1.2 / (story.speed || 1));
  shots.forEach((s, k) => {
    const held = s.t1 - s.t0;
    if (s.product && held < least - 1e-3) fails.push(`look: shot ${k + 1} (${s.scene}) shows the product for only ${held.toFixed(1)}s - hold it at least ${least.toFixed(1)}s: hold: 1.5 on it, fewer shots, or a longer film`);
    if (seen[k] != null && seen[k] < 0.1) fails.push(`look: the picture in shot ${k + 1} (${s.scene}) fills only ${Math.round(seen[k] * 100)}% of the frame - too small to read; give it a product or split shot`);
  });
  if (!fails.some((f) => f.startsWith("story:"))) notes.push(`story: ${shots.map((s) => s.scene).join(" > ")}`);
}
await browser.close();

// ---------- report ----------
for (const n of notes) console.log(`  note  ${n}`);
for (const w of warns) console.log(`  warn  ${w}`);
if (fails.length) {
  console.error("check FAILED:");
  for (const f of fails) console.error(`  fail  ${f}`);
  // The one to fix first: a scene that errors, never resolves or cannot seek
  // hides every other fault behind it.
  console.error(`  next  ${fails.find((f) => /^(window\.|page errors|seek\()/.test(f)) ?? fails[0]}`);
  process.exit(1);
}
console.log(`check ${path.basename(sceneFile)}: ok${warns.length ? ` (${warns.length} warning${warns.length === 1 ? "" : "s"})` : ""}`);
