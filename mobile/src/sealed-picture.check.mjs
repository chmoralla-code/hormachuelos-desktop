// Self-check for sealed pictures during phone control: `node mobile/src/sealed-picture.check.mjs`.
// The desk seals each "tiles" part (src/screen-share.ts sendParts); the phone
// opens each part the way control.ts controlOpenPart does, and the opened
// parts join in the tile stream exactly like plain ones.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { makePair, sealEvent as deskSeal, sessionKey as deskKeyFor, fromBase64 } from "../../src/phone-control-rules.ts";
import { makeKeys, newSid, openEvent, sessionKey } from "./control-core.ts";
import { TileStream } from "./screen-canvas.ts";

const sid = newSid();
const phone = await makeKeys();
const desk = await makePair();
const phoneKey = await sessionKey(phone.pair.privateKey, desk.pub, sid);
const deskKey = await deskKeyFor(desk.pair.privateKey, fromBase64(phone.pub), sid);

// A whole 300x200 picture, as the desk would send it while a phone is in control.
const SEALED_CHUNK = 36_000; // as in src/screen-share.ts
const jpeg = Buffer.from(randomBytes(70_000)).toString("base64");
const data = `0,0,300,200,${jpeg}`;
const of = Math.ceil(data.length / SEALED_CHUNK);
const messages = [];
for (let part = 0; part < of; part += 1) {
  const { iv, ct } = await deskSeal(deskKey, data.slice(part * SEALED_CHUNK, (part + 1) * SEALED_CHUNK));
  messages.push({ seq: 1, part, of, width: 300, height: 200, full: true, sid, iv, data: ct });
}
assert.ok(of >= 2);

// controlOpenPart's opening, for the phone in control.
const openPart = async (payload, key) => {
  try {
    const plain = await openEvent(key, { iv: payload.iv, ct: payload.data });
    return typeof plain === "string" ? { ...payload, data: plain } : null;
  } catch {
    return null;
  }
};

// Sealed parts fed straight in are garbage to the tile stream: it asks for a whole picture.
const blind = new TileStream();
let out;
for (const message of messages) out = blind.take(message);
assert.equal(out.update, null);
assert.equal(out.wantFull, true);

// Opened first, they join into the whole picture.
const stream = new TileStream();
for (const message of messages) out = stream.take(await openPart(message, phoneKey));
assert.ok(out.update?.full);
assert.equal(out.update.tiles[0].data, jpeg);
assert.equal(out.wantFull, false);

// Another phone's key opens nothing; neither does an altered part.
const other = await makeKeys();
const otherKey = await sessionKey(other.pair.privateKey, desk.pub, sid);
assert.equal(await openPart(messages[0], otherKey), null);
const altered = { ...messages[0], data: messages[0].data.slice(0, -4) + (messages[0].data.endsWith("AAAA") ? "BBBB" : "AAAA") };
assert.equal(await openPart(altered, phoneKey), null);

console.log("sealed-picture self-check passed");
