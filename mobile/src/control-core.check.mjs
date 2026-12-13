// Self-check for control-core.ts: `node mobile/src/control-core.check.mjs`.
import assert from "node:assert/strict";
import {
  GestureReader,
  TouchpadReader,
  PAD_LEAD_MS,
  padAccel,
  HOLD_MS,
  DOUBLE_MS,
  chordFor,
  controlSourceFor,
  fromFraction,
  keyNameForBrowserKey,
  keyNameForChar,
  makeKeys,
  newSid,
  openEvent,
  sealEvent,
  sessionKey,
  shortcutChord,
  textPieces,
  toFraction
} from "./control-core.ts";

// Which source.
const sources = [
  { id: "monitor:7", label: "Screen 1", kind: "monitor" },
  { id: "monitor:9", label: "Screen 2 (main, DELL)", kind: "monitor" },
  { id: "window:5", label: "Notepad", kind: "window" }
];
assert.equal(controlSourceFor("", sources), "monitor:9");
assert.equal(controlSourceFor("", sources.slice(0, 1)), "monitor:7");
assert.equal(controlSourceFor("", []), null);
assert.equal(controlSourceFor("window:5", sources), "window:5");
assert.equal(controlSourceFor("app:preview", sources), null);

// Fractions: plain, zoomed and panned (the rect carries the transform), letterboxed.
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
let f = toFraction({ x: 150, y: 100 }, { left: 100, top: 50, width: 200, height: 100 }, 1280, 640);
near(f.fx, 0.25);
near(f.fy, 0.5);
assert.ok(f.inside);
// Zoomed 3x and dragged so the picture starts left of the screen.
f = toFraction({ x: 0, y: 0 }, { left: -300, top: -100, width: 600, height: 300 }, 1280, 640);
near(f.fx, 0.5);
near(f.fy, 1 / 3);
// Off the picture: clamped, and flagged.
f = toFraction({ x: 10, y: 60 }, { left: 100, top: 50, width: 200, height: 100 }, 1280, 640);
assert.equal(f.inside, false);
assert.equal(f.fx, 0);
// A square box showing a 2:1 frame: the picture is the middle band.
f = toFraction({ x: 50, y: 25 }, { left: 0, top: 0, width: 100, height: 100 }, 200, 100);
near(f.fx, 0.5);
near(f.fy, 0);
assert.ok(f.inside);
const back = fromFraction(0.5, 0.5, { left: 0, top: 0, width: 100, height: 100 }, 200, 100);
near(back.x, 50);
near(back.y, 50);

// Gestures.
const P = (x, y) => ({ x, y });
const types = (reader) => reader.take().map((g) => (g.type === "click" ? `click${g.count}` : g.type));

// Tap: a click, but only once the double-tap window has passed.
let r = new GestureReader();
assert.equal(r.begin([P(10, 10)], 0), true);
assert.equal(r.end([], 80), false);
r.tick(100);
assert.deepEqual(types(r), []);
r.tick(80 + DOUBLE_MS);
assert.deepEqual(types(r), ["click1"]);
assert.ok(r.idle());

// Double tap: one double click, no single click before it.
r = new GestureReader();
r.begin([P(10, 10)], 0);
r.end([], 60);
r.tick(100);
r.begin([P(14, 12)], 150);
r.tick(200);
r.end([], 210);
r.tick(1000);
assert.deepEqual(types(r), ["click2"]);

// Two taps far apart: two clicks.
r = new GestureReader();
r.begin([P(10, 10)], 0);
r.end([], 60);
r.begin([P(200, 10)], 150);
r.end([], 210);
r.tick(1000);
assert.deepEqual(types(r), ["click1", "click1"]);

// Long press without moving: right click on release.
r = new GestureReader();
r.begin([P(10, 10)], 0);
r.move([P(13, 12)], 200);
r.tick(HOLD_MS + 10);
assert.deepEqual(types(r), ["held"]);
assert.equal(r.end([], 900), false);
assert.deepEqual(types(r), ["right"]);

// Press, hold, then move: a drag, moves throttled to 20 a second.
r = new GestureReader();
r.begin([P(10, 10)], 0);
r.tick(HOLD_MS);
for (let t = 600, x = 30; t <= 700; t += 10, x += 5) assert.equal(r.move([P(x, 10)], t), false);
r.end([], 720);
const drag = r.take();
assert.deepEqual(drag.map((g) => g.type).filter((t) => t !== "move").join(","), "held,down,up");
assert.deepEqual(drag.find((g) => g.type === "down").at, P(10, 10));
const moves = drag.filter((g) => g.type === "move");
assert.ok(moves.length >= 2 && moves.length <= 4, `moves ${moves.length}`);
assert.deepEqual(drag.at(-1).at, P(80, 10));
assert.deepEqual(moves.at(-1).at, P(80, 10));

