// Tests for the Chat side's side-by-side Document Editor logic: node --test src/components/doc-editor.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DocHistory,
  buildDocEditPrompt,
  deriveDocTitle,
  docStats,
  extractDocUpdate,
  findSelectionRange,
  spliceEdit,
  stripDocTagsForDisplay
} from "./doc-editor-logic.ts";

test("deriveDocTitle picks a heading, bold lead, or first line cleanly", () => {
  assert.equal(deriveDocTitle("# Solar Energy in Luzon\n\nBody text."), "Solar Energy in Luzon");
  assert.equal(deriveDocTitle("**Application Letter**\n\nDear Hiring Manager,"), "Application Letter");
  assert.equal(deriveDocTitle("   \n\nJust a plain opening sentence.\nMore."), "Just a plain opening sentence.");
  assert.equal(deriveDocTitle("   "), "Untitled document");
});

test("docStats counts words and reading time cleanly", () => {
  assert.equal(docStats("").label, "Empty document");
  assert.equal(docStats("# Title\n\nOne **two** [three](https://example.com) four.").words, 5);
  assert.equal(docStats("word ".repeat(400)).label, "400 words · ~2 min read");
});

test("findSelectionRange maps exact and formatted Preview selections back to raw Markdown", () => {
  const md = [
    "# Renewable Energy",
    "",
    "The **Philippines** is investing heavily in *solar power* and [geothermal plants](https://doe.gov.ph) across Luzon.",
    "",
    "Second paragraph mentions solar power again for testing."
  ].join("\n");

  // Highlighted formatted text from Preview (no **, *, or link URL):
  const hit = findSelectionRange(md, "The Philippines is investing heavily in solar power and geothermal plants across Luzon.");
  assert.ok(hit);
  assert.equal(
    md.slice(hit.start, hit.end),
    "The **Philippines** is investing heavily in *solar power* and [geothermal plants](https://doe.gov.ph) across Luzon."
  );

  // Highlighting a bold word alone keeps its surrounding **...** intact when replaced:
  const boldHit = findSelectionRange(md, "Philippines");
  assert.ok(boldHit);
  assert.equal(md.slice(boldHit.start, boldHit.end), "Philippines");
  assert.ok(spliceEdit(md, boldHit, "Metro Manila").includes("The **Metro Manila** is investing"));

  // Disambiguates duplicate phrase using surrounding context:
  const second = findSelectionRange(md, "solar power", "Second paragraph mentions ", " again for testing.");
  assert.ok(second);
  assert.equal(md.slice(second.start, second.end), "solar power");
  assert.ok(second.start > md.indexOf("Second paragraph"));
});

test("spliceEdit replaces only the targeted passage and preserves the rest", () => {
  const md = "Intro line.\n\nOld clunky paragraph here.\n\nConclusion line.";
  const range = findSelectionRange(md, "Old clunky paragraph here.");
  assert.ok(range);
  const next = spliceEdit(md, range, "Crisp new paragraph.");
  assert.equal(next, "Intro line.\n\nCrisp new paragraph.\n\nConclusion line.");
});

test("buildDocEditPrompt and extractDocUpdate handle selection and whole-document edits", () => {
  const selPrompt = buildDocEditPrompt(
    { title: "Cover Letter", content: "Dear Hiring Team,\n\nI am writing to apply." },
    "Make it more formal",
    { text: "I am writing to apply." }
  );
  assert.ok(selPrompt.includes("<doc_edit>"));
  assert.ok(selPrompt.includes("I am writing to apply."));

  const parsedSel = extractDocUpdate(
    "<doc_edit>\nI am pleased to submit my application for this role.\n</doc_edit>\n\nMade the opening more formal.",
    "selection"
  );
  assert.deepEqual(parsedSel, {
    updated: "I am pleased to submit my application for this role.",
    kind: "selection",
    fromTag: true
  });

  const wholePrompt = buildDocEditPrompt(
    { title: "Memo", content: "Old draft." },
    "Translate to Tagalog"
  );
  assert.ok(wholePrompt.includes("<doc_replace>"));

  const parsedWhole = extractDocUpdate("<doc_replace>\n# Memo\n\nBagong bersyon.\n</doc_replace>", "whole");
  assert.deepEqual(parsedWhole, {
    updated: "# Memo\n\nBagong bersyon.",
    kind: "whole",
    fromTag: true
  });

  // Fallback when AI omits tags:
  const fallback = extractDocUpdate("```markdown\nClean fallback text.\n```", "selection");
  assert.deepEqual(fallback, {
    updated: "Clean fallback text.",
    kind: "selection",
    fromTag: false
  });

  assert.equal(stripDocTagsForDisplay("<doc_edit>\nHello\n</doc_edit>\n\nDone."), "Hello\n\nDone.");
});

test("DocHistory supports undo, redo, branching, and deduplication", () => {
  const h = new DocHistory("v1");
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);

  h.push("v1"); // duplicate ignored
  assert.equal(h.versionInfo().total, 1);

  h.push("v2");
  h.push("v3");
  assert.deepEqual(h.versionInfo(), { version: 3, total: 3 });
  assert.equal(h.undo(), "v2");
  assert.equal(h.undo(), "v1");
  assert.equal(h.canUndo(), false);
  assert.equal(h.redo(), "v2");

  // Pushing after undo drops the old redo branch:
  h.push("v2-edited");
  assert.equal(h.canRedo(), false);
  assert.equal(h.current(), "v2-edited");
});
