// The Bridge chat list's project folders.
//   node --test src/components/bridge-folders.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { byFolder, folderKey, folderName } from "./bridge-folders.ts";

test("a folder's name is the last part of its path", () => {
  assert.equal(folderName("S:\\H-O-R-M-A-C-H-U-E-L-O-S"), "H-O-R-M-A-C-H-U-E-L-O-S");
  assert.equal(folderName("C:\\Projects\\site\\"), "site");
  assert.equal(folderName("/home/ana/app"), "app");
});

test("chats file under their folder, in list order; case and slashes do not split a folder", () => {
  const chats = [
    { id: "a", folder: "C:\\Projects\\site" },
    { id: "b", folder: "S:\\app" },
    { id: "c" },
    { id: "d", folder: "c:/projects/site/" }
  ];
  const { folders, loose } = byFolder(chats);
  assert.deepEqual(
    folders.map((folder) => [folder.path, folder.chats.map((chat) => chat.id)]),
    [
      ["C:\\Projects\\site", ["a", "d"]],
      ["S:\\app", ["b"]]
    ]
  );
  assert.deepEqual(loose.map((chat) => chat.id), ["c"]);
});

test("folderKey normalizes slashes, trailing separators, and casing", () => {
  assert.equal(folderKey("C:\\Projects\\Site\\"), folderKey("c:/projects/site"));
  assert.equal(folderKey("/home/Ana/App///"), "/home/ana/app");
});
