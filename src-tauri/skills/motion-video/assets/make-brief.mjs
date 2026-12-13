// make-brief.mjs - turns the user's own words into the film's brief, without
// rewriting them. What the user said is kept exactly; only the slots they left
// empty are filled, from the presets and the inventory, and each slot says where
// its value came from. Only what cannot be guessed safely becomes a question:
// two at most (ask_user's limit), each with a recommended answer.
//
//   node make-brief.mjs --run video/run-<id> --prompt "<the user's message>" [--inventory inventory.json] [--kind desktop|apk|web] [--refs <file>]...
//   node make-brief.mjs --run video/run-<id> --set shape=landscape --set duration=15   (after the answers)
//
// The look is a ready-made template unless the user brought their own design:
// pictures or videos pasted as the reference (--refs, or the message's
// "[Attached files]" lines), or a message that spells the design out (colours,
// type, transitions, scene by scene). Then the brief says so, and TEMPLATE is none.
//
// Writes video/run-<id>/brief.json and prints:
//   - the brief as a table to show the user ("From you" / "Filled by default")
//   - QUESTIONS: a JSON array in ask_user's shape, or "none" - then just start.
// --set values count as the user's own (an answer, or a correction mid-run), and
// a later run keeps the earlier brief's user slots: an answer is never lost.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const die = (message) => { console.error(message); process.exit(1); };
const argv = process.argv.slice(2);
const opts = { set: [], refs: [] };
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) die(`unexpected argument ${arg}`);
  const key = arg.slice(2);
  if (key === "set") opts.set.push(argv[++i]);
  else if (key === "refs") opts.refs.push(...String(argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  else opts[key] = argv[++i];
}
if (!opts.run) die('usage: node make-brief.mjs --run video/run-<id> --prompt "<message>" [--inventory f] [--kind k] [--set slot=value]');
const runDir = path.resolve(opts.run);
const briefFile = path.join(runDir, "brief.json");
const previous = existsSync(briefFile) ? JSON.parse(readFileSync(briefFile, "utf8")) : null;
const prompt = opts.prompt ?? previous?.prompt ?? "";
const text = prompt.toLowerCase();
// Only the words the user typed are read loosely: the chat's "Video details"
// list and the attachment note are the app's ("--grid story" is not the
// Instagram shape, "capture-apk" not a phone app).
const userText = text.split("video details (each one is checked")[0].split("[attached files]")[0];
// The details list carries the user's choices as make-brief flags; they count
// as passed even when the model leaves them off the command.
const detailsAt = prompt.indexOf("Video details (each one is checked");
const detailSets = detailsAt < 0 ? [] : [...prompt.slice(detailsAt).split("[Attached files]")[0].matchAll(/--set (\w+)=("[^"]*"|\S+)/g)]
  .map(([, key, value]) => `${key}=${value.replace(/^"|"$/g, "").replace(/[.,;]+$/, "")}`);
const inventory = opts.inventory && existsSync(opts.inventory) ? JSON.parse(readFileSync(opts.inventory, "utf8")) : null;

const SHAPES = {
  vertical: { width: 1080, height: 1920, label: "Vertical 1080x1920 (Reels, TikTok, Shorts)" },
  landscape: { width: 1920, height: 1080, label: "Landscape 1920x1080 (YouTube, website)" },
  square: { width: 1080, height: 1080, label: "Square 1080x1080 (feed)" },
};
// The funk tracks are only ever picked by name, never as a default.
const TRACKS = ["geometric-motion.mp3", "boom-bap-90s.mp3", "beatbox-remix.mp3", "mic-check-freestyle.mp3",
  "funk-parade.mp3", "jingle-funk.mp3", "strut-funk.mp3", "groovy-energetic.mp3"];
// The house track when the user names no music. It runs 45s; a longer film
// gets one of the 90s tracks instead, so the music never stops before the end.
const DEFAULT_TRACK = { name: "geometric-motion.mp3", seconds: 45 };
// Where each built-in track's groove begins: its first attack on a downbeat,
// measured Nov 6 (silences, a jingle then a gap, slow swells before it). The
// film plays the track from there, so its first hit is the film's first frame
// and the intro transition lands on the music; beats.json is made with --start.
const TRACK_START = {
  "geometric-motion.mp3": 6.48, "boom-bap-90s.mp3": 0.08, "beatbox-remix.mp3": 1.88, "mic-check-freestyle.mp3": 0.02,
  "funk-parade.mp3": 4.73, "jingle-funk.mp3": 11.09, "strut-funk.mp3": 0.71, "groovy-energetic.mp3": 1.08,
};
const DEFAULT_ROOM = DEFAULT_TRACK.seconds - TRACK_START[DEFAULT_TRACK.name];
const LONG_TRACKS = ["boom-bap-90s.mp3", "beatbox-remix.mp3", "mic-check-freestyle.mp3"];
const KINDS = { desktop: "Desktop software on this PC", apk: "An Android app (phone)", web: "A website" };
// The speed slot: one number, or { text, elements, transitions, typing } -
// the same shape as FILM.speed, held to motion.js's 0.5..3.
const SPEED_PARTS = ["text", "elements", "transitions", "typing"];
const DEFAULT_SPEED = 1.25;
// The narrators make-voice.mjs reads with (edge-tts); --set narrator= takes these words or a voice name.
const NARRATORS = { male: "en-US-AndrewNeural", female: "en-US-AriaNeural" };
const speedOf = (v) => (Number(v) > 0 ? Math.min(3, Math.max(0.5, Number(v))) : 1);
// "1.5", or "text=1,elements=1.5,..." (":" works too) for each part on its own.
function parseSpeed(value) {
  const parts = Object.fromEntries([...String(value).matchAll(/(\w+)\s*[:=]\s*([\d.]+)/g)].filter(([, k]) => SPEED_PARTS.includes(k)).map(([, k, n]) => [k, speedOf(n)]));
  if (!Object.keys(parts).length) return speedOf(value);
  return Object.fromEntries(SPEED_PARTS.map((k) => [k, parts[k] ?? 1]));
}
// How long each template's shots run at speed 1 (its own guidance). A faster
// film cuts as much more often as it moves - 2x is twice the shots, or the
// moves finish early and the shot sits (Nov 2: 2x read the same as 1.25x) -
// and never under half a second, which score-video calls too frantic to read.
const SHOT_SECONDS = { kinetic: 1.2, film: 0.8, story: 2, tour: 2, reference: 2, custom: 2 };
const elementsSpeed = (v) => (v && typeof v === "object" ? v.elements : v);
const shotLength = (base, speed) => Math.max(0.5, base / elementsSpeed(speed));

const you = (value) => ({ value, from: "you" });
const fallback = (value, why) => ({ value, from: "default", why });
const slots = {};

// ---- what the prompt says, read literally
// "30s", "30 sec", "30-second"
const seconds = /(\d+(?:\.\d+)?)[\s-]*(?:s|sec|secs|second|seconds)\b/.exec(userText);
const minutes = /(\d+(?:\.\d+)?)[\s-]*(?:min|mins|minute|minutes)\b/.exec(userText);
if (seconds) slots.duration = you(Number(seconds[1]));
else if (minutes) slots.duration = you(Number(minutes[1]) * 60);

if (/\b(vertical|portrait|9:16|reels?|tiktok|shorts|story|stories)\b/.test(userText)) slots.shape = you("vertical");
else if (/\b(landscape|horizontal|16:9|youtube|widescreen)\b/.test(userText)) slots.shape = you("landscape");
else if (/\b(square|1:1)\b/.test(userText)) slots.shape = you("square");
if (/\b(4k|uhd|2160p?)\b/.test(userText)) slots.resolution = you("4k");

if (/\b(no|without)\s+(background\s+)?music\b/.test(userText)) slots.music = you("none");
else {
  // Whole words: "mic" inside "dynamic" is not the mic-check track.
  const named = TRACKS.find((t) => new RegExp(`\\b(${t.replace(".mp3", "").replace(/-/g, " ")}|${t.split("-")[0]})\\b`).test(userText));
  if (named) slots.music = you(named);
}
if (/\b(no|without)\s+(sound\s+effects?|sfx|click sounds?)\b/.test(userText)) slots.sfx = you(false);
else if (/\b(sound\s+effects?|sfx|click sounds?|music effects?)\b/.test(userText)) slots.sfx = you(true);
if (/\b(no|without)\s+(voice|voiceover|voice-over|narration)\b/.test(userText)) slots.voice = you(false);
else if (/\b(voice|voiceover|voice-over|narrat\w*)\b/.test(userText)) slots.voice = you(true);
if (slots.voice?.value && /\b(female|woman|girl|lady)\b/.test(userText)) slots.narrator = you(NARRATORS.female);
else if (slots.voice?.value && /\b(male|man|guy)\b/.test(userText)) slots.narrator = you(NARRATORS.male);
if (/\b(new|fresh)\s+(take|recording)|real-?time|record (it )?(live|now)\b/.test(userText)) slots.fresh_take = you(true);
// How fast everything moves (FILM.speed, motion.js M.speeds): "2x faster",
// "much faster", "fast-paced". 1 is the pace the templates were written at.
const timesFaster = /\b(\d(?:\.\d+)?)\s*x\s*(faster|speed)\b/.exec(userText);
if (timesFaster) slots.speed = you(speedOf(timesFaster[1]));
else if (/\b(much|way|super|very) (faster|quicker)|\bvery fast\b/.test(userText)) slots.speed = you(2);
else if (/\b(faster|quicker|fast[- ]paced|snappy|speed (it|this) up)\b/.test(userText)) slots.speed = you(1.5);

const demo = /\b(demo|walkthrough|walk through|tutorial|how (it|to) works?|explainer)\b/.test(userText);

// The look: which finished template the film is built on. Code picks it, not
// the model - left to choose, the agent took the first template named every
// time (Oct 19: three looks shipped, every film came out as the tour).
const LOOKS = {
  kinetic: { file: "kinetic-promo.html", label: "Kinetic launch - fast, dark, huge words on the beat, screens in 3D" },
  // The same template at pace "film": scored as a kinetic film, never parked.
  film: { file: "kinetic-promo.html", label: "Kinetic film - faster still: whip pans, colour flips, zooms through letters, motion blur" },
  story: { file: "story-promo.html", label: "Story ad - one idea per shot on warm paper, problem to answer" },
  tour: { file: "site-promo.html", label: "Product tour - screens and crops on plates, colour washes" },
  darklight: { file: "darklight-promo.html", label: "Dark to light - a dark wall of windows turning into soft lavender cards" },
  // The user's own design is the scene library styled to it, never a scene from scratch.
  reference: { file: "library-film.html", label: "Your own design - built to the pictures or videos you gave" },
  custom: { file: "library-film.html", label: "Your own design - built to the look you described" },
};
// "story" alone is the Instagram shape, not this look.
if (/\b(story[- ]?(ad|led|telling)|tells? (a|the) story|calm|premium|elegant|emotional|minimal)\b/.test(userText)) slots.look = you("story");
else if (/\b(kinetic[- ](film|video)|whip[- ]?pans?|whips|motion[- ]blur|never (still|stops|parks?))\b/.test(userText)) slots.look = you("film");
else if (/\b(kinetic|launch|hype|energetic|punchy|typography|fast[- ]paced)\b/.test(userText)) slots.look = you("kinetic");
else if (/\b(tour|showcase|every feature|all (the )?features|product tour)\b/.test(userText)) slots.look = you("tour");

// The user's own design outranks every template.
// Pictures and videos pasted into the chat arrive as "[Attached files]" lines;
// audio there is the user's music. Pictures they call their own screens are
// shots to fill a template with, not a design to copy.
const attachedOf = (kind) => [...prompt.matchAll(new RegExp(`^- .+? \\((${kind})\\b[^)]*\\) at (.+?) - `, "gm"))].map((m) => m[2].trim());
for (const ref of opts.refs) if (!existsSync(ref)) die(`--refs: no file at ${ref}`);
const refs = [...new Set([...opts.refs.map((r) => path.resolve(r)), ...attachedOf("image|video")])];
const asShots = /\b(use (these|this|them|the attached)\b.{0,30}\b(as|for) (the )?(shots?|screens?|screenshots?|pictures?|footage)|(these|attached) (are|is) (my|our|the) (app|site|website|product)'?s? (screens?|screenshots?))\b/.test(userText);
// A described design: three kinds of design detail in the user's own words.
const DESIGN_CUES = [
  /#[0-9a-f]{3}(?:[0-9a-f]{3})?\b/,
  /\b(font|fonts|typeface|serif|sans[- ]serif|handwritten)\b/,
  /\b(palette|colou?r scheme|colou?rs|gradient|neon|pastel|monochrome|black and white)\b/,
  /\b(background|backdrop)\b/,
  /\b(transitions?|wipes?|glitch|zoom[- ](in|out)|slides? in|fades? in|morph|parallax|particles)\b/,
  /\b(aesthetic|inspired by|in the style of|similar to|vibe|retro|vintage|futuristic|cyberpunk|brutalist|glassmorphism|isometric|hand-?drawn|3d)\b/,
  /\b(scene|shot|slide) ?\d\b|\b(first|second|third|opening|final|last) (scene|shot)\b|\b\d+(\.\d+)?\s*s\s*[-–]\s*\d+(\.\d+)?\s*s\b/,
  /\b(camera|dolly|close-?up|logo (animation|reveal))\b/,
];
const described = DESIGN_CUES.filter((cue) => cue.test(userText)).length >= 3;
// A bundled look that has a finished template is that template, not a
// reference to copy by hand: the hand-written dark-to-light films named the
// wrong feature under the window in focus and lost cards off the edge (Oct 20).
const TEMPLATE_LOOKS = { "dark-to-light": "darklight" };
const lookOf = (file) => TEMPLATE_LOOKS[path.basename(file).replace(/\.[^.]+$/, "").toLowerCase()];
const templateLook = refs.map(lookOf).find(Boolean) ?? (/\bdark[- ]to[- ]light\b/.test(userText) ? "darklight" : null);
const ownRefs = refs.filter((file) => !lookOf(file));
if (templateLook && !ownRefs.length) slots.look = you(templateLook);
else if (ownRefs.length && !asShots) {
  slots.look = you("reference");
  slots.refs = you(ownRefs);
} else if (described) slots.look = you("custom");
const music = attachedOf("audio")[0];
if (music && !slots.music) slots.music = you(music);

// The product: the inventory's brand, or a name the prompt quotes.
const quoted = /"([^"]{2,60})"/.exec(prompt)?.[1];
if (quoted) slots.product = you(quoted);
else if (inventory?.brand && text.includes(String(inventory.brand).toLowerCase())) slots.product = you(inventory.brand);
else if (inventory?.brand) slots.product = { value: inventory.brand, from: "inventory" };

if (opts.kind) slots.kind = { value: opts.kind, from: "you" };
else if (/\b(apk|android|phone app|mobile app)\b/.test(userText)) slots.kind = you("apk");
else if (/\b(website|web ?site|landing page|web app|url|https?:)/.test(userText)) slots.kind = you("web");
else if (/\b(software|desktop|app on (my|this) pc|program|\.exe)\b/.test(userText)) slots.kind = you("desktop");
else if (inventory?.kind) slots.kind = { value: inventory.kind, from: "inventory" };

// Features the prompt names: an inventory feature whose name, label or
// shortcut appears in the prompt whole, or that shares a distinctive word with
// it - a word at most two features use ("broadcast" picks the broadcast bar;
// "pane", on a dozen labels, picks nothing). Words about making the film
// ("record", "crop", "maximize the app") and the brand's own words never count.
const singular = (w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const words = (s) => (String(s).toLowerCase().match(/[a-z0-9+]+/g) ?? []).filter((w) => w.length > 3).map(singular);
const FILM_WORDS = new Set(("make made video videos motion record recording take takes film real time realtime fresh " +
  "file monitor screen second minute vertical landscape square music sound effect voice voiceover build crop stop " +
  "start show using with from that this only then into their your both maximize maximise minimize window app " +
  "software program taskbar the and new old any").split(" ").map(singular));
const brandWords = new Set(words(inventory?.brand ?? ""));
const promptWords = new Set(words(text).filter((w) => !FILM_WORDS.has(w) && !brandWords.has(w)));
const shown = (inventory?.features ?? []).filter((f) => f.kind !== "section");
const usedBy = (word) => shown.filter((f) => words(f.label ?? f.name).includes(word)).length;
const named = shown.filter((f) => {
  // A label made only of film words ("Maximize") is the user setting up the
  // shot, not asking to see that feature.
  const exact = [f.label, f.shortcut].filter(Boolean).some((s) =>
    String(s).length > 3 && text.includes(String(s).toLowerCase()) && words(s).some((w) => !FILM_WORDS.has(w)));
  return exact || words(f.label ?? f.name).some((w) => promptWords.has(w) && usedBy(w) <= 2);
});
if (named.length) slots.features = you(named.slice(0, 6).map((f) => ({ id: f.id, name: f.name })));

// ---- the user's corrections and answers, which win over everything
for (const pair of [...detailSets, ...opts.set]) {
  const [key, ...rest] = pair.split("=");
  let value = rest.join("=");
  if (key === "duration") value = Number(value);
  if (key === "sfx" || key === "voice" || key === "fresh_take") value = value === "true" || value === "yes" || value === "on";
  if (key === "speed") value = parseSpeed(value);
  if (key === "music_start") value = Math.max(0, Number(value) || 0);
  if (key === "narrator") value = NARRATORS[value] ?? value;
  slots[key] = you(value);
}
// An earlier brief's answers stay unless this run sets the same slot again.
for (const [key, slot] of Object.entries(previous?.slots ?? {})) {
  if (slot.from === "you" && (!slots[key] || slots[key].from !== "you")) slots[key] = slot;
}
// Leaving the templates takes the user's own design: a model may not set
// itself free of them.
if (slots.look?.value === "reference" && !slots.refs?.value?.length) die("look=reference needs the user's own pictures or videos - pass them with --refs <file>");
if (slots.look?.value === "custom" && !described) die("look=custom needs a message that describes the design (colours, type, transitions, scenes) - this one does not, so build on a template: --set look=kinetic, story or tour");
if (slots.look && !(slots.look.value in LOOKS)) die(`unknown look "${slots.look.value}" - one of ${Object.keys(LOOKS).join(", ")}`);
if (slots.version && !["v1", "v2"].includes(slots.version.value)) die(`unknown version "${slots.version.value}" - v1 (the original grounds) or v2 (pure white)`);
if (slots.resolution && !["hd", "4k"].includes(slots.resolution.value)) die(`unknown resolution "${slots.resolution.value}" - hd or 4k`);

// ---- the empty slots, filled from the presets
slots.shape ??= fallback("vertical", "the preset for an ad");
// The template version: v1 the original grounds, v2 the same templates on pure white.
slots.version ??= /\b(v2|white (back)?ground|light (back)?ground|on white|all white)\b/.test(userText) ? you("v2") : fallback("v1", "the original templates; v2 is the same on pure white");
slots.resolution ??= fallback("hd", "1080p plays everywhere and renders fast");
slots.duration ??= fallback(slots.shape.value === "square" ? 15 : demo ? 60 : 30, demo ? "a product demo runs up to ~60s" : "an ad runs 15-30s");
// The house track by default; a film longer than it gets a 90s track picked at
// random, and that pick stays picked: answering a question must not change it.
const fitsDefault = slots.duration.value <= DEFAULT_ROOM - 1;
const keptDefault = previous?.slots?.music?.from === "default" &&
  (previous.slots.music.value === DEFAULT_TRACK.name) === fitsDefault ? previous.slots.music : null;
slots.music ??= keptDefault ?? (fitsDefault
  ? fallback(DEFAULT_TRACK.name, "the house track, used when no music is asked for")
  : fallback(LONG_TRACKS[Math.floor(Math.random() * LONG_TRACKS.length)], `a ${slots.duration.value}s film runs past the house track's ${Math.floor(DEFAULT_ROOM)}s from its first hit - a 90s built-in track, picked at random`));
// A built-in track starts on its first hit, unless the user set the start.
if (TRACK_START[slots.music.value] != null && !slots.music_start) {
  slots.music_start = fallback(TRACK_START[slots.music.value], "the track's lead-in is cut, so its first hit lands on the film's first frame");
}
// An app that solves one pain reads best as a story; a site or a program
// launches. A slot the user set, or an earlier brief's pick, stays.
slots.look ??= previous?.slots?.look?.from === "default" ? previous.slots.look
  : slots.kind?.value === "apk" ? fallback("story", "a phone app reads best as a story: the problem, then the app as the answer")
  : fallback("kinetic", "a launch film: the look the reference ads use");
slots.sfx ??= fallback(true, "clicks, typing and hovers get sounds");
slots.voice ??= fallback(false, "no voiceover unless asked");
if (slots.voice.value) slots.narrator ??= fallback(NARRATORS.male, "the house narrator: a clear male voice");
slots.fresh_take ??= fallback(true, "every film is a new take; old footage is never reused");
slots.speed ??= fallback(DEFAULT_SPEED, "a touch faster than the templates' own pace, which reads slow");
if (!slots.features && inventory?.features?.length) {
  const picks = inventory.features.filter((f) => f.kind !== "section").slice(0, 4);
  slots.features = { value: picks.map((f) => ({ id: f.id, name: f.name })), from: "inventory", why: "the first features the product lists about itself" };
}

// ---- questions: only what cannot be guessed safely, two at most
const questions = [];
if (!slots.product) {
  questions.push({ header: "Which product", question: "Which app, site or program should the video show?", why: "Nothing in the project names it, and filming the wrong one wastes the whole take.", options: [] });
}
if (!slots.kind) {
  questions.push({
    header: "What kind",
    question: "Where does it run?",
    why: "Each kind is recorded a different way.",
    options: Object.entries(KINDS).map(([value, label], i) => ({ label, description: `recorded as ${value}`, recommended: i === 0 })),
  });
}
// The shape is the one default that is expensive to get wrong (a full re-render),
// so it is asked when nothing in the prompt hints at it and a slot is left.
if (slots.shape.from === "default" && questions.length < 2) {
  questions.push({
    header: "Video shape",
    question: "What shape should the video be?",
    why: "Changing it later means building the film again.",
    options: Object.entries(SHAPES).map(([value, s]) => ({ label: s.label, description: value, recommended: value === "vertical" })),
  });
}

const shape = SHAPES[slots.shape.value] ?? SHAPES.vertical;
// 4K is each shape doubled; render-video encodes it at H.264 Level 5.2.
const times = slots.resolution.value === "4k" ? 2 : 1;
const brief = {
  prompt,
  slots,
  size: { width: shape.width * times, height: shape.height * times },
  questions: questions.slice(0, 2),
  // finish-film holds the scene to this: too few shots and a faster film only finishes its moves early.
  shot_seconds: SHOT_SECONDS[slots.look.value] ? Number(shotLength(SHOT_SECONDS[slots.look.value], slots.speed.value).toFixed(2)) : null,
  updated: new Date().toISOString(),
};
mkdirSync(runDir, { recursive: true });
writeFileSync(briefFile, JSON.stringify(brief, null, 2));

// ---- what the user sees
const show = (key, slot) => {
  const v = slot.value;
  if (key === "features") return v.map((f) => `${f.id} ${f.name}`).join(", ");
  if (key === "duration" || key === "music_start") return `${v}s`;
  if (key === "speed") return typeof v === "object" ? SPEED_PARTS.map((k) => `${k} ${v[k]}x`).join(", ") : `${v}x`;
  if (key === "shape") return SHAPES[v]?.label ?? v;
  if (key === "resolution") return v === "4k" ? "4K - every side doubled" : "HD (1080p)";
  if (key === "look") return LOOKS[v]?.label ?? v;
  if (key === "version") return v === "v2" ? "v2 template - pure white" : "v1 templates - the original grounds";
  if (key === "refs") return v.map((r) => path.basename(r)).join(", ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
};
const NAMES = { product: "Product", kind: "Kind", look: "Look", version: "Template", ...(slots.refs ? { refs: "Design from" } : {}), shape: "Shape", resolution: "Resolution", duration: "Length", speed: "Speed", features: "Features shown", music: "Music", ...(slots.music_start?.value ? { music_start: "Music starts at" } : {}), sfx: "Sound effects", voice: "Voiceover", ...(slots.voice.value ? { narrator: "Narrator" } : {}), fresh_take: "Fresh take" };
console.log("| Slot | From you | Filled by default |");
console.log("|---|---|---|");
for (const [key, label] of Object.entries(NAMES)) {
  const slot = slots[key];
  if (!slot) { console.log(`| ${label} | | (asked below) |`); continue; }
  const value = show(key, slot);
  console.log(slot.from === "you" ? `| ${label} | ${value} | |` : `| ${label} | | ${value} |`);
}
console.log("");
// The one template to copy: the agent copies this file, never another.
// finish-film refuses a scene that is not it.
// v2 is the same template on pure white: the file beside it, "-v2" before ".html".
const template = slots.version.value === "v2" ? LOOKS[slots.look.value].file.replace(/\.html$/, "-v2.html") : LOOKS[slots.look.value].file;
// The speed goes in the FILM block as it stands in the brief, and sets how
// many shots the film needs: each template's shot length over the speed.
const speedLine = JSON.stringify(slots.speed.value).replace(/"/g, "");
const shotSeconds = brief.shot_seconds;
// A voiceover is written into the shots: finish-film records each vo line at its shot's cut.
const voiceLine = slots.voice.value ? `, and a short vo: "..." line on each shot the narrator speaks over (about 2 words per second of room, until the next vo line)` : "";
const pacing = ` - put speed: ${speedLine} in its FILM block${shotSeconds ? `, and give it one shot per ~${shotSeconds.toFixed(1)}s (about ${Math.round(slots.duration.value / shotSeconds)} shots)` : ""}${voiceLine}`;
// The user's own design: the library's shots, styled through FILM.style to what they gave.
const own = template.startsWith("library-film")
  ? ` - the user's own design: set FILM.style (ground, paper, accent, ink, type, words, cut, texture, hud) to match ${
    slots.refs ? `their references: ${slots.refs.value.join(", ")} (look at each first: view_image, or watch_video for a video)` : "the design their message describes"}, and give each shot one scene from the library (title, product, split, stat, trio, terminal, price, end) that says one new thing`
  : "";
console.log(`TEMPLATE: video/${template}${slots.look.value === "film" ? ' - the kinetic film: put pace: "film" in its FILM block' : ""}${own}${pacing}`);
// The beat grid on the film's clock: the template's cuts snap to it, so every transition lands on a beat.
const song = slots.music.value;
if (song && song !== "none") {
  console.log(`BEATS: node video/detect-beats.mjs ${TRACK_START[song] != null ? `video/music/${song}` : JSON.stringify(song)} --start ${slots.music_start?.value ?? 0} -o $run/beats.json - FILM.beats = its beats_sec and FILM.drop = its drop_sec as they stand (already on the film's clock, no subtracting)`);
}
console.log(`QUESTIONS: ${brief.questions.length ? JSON.stringify(brief.questions) : "none"}`);
console.log(`wrote ${briefFile}`);
