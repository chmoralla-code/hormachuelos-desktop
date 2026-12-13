// How late a phone's command may still run.
//   node --test src/remote-age.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { sentTooLongAgo } from "./remote-age.ts";

// The database sends microseconds; Date.parse must still read it.
const sent = "2026-12-06T11:47:14.123456+00:00";

test("a screen command runs within 15 seconds of the server's send time", () => {
  assert.equal(sentTooLongAgo("screen", sent, "2026-12-06T11:47:20.000+00:00"), false);
  assert.equal(sentTooLongAgo("screen", sent, "2026-12-06T11:47:29.123+00:00"), false);
});

test("a screen command older than 15 seconds is dropped", () => {
  assert.equal(sentTooLongAgo("screen", sent, "2026-12-06T11:47:29.200+00:00"), true);
  assert.equal(sentTooLongAgo("screen", sent, "2026-12-06T12:10:00+00:00"), true);
});

test("the server's clock wins over a desk clock that is off", () => {
  const deskAnHourAhead = Date.parse(sent) + 3_600_000;
  assert.equal(sentTooLongAgo("screen", sent, "2026-12-06T11:47:15+00:00", deskAnHourAhead), false);
  const deskAnHourBehind = Date.parse(sent) - 3_600_000;
  assert.equal(sentTooLongAgo("screen", sent, "2026-12-06T11:48:15+00:00", deskAnHourBehind), true);
});

test("with no server time the desk clock stands in, loosely", () => {
  const desk = Date.parse(sent);
  assert.equal(sentTooLongAgo("screen", sent, null, desk + 5_000), false);
  // A desk clock a minute fast must not refuse a fresh tap before the trigger is live.
  assert.equal(sentTooLongAgo("screen", sent, "", desk + 60_000), false);
  assert.equal(sentTooLongAgo("screen", sent, null, desk + 6 * 60_000), true);
});

test("a screen command with no send time is refused", () => {
  assert.equal(sentTooLongAgo("screen", null, "2026-12-06T11:47:15+00:00"), true);
  assert.equal(sentTooLongAgo("screen", "garbage", "2026-12-06T11:47:15+00:00"), true);
});

test("other kinds keep their own catch-up", () => {
  for (const kind of ["prompt", "stop", "answer", "approve", "fetch"]) {
    assert.equal(sentTooLongAgo(kind, sent, "2026-12-06T12:10:00+00:00"), false);
    assert.equal(sentTooLongAgo(kind, null, null), false);
  }
});
