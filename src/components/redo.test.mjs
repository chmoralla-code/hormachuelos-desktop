// "Redo" under a Chat answer: node --test src/components/redo.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { redoFrom } from "./redo.ts";

const u = { role: "user" };
const a = { role: "assistant" };
const s = { role: "system" };

test("the last answer is redone from the question it answered", () => {
  assert.equal(redoFrom([u, a], 1), 0);
  assert.equal(redoFrom([u, a, u, a], 3), 2);
  assert.equal(redoFrom([u, s, a], 2), 0);
});

test("only the chat's last answer can be redone", () => {
  assert.equal(redoFrom([u, a, u, a], 1), null, "an older answer");
  assert.equal(redoFrom([u, a, u], 1), null, "a question was sent after it");
  assert.equal(redoFrom([a], 0), null, "no question before it");
  assert.equal(redoFrom([u, a], -1), null, "not in the chat");
  assert.equal(redoFrom([u, a], 0), null, "a question, not an answer");
});
