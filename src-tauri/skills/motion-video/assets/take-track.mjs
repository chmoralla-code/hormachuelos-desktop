// take-track.mjs - the drawn pointer and the auto camera for a recorded take,
// read from what really happened: its actions.log, put on the take's clock.
//
//   node take-track.mjs --run video/run-<id> [--out-w 1920] [--max-zoom 2.2] [--rec 1920x1080]
//
// Reads take.json (start_epoch, the script's size), actions.log and the size of
// take.mp4 (ffprobe, or --rec), and writes track.js into the run folder:
//   window.TRACK = { rec: [w, h], device, events: [...], zoom: [...] }
// events: every logged step in take seconds and recording pixels.
// story:  one { shot, in, out } span per scripted shot, trimmed to its action.
// zoom:   camera keys { t, x, y, zoom } that M.zoomAt eases between:
//   - a click, double-click or hover pushes in on its target (1.8x, or the
//     step's own "zoom"), never past --max-zoom or 2x the recording's pixels;
//   - the next target still inside the middle of the frame keeps the camera
//     still, one further off pans to it at the same zoom;
//   - a scroll or drag pulls back to the whole frame first, since the page
//     moves under the pointer;
//   - 1.2s with nothing happening pulls back out.
// The scene loads it with <script src="track.js"> and draws it with
// M.pointer(rec, TRACK).at(t, zoom) and M.push(M.zoomAt(TRACK, t), ...).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ACTS = new Set(["click", "dclick", "hover", "drag", "scroll", "type", "key"]);
const PUSH = new Set(["click", "dclick", "hover"]);
const DRAG_S = 0.6; // matches motion.js: a drag's press began this long before its logged end
const DEFAULT_ZOOM = 1.8;
const r3 = (v) => Math.round(v * 1000) / 1000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function readLog(lines, { start, scale = [1, 1] }) {
  const [sx, sy] = scale;
  const events = [];
  for (const line of lines) {
    if (!ACTS.has(line.do) || line.dry) continue;
    const ev = { t: r3(line.t - start), do: line.do };
    if (line.shot) ev.shot = line.shot;
    for (const f of ["x", "x1", "x2"]) if (typeof line[f] === "number") ev[f] = r3(line[f] * sx);
    for (const f of ["y", "y1", "y2"]) if (typeof line[f] === "number") ev[f] = r3(line[f] * sy);
    if (line.do === "type") {
      ev.text = line.text ?? "";
      ev.start = r3((line.start ?? line.t - ev.text.length * 0.07) - start);
      ev.end = r3((line.end ?? line.t) - start);
    }
    if (line.do === "key") ev.keys = line.keys ?? line.k;
    if (line.do === "scroll") ev.n = line.n;
    if (line.zoom !== undefined) ev.zoom = line.zoom;
    events.push(ev);
  }
  return events.sort((a, b) => a.t - b.t);
}

// When an event starts taking the screen (a drag begins before its logged end).
const begins = (ev) => (ev.do === "drag" ? ev.t - DRAG_S : ev.do === "type" ? ev.start : ev.t);
const ends = (ev) => (ev.do === "type" ? ev.end : ev.t);

