// The Device tab's stream helpers: node --test src/components/device-stream.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { codecFromSps, keyInput, nalTypes, parseFrame, splitText, toFraction, wheelSwipe } from "./device-stream.ts";

function header(version, key) {
  const size = version === 2 ? 24 : 16;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x53454d55);
  view.setUint8(4, version);
  view.setUint8(5, key ? 1 : 0);
  view.setBigUint64(8, 123456n);
  return out;
}

// A keyframe as the hub sends it (captured from the hub, 8 Dec): SPS, PPS, IDR.
const sps = [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x20, 0xda, 0x02];
const pps = [0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80];
const idr = [0, 0, 0, 1, 0x65, 0x88, 0x84];

test("frames parse with v1 and v2 headers, and without one", () => {
  const body = new Uint8Array([...sps, ...pps, ...idr]);
  for (const version of [1, 2]) {
    const packet = new Uint8Array([...header(version, true), ...body]);
    const frame = parseFrame(packet.buffer);
    assert.equal(frame.isKey, true);
    assert.deepEqual([...frame.data], [...body]);
  }
  const delta = parseFrame(new Uint8Array([...header(1, false), 0, 0, 0, 1, 0x41, 1, 2]));
  assert.equal(delta.isKey, false);
  const raw = parseFrame(body);
  assert.equal(raw.isKey, null);
  assert.deepEqual(nalTypes(raw.data), [7, 8, 5]);
});

test("the codec string comes from the SPS", () => {
  assert.equal(codecFromSps(new Uint8Array([...sps, ...pps, ...idr])), "avc1.42C020");
  assert.equal(codecFromSps(new Uint8Array(idr)), null);
});

test("points map to fractions of the picture and nothing outside it", () => {
  const rect = { left: 100, top: 50, width: 200, height: 400 };
  assert.deepEqual(toFraction(200, 250, rect), { x: 0.5, y: 0.5 });
  assert.deepEqual(toFraction(100, 50, rect), { x: 0, y: 0 });
  assert.equal(toFraction(99, 250, rect), null);
  assert.equal(toFraction(200, 451, rect), null);
  assert.equal(toFraction(1, 1, { left: 0, top: 0, width: 0, height: 0 }), null);
});

test("long text goes in pieces of 300 without splitting an emoji", () => {
  const plain = splitText("x".repeat(700));
  assert.deepEqual(plain.map((p) => p.length), [300, 300, 100]);
  const emoji = "a".repeat(299) + "😀" + "b";
  const pieces = splitText(emoji);
  assert.equal(pieces[0].length, 299);
  assert.equal(pieces[1], "😀b");
  assert.equal(pieces.join(""), emoji);
});

test("keys become back, keycodes or text", () => {
  const k = (key, mods = {}) => keyInput({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  assert.deepEqual(k("Escape"), { type: "back" });
  assert.deepEqual(k("Enter"), { type: "key", keycode: 66, metaState: 0 });
  assert.deepEqual(k("a"), { type: "text", text: "a" });
  assert.deepEqual(k("é"), { type: "text", text: "é" });
  assert.deepEqual(k("a", { ctrlKey: true }), { type: "key", keycode: 29, metaState: 0x1000 });
  assert.equal(k("F5"), null);
  assert.equal(k("x", { altKey: true }), null);
});

test("wheel down swipes up, inside the screen", () => {
  const swipe = wheelSwipe(300, { x: 0.5, y: 0.5 });
  assert.equal(swipe.type, "swipe");
  assert.ok(swipe.y2 < swipe.y1);
  const edge = wheelSwipe(-5000, { x: 0.5, y: 0.99 });
  assert.ok(edge.y1 <= 0.95 && edge.y2 <= 0.98 && edge.y2 > edge.y1);
});
