// The empty Chat's tap-to-try ideas.
//   node --test src/components/chat-ideas.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_IDEAS, withIdea } from "./chat-ideas.ts";

const picture = CHAT_IDEAS.find((idea) => idea.label === "Make a picture");
const write = CHAT_IDEAS.find((idea) => idea.label === "Draft a document");
const research = CHAT_IDEAS.find((idea) => idea.label === "Write a Research report");

test("the starter cards cover research, files, documents, slides/sheets, pictures and web", () => {
  assert.deepEqual(
    CHAT_IDEAS.map((idea) => idea.label),
    [
      "Write a Research report",
      "Summarize a file",
      "Draft a document",
      "Slides or spreadsheet",
      "Make a picture",
      "Search the web"
    ]
  );
  assert.ok(CHAT_IDEAS.every((idea) => idea.hint.trim().length > 10));
  assert.equal(CHAT_IDEAS.filter((idea) => idea.pickFile).map((idea) => idea.label).join(), "Summarize a file");
  assert.equal(research?.research, true);
  assert.equal(write?.openDoc, true);
});

test("an idea fills an empty box or replaces another idea, and never drops typed words", () => {
  assert.equal(withIdea("", picture.prompt), "Make a picture of ");
  assert.equal(withIdea("  ", picture.prompt), "Make a picture of ");
  assert.equal(withIdea(picture.prompt, write.prompt), "Help me write ");
  assert.equal(withIdea("my essay on rice farming", write.prompt), "my essay on rice farming\nHelp me write ");
});
