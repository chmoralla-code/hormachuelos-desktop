// Tool & helper sticker mappings and sprite sheet integrity: node --test src/components/stickers.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HELPER_STICKERS } from "./helper-names.ts";
import { STICKER_NAMES, TOOL_STICKERS, toolSticker } from "./stickers.ts";

test("every mapped tool sticker exists on the sticker sheets", () => {
  for (const [tool, name] of Object.entries(TOOL_STICKERS)) {
    assert.ok(STICKER_NAMES.has(name), `${tool} maps to unknown sticker "${name}"`);
    assert.equal(toolSticker(tool), name);
  }
});

test("specific tool mappings use intentional icons rather than fallback gear", () => {
  assert.equal(toolSticker("view_image"), "eye");
  assert.equal(toolSticker("read_document"), "book");
  assert.equal(toolSticker("read_page"), "eye");
  assert.equal(toolSticker("list_folder"), "list");
  assert.equal(toolSticker("find_files"), "target");
  assert.equal(toolSticker("research_plan"), "map");
  assert.equal(toolSticker("update_plan"), "list");
  assert.equal(toolSticker("knowledge_graph"), "branch");
  assert.equal(toolSticker("git_diff"), "diff");
  assert.equal(toolSticker("git_log"), "history");
  assert.equal(toolSticker("git_status"), "clipboard");
  assert.equal(toolSticker("mcp__custom__unknown"), "gear");
});

test("new pure-line helper stickers exist on the sheet", () => {
  for (const name of ["diff", "history", "database", "shield", "server"]) {
    assert.ok(STICKER_NAMES.has(name), `missing sticker "${name}"`);
  }
});

test("shell commands get intent-specific stickers", () => {
  assert.equal(toolSticker("run_command"), "terminal");
  assert.equal(toolSticker("run_command", { command: "git log -n 10 --oneline" }), "history");
  assert.equal(toolSticker("run_command", { command: "git status --short" }), "clipboard");
  assert.equal(toolSticker("run_command", { command: "git diff src/" }), "diff");
  assert.equal(toolSticker("run_command", { command: "git diff --stat" }), "chart");
  assert.equal(toolSticker("run_command", { command: "git diff --name-only" }), "list");
  assert.equal(toolSticker("run_command", { command: "Get-ChildItem -Path src" }), "list");
  assert.equal(toolSticker("run_command", { command: "Select-String -Path src/*.ts -Pattern foo" }), "magnifier");
  assert.equal(toolSticker("run_command", { command: "rg toolSticker src" }), "magnifier");
  assert.equal(toolSticker("run_command", { command: "Get-Content package.json" }), "book");
  assert.equal(toolSticker("run_command", { command: "head -n 20 src/main.ts" }), "eye");
  assert.equal(toolSticker("run_command", { command: "git status", description: "Peek at new untracked files" }), "eye");
  assert.equal(toolSticker("run_command", { command: "git diff", description: "Scan website and payment changes" }), "binoculars");
  assert.equal(toolSticker("run_command", { command: "npm test" }), "flask");
  assert.equal(toolSticker("run_command", { command: "cargo test" }), "flask");
  assert.equal(toolSticker("run_command", { command: "npm run build" }), "hammer");
  assert.equal(toolSticker("run_command", { command: "npx tsc --noEmit" }), "glasses");
  assert.equal(toolSticker("run_command", { command: "npx prettier --check ." }), "broom");
  assert.equal(toolSticker("run_command", { command: "npm install lodash" }), "package");
  assert.equal(toolSticker("run_command", { command: "npm run dev" }), "rocket");
  assert.equal(toolSticker("run_command", { command: "psql -c 'select 1'" }), "database");
  assert.equal(toolSticker("run_command", { command: "Get-Process node" }), "server");
  assert.equal(toolSticker("run_command", { command: "chmod +x script.sh" }), "shield");
  assert.equal(toolSticker("run_command", { command: "graphify update ." }), "map");
  assert.equal(toolSticker("run_command", { command: "curl https://example.com" }), "globe");
  assert.equal(toolSticker("run_command", { command: "wget https://example.com/a.zip" }), "download");
  assert.equal(toolSticker("run_command", { command: "git push origin main" }), "upload");
  assert.equal(toolSticker("run_command", { command: "Remove-Item temp.txt" }), "trash");
  assert.equal(toolSticker("run_command", { command: "node scripts/sync.mjs" }), "braces");
});

test("unlisted MCP tools match semantic keywords before falling back to gear", () => {
  assert.equal(toolSticker("mcp__github__list_prs"), "branch");
  assert.equal(toolSticker("mcp__supabase__execute_sql"), "database");
  assert.equal(toolSticker("mcp__t3-code__preview_screenshot"), "camera");
  assert.equal(toolSticker("mcp__linear__create_issue"), "bug");
  assert.equal(toolSticker("mcp__custom__unknown"), "gear");
});

test("every helper sticker exists on the sticker sheets", () => {
  for (const name of HELPER_STICKERS) {
    assert.ok(STICKER_NAMES.has(name), `helper sticker "${name}" is missing from STICKER_NAMES`);
  }
});

test("sprite PNG sheets keep exact expected pixel dimensions", () => {
  const readPngSize = (path) => {
    const buf = readFileSync(path);
    assert.equal(buf.toString("ascii", 1, 4), "PNG", `${path} must be a PNG`);
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  };
  assert.deepEqual(readPngSize("src/assets/tool-stickers.png"), { width: 576, height: 672 });
  assert.deepEqual(readPngSize("src/assets/helper-stickers.png"), { width: 576, height: 288 });
});
