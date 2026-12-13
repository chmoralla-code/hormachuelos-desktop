// The CLI review's fixes, each held to the case that showed the bug.
//
//   node --test cli/test/review-fixes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { ThinkTags, openaiUsage, mergeUsage } from "../src/llm.mjs";
import { scrub, scrubEngine, StreamScrubber } from "../src/scrub.mjs";
import { safeText, wrapPlain, renderMarkdown, stripAnsi } from "../src/render.mjs";
import { main } from "../src/main.mjs";

function split(chunks) {
  const tags = new ThinkTags();
  const parts = [...chunks.flatMap((chunk) => tags.push(chunk)), ...tags.flush()];
  const text = parts.filter((part) => part.type === "text").map((part) => part.text).join("");
  const reasoning = parts.filter((part) => part.type === "reasoning").map((part) => part.text).join("");
  return { text, reasoning };
}

test("the word thinking is just a word", () => {
  assert.deepEqual(split(["I was thinking about it, and yes."]), { text: "I was thinking about it, and yes.", reasoning: "" });
});

test("<think> blocks go to reasoning, even split across chunks", () => {
  assert.deepEqual(split(["<thi", "nk>plan</th", "ink>Hi"]), { text: "Hi", reasoning: "plan" });
});

test("the boundary marker never reaches the answer", () => {
  assert.deepEqual(split(["Done｜end▁of", "▁thinking｜."]), { text: "Done.", reasoning: "" });
});

test("code that mentions .pi-like names is left alone", () => {
  for (const code of ["Math.PI", "stream.pipe(out)", "list.pick(1)", "x.pid"]) assert.equal(scrub(code), code);
});

test("the engine's folder is still hidden as a path piece", () => {
  assert.equal(scrub("see ~/.pi/agent"), "see ~/HORMACHUELOS/agent");
  assert.equal(scrub("ls shows .pi here"), "ls shows HORMACHUELOS here");
});

test("a letter that grows when lowercased does not shift the replacement", () => {
  assert.equal(scrub("İİİ ollama ok"), "İİİ HORMACHUELOS ok");
});

test("the stream keeps context across chunks", () => {
  const stream = new StreamScrubber();
  assert.equal(["Math", ".PI", " and ", ".pi", "pe(", " olla", "ma"].map((chunk) => stream.push(chunk)).join("") + stream.flush(),
    "Math.PI and .pipe( HORMACHUELOS");
});

test("a long line is scrubbed in one pass", () => {
  const started = Date.now();
  scrubEngine("a".repeat(50_000));
  assert.ok(Date.now() - started < 250, "scrubEngine took too long on 50k characters");
});

test("outside text loses its control codes before styling", () => {
  assert.equal(safeText("hi\x1b]52;c;aGk=\x07 there\r\n\tok"), "hi]52;c;aGk= there\n\tok");
  const lines = wrapPlain("before\x1b[2Jafter", 80);
  assert.ok(!lines.join("").includes("\x1b[2J"));
  assert.ok(!renderMarkdown("**bold**\x1b]52;c;aGk=\x07", 80).join("").includes("\x1b]52"));
});

test("tables and plain text keep underscores and asterisks inside words", () => {
  const table = stripAnsi(renderMarkdown("| file | sum |\n| --- | --- |\n| my_file.py | 2*3 |", 80).join("\n"));
  assert.ok(table.includes("my_file.py") && table.includes("2*3"));
  assert.ok(stripAnsi(renderMarkdown("call snake_case_name now", 80).join("")).includes("snake_case_name"));
});

test("cached tokens are counted once", () => {
  assert.deepEqual(openaiUsage({ prompt_tokens: 10_000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 9_000 } }), {
    input: 1_000,
    output: 500,
    cache: 9_000
  });
});

test("a running total is merged, not added", () => {
  const start = { input: 1_000, output: 1, cache: 9_000 };
  const delta = { input: 1_000, output: 500, cache: 9_000 };
  assert.deepEqual(mergeUsage(start, delta), { input: 1_000, output: 500, cache: 9_000 });
});

test("words on the command line are refused, flags after -- are not read", async () => {
  const errors = [];
  const original = console.error;
  console.error = (line) => errors.push(line);
  try {
    assert.equal(await main(["why", "does", "-v", "fail"]), 1);
    assert.equal(await main(["--", "-v"]), 1);
  } finally {
    console.error = original;
  }
  assert.ok(errors.every((line) => /type your question inside/.test(line)));
});
