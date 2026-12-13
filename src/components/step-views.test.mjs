// What each kind of step shows when opened: node --test src/components/step-views.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLoose, stepView } from "./step-views.ts";

const json = (value) => JSON.stringify(value, null, 2);
const texts = (group) =>
  group.lines.map((line) => [line.num ?? "-", line.kind, line.text].filter((part) => part !== undefined && part !== "").join(" "));

test("a cut result still reads up to where it was cut", () => {
  const cut = json({ ok: true, exitCode: 0, stdout: "one\ntwo\nthree" }).slice(0, -8) + "\n... (truncated)";
  const parsed = parseLoose(cut);
  assert.equal(parsed.cut, true);
  assert.equal(parsed.value.exitCode, 0);
  assert.ok(parsed.value.stdout.startsWith("one\ntwo"));
  assert.deepEqual(parseLoose('{"ok": true, "std').value, { ok: true, std: null });
  assert.deepEqual(parseLoose('{"a": "x\\').value, { a: "x" });
  assert.equal(parseLoose("not json at all"), null);
  assert.deepEqual(parseLoose('{"a": [1, 2]}'), { value: { a: [1, 2] }, cut: false });
});

test("a command shows itself, what it printed and its exit code", () => {
  const view = stepView("run_command", { command: "npm test" }, "ok", "", json({ ok: true, exitCode: 0, stdout: "pass 3\nfail 0", stderr: "warn x" }));
  assert.equal(view.command, "npm test");
  assert.deepEqual(view.chip, { text: "exit 0", good: true });
  assert.deepEqual(texts(view.groups[0]), ["- pass 3", "- fail 0", "- err warn x"]);
});

test("a failed command shows the exit code and the reason it gave", () => {
  const view = stepView("run_command", { command: "npm test" }, "error", "run_command failed: exit 1: 2 tests failed", undefined);
  assert.deepEqual(view.chip, { text: "exit 1", good: false });
  assert.deepEqual(texts(view.groups[0]), ["- err 2 tests failed"]);
});

test("a command still running says so", () => {
  const view = stepView("run_command", { command: "npm run build" }, "running", "", undefined);
  assert.equal(view.command, "npm run build");
  assert.equal(view.note, "Running…");
});

test("a read shows the lines it read, numbered as in the file", () => {
  const view = stepView("read_file", { path: "src/a.rs", offset: 630, limit: 3 }, "ok", "", json({ ok: true, path: "src/a.rs", content: "x\ny\nz", totalLines: 900, offset: 630 }));
  assert.equal(view.head, "src/a.rs · lines 631–633 of 900");
  assert.deepEqual(texts(view.groups[0]), ["631 x", "632 y", "633 z"]);
  const whole = stepView("read_file", { path: "b.txt" }, "ok", "", json({ ok: true, path: "b.txt", content: "only", totalLines: 1, offset: 0 }));
  assert.equal(whole.head, "b.txt · 1 line");
});

test("a read cut in the middle shows the gap and numbers the end as in the file", () => {
  const content = "l1\nl2\n... (12345 characters cut here) ...\nl1999\nl2000\n";
  const whole = stepView("read_file", { path: "big.txt" }, "ok", "", json({ ok: true, path: "big.txt", content, totalLines: 2000, offset: 0 }));
  assert.equal(whole.head, "big.txt · 2000 lines");
  assert.deepEqual(texts(whole.groups[0]), ["1 l1", "2 l2", "- gap … 12,345 characters left out …", "1999 l1999", "2000 l2000"]);
  const paged = stepView("read_file", { path: "big.txt", offset: 100, limit: 1000 }, "ok", "", json({ ok: true, path: "big.txt", content: "a\n... (9 characters cut here) ...\nz", totalLines: 5000, offset: 100 }));
  assert.equal(paged.head, "big.txt · lines 101–1100 of 5000");
  assert.deepEqual(texts(paged.groups[0]), ["101 a", "- gap … 9 characters left out …", "1100 z"]);
});

test("a command's output cut in the middle shows the gap", () => {
  const view = stepView("run_command", { command: "npm test" }, "ok", "", json({ ok: true, exitCode: 0, stdout: "start\n... (99 characters cut here) ...\nend" }));
  assert.deepEqual(texts(view.groups[0]), ["- start", "- gap … 99 characters left out …", "- end"]);
});

test("the searched word is marked where it is, even when lowercasing changes the length", () => {
  const view = stepView("grep", { query: "rate" }, "ok", "", json({ ok: true, matches: [{ file: "a.txt", line: 1, text: "İstanbul RATE" }] }));
  assert.deepEqual(view.groups[0].lines[0].marks, [[9, 13]]);
});

