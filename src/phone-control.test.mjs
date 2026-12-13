// Phone control's rules and lock key.
//   node --test src/phone-control.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IDLE_MS,
  LOG_LIMIT,
  LOST_MS,
  appendLog,
  locksOnEnd,
  makePair,
  openEvent,
  parseEvent,
  parseStart,
  sealEvent,
  seqAccepted,
  sessionKey,
  startRefusal,
  timedEnd,
  toBase64
} from "./phone-control-rules.ts";
import { CLIP_LIMIT, FILE_LIMIT, clipReply, filePathFor } from "./phone-control-rules.ts";
import * as phone from "../mobile/src/control-core.ts";

test("events are checked and clamped", () => {
  assert.deepEqual(parseEvent({ seq: 1, kind: "click", fx: 1.4, fy: -2, button: "right", count: 2 }), {
    seq: 1,
    kind: "input",
    input: { kind: "click", fx: 1, fy: 0, button: "right", count: 2 }
  });
  assert.deepEqual(parseEvent({ seq: 2, kind: "scroll", fx: 0.5, fy: 0.5, dy: 99, dx: -3.7 }).input, {
    kind: "scroll", fx: 0.5, fy: 0.5, dy: 15, dx: -3
  });
  assert.equal(parseEvent({ seq: 3, kind: "scroll", fx: 0.5, fy: 0.5, dy: 0, dx: 0 }), null);
  assert.equal(parseEvent({ seq: 0, kind: "ping" }), null);
  assert.equal(parseEvent({ seq: 1.5, kind: "ping" }), null);
  assert.equal(parseEvent({ seq: 4, kind: "move", fx: "x", fy: 0 }), null);
  assert.equal(parseEvent({ seq: 4, kind: "launch" }), null);
  assert.equal(parseEvent(null), null);
  assert.equal(parseEvent({ seq: 5, kind: "text", text: "é".repeat(600) }).input.text.length, 500);
  assert.deepEqual(parseEvent({ seq: 6, kind: "key", keys: ["ctrl", "c"] }).input, { kind: "key", keys: ["ctrl", "c"] });
  assert.equal(parseEvent({ seq: 6, kind: "key", keys: ["ctrl", "cee"] }), null);
  assert.equal(parseEvent({ seq: 6, kind: "key", keys: [] }), null);
  assert.deepEqual(parseEvent({ seq: 7, kind: "stop" }), { seq: 7, kind: "stop", lock: false });
  assert.deepEqual(parseEvent({ seq: 8, kind: "stop", lock: true }), { seq: 8, kind: "stop", lock: true });
  assert.equal(parseEvent({ seq: 9, kind: "down", fx: 0, fy: 0, button: "nope" }).input.button, "left");
});

test("only a newer seq counts", () => {
  assert.equal(seqAccepted(0, 1), true);
  assert.equal(seqAccepted(5, 5), false);
  assert.equal(seqAccepted(5, 4), false);
  assert.equal(seqAccepted(5, 6), true);
});

test("starts are refused in plain words", () => {
  const ok = { switchOn: true, handsReady: true, approved: true, liveDevice: null, device: "a" };
  assert.equal(startRefusal(ok), null);
  assert.equal(startRefusal({ ...ok, liveDevice: "a" }), null);
  assert.equal(startRefusal({ ...ok, liveDevice: "b" }), "Another phone is in control.");
  assert.match(startRefusal({ ...ok, switchOn: false }), /Phone control is off/);
  assert.match(startRefusal({ ...ok, handsReady: false }), /full potential/);
  assert.match(startRefusal({ ...ok, approved: false }), /not approved/);
});

test("start fields are checked", async () => {
  const { pub } = await makePair();
  const sid = "0123456789abcdef0123456789abcdef";
  assert.equal(parseStart({ sid, pub, source: "monitor:1" }).source, "monitor:1");
  assert.equal(parseStart({ sid: "short", pub, source: "monitor:1" }), null);
  assert.equal(parseStart({ sid, pub, source: "app:preview" }), null);
  assert.equal(parseStart({ sid, pub: "!!", source: "window:9" }), null);
  assert.equal(parseStart({ sid, pub: toBase64(new Uint8Array(33)), source: "window:9" }), null);
});

