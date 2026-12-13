// Tests for CLI monochrome tool stickers and unframed tool transcript lines.
//
//   node --test cli/test/tool-render.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { COMMAND_GLYPHS, TOOL_GLYPHS, toolLabel } from "../src/engine.mjs";
import { stripAnsi } from "../src/render.mjs";
import { renderFrame } from "../src/view.mjs";

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{2604}\u{26F0}-\u{270D}]/u;

test("TOOL_GLYPHS, COMMAND_GLYPHS, and toolLabel use monochrome geometric symbols instead of emojis", () => {
  for (const glyph of [...Object.values(TOOL_GLYPHS), ...Object.values(COMMAND_GLYPHS)]) {
    assert.ok(!EMOJI_RE.test(glyph), `Expected non-emoji glyph, got ${glyph}`);
    assert.equal([...glyph].length, 1);
  }
  assert.equal(toolLabel("read", { path: "src/main.ts" }), "▤ Reading src/main.ts");
  assert.equal(toolLabel("bash", { command: "echo hi" }, true), "$ Ran a command echo hi");
  assert.equal(toolLabel("bash", { command: "npm test" }, true), "∆ Ran a command npm test");
  assert.equal(toolLabel("bash", { command: "git diff" }), "± Running a command git diff");
  assert.equal(toolLabel("bash", { command: "git log -n 5" }), "↺ Running a command git log -n 5");
  assert.equal(toolLabel("bash", { command: "git status" }), "⌸ Running a command git status");
  assert.equal(toolLabel("bash", { command: "npm run build" }), "⌘ Running a command npm run build");
  assert.equal(toolLabel("mcp__supabase__query", {}), "⊞ Working");
  assert.equal(toolLabel("unknown_tool", { description: "thing" }), "⬡ Working thing");
  assert.equal(toolLabel("unknown_tool", {}), "⬡ Working");
});

test("renderFrame prints unboxed tool rows without leading middot bullet", () => {
  const frame = renderFrame(
    {
      brand: "HORMACHUELOS",
      version: "0.1.0",
      folder: "repo",
      cwd: "C:\\repo",
      email: "user@example.com",
      draft: "",
      caret: 0,
      overlay: null,
      scroll: 0,
      busy: false,
      busyPhase: "thinking",
      busyNote: "",
      spinnerStep: 0,
      signedIn: true,
      usageLabel: "4M left",
      usageCommand: "/usage",
      modelLabel: "Model",
      modelContext: "160K",
      effort: "medium",
      effortLabel: "medium",
      entries: [
        { kind: "user", content: "Check the file", version: 0 },
        { kind: "tool", label: "▤ Read src/main.ts", status: "done", version: 0 }
      ]
    },
    80,
    24
  );
  const plain = stripAnsi(frame.join("\n"));
  assert.ok(plain.includes("▤ Read src/main.ts"), plain);
  assert.ok(!plain.includes("· ▤ Read"), plain);
});
