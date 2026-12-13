// A helper's row: node --test src/components/helper-lanes.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { elapsedLabel, liveLine, reportFolds, reportLine, splitReport, swarmCount } from "./helper-lanes.ts";

test("a working helper's row shows the last line it wrote, as plain words", () => {
  assert.equal(liveLine(""), "");
  assert.equal(liveLine("Reading the graph.\n\n**Now** checking `auth.ts`\n"), "Now checking auth.ts");
  assert.equal(liveLine("- one\n- two"), "two");
  // A rule or blank lines at the end are passed over.
  assert.equal(liveLine("Mapped it.\n---\n\n"), "Mapped it.");
  assert.equal(liveLine("x".repeat(1000)).length, 300);
});

test("a finished helper's row shows its In short line, else the report's first line of words", () => {
  assert.equal(reportLine("**In short:** the page works.\n## Details\nmore"), "the page works.");
  assert.equal(reportLine("## Findings\n\n- Auth uses `Supabase`.\n- More"), "Auth uses Supabase.");
  assert.equal(reportLine("Error: the model refused"), "Error: the model refused");
  assert.equal(reportLine("   "), "");
});

test("the timer reads minutes and seconds, hours past an hour, and nothing without a start", () => {
  assert.equal(elapsedLabel(undefined, undefined, 5000), "");
  assert.equal(elapsedLabel(0, undefined, 41_000), "0:41");
  assert.equal(elapsedLabel(0, 65_000, 999_999), "1:05");
  assert.equal(elapsedLabel(0, undefined, 3_723_000), "1:02:03");
  assert.equal(elapsedLabel(10_000, undefined, 5_000), "0:00");
});

test("a report's In short line comes apart from its details, however it is marked", () => {
  const plain = splitReport("In short: the page works.\n\n## What it is\n- a counter");
  assert.deepEqual(plain, { short: "the page works.", rest: "## What it is\n- a counter", cut: false });
  assert.equal(splitReport("**In short:** it works.\nmore").short, "it works.");
  assert.equal(splitReport("**In short**: it works.").short, "it works.");
  assert.equal(splitReport("  in short - it works.\n").short, "it works.");
  assert.equal(splitReport("**In short:** it works.").rest, "");
});

test("a report without an In short line keeps all of it as details", () => {
  assert.deepEqual(splitReport("Changed two files.\n- a.ts"), { short: "", rest: "Changed two files.\n- a.ts", cut: false });
  // "In short" later in the text is just words.
  assert.equal(splitReport("Done. In short: fine.").short, "");
  assert.deepEqual(splitReport("   "), { short: "", rest: "", cut: false });
});

test("a report the engine cut says so, without the marker in its text", () => {
  const cut = splitReport("In short: big.\n" + "x".repeat(50) + "\n(report cut)");
  assert.equal(cut.cut, true);
  assert.equal(cut.rest, "x".repeat(50));
  assert.equal(splitReport("In short: small.").cut, false);
});

test("only a long report folds", () => {
  assert.equal(reportFolds(""), false);
  assert.equal(reportFolds("- one\n- two\n- three"), false);
  assert.equal(reportFolds(Array.from({ length: 12 }, (_, n) => `- point ${n}`).join("\n")), true);
  assert.equal(reportFolds("word ".repeat(200)), true);
});

test("the helpers' line counts done, stuck, working and waiting, then how it ended", () => {
  assert.equal(swarmCount({ ok: 3, stuck: 0, working: 2, total: 6 }, false), "3 of 6 done · 2 working · 1 waiting");
  assert.equal(swarmCount({ ok: 0, stuck: 0, working: 3, total: 3 }, false), "0 of 3 done · 3 working");
  assert.equal(swarmCount({ ok: 2, stuck: 1, working: 1, total: 4 }, false), "2 of 4 done · 1 stuck · 1 working");
  assert.equal(swarmCount({ ok: 6, stuck: 0, working: 0, total: 6 }, true), "All 6 done");
  assert.equal(swarmCount({ ok: 5, stuck: 1, working: 0, total: 6 }, true), "5 of 6 done · 1 stuck");
  assert.equal(swarmCount({ ok: 3, stuck: 0, working: 0, total: 6 }, true), "3 of 6 done · stopped");
  assert.equal(swarmCount({ ok: 2, stuck: 1, working: 0, total: 6 }, true), "2 of 6 done · 1 stuck · stopped");
});