test("clocks end sessions", () => {
  const t = 1_000_000;
  const fresh = { startedAt: t, lastEventAt: 0, lastInputAt: 0 };
  assert.equal(timedEnd(t + LOST_MS - 1, fresh), null);
  assert.equal(timedEnd(t + LOST_MS, fresh), "lost");
  // Pings keep it alive, but not past the idle limit.
  assert.equal(timedEnd(t + IDLE_MS, { startedAt: t, lastEventAt: t + IDLE_MS - 1000, lastInputAt: t }), "idle");
  assert.equal(timedEnd(t + IDLE_MS, { startedAt: t, lastEventAt: t + IDLE_MS - 1000, lastInputAt: t + 5 }), null);
});

test("which ends lock the computer", () => {
  assert.equal(locksOnEnd("stopped", false, true), false);
  assert.equal(locksOnEnd("stopped", true, true), true);
  assert.equal(locksOnEnd("lost", false, true), true);
  assert.equal(locksOnEnd("lost", false, false), false);
  assert.equal(locksOnEnd("idle", false, true), true);
  assert.equal(locksOnEnd("removed", false, false), true);
  for (const reason of ["escape", "switched-off", "hands", "replaced"]) assert.equal(locksOnEnd(reason, true, true), false);
});

test("history keeps the last 20", () => {
  let log = "garbage";
  for (let i = 0; i < 25; i += 1) log = appendLog(log, { device: "a", startedAt: i, endedAt: i + 1, reason: "stopped" });
  assert.equal(log.length, LOG_LIMIT);
  assert.equal(log[0].startedAt, 5);
  assert.equal(log.at(-1).startedAt, 24);
});

test("both ends derive the same lock key", async () => {
  const sid = "0123456789abcdef0123456789abcdef";
  const desk = await makePair();
  const phone = await makePair();
  const parsed = parseStart({ sid, pub: phone.pub, source: "monitor:1" });
  const deskKey = await sessionKey(desk.pair.privateKey, parsed.pub, sid);
  const phoneKey = await sessionKey(phone.pair.privateKey, parseStart({ sid, pub: desk.pub, source: "monitor:1" }).pub, sid);
  const sealed = await sealEvent(phoneKey, { seq: 1, kind: "text", text: "hunter2" });
  assert.deepEqual(await openEvent(deskKey, sealed.iv, sealed.ct), { seq: 1, kind: "text", text: "hunter2" });
  // Another session's key (other salt) cannot open it, nor can a changed byte.
  const other = await sessionKey(desk.pair.privateKey, parsed.pub, "f".repeat(32));
  assert.equal(await openEvent(other, sealed.iv, sealed.ct), null);
  const bad = sealed.ct.slice(0, -4) + (sealed.ct.endsWith("AAAA") ? "BBBB" : "AAAA");
  assert.equal(await openEvent(deskKey, sealed.iv, bad), null);
  assert.equal(await openEvent(deskKey, 5, sealed.ct), null);
});

test("clipboard and file requests are checked", () => {
  assert.deepEqual(parseEvent({ seq: 1, kind: "clip-set", text: "hi" }), { seq: 1, kind: "extra", extra: { kind: "clip-set", text: "hi" } });
  assert.equal(parseEvent({ seq: 1, kind: "clip-set", text: "é".repeat(CLIP_LIMIT + 5) }).extra.text.length, CLIP_LIMIT);
  assert.equal(parseEvent({ seq: 1, kind: "clip-set", text: "" }), null);
  assert.equal(parseEvent({ seq: 1, kind: "clip-set", text: 5 }), null);
  assert.deepEqual(parseEvent({ seq: 2, kind: "clip-get", text: "ignored" }), { seq: 2, kind: "extra", extra: { kind: "clip-get" } });
  const file = { seq: 3, kind: "file", path: "u/desk/id-a.txt", name: " a.txt ", size: 10 };
  assert.deepEqual(parseEvent(file).extra, { kind: "file", path: "u/desk/id-a.txt", name: "a.txt", size: 10 });
  assert.equal(parseEvent({ ...file, size: FILE_LIMIT + 1 }), null);
  assert.equal(parseEvent({ ...file, size: -1 }), null);
  assert.equal(parseEvent({ ...file, size: 1.5 }), null);
  assert.equal(parseEvent({ ...file, name: "  " }), null);
  assert.equal(parseEvent({ ...file, path: "" }), null);
  assert.equal(parseEvent({ ...file, path: "x".repeat(401) }), null);
  assert.equal(parseEvent({ ...file, name: "n".repeat(300) }).extra.name.length, 120);
  assert.equal(parseEvent({ seq: 0, kind: "clip-get" }), null);
});

