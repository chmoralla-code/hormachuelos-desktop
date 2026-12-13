// The files a reply changed, one per file: node --test src/components/files-changed.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeWords, filesChanged, splitPath, tally, withoutFilesLine } from "./files-changed.ts";

const step = (name, args, more = {}) => ({ name, args, ok: true, added: 0, removed: 0, ref: name, ...more });

test("each file is one entry, labelled new, edited or deleted", () => {
  const changes = filesChanged(
    [
      step("write_file", { path: "notes.txt" }, { created: true, added: 3 }),
      step("edit_file", { path: "src/styles/main.css" }, { added: 2, removed: 1 }),
      step("delete_path", { path: "old-notes.txt" })
    ],
    null
  );
  assert.deepEqual(
    changes.map((change) => [change.path, change.status, change.added, change.removed]),
    [
      ["notes.txt", "new", 3, 0],
      ["src/styles/main.css", "edited", 2, 1],
      ["old-notes.txt", "deleted", 0, 0]
    ]
  );
});

test("steps on the same file add up, however its path is written", () => {
  const changes = filesChanged(
    [
      step("write_file", { path: "S:\\proj\\notes.txt" }, { created: true, added: 3 }),
      step("edit_file", { path: "notes.txt" }, { added: 1, removed: 1 }),
      step("edit_file", { path: "./notes.txt" }, { added: 2 })
    ],
    "S:\\proj"
  );
  assert.equal(changes.length, 1);
  assert.equal(changes[0].status, "new");
  assert.equal(changes[0].added, 6);
  assert.deepEqual(changes[0].refs, ["write_file", "edit_file", "edit_file"]);
});

test("with no project folder, a full path and its short form are one file", () => {
  const changes = filesChanged(
    [
      step("edit_file", { path: "src/app.ts" }, { added: 1 }),
      step("edit_file", { path: "C:\\work\\site\\src\\app.ts" }, { added: 2 }),
      step("edit_file", { path: "README.md" }, { added: 1 })
    ],
    null
  );
  assert.deepEqual(
    changes.map((change) => change.status),
    ["edited", "edited"]
  );
});

test("a failed step changed nothing", () => {
  assert.deepEqual(filesChanged([step("edit_file", { path: "a.txt" }, { ok: false, added: 4 })], null), []);
});

test("a file made and deleted in the same reply is not listed", () => {
  const changes = filesChanged(
    [step("write_file", { path: "tmp.txt" }, { created: true, added: 1 }), step("delete_path", { path: "tmp.txt" })],
    null
  );
  assert.deepEqual(changes, []);
});

test("writing over a file that was there is a rewrite, not new", () => {
  const [change] = filesChanged([step("write_file", { path: "a.txt" }, { created: false, added: 5 })], null);
  assert.equal(change.status, "edited");
  assert.equal(change.rewritten, true);
  assert.deepEqual(changeWords(change).map((word) => word.text), ["rewritten, 5 lines"]);
});

test("a moved file keeps where it came from, and an edited file that moves stays edited", () => {
  const [moved] = filesChanged([step("move_path", { from: "a/old.txt", to: "b/new.txt" })], null);
  assert.equal(moved.status, "moved");
  assert.equal(moved.path, "b/new.txt");
  assert.deepEqual(changeWords(moved).map((word) => word.text), ["from a/old.txt"]);
  const [edited] = filesChanged(
    [step("edit_file", { path: "x.txt" }, { added: 1 }), step("move_path", { from: "x.txt", to: "y.txt" })],
    null
  );
  assert.equal(edited.status, "edited");
  assert.equal(edited.path, "y.txt");
});

