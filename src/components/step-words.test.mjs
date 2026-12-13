// What each step says it did, for someone who does not code: node --test src/components/step-words.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { commandGist, plainStep } from "./step-words.ts";

test("a command reads as the AI's own plain description when it gave one", () => {
  const args = { command: "Get-ChildItem -Directory S:\\H-O-R-M\\gateway-worker", description: "look at the project's folders" };
  assert.equal(plainStep("run_command", args, false), "Look at the project's folders");
  assert.equal(plainStep("run_command", args, true), "Look at the project's folders");
});

test("a command without a description is guessed from what it runs", () => {
  assert.deepEqual(commandGist("Get-ChildItem -Directory S:\\a, S:\\b"), ["Looking through folders", "Looked through folders"]);
  assert.deepEqual(commandGist("$root='S:\\x'; Write-Output '== gateway'; Get-Content \"$root\\a.ts\""), ["Reading files", "Read files"]);
  assert.deepEqual(commandGist("Select-String -Path src/*.ts -Pattern 'fn'"), ["Searching files", "Searched files"]);
  assert.deepEqual(commandGist("npm test"), ["Running the tests", "Ran the tests"]);
  assert.deepEqual(commandGist("cargo test --lib pane::"), ["Running the tests", "Ran the tests"]);
  assert.deepEqual(commandGist("npm install vite"), ["Installing packages", "Installed packages"]);
  assert.deepEqual(commandGist("npm run build"), ["Building the project", "Built the project"]);
  assert.deepEqual(commandGist("git status --short"), ["Checking what changed", "Checked what changed"]);
  assert.deepEqual(commandGist("node scripts/sync-mirror.mjs --push"), ["Running sync-mirror.mjs", "Ran sync-mirror.mjs"]);
  assert.deepEqual(commandGist("Invoke-WebRequest https://example.com"), ["Fetching a web address", "Fetched a web address"]);
  assert.deepEqual(commandGist("whoami"), ["Running a command", "Ran a command"]);
  // Two kinds of work, in the order the command does them.
  assert.deepEqual(
    commandGist("Get-ChildItem src; Get-Content src/main.ts | Select-Object -First 40"),
    ["Looking through folders and reading files", "Looked through folders and read files"]
  );
  // Words inside a path or a flag are not commands.
  assert.deepEqual(commandGist("Get-ChildItem -Path ./type-checks"), ["Looking through folders", "Looked through folders"]);
});

test("file steps name the file, not its whole path", () => {
  assert.equal(plainStep("read_file", { path: "S:\\H-O-R-M\\src-tauri\\src\\lib.rs" }, false), "Read lib.rs");
  assert.equal(plainStep("read_file", { path: "src/lib.rs" }, true), "Reading lib.rs");
  assert.equal(plainStep("edit_file", { path: "website/plans.html" }, false), "Edited plans.html");
  assert.equal(plainStep("write_file", { path: "src/price-cap.ts" }, false), "Wrote price-cap.ts");
  assert.equal(plainStep("list_dir", { path: "src/components" }, false), "Looked inside the components folder");
  assert.equal(plainStep("list_dir", { path: "" }, false), "Looked inside the project folder");
  assert.equal(plainStep("delete_path", { path: "old/notes.md" }, false), "Deleted notes.md");
  assert.equal(plainStep("move_path", { from: "a/b.txt", to: "c/b.txt" }, false), "Moved b.txt");
});

test("searches say what was looked for", () => {
  assert.equal(plainStep("grep", { query: "tauri::command" }, false), "Searched the code for “tauri::command”");
  assert.equal(plainStep("grep", { query: "TODO" }, true), "Searching the code for “TODO”");
  assert.equal(plainStep("glob", { pattern: "**/*.ts" }, false), "Looked for .ts files");
  assert.equal(plainStep("glob", { pattern: "src/**/chat*" }, false), "Looked for files matching “src/**/chat*”");
  assert.equal(plainStep("web_search", { query: "tauri v2 commands" }, false), "Searched the web for “tauri v2 commands”");
  assert.equal(plainStep("web_search", { queries: ["a", "b"] }, false), "Searched the web for “a”");
});

test("browser steps say what happened on the page", () => {
  assert.equal(plainStep("browser_open", { url: "https://www.example.com/pricing" }, false), "Opened example.com");
  assert.equal(plainStep("browser_open", { path: "website/plans.html" }, false), "Opened plans.html");
  assert.equal(plainStep("browser_click", { text: "Get started" }, false), "Clicked “Get started”");
  assert.equal(plainStep("browser_scroll", { text: "Peak hours count double" }, false), "Scrolled to “Peak hours count double”");
  assert.equal(plainStep("browser_scroll", { dy: 400 }, false), "Scrolled the page");
  assert.equal(plainStep("browser_screenshot", {}, false), "Took a picture of the page");
  // What is typed may be a password: it never reaches the row.
  assert.equal(plainStep("browser_type", { text: "hunter2", selector: "#password" }, false), "Typed into the page");
});

test("an unknown tool keeps its own label", () => {
  assert.equal(plainStep("mcp__github__create_issue", { title: "x" }, false), null);
  assert.equal(plainStep("done", { summary: "x" }, false), null);
});