test("only this desktop's uploads are fetched", () => {
  assert.equal(filePathFor("user/desk/uuid-a.txt", "desk"), true);
  assert.equal(filePathFor("user/other/uuid-a.txt", "desk"), false);
  assert.equal(filePathFor("user/desk/../x", "desk"), false);
  assert.equal(filePathFor("user/desk/sub/x", "desk"), false);
  assert.equal(filePathFor("user/desk/..", "desk"), false);
  assert.equal(filePathFor("/desk/x", "desk"), false);
});

test("the computer's clipboard is cut for the phone", () => {
  assert.deepEqual(clipReply("abc"), { kind: "clip", text: "abc" });
  const long = clipReply("😀".repeat(CLIP_LIMIT + 1));
  assert.equal(long.cut, true);
  assert.equal(Array.from(long.text).length, CLIP_LIMIT);
});

test("a sealed reply opens on the phone with the session key", async () => {
  const sid = "0123456789abcdef0123456789abcdef";
  const desk = await makePair();
  const mine = await phone.makeKeys();
  // Each end derives the key its own way, as in a real session.
  const deskKey = await sessionKey(desk.pair.privateKey, parseStart({ sid, pub: mine.pub, source: "monitor:1" }).pub, sid);
  const phoneKey = await phone.sessionKey(mine.pair.privateKey, desk.pub, sid);
  for (const reply of [clipReply("secret ünïcode"), { kind: "file-saved", name: "a 2.txt", ok: true }]) {
    const sealed = await sealEvent(deskKey, reply);
    const message = { type: "sealed", sid, ...sealed };
    assert.equal(JSON.stringify(message).includes("secret"), false);
    assert.deepEqual(await phone.openEvent(phoneKey, message), reply);
  }
  // And the phone's clipboard request opens on the desk.
  const request = await phone.sealEvent(phoneKey, sid, { seq: 4, kind: "clip-set", text: "from phone" });
  assert.deepEqual(parseEvent(await openEvent(deskKey, request.iv, request.ct)).extra, { kind: "clip-set", text: "from phone" });
});

// Round 2: while a phone is in control, screen-share.ts seals each picture part.
test("sealed picture parts open one by one and join", async () => {
  const sid = "0123456789abcdef0123456789abcdef";
  const desk = await makePair();
  const phone = await makePair();
  const deskKey = await sessionKey(desk.pair.privateKey, parseStart({ sid, pub: phone.pub, source: "monitor:1" }).pub, sid);
  const phoneKey = await sessionKey(phone.pair.privateKey, parseStart({ sid, pub: desk.pub, source: "monitor:1" }).pub, sid);
  // The same split and seal as sendParts (SEALED_CHUNK = 36,000 there).
  const SEALED_CHUNK = 36_000;
  const data = "0,0,300,200," + toBase64(crypto.getRandomValues(new Uint8Array(60_000))) + ";4,4,8,8,QQ==";
  const parts = [];
  for (let at = 0; at < data.length; at += SEALED_CHUNK) parts.push(await sealEvent(deskKey, data.slice(at, at + SEALED_CHUNK)));
  assert.equal(parts.length, Math.ceil(data.length / SEALED_CHUNK));
  // Each part stays near the plain 48,000-character size, with its own iv.
  for (const part of parts) assert.ok(part.ct.length <= 48_100, `part of ${part.ct.length} characters`);
  assert.equal(new Set(parts.map((part) => part.iv)).size, parts.length);
  assert.ok(!parts.some((part) => part.ct.includes("0,0,300,200")));
  const opened = [];
  for (const part of parts) opened.push(await openEvent(phoneKey, part.iv, part.ct));
  assert.equal(opened.join(""), data);
  // Another session's key, or a part with another part's iv, does not open.
  const other = await sessionKey(desk.pair.privateKey, parseStart({ sid, pub: phone.pub, source: "monitor:1" }).pub, "e".repeat(32));
  assert.equal(await openEvent(other, parts[0].iv, parts[0].ct), null);
  assert.equal(await openEvent(phoneKey, parts[1].iv, parts[0].ct), null);
});