// A quick one-finger move is a pan: it goes to the picture, the computer gets nothing.
r = new GestureReader();
r.begin([P(10, 10)], 0);
assert.equal(r.move([P(60, 10)], 50), true);
assert.equal(r.end([], 100), true);
r.tick(2000);
assert.deepEqual(types(r), []);

// Two fingers up together: scroll down, in notches.
r = new GestureReader();
r.begin([P(100, 300)], 0);
r.begin([P(100, 300), P(200, 300)], 10);
assert.equal(r.move([P(100, 290), P(200, 290)], 20), false);
r.move([P(100, 200), P(200, 200)], 40);
const scroll = r.take();
assert.equal(scroll.length, 1);
assert.equal(scroll[0].dy, 2);
assert.equal(scroll[0].dx, 0);
r.move([P(100, 340), P(200, 340)], 60); // back down past the start: up by 3 notches
assert.equal(r.take()[0].dy, -3);
assert.equal(r.end([P(100, 340)], 80), true);
assert.equal(r.end([], 90), true);
assert.deepEqual(types(r), []);

// Two fingers spreading: a pinch, passed on to the zoom.
r = new GestureReader();
r.begin([P(100, 300)], 0);
r.begin([P(100, 300), P(200, 300)], 10);
assert.equal(r.move([P(80, 300), P(230, 300)], 30), true);
assert.equal(r.move([P(60, 300), P(260, 300)], 40), true);
r.end([P(60, 300)], 50);
assert.equal(r.move([P(70, 300)], 60), true);
r.end([], 70);
assert.deepEqual(types(r), []);

// A tap waiting for its double, then a scroll starts: the click goes first.
r = new GestureReader();
r.begin([P(10, 10)], 0);
r.end([], 50);
r.begin([P(10, 10)], 100);
r.begin([P(10, 10), P(90, 10)], 110);
assert.deepEqual(types(r), ["click1"]);

// A drag that a second finger interrupts lets go of the button.
r = new GestureReader();
r.begin([P(10, 10)], 0);
r.tick(HOLD_MS);
r.move([P(40, 10)], 600);
r.begin([P(40, 10), P(90, 90)], 650);
r.end([P(90, 90)], 700);
r.end([], 710);
assert.deepEqual(types(r).filter((t) => t !== "move"), ["held", "down", "up"]);

// Touchpad mode: the pointer moves relative to the finger, always at the pointer.
const pad = () => {
  const reader = new TouchpadReader();
  reader.area(400, 200);
  return reader;
};
const padTypes = (reader) => reader.take().map((g) => (g.type === "click" ? `click${g.count}` : g.type));

// A slow slide across the whole picture moves the pointer 60% of the way.
let q = pad();
q.fx = 0.2;
q.fy = 0.5;
assert.equal(q.begin([P(0, 100)], 0), true);
for (let t = 40, x = 10; x <= 400; t += 40, x += 10) assert.equal(q.move([P(x, 100)], t), false);
assert.equal(q.end([], 2000), false);
near(q.fx, 0.2 + 0.6);
near(q.fy, 0.5);
let slide = q.take();
assert.ok(slide.every((g) => g.type === "move"), "a slide only moves");
assert.ok(slide.length >= 10 && slide.length <= 40, `moves ${slide.length}`);
near(slide.at(-1).fx, q.fx);
q.tick(5000);
assert.deepEqual(padTypes(q), [], "a slide is never a click");

// Faster goes further; the pointer stops at the picture's edge.
assert.equal(padAccel(0.1), 1);
assert.ok(padAccel(1) > 1 && padAccel(1) < 3);
assert.equal(padAccel(10), 3);
q = pad();
q.begin([P(0, 0)], 0);
q.move([P(300, 300)], 50);
q.end([], 60);
assert.equal(q.fx, 1);
assert.equal(q.fy, 1);

// Moves are throttled to 20 a second, the last one always sent.
q = pad();
q.begin([P(0, 0)], 0);
for (let t = 10; t <= 200; t += 5) q.move([P(t, 0)], t);
q.end([], 205);
slide = q.take();
assert.ok(slide.length >= 4 && slide.length <= 6, `moves ${slide.length}`);

