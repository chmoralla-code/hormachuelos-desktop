// Counted tool-group summary & clock formatting: node --test src/components/tool-summary.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeKinds, formatClockTime, workCategory } from "./tool-summary.ts";

test("empty or done-only tool lists summarize as Analysis completed", () => {
  assert.equal(describeKinds([]), "Analysis completed");
  assert.equal(describeKinds(["done"]), "Analysis completed");
});

test("single category uses singular or plural count", () => {
  assert.equal(describeKinds(["read_file"]), "Read 1 file");
  assert.equal(describeKinds(["read_file", "read_file", "read_document"]), "Read 3 files");
  assert.equal(describeKinds(["run_command"]), "Ran 1 command");
  assert.equal(describeKinds(["grep"]), "Searched code");
  assert.equal(describeKinds(["grep", "glob", "list_dir"]), "Searched 3 times");
});

test("write, edit, and file management calls merge into changed N files", () => {
  assert.equal(describeKinds(["edit_file"]), "Changed 1 file");
  assert.equal(describeKinds(["edit_file", "write_file", "delete_path", "move_path"]), "Changed 4 files");
});

test("two categories join with 'and', sorted by count descending", () => {
  assert.equal(
    describeKinds([
      ...Array(21).fill("run_command"),
      ...Array(45).fill("read_file")
    ]),
    "Read 45 files and ran 21 commands"
  );
  // Ties preserve first-seen order.
  assert.equal(
    describeKinds(["run_command", "run_command", "read_file", "read_file"]),
    "Ran 2 commands and read 2 files"
  );
});

test("three or more categories summarize top two plus remaining count", () => {
  assert.equal(
    describeKinds([
      ...Array(4).fill("run_command"),
      ...Array(9).fill("edit_file"),
      ...Array(3).fill("read_file"),
      "grep",
      "web_search"
    ]),
    "Changed 9 files, ran 4 commands, and performed 5 other actions"
  );
  assert.equal(
    describeKinds(["run_command", "run_command", "edit_file", "edit_file", "read_file"]),
    "Ran 2 commands, changed 2 files, and performed 1 other action"
  );
});

test("workCategory maps helper and doc tools properly", () => {
  assert.equal(workCategory("read_document"), "read");
  assert.equal(workCategory("list_folder"), "search");
  assert.equal(workCategory("find_files"), "search");
  assert.equal(workCategory("read_page"), "browser");
  assert.equal(workCategory("mcp__github__list_prs"), "tools");
});

test("formatClockTime renders 12-hour clock time or empty string", () => {
  assert.equal(formatClockTime(undefined), "");
  assert.equal(formatClockTime(0), "");
  assert.equal(formatClockTime(NaN), "");
  const morning = new Date(2026, 10, 27, 9, 5, 0).getTime();
  assert.equal(formatClockTime(morning), "9:05 AM");
  const noon = new Date(2026, 10, 27, 12, 30, 0).getTime();
  assert.equal(formatClockTime(noon), "12:30 PM");
  const midnight = new Date(2026, 10, 27, 0, 7, 0).getTime();
  assert.equal(formatClockTime(midnight), "12:07 AM");
});
