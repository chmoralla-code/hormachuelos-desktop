// node chrome-extension/captions.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { captionQueue, holdFor } from "./captions.js";

/** A queue on a fake clock: `tick(ms)` moves time and runs what falls due. */
function harness() {
  let time = 0;
  let due = null;
  const shown = [];
  let endedAt = null;
  const queue = captionQueue(
    (text) => shown.push(text),
    () => (endedAt = time),
    () => time,
    (fn, ms) => (due = { fn, at: time + ms }),
    () => (due = null),
  );
  const tick = (ms) => {
    time += ms;
    while (due && due.at <= time) {
      const { fn } = due;
      due = null;
      fn();
    }
  };
  return { queue, shown, tick, ended: () => endedAt };
}

test("a line goes up at once", () => {
  const { queue, shown } = harness();
  queue.push("Opening the page");
  assert.deepEqual(shown, ["Opening the page"]);
  assert.equal(queue.current(), "Opening the page");
});

test("the next line waits until the one up has been read", () => {
  const { queue, shown, tick } = harness();
  queue.push("Opening the page");
  queue.push("Clicking Save");
  assert.deepEqual(shown, ["Opening the page"]);
  tick(holdFor("Opening the page") - 1);
  assert.deepEqual(shown, ["Opening the page"]);
  tick(1);
  assert.deepEqual(shown, ["Opening the page", "Clicking Save"]);
});

test("the same line again changes nothing", () => {
  const { queue, shown, tick } = harness();
  queue.push("Reading the page");
  tick(10000);
  queue.push("Reading the page");
  assert.deepEqual(shown, ["Reading the page"]);
});

test("the run's end lets the last line be read, then takes it down", () => {
  const { queue, shown, tick, ended } = harness();
  queue.push("Done");
  queue.push("");
  assert.equal(ended(), null);
  tick(holdFor("Done"));
  assert.deepEqual(shown, ["Done", ""]);
  assert.equal(ended(), holdFor("Done"));
  assert.equal(queue.current(), "");
});

test("the run's end drops a line still waiting", () => {
  const { queue, shown, tick } = harness();
  queue.push("Opening the page");
  queue.push("Clicking Save");
  queue.push("");
  tick(20000);
  assert.deepEqual(shown, ["Opening the page", ""]);
});

test("an end with nothing up ends at once", () => {
  const { queue, shown, ended } = harness();
  queue.push("");
  assert.deepEqual(shown, []);
  assert.equal(ended(), 0);
});