// Tap: one click at the pointer (not where the finger was), once the double-tap window passed.
q = pad();
q.fx = 0.7;
q.fy = 0.3;
q.begin([P(10, 190)], 0);
q.move([P(14, 186)], 30); // inside the slop: still a tap
q.end([], 80);
q.tick(100);
assert.deepEqual(padTypes(q), []);
q.tick(80 + DOUBLE_MS);
let got = q.take();
assert.deepEqual(got, [{ type: "click", fx: 0.7, fy: 0.3, count: 1 }]);
assert.ok(q.idle());

// A finger held still and let go is nothing.
q = pad();
q.begin([P(10, 10)], 0);
q.end([], HOLD_MS + 50);
q.tick(5000);
assert.deepEqual(padTypes(q), []);

// Double tap: one double click.
q = pad();
q.begin([P(10, 10)], 0);
q.end([], 60);
q.begin([P(80, 80)], 150);
q.tick(200);
q.end([], 210);
q.tick(1000);
assert.deepEqual(padTypes(q), ["click2"]);

// Double tap, hold and slide: a drag from the pointer, ending where it was let go.
q = pad();
q.begin([P(100, 100)], 0);
q.end([], 60);
q.begin([P(100, 100)], 150);
q.tick(400);
assert.deepEqual(padTypes(q), [], "the waiting tap is held while the second finger is down");
for (let t = 500, x = 110; x <= 200; t += 40, x += 10) q.move([P(x, 100)], t);
assert.equal(q.end([], 1000), false);
got = q.take();
assert.deepEqual(got.map((g) => g.type).filter((t) => t !== "move"), ["down", "up"]);
assert.deepEqual(got[0], { type: "down", fx: 0.5, fy: 0.5 });
near(got.at(-1).fx, 0.5 + (0.6 * 100) / 400);
near(got.at(-2).fx, got.at(-1).fx);
q.tick(5000);
assert.deepEqual(padTypes(q), []);

// Two-finger tap: a right click at the pointer, whichever finger lifts first.
q = pad();
q.fx = 0.25;
q.begin([P(100, 100)], 0);
q.begin([P(100, 100), P(160, 100)], 10);
assert.equal(q.move([P(102, 101), P(161, 100)], 40), false);
assert.equal(q.end([P(161, 100)], 90), true);
assert.equal(q.end([], 100), true);
assert.deepEqual(q.take(), [{ type: "right", fx: 0.25, fy: 0.5 }]);
// Two fingers landing in the same touch event still scroll (live test, 6 Dec).
r = new GestureReader();
r.begin([P(100, 300), P(200, 300)], 0);
r.move([P(100, 200), P(200, 200)], 20);
assert.deepEqual(r.take().map((g) => [g.type, g.dy]), [["scroll", 2]]);
r.end([], 40);
assert.deepEqual(types(r), []);
q = pad();
q.begin([P(100, 300), P(200, 300)], 0);
q.move([P(100, 200), P(200, 200)], 20);
assert.deepEqual(q.take().map((g) => [g.type, g.dy]), [["scroll", 2]]);
q.end([], 40);
assert.deepEqual(padTypes(q), []);

// Two fingers held a while and let go: nothing.
q = pad();
q.begin([P(100, 100)], 0);
q.begin([P(100, 100), P(160, 100)], 10);
q.end([], HOLD_MS + 100);
assert.deepEqual(padTypes(q), []);

// Two fingers sliding: the same notches as tap-where-you-touch, at the pointer, no right click.
q = pad();
q.fx = 0.4;
q.begin([P(100, 300)], 0);
q.begin([P(100, 300), P(200, 300)], 10);
assert.equal(q.move([P(100, 290), P(200, 290)], 20), false);
q.move([P(100, 200), P(200, 200)], 40);
got = q.take();
assert.deepEqual(got, [{ type: "scroll", fx: 0.4, fy: 0.5, dx: 0, dy: 2 }]);
q.move([P(100, 340), P(200, 340)], 60);
assert.equal(q.take()[0].dy, -3);
q.end([P(100, 340)], 80);
q.end([], 90);
assert.deepEqual(padTypes(q), []);
assert.equal(q.fx, 0.4, "scrolling leaves the pointer alone");

