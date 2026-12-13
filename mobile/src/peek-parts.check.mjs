// Self-check for peek-parts.ts: `node mobile/src/peek-parts.check.mjs`.
import assert from "node:assert/strict";
import { PeekParts } from "./peek-parts.ts";

const jpeg = "data:image/jpeg;base64,QUJD";
let p = new PeekParts();

// One part: a picture.
assert.deepEqual(p.take({ seq: 1, part: 0, of: 1, width: 480, height: 270, data: jpeg }), { url: jpeg, width: 480, height: 270 });

// Two parts in any order join; the first alone is nothing yet.
p = new PeekParts();
assert.equal(p.take({ seq: 2, part: 1, of: 2, data: "QUJD" }), null);
assert.deepEqual(p.take({ seq: 2, part: 0, of: 2, data: "data:image/jpeg;base64," }), { url: jpeg, width: 0, height: 0 });

// A repeated part does not count twice.
p = new PeekParts();
assert.equal(p.take({ seq: 3, part: 0, of: 2, data: "data:image/jpeg;base64," }), null);
assert.equal(p.take({ seq: 3, part: 0, of: 2, data: "data:image/jpeg;base64," }), null);

// A newer glance drops a half-arrived older one; an older one after it is ignored.
p = new PeekParts();
p.take({ seq: 4, part: 0, of: 2, data: "data:image/jpeg;base64," });
assert.deepEqual(p.take({ seq: 5, part: 0, of: 1, data: jpeg }), { url: jpeg, width: 0, height: 0 });
assert.equal(p.take({ seq: 4, part: 1, of: 2, data: "QUJD" }), null);

// Not a JPEG the PC made (a web address, say): nothing.
p = new PeekParts();
assert.equal(p.take({ seq: 1, part: 0, of: 1, data: "https://example.com/x.jpg" }), null);
assert.equal(p.take({ seq: 2, part: 0, of: 1, data: "data:image/jpeg;base64,QUJD\"><script>" }), null);

// Absurd or broken counts: nothing, and no huge allocation.
p = new PeekParts();
assert.equal(p.take({ seq: 1, part: 0, of: 1e9, data: jpeg }), null);
assert.equal(p.take({ seq: 1, part: 3, of: 2, data: jpeg }), null);
assert.equal(p.take({ seq: "x", part: 0, of: 1, data: jpeg }), null);
assert.equal(p.take(null), null);

// A PC in control sends no picture, only that.
assert.deepEqual(new PeekParts().take({ busy: "control" }), { busy: "control" });

console.log("peek-parts: all checks passed");
