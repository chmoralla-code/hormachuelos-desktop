// Read-aloud text cleaning, chunking, and speed helpers.
//   node --test src/components/read-aloud.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_READ_RATE,
  READ_ALOUD_RATES,
  chunkForSpeech,
  formatReadRate,
  loadReadRate,
  nextReadRate,
  saveReadRate,
  speechReadyText
} from "./read-aloud.ts";

test("speechReadyText strips markdown, code blocks, links, images, tables and doc tags", () => {
  const md = [
    "# Weekly Summary",
    "",
    "Here is a **bold** and *italic* update with [full details](https://example.com/report).",
    "![Chart](https://example.com/chart.png)",
    "See https://example.org/raw for raw data.",
    "",
    "```python",
    "print('secret code')",
    "```",
    "",
    "| Item | Cost |",
    "| --- | --- |",
    "| Rice | 50 |",
    "<doc-update title=\"Note\">hidden tag body</doc-update>",
    "<doc_edit>Tighter edited text.</doc_edit>",
    "<doc_replace>Replaced body.</doc_replace>",
    "- First point",
    "2. Second point"
  ].join("\n");

  const spoken = speechReadyText(md);
  assert.ok(!spoken.includes("#"));
  assert.ok(!spoken.includes("**"));
  assert.ok(!spoken.includes("secret code"));
  assert.ok(!spoken.includes("https://"));
  assert.ok(!spoken.includes("hidden tag body"));
  assert.ok(!spoken.includes("doc_edit") && !spoken.includes("doc_replace"));
  assert.ok(spoken.includes("Tighter edited text."));
  assert.ok(spoken.includes("Replaced body."));
  assert.ok(spoken.includes("Weekly Summary."));
  assert.ok(spoken.includes("Here is a bold and italic update with full details."));
  assert.ok(spoken.includes("First point."));
  assert.ok(spoken.includes("Second point"));
});

test("chunkForSpeech splits long prose and run-on sentences within maxChars", () => {
  assert.deepEqual(chunkForSpeech("   "), []);
  const short = chunkForSpeech("Hello world. How are you today?");
  assert.deepEqual(short, ["Hello world. How are you today?"]);

  const longSentence = Array.from({ length: 25 }, (_, i) => `word${i}`).join(" ") + ", and " +
    Array.from({ length: 25 }, (_, i) => `next${i}`).join(" ") + ".";
  const chunks = chunkForSpeech(longSentence, 90);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.ok(c.length <= 90, `chunk exceeded maxChars: ${c.length}`);
  }
  const rejoined = chunks.join(" ");
  assert.ok(rejoined.includes("word0") && rejoined.includes("word24") && rejoined.includes("next24."));
});

test("reading speed cycles, formats, and loads safely without browser storage", () => {
  assert.deepEqual([...READ_ALOUD_RATES], [0.85, 1, 1.25, 1.5]);
  assert.equal(DEFAULT_READ_RATE, 1);
  assert.equal(nextReadRate(1), 1.25);
  assert.equal(nextReadRate(1.25), 1.5);
  assert.equal(nextReadRate(1.5), 0.85);
  assert.equal(nextReadRate(0.85), 1);
  assert.equal(formatReadRate(1.25), "1.25x");
  assert.equal(loadReadRate(), 1);
  assert.doesNotThrow(() => saveReadRate(1.25));
});
