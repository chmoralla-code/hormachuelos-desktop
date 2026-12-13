// A dropped folder goes into the message as its path; dropped files attach.
//   node --test src/components/drop-routing.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { folderWords, isFolderReadError, routeDropped } from "./drop-routing.ts";

test("files attach and folders go into the message", () => {
  const { files, folders } = routeDropped([
    { path: "C:\\Users\\me\\OneDrive", folder: true },
    { path: "C:\\Users\\me\\notes.txt", folder: false }
  ]);
  assert.deepEqual(files, ["C:\\Users\\me\\notes.txt"]);
  assert.deepEqual(folders, ["C:\\Users\\me\\OneDrive"]);
});

test("a folder path with a space is quoted so it stays one path", () => {
  assert.equal(folderWords(["C:\\Users\\me\\OneDrive"]), "C:\\Users\\me\\OneDrive");
  assert.equal(folderWords(["C:\\My Projects\\shop", "D:\\x"]), '"C:\\My Projects\\shop" D:\\x');
});

test("reading a folder as a file is told from other failures", () => {
  assert.equal(isFolderReadError({ name: "NotFoundError" }), true);
  assert.equal(isFolderReadError({ name: "NotReadableError" }), true);
  assert.equal(isFolderReadError(new Error("disk full")), false);
  assert.equal(isFolderReadError(null), false);
});
