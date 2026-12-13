// Markdown links to files on this PC open like a path in backticks.
//   node --test src/components/markdown-file-links.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { filePathOf, renderMarkdown } from "./markdown.ts";

test("file:// URLs and plain paths become paths; web addresses do not", () => {
  assert.equal(filePathOf("file:///S:/H-O-R-M-A-C-H-U-E-L-O-S/package.json"), "S:/H-O-R-M-A-C-H-U-E-L-O-S/package.json");
  assert.equal(filePathOf("file:///C:/My%20Docs/a.md"), "C:/My Docs/a.md");
  assert.equal(filePathOf("file:///home/ana/app/main.rs#L12-L20"), "/home/ana/app/main.rs:12");
  assert.equal(filePathOf("src/components/chat.ts#L42"), "src/components/chat.ts:42");
  assert.equal(filePathOf("https://example.com/a.md"), null);
  assert.equal(filePathOf("ftp://x/y.txt"), null);
  assert.equal(filePathOf("notes"), null);
});

test("a file link shows its label as a path chip", () => {
  const html = renderMarkdown("See [package.json](file:///S:/app/package.json) and [site](https://example.com).");
  assert.match(html, /<code class="path-link" data-path="S:\/app\/package.json"[^>]*>package.json<\/code>/);
  assert.match(html, /<a href="https:\/\/example.com"[^>]*>site<\/a>/);
  assert.doesNotMatch(html, /file:\/\//);
});

test("markdown blocks placeholder injection and control bytes (C14)", () => {
  const injected = renderMarkdown("[a](https://x.com/\u00000\u0000) `safe` ![pic](https://y.com/\u00010\u0001) \u00000\u0000 \u00010\u0001");
  assert.doesNotMatch(injected, /<img|onerror|reply-picture/);
  assert.match(injected, /<code>safe<\/code>/);
  assert.equal(filePathOf("file:///C:/a%00b.txt"), null);
  assert.equal(filePathOf("file:///C:/a\u0000b.txt"), null);
});

test("file:// URLs enforce localhost/root boundaries and accept lowercase #l/#c (M18)", () => {
  assert.equal(filePathOf("file://evil.com/a.txt"), null);
  assert.equal(filePathOf("file://localhost.evil.com/a.txt"), null);
  assert.equal(filePathOf("file://localhost/home/ana/a.rs#l12c4"), "/home/ana/a.rs:12");
  assert.equal(filePathOf("file:///Volumes/Disk/a.ts#l12c4"), "/Volumes/Disk/a.ts:12");
});
