// A Bridge chat handed to another agent.
//   node --test src/bridge-handoff.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { handoffPrompt, hasConversation, messageText } from "./bridge-handoff.ts";

const chat = [
  { role: "user", text: "fix the login bug" },
  {
    role: "assistant",
    text: "",
    segments: [
      { kind: "thinking", text: "hmm" },
      { kind: "tool", text: "" },
      { kind: "text", text: "Fixed it in auth.ts." }
    ]
  }
];

test("a reply's words are its text, not its thinking or tools", () => {
  assert.equal(messageText(chat[1]), "Fixed it in auth.ts.");
  assert.equal(messageText(chat[0]), "fix the login bug");
});

test("an empty chat has nothing to hand over", () => {
  assert.equal(hasConversation([]), false);
  assert.equal(hasConversation([{ role: "system", text: "limit" }]), false);
  assert.equal(hasConversation(chat), true);
});

test("the new agent gets the chat so far, then the new message", () => {
  const prompt = handoffPrompt(chat, "Claude Code", "now add a test");
  assert.match(prompt, /taking over this chat from another coding agent \(Claude Code\)/);
  assert.match(prompt, /User: fix the login bug\n\nAgent: Fixed it in auth\.ts\./);
  assert.ok(prompt.endsWith("now add a test"));
  assert.doesNotMatch(prompt, /hmm/);
  assert.doesNotMatch(prompt, /left out/);
});

test("a long chat keeps its newest messages and says the rest was left out", () => {
  const long = Array.from({ length: 30 }, (_, n) => ({ role: n % 2 ? "assistant" : "user", text: `message ${n} ${"x".repeat(900)}` }));
  const prompt = handoffPrompt(long, "Codex", "go", 5000);
  assert.match(prompt, /\(Earlier messages left out\.\)/);
  assert.match(prompt, /message 29/);
  assert.doesNotMatch(prompt, /message 0 /);
  const huge = handoffPrompt([{ role: "user", text: "y".repeat(5000) }], "Codex", "go", 12000, 100);
  assert.match(huge, /y{100} \[\.\.\.\]/);
});
