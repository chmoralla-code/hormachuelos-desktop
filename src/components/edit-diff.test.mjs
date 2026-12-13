// An edit step's red and green view: node --test src/components/edit-diff.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { editCounts, editHunks, lineDiff } from "./edit-diff.ts";

const shape = (lines) => lines.map((line) => `${line.kind} ${line.num ?? "-"} ${line.text}`);

test("unchanged lines stay plain and only the changed word is marked", () => {
  const lines = lineDiff("a\nconst X = 0.5;\nb", "a\nconst X = 0.8;\nb");
  assert.deepEqual(shape(lines), ["same - a", "del - const X = 0.5;", "add - const X = 0.8;", "same - b"]);
  assert.deepEqual(lines[1].mark, [10, 13]);
  assert.deepEqual(lines[2].mark, [10, 13]);
  assert.equal(lines[0].mark, undefined);
});

test("a line rewritten from end to end gets no word mark", () => {
  const lines = lineDiff("alpha", "omega");
  assert.equal(lines[0].mark, undefined);
  assert.equal(lines[1].mark, undefined);
});

test("a mid-line edit shows the whole line with its file line numbers", () => {
  const detail = JSON.stringify({
    ok: true,
    after: "  409 | // floor\n  410 | const RATE_FLOOR: f64 = 0.8;\n  411 | fn blended() {"
  });
  const hunks = editHunks({ path: "src/usage.rs", old_string: "0.5", new_string: "0.8" }, detail);
  assert.equal(hunks.length, 1);
  assert.deepEqual(shape(hunks[0]), [
    "same 409 // floor",
    "del 410 const RATE_FLOOR: f64 = 0.5;",
    "add 410 const RATE_FLOOR: f64 = 0.8;",
    "same 411 fn blended() {"
  ]);
});

test("a removed line below an earlier edit keeps its old line number", () => {
  // Before: 1 a, 2 m, 3 x, 4 y, 5 n. The first edit adds a line, so "x" and
  // "y" were lines 3 and 4 before it, though the file now reads from 4.
  const detail = JSON.stringify({
    ok: true,
    after: "    1 | a1\n    2 | a2\n    3 | m\n    4 | z\n    5 | n"
  });
  const edits = [
    { old_string: "a", new_string: "a1\na2" },
    { old_string: "x\ny", new_string: "z" }
  ];
  const [hunk] = editHunks({ path: "f.txt", edits }, detail);
  assert.deepEqual(shape(hunk), [
    "del 1 a",
    "add 1 a1",
    "add 2 a2",
    "same 3 m",
    "del 3 x",
    "del 4 y",
    "add 4 z",
    "same 5 n"
  ]);
});

test("without a result to place it, an edit still shows its old and new text", () => {
  const hunks = editHunks({ path: "f.txt", old_string: "keep\ndrop", new_string: "" }, undefined);
  assert.deepEqual(hunks.map(shape), [["del - keep", "del - drop"]]);
});

test("separate parts of the file come back as separate pieces", () => {
  const detail = JSON.stringify({ ok: true, after: "   10 | one\n...\n   90 | two" });
  const edits = [
    { old_string: "uno", new_string: "one" },
    { old_string: "dos", new_string: "two" }
  ];
  const hunks = editHunks({ path: "f.txt", edits }, detail);
  assert.deepEqual(hunks.map(shape), [["del 10 uno", "add 10 one"], ["del 90 dos", "add 90 two"]]);
});

test("an edits list sent as a JSON string is read like a real list", () => {
  const edits = JSON.stringify([{ old_string: "a\nb", new_string: "a\nB" }]);
  assert.deepEqual(editCounts({ path: "f.txt", edits }), { added: 1, removed: 1 });
  const detail = JSON.stringify({ ok: true, after: "    1 | a\n    2 | B" });
  assert.deepEqual(editHunks({ path: "f.txt", edits }, detail).map(shape), [["same 1 a", "del 2 b", "add 2 B"]]);
  assert.deepEqual(editCounts({ path: "f.txt", edits: "[{not json" }), { added: 0, removed: 0 });
});

test("a changed emoji is marked whole, never half of it", () => {
  const [was, now] = lineDiff("a 😀 b", "a 😃 b");
  assert.deepEqual(was.mark, [2, 4]);
  assert.deepEqual(now.mark, [2, 4]);
  const [toneWas] = lineDiff("👍🏻 ok", "👍🏽 ok");
  assert.deepEqual(toneWas.mark, [0, 4]);
});

test("an edit whose new text shows twice in the excerpt is not pinned to the wrong one", () => {
  // The back end centres the excerpt on the first "}" in the file, which is
  // not where the edit landed; the view must not claim lines 3-5 lost code.
  const detail = JSON.stringify({ ok: true, after: "    1 | function a() {\n    2 |   x();\n    3 | }\n    4 | function b() {\n    5 | }" });
  const hunks = editHunks({ path: "f.js", old_string: "  cleanup();\n  log();\n}", new_string: "}" }, detail);
  assert.deepEqual(hunks.map(shape), [["del -   cleanup();", "del -   log();", "same - }"]]);
});

test("the counts are changed lines, not every line the edit sent", () => {
  assert.deepEqual(editCounts({ old_string: "a\nb\nc", new_string: "a\nB\nc" }), { added: 1, removed: 1 });
  assert.deepEqual(editCounts({ edits: [{ old_string: "x", new_string: "x\ny" }, { old_string: "", new_string: "" }] }), {
    added: 1,
    removed: 0
  });
  assert.deepEqual(editCounts({}), { added: 0, removed: 0 });
});