// A pinch goes to the zoom, and its leftover finger pans; the computer gets nothing.
q = pad();
q.begin([P(100, 300)], 0);
q.begin([P(100, 300), P(200, 300)], 10);
assert.equal(q.move([P(60, 300), P(260, 300)], 30), true);
q.end([P(60, 300)], 50);
assert.equal(q.move([P(90, 300)], 60), true);
q.end([], 70);
assert.deepEqual(padTypes(q), []);
near(q.fx, 0.5);

// A tap waiting for its double, then two fingers: the click goes first.
q = pad();
q.begin([P(10, 10)], 0);
q.end([], 50);
q.begin([P(10, 10)], 100);
q.begin([P(10, 10), P(90, 10)], 110);
assert.deepEqual(padTypes(q), ["click1"]);

// A drag that a second finger interrupts lets go of the button.
q = pad();
q.begin([P(10, 10)], 0);
q.end([], 50);
q.begin([P(10, 10)], 100);
q.move([P(60, 10)], 200);
q.begin([P(60, 10), P(90, 90)], 250);
q.end([P(90, 90)], 300);
q.end([], 310);
assert.deepEqual(padTypes(q).filter((t) => t !== "move"), ["down", "up"]);

// The computer's pointer is taken when idle, but never right after a slide.
q = pad();
assert.equal(q.follow(0.9, 0.1, 0), true);
assert.equal(q.fx, 0.9);
q.begin([P(0, 0)], 100);
assert.equal(q.follow(0.2, 0.2, 100), false, "not while a finger is down");
q.move([P(40, 0)], 200);
q.end([], 210);
assert.equal(q.follow(0.2, 0.2, 200 + PAD_LEAD_MS - 1), false, "the phone leads just after a slide");
assert.equal(q.follow(0.2, 0.2, 200 + PAD_LEAD_MS), true);
assert.equal(q.fx, 0.2);
assert.equal(q.follow(-3, 7, 9000), true);
assert.deepEqual([q.fx, q.fy], [0, 1], "clamped to the picture");

// Keys.
assert.deepEqual(chordFor("c", ["shift", "ctrl"]), ["ctrl", "shift", "c"]);
assert.deepEqual(chordFor("tab", []), ["tab"]);
assert.equal(keyNameForChar("C"), "c");
assert.equal(keyNameForChar("7"), "7");
assert.equal(keyNameForChar(" "), "space");
assert.equal(keyNameForChar("/"), null);
assert.equal(keyNameForBrowserKey("ArrowLeft"), "left");
assert.equal(keyNameForBrowserKey("F12"), "f12");
assert.equal(keyNameForBrowserKey("F13"), null);
assert.equal(keyNameForBrowserKey("a"), null);
assert.deepEqual(shortcutChord("copy", "windows"), ["ctrl", "c"]);
assert.deepEqual(shortcutChord("copy", "mac"), ["win", "c"]);
assert.deepEqual(shortcutChord("taskManager", "linux"), ["ctrl", "shift", "esc"]);
assert.deepEqual(shortcutChord("switchApp", "windows"), ["alt", "tab"]);
const long = "a".repeat(499) + "😀" + "b".repeat(600);
const pieces = textPieces(long);
assert.equal(pieces.length, 3);
assert.equal(pieces.join(""), long);
assert.ok(pieces[0].endsWith("😀"));

// The lock key: both sides derive the same key; events open only with it.
const sid = newSid();
assert.match(sid, /^[0-9a-f]{32}$/);
const phone = await makeKeys();
const desk = await makeKeys();
assert.equal(Buffer.from(phone.pub, "base64").length, 65);
const phoneKey = await sessionKey(phone.pair.privateKey, desk.pub, sid);
const deskKey = await sessionKey(desk.pair.privateKey, phone.pub, sid);
const sealed = await sealEvent(phoneKey, sid, { seq: 1, kind: "text", text: "hunter2" });
assert.equal(sealed.sid, sid);
assert.equal(Buffer.from(sealed.iv, "base64").length, 12);
assert.ok(!Buffer.from(sealed.ct, "base64").toString("latin1").includes("hunter2"));
assert.deepEqual(await openEvent(deskKey, sealed), { seq: 1, kind: "text", text: "hunter2" });
const again = await sealEvent(phoneKey, sid, { seq: 1, kind: "text", text: "hunter2" });
assert.notEqual(again.iv, sealed.iv);
const otherKey = await sessionKey(desk.pair.privateKey, phone.pub, newSid());
await assert.rejects(openEvent(otherKey, sealed));

console.log("control-core: all checks passed");
