// How long the toast stays: node --test src/components/toast.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

// Just enough page for showToast, and a timer that records the delay it was given.
const delays = [];
globalThis.document = { body: { appendChild() {} }, createElement: () => ({ className: "", textContent: "", remove() {} }) };
globalThis.window = { setTimeout: (_run, ms) => (delays.push(ms), delays.length), clearTimeout() {} };
const { showToast } = await import("./toast.ts");

test("a toast stays for 2.6 seconds unless it is told otherwise", () => {
  delays.length = 0;
  showToast("Copied");
  showToast("Could not copy", true);
  assert.deepEqual(delays, [2600, 2600]);
});

test("a toast can ask to stay longer", () => {
  delays.length = 0;
  showToast("A research report needs more than you have left this week.", true, 8000);
  assert.deepEqual(delays, [8000]);
});