export function buildZoom(events, { rec, outW = 1920, maxZoom = 2.2 }) {
  const [w, h] = rec;
  const cap = Math.max(1, Math.min(maxZoom, (2 * w) / outW)); // past 2x the source pixels text goes soft
  const keys = [{ t: 0, x: w / 2, y: h / 2, zoom: 1 }];
  // Hold where the camera is until t0, then ease to the new framing by t1.
  const go = (t0, t1, x, y, zoom) => {
    const last = keys.at(-1);
    t0 = Math.max(t0, last.t);
    t1 = Math.max(t1, t0 + 0.3);
    if (t0 > last.t) keys.push({ t: r3(t0), x: last.x, y: last.y, zoom: last.zoom });
    keys.push({ t: r3(t1), x: r3(x), y: r3(y), zoom: r3(zoom) });
  };
  const acts = events.filter((ev) => ACTS.has(ev.do));
  acts.forEach((ev, i) => {
    const cur = keys.at(-1);
    if (ev.do === "scroll" || ev.do === "drag" || ev.zoom === false || ev.zoom === 1) {
      if (cur.zoom > 1) go(begins(ev) - 0.7, begins(ev) - 0.1, w / 2, h / 2, 1);
    } else if (PUSH.has(ev.do)) {
      const arrive = ev.t - 0.15;
      if (cur.zoom > 1.01) {
        // Already in: stay put while the target sits in the middle 60% of the
        // view, otherwise pan to it at the same zoom.
        const inside = Math.abs(ev.x - cur.x) < (0.3 * w) / cur.zoom && Math.abs(ev.y - cur.y) < (0.3 * h) / cur.zoom;
        if (!inside) go(arrive - 0.5, arrive, ev.x, ev.y, cur.zoom);
      } else {
        const zoom = typeof ev.zoom === "number" ? clamp(ev.zoom, 1, 3) : clamp(DEFAULT_ZOOM, 1, cap);
        go(arrive - 0.6, arrive, ev.x, ev.y, zoom);
      }
    }
    // Nothing for a while after this: pull back out.
    const next = acts[i + 1];
    const quiet = ends(ev) + 1.2;
    if (keys.at(-1).zoom > 1 && (!next || begins(next) - 0.75 > quiet + 0.8)) go(quiet, quiet + 0.8, w / 2, h / 2, 1);
  });
  return keys;
}

// The take as a story: one span per scripted shot (one feature each), cut in
// 0.6s before its first action and out 0.8s after its last, so the film jumps
// from action to action and the waiting between them (loading, finding the
// next button) never reaches the screen. A scene plays shot i from story[i].in.
export function buildStory(events) {
  const story = [];
  for (const ev of events) {
    if (!ev.shot) continue;
    let s = story.at(-1);
    if (!s || s.shot !== ev.shot) story.push((s = { shot: ev.shot, in: Infinity, out: 0, steps: 0 }));
    s.in = Math.min(s.in, Math.max(0, begins(ev) - 0.6));
    s.out = Math.max(s.out, ends(ev) + 0.8);
    s.steps++;
  }
  return story.map((s) => ({ ...s, in: r3(s.in), out: r3(s.out) }));
}

function probeSize(file) {
  const out = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { encoding: "utf8" });
  const [w, h] = (out.stdout ?? "").trim().split(",").map(Number);
  return w && h ? [w, h] : null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const die = (message) => { console.error(message); process.exit(1); };
  const argv = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) die(`unexpected argument ${argv[i]}`);
    opts[argv[i].slice(2)] = argv[++i];
  }
  if (!opts.run) die("usage: node take-track.mjs --run video/run-<id> [--out-w 1920] [--max-zoom 2.2] [--rec WxH]");
  const runDir = path.resolve(opts.run);
  const takeJson = path.join(runDir, "take.json");
  const logFile = path.join(runDir, "actions.log");
  if (!existsSync(takeJson) || !existsSync(logFile)) die(`${opts.run} needs take.json and actions.log - record the take with record-take.mjs first`);
  const take = JSON.parse(readFileSync(takeJson, "utf8"));
  if (!Number.isFinite(take.start_epoch)) die("take.json has no start_epoch - the take never started recording");
  const rec = opts.rec ? opts.rec.split("x").map(Number) : probeSize(path.join(runDir, take.file ?? "take.mp4"));
  if (!rec) die("could not read the take's size with ffprobe - pass --rec WxH");
  const size = take.size ?? take.viewport ?? rec;
  const lines = readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const events = readLog(lines, { start: take.start_epoch, scale: [rec[0] / size[0], rec[1] / size[1]] });
  if (!events.length) die("actions.log holds no performed steps - nothing to point at");
  const zoom = buildZoom(events, { rec, outW: Number(opts["out-w"] ?? 1920), maxZoom: Number(opts["max-zoom"] ?? 2.2) });
  const track = { rec, device: take.backend ?? "desktop", events, zoom, story: buildStory(events) };
  writeFileSync(path.join(runDir, "track.js"), `window.TRACK = ${JSON.stringify(track)};\n`);
  console.log(`take-track: ${events.length} step(s), ${track.story.length} story shot(s), ${zoom.length} camera key(s) -> ${path.join(opts.run, "track.js")}`);
}
