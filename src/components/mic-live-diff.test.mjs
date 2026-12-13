// Live word-diff helper tests: node --test src/components/mic-live-diff.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { diffLiveWords } from "./mic-live-diff.ts";

test("pure append keeps earlier words and marks new tail words as add", () => {
  const diff = diffLiveWords(["hello"], ["hello", "world", "today"]);
  assert.equal(diff.corrected, false);
  assert.deepEqual(diff.removedTail, []);
  assert.deepEqual(diff.tokens, [
    { word: "hello", kind: "keep" },
    { word: "world", kind: "add" },
    { word: "today", kind: "add" },
  ]);
});

test("mid-sentence replacement marks corrected word with replaced preview and keeps tail", () => {
  const diff = diffLiveWords(
    ["send", "it", "Monday", "please"],
    ["send", "it", "Tuesday", "please"],
  );
  assert.equal(diff.corrected, true);
  assert.deepEqual(diff.removedTail, []);
  assert.deepEqual(diff.tokens, [
    { word: "send", kind: "keep" },
    { word: "it", kind: "keep" },
    { word: "Tuesday", kind: "fix", replaced: ["Monday"] },
    { word: "please", kind: "keep" },
  ]);
});

test("end replacement marks formatted result as fix with replaced words", () => {
  const diff = diffLiveWords(["make", "it", "fifty", "percent"], ["make", "it", "50%"]);
  assert.equal(diff.corrected, true);
  assert.deepEqual(diff.tokens, [
    { word: "make", kind: "keep" },
    { word: "it", kind: "keep" },
    { word: "50%", kind: "fix", replaced: ["fifty", "percent"] },
  ]);
});

test("mid-sentence deletion sets corrected while keeping surrounding words", () => {
  const diff = diffLiveWords(
    ["hide", "in", "shed", "behind", "house"],
    ["hide", "behind", "house"],
  );
  assert.equal(diff.corrected, true);
  assert.deepEqual(diff.removedTail, []);
  assert.deepEqual(diff.tokens, [
    { word: "hide", kind: "keep" },
    { word: "behind", kind: "keep" },
    { word: "house", kind: "keep" },
  ]);
});

test("identical word arrays keep every token and report no correction", () => {
  const diff = diffLiveWords(["one", "two", "three"], ["one", "two", "three"]);
  assert.equal(diff.corrected, false);
  assert.deepEqual(diff.removedTail, []);
  assert.deepEqual(diff.tokens, [
    { word: "one", kind: "keep" },
    { word: "two", kind: "keep" },
    { word: "three", kind: "keep" },
  ]);
});