test("a code search groups its hits by file and marks the searched word", () => {
  const matches = [
    { file: "src/usage.rs", line: 410, text: "const RATE_FLOOR: f64 = 0.8;" },
    { file: "src/usage.rs", line: 414, text: "rate.max(rate_floor)" },
    { file: "src/models.ts", line: 88, text: "export const RATE_FLOOR = 0.8;" }
  ];
  const view = stepView("grep", { query: "RATE_FLOOR" }, "ok", "", json({ ok: true, matches }));
  assert.equal(view.head, "“RATE_FLOOR” · 3 hits in 2 files");
  assert.deepEqual(view.groups.map((group) => group.title), ["src/usage.rs", "src/models.ts"]);
  assert.deepEqual(texts(view.groups[0]), ["410 const RATE_FLOOR: f64 = 0.8;", "414 rate.max(rate_floor)"]);
  assert.deepEqual(view.groups[0].lines[0].marks, [[6, 16]]);
  assert.deepEqual(view.groups[0].lines[1].marks, [[9, 19]]);
});

test("file lists show their names, folders marked", () => {
  const glob = stepView("glob", { pattern: "**/*.ts" }, "ok", "", json({ ok: true, matches: ["a.ts", "b/c.ts"] }));
  assert.equal(glob.head, "**/*.ts · 2 files");
  assert.deepEqual(texts(glob.groups[0]), ["- a.ts", "- b/c.ts"]);
  const dir = stepView("list_dir", { path: "src" }, "ok", "", json({ ok: true, entries: [{ name: "app.ts", type: "file" }, { name: "lib", type: "dir" }] }));
  assert.equal(dir.head, "src · 2 entries");
  assert.deepEqual(texts(dir.groups[0]), ["- app.ts", "- lib/"]);
});

test("a written file shows its lines in green, numbered", () => {
  const view = stepView("write_file", { path: "src/cap.ts", content: "// cap\nexport const CAP = 4;\n" }, "ok", "", json({ ok: true, written: 30 }));
  assert.equal(view.head, "src/cap.ts · 2 lines");
  assert.deepEqual(texts(view.groups[0]), ["1 add // cap", "2 add export const CAP = 4;"]);
});

test("a web search lists its results as links with their site", () => {
  const results = [
    { title: "Calling Rust", url: "https://www.v2.tauri.app/develop/", snippet: "Commands run on the main thread." },
    { title: "Bad link", url: "javascript:alert(1)", snippet: "-" }
  ];
  const view = stepView("web_search", { query: "tauri commands" }, "ok", "", json({ ok: true, query: "tauri commands", results }));
  assert.equal(view.head, "“tauri commands” · 1 result");
  assert.deepEqual(view.links, [{ title: "Calling Rust", url: "https://www.v2.tauri.app/develop/", site: "v2.tauri.app", snippet: "Commands run on the main thread." }]);
});

test("any other tool shows labelled rows, never braces", () => {
  const view = stepView("browser_open", { url: "http://localhost:5173", waitFor: "Local:", tabs: [1, 2] }, "ok", "", json({ ok: true, title: "Home", count: 2 }));
  assert.deepEqual(view.rows, [
    ["url", "http://localhost:5173"],
    ["wait for", "Local:"],
    ["tabs", "1, 2"],
    ["title", "Home"],
    ["count", "2"]
  ]);
  assert.equal(view.groups.length, 0);
  const failed = stepView("browser_open", { url: "x" }, "error", "browser_open failed: no browser", undefined);
  assert.equal(failed.note, "browser_open failed: no browser");
  assert.equal(failed.bad, true);
  const plain = stepView("remember", { text: "hi" }, "ok", "Saved", "Saved to notes");
  assert.deepEqual(plain.rows, [["text", "hi"], ["result", "Saved to notes"]]);
});

test("a field the result repeats from the inputs shows once", () => {
  const view = stepView("delete_path", { path: "old.txt" }, "ok", "", json({ ok: true, path: "old.txt", deleted: true }));
  assert.deepEqual(view.rows, [["path", "old.txt"], ["deleted", "true"]]);
});

test("a list of things reads one per line, by name, hidden ones dimmed", () => {
  const elements = [
    { label: "Skip to content", selector: "body > a", tag: "a", visible: true, x: 66, y: 26 },
    { label: "Menu", tag: "button", visible: false },
    { x: 1, y: 2 }
  ];
  const view = stepView("browser_read", {}, "ok", "", json({ ok: true, title: "Home", elements }));
  assert.deepEqual(view.rows, [["title", "Home"]]);
  assert.equal(view.groups[0].title, "elements · 3");
  assert.deepEqual(view.groups[0].lines, [
    { text: "Skip to content", tag: "a" },
    { text: "Menu", tag: "button", kind: "dim" },
    { text: "x: 1 · y: 2" }
  ]);
});

test("a failure reads as one sentence, never as a row", () => {
  const reason = 'browser_scroll failed: nothing on the page shows "X"; call browser_read to see what it holds';
  for (const status of ["ok", "error"]) {
    const view = stepView("browser_scroll", { text: "X" }, status, reason, undefined);
    assert.deepEqual(view.rows, [["text", "X"]]);
    assert.equal(view.note, reason);
    assert.equal(view.bad, true);
  }
});

test("a cut result says it was cut", () => {
  const long = json({ ok: true, path: "a.txt", content: "x\n".repeat(50), totalLines: 50, offset: 0 }).slice(0, 60) + "\n... (truncated)";
  const view = stepView("read_file", { path: "a.txt" }, "ok", "", long);
  assert.match(view.note, /first 4,000 characters/);
  assert.ok(view.groups[0].lines.length > 0);
});