test("counts read in plain words", () => {
  const words = (status, added, removed) => changeWords({ status, added, removed, path: "a", refs: [] });
  assert.deepEqual(words("new", 3, 0), [{ text: "3 lines", tone: "add" }]);
  assert.deepEqual(words("new", 1, 0), [{ text: "1 line", tone: "add" }]);
  assert.deepEqual(words("new", 0, 0), [{ text: "empty", tone: "muted" }]);
  assert.deepEqual(words("edited", 2, 1), [
    { text: "2 added", tone: "add" },
    { text: "1 removed", tone: "del" }
  ]);
  assert.deepEqual(words("edited", 0, 4), [{ text: "4 removed", tone: "del" }]);
  assert.deepEqual(words("deleted", 0, 0), []);
});

test("the tally counts each kind once, in a fixed order", () => {
  const changes = [{ status: "deleted" }, { status: "new" }, { status: "new" }, { status: "edited" }];
  assert.deepEqual(tally(changes), [
    ["new", 2],
    ["edited", 1],
    ["deleted", 1]
  ]);
});

test("a path splits into its name and its folder inside the project", () => {
  assert.deepEqual(splitPath("notes.txt", null), { name: "notes.txt", folder: "" });
  assert.deepEqual(splitPath("src/styles/main.css", null), { name: "main.css", folder: "src/styles" });
  assert.deepEqual(splitPath("S:\\proj\\src\\main.css", "S:\\proj"), { name: "main.css", folder: "src" });
  assert.deepEqual(splitPath("S:\\proj\\notes.txt", "s:\\proj\\"), { name: "notes.txt", folder: "" });
  assert.deepEqual(splitPath("C:\\Users\\me\\Desktop\\a.txt", "S:\\proj"), { name: "a.txt", folder: "C:\\Users\\me\\Desktop" });
});

test("the reply's own Files changed line is taken out, nothing else", () => {
  const reply = "**Done:** fixed it.\n\nFiles changed: `notes.txt`, `src/main.css`";
  assert.equal(withoutFilesLine(reply), "**Done:** fixed it.");
  assert.equal(withoutFilesLine("Done.\n**Files changed:** `a.txt`\n\nHow to see it: open it."), "Done.\n\nHow to see it: open it.");
  assert.equal(withoutFilesLine("Done.\n- Files changed: `a.txt`"), "Done.\n- Files changed: `a.txt`");
  assert.equal(withoutFilesLine("The files changed: two of them."), "The files changed: two of them.");
});

test("a file written again counts its last version, not both", () => {
  const [fresh] = filesChanged(
    [
      step("write_file", { path: "a.txt" }, { created: true, added: 100 }),
      step("write_file", { path: "a.txt" }, { created: false, added: 105 })
    ],
    null
  );
  assert.equal(fresh.status, "new");
  assert.deepEqual(changeWords(fresh).map((word) => word.text), ["105 lines"]);
  const [old] = filesChanged(
    [
      step("edit_file", { path: "b.txt" }, { added: 2, removed: 1 }),
      step("write_file", { path: "b.txt" }, { created: false, added: 100 }),
      step("write_file", { path: "b.txt" }, { created: false, added: 100 })
    ],
    null
  );
  assert.deepEqual(changeWords(old).map((word) => word.text), ["rewritten, 100 lines"]);
});

test("a new file edited after it was made shows the lines it ends with", () => {
  const [change] = filesChanged(
    [
      step("write_file", { path: "notes.txt" }, { created: true, added: 3 }),
      step("edit_file", { path: "notes.txt" }, { added: 1, removed: 1 }),
      step("edit_file", { path: "notes.txt" }, { added: 2 })
    ],
    null
  );
  assert.deepEqual(changeWords(change).map((word) => word.text), ["5 lines"]);
});

test("taking out the Files changed line leaves code blocks and blank lines alone", () => {
  const code = "```text\nFiles changed: `x`\n```";
  assert.equal(withoutFilesLine(`Here:\n\n${code}`), `Here:\n\n${code}`);
  const python = "```python\nimport os\n\n\ndef main():\n    pass\n```";
  assert.equal(withoutFilesLine(`Done.\n\n${python}\n\nFiles changed: \`a.py\``), `Done.\n\n${python}`);
});
