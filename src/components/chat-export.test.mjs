// Whole-chat export (Markdown, Word-ready, PDF HTML with images) & Chat-to-Code handoff tests.
//   node --test src/components/chat-export.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCodeHandoff, exportFileName, threadMarkdown, threadMessageImages, threadPrintHtml } from "./chat-export.ts";

test("threadMarkdown exports whole conversation and strips internal doc-update tags", () => {
  const md = threadMarkdown(
    {
      title: "App <Plan>",
      messages: [
        { role: "user", text: "Outline a study app" },
        { role: "assistant", text: "Here is the plan.\n<doc-update title=\"Draft\">secret body</doc-update>\n<doc_edit>Edited section</doc_edit>" }
      ]
    },
    "November 21, 2026"
  );
  assert.ok(md.startsWith("# App <Plan>\n\nExported from HORMACHUELOS on November 21, 2026."));
  assert.ok(md.includes("## You\n\nOutline a study app"));
  assert.ok(md.includes("## AI\n\nHere is the plan."));
  assert.ok(md.includes("Edited section"));
  assert.ok(!md.includes("doc-update"));
  assert.ok(!md.includes("doc_edit"));
  assert.equal(exportFileName("App <Plan>", "docx"), "App Plan.docx");
});

test("threadPrintHtml embeds safe images and rejects remote/svg/script URLs", () => {
  const thread = {
    title: "Poster & Notes <script>",
    messages: [
      {
        role: "user",
        text: "Check this photo",
        attachments: [
          { name: "ref.png", kind: "image", path: "C:/pics/ref.png" },
          { name: "tracker.png", kind: "image", previewDataUrl: "https://tracker.evil/pixel.png" },
          { name: "xss.svg", kind: "image", previewDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }
        ]
      },
      {
        role: "assistant",
        text: "Done!",
        segments: [
          { kind: "text", text: "Done!" },
          { kind: "image", path: "C:/pics/out.png", prompt: "Poster \"Final\"" },
          { kind: "image", dataUrl: "javascript:alert(1)", prompt: "Bad" }
        ]
      }
    ]
  };
  assert.equal(threadMessageImages(thread.messages[0]).length, 1);
  assert.equal(threadMessageImages(thread.messages[1]).length, 1);
  const html = threadPrintHtml(thread, "Nov 21", (m) => `<p>${m}</p>`, (p) => `asset://${p}`);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes(`<img class="print-img" src="asset://C:/pics/ref.png" alt="ref.png" />`));
  assert.ok(html.includes(`<img class="print-img" src="asset://C:/pics/out.png" alt="Poster &quot;Final&quot;" />`));
  assert.ok(!html.includes("tracker.evil"));
  assert.ok(!html.includes("svg+xml"));
  assert.ok(!html.includes("javascript:"));
});

test("buildCodeHandoff formats chat-handoff.md and starter prompt cleanly", () => {
  const handoff = buildCodeHandoff("Budget Tracker", "Build a React tracker.<doc-update>hidden</doc-update>");
  assert.equal(handoff.fileName, "chat-handoff.md");
  assert.ok(handoff.content.startsWith("# Budget Tracker\n\nBuild a React tracker."));
  assert.ok(!handoff.content.includes("hidden"));
  assert.ok(handoff.prompt.includes("chat-handoff.md"));
});
