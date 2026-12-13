import assert from "node:assert/strict";
import { test } from "node:test";
import { answerFileName, answerPieces, answerText, exportFileName, threadMarkdown } from "./chat-export.ts";
import { makeBackup, readBackup } from "./settings-backup.ts";

test("a chat exports as Markdown with what was said, and nothing else", () => {
  const text = threadMarkdown(
    {
      title: "  Snake game ",
      messages: [
        { role: "user", text: "make a snake game" },
        // A reply saved in pieces: only the text pieces are what it said.
        { role: "assistant", text: "", segments: [{ kind: "thinking", text: "secret plan" }, { kind: "text", text: "Done." }, { kind: "image" }, { kind: "text", text: "Open index.html." }] },
        // A compaction marker says nothing.
        { role: "assistant", text: "   ", segments: null },
        { role: "user", text: "thanks" }
      ]
    },
    "2026-11-11"
  );
  assert.equal(
    text,
    "# Snake game\n\nExported from HORMACHUELOS on 2026-11-11.\n\n## You\n\nmake a snake game\n\n## AI\n\nDone.\n\nOpen index.html.\n\n## You\n\nthanks\n"
  );
  assert.ok(!text.includes("secret plan"));
});

test("an export's file name is one Windows accepts", () => {
  assert.equal(exportFileName('Fix: the "login" page / signup?'), "Fix the login page signup.md");
  assert.equal(exportFileName("..\\..\\evil"), "evil.md");
  assert.equal(exportFileName("   "), "chat.md");
  assert.equal(exportFileName("ends with dots..."), "ends with dots.md");
  assert.equal(exportFileName("x".repeat(200)).length, 83);
});

test("an answer saved as a document is named after its heading or first line", () => {
  assert.equal(answerFileName("Sure! Here it is.\n\n## Trip plan: Bohol\n\nDay 1", "docx"), "Trip plan Bohol.docx");
  assert.equal(answerFileName("Here is **your** [plan](https://x.y) for the week.\r\n- a", "pdf"), "Here is your plan for the week.pdf");
  assert.equal(answerFileName("```\nnpm i\n```", "docx"), "npm i.docx");
  assert.equal(answerFileName("  \n", "docx"), "Answer.docx");
  const long = answerFileName("word ".repeat(30), "docx");
  assert.ok(long.length <= 65 && long.endsWith("word.docx"), long);
  // A bold line on its own is a title too.
  assert.equal(answerFileName("Sure!\n\n**Weekly budget**\n\n## Food", "docx"), "Weekly budget.docx");
});

test("a saved answer leaves out the lead-ins to its steps", () => {
  const segments = [
    { kind: "thinking", text: "plan" },
    { kind: "text", text: "I'll check a source." },
    { kind: "group" },
    { kind: "text", text: "Let me read it." },
    { kind: "thinking", text: "hm" },
    { kind: "tool" },
    { kind: "text", text: "# Title\n\nThe answer. " },
    { kind: "image" },
    { kind: "text", text: "A note tucked into a step group", groupId: "g1" },
    { kind: "text", text: "More after the picture." }
  ];
  assert.deepEqual(
    answerPieces(segments).map((piece) => piece.text),
    ["# Title\n\nThe answer. ", "More after the picture."]
  );
  assert.equal(answerText("whole", segments), "# Title\n\nThe answer.\n\nMore after the picture.");
  // Nothing but lead-ins, or no pieces: the whole text.
  assert.equal(answerText("whole text", [{ kind: "text", text: "Checking." }, { kind: "tool" }]), "whole text");
  assert.equal(answerText("whole text", undefined), "whole text");
});

test("a settings backup reads back what it saved", () => {
  const settings = { theme: "dark", themeColor: "#ea580c", motion: false, toolIcons: true, voice: false, diagrams: true, notifyQuestions: true, notifyDone: false, replyLength: "medium", chatZoom: 1.2 };
  assert.deepEqual(readBackup(makeBackup(settings, "2026-11-11T00:00:00Z")), settings);
  assert.deepEqual(readBackup(makeBackup({ themeColor: null }, "x")), { themeColor: null });
});

test("a backup restores only what it can vouch for", () => {
  const file = JSON.stringify({
    kind: "hormachuelos-settings",
    settings: { theme: "neon", themeColor: "red; background:url(x)", motion: "yes", chatZoom: 50, replyLength: "long", approval: "full", apiKey: "sk-123" }
  });
  // No approval level and no key ever come out of a file.
  assert.deepEqual(readBackup(file), { replyLength: "long" });
  for (const bad of ["", "not json", "null", "[]", '{"kind":"other","settings":{}}', '{"kind":"hormachuelos-settings"}']) {
    assert.throws(() => readBackup(bad), /not a HORMACHUELOS settings backup/, bad);
  }
});
