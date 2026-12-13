// The saved-key store: several keys per provider, one active, and the old flat
// keys.json still readable.
//
//   node --test cli/test/connect-store.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The store lives under the home folder and reads it once at load: point it at
// a scratch folder before the module is imported.
const home = mkdtempSync(join(tmpdir(), "horma-keys-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const { activateKey, clearKey, listKeys, maskKey, saveKey, storedKey } = await import("../src/connect.mjs");

const folder = join(home, ".hormachuelos", "cli");
const file = join(folder, "keys.json");

function fresh(contents) {
  rmSync(folder, { recursive: true, force: true });
  if (contents === undefined) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, contents);
}

const KEY_A = "sk-aaaaaaaaaaaaaaaaaaaaaaaa";
const KEY_B = "sk-bbbbbbbbbbbbbbbbbbbbbbbb";

test("an old flat keys.json still loads", () => {
  fresh(JSON.stringify({ openai: "sk-old-flat-key" }));
  assert.equal(storedKey("openai"), "sk-old-flat-key");
  const keys = listKeys("openai");
  assert.equal(keys.length, 1);
  assert.equal(keys[0].label, "default");
  assert.equal(keys[0].active, true);
});

test("a second key becomes active and the first stays", () => {
  fresh();
  assert.ok(saveKey("openai", KEY_A));
  assert.ok(saveKey("openai", KEY_B));
  assert.equal(storedKey("openai"), KEY_B);
  const keys = listKeys("openai");
  assert.equal(keys.length, 2);
  assert.equal(keys.find((key) => key.active).label, "key 2");
});

test("saving the same key twice does not duplicate", () => {
  fresh();
  saveKey("openai", KEY_A);
  saveKey("openai", KEY_A);
  assert.equal(listKeys("openai").length, 1);
});

test("activateKey switches the key a run uses", () => {
  fresh();
  const first = saveKey("openai", KEY_A);
  saveKey("openai", KEY_B);
  assert.equal(activateKey("openai", first), true);
  assert.equal(storedKey("openai"), KEY_A);
  assert.equal(activateKey("openai", "no-such-id"), false);
  assert.equal(storedKey("openai"), KEY_A);
});

test("removing the active key activates the newest remaining", () => {
  fresh();
  const idA = saveKey("openai", KEY_A);
  const idB = saveKey("openai", KEY_B);
  assert.equal(clearKey("openai", idB), true);
  assert.equal(storedKey("openai"), KEY_A);
  assert.equal(clearKey("openai", idA), true);
  assert.equal(storedKey("openai"), null);
  assert.deepEqual(listKeys("openai"), []);
});

test("clearKey with no id removes every key for the provider", () => {
  fresh();
  saveKey("openai", KEY_A);
  saveKey("openai", KEY_B);
  saveKey("anthropic", "sk-ant-keep-me");
  assert.equal(clearKey("openai"), true);
  assert.equal(storedKey("openai"), null);
  assert.equal(storedKey("anthropic"), "sk-ant-keep-me");
});

test("an unparsable store is never overwritten", () => {
  fresh("{not json");
  assert.equal(saveKey("openai", "sk-x"), false);
  assert.equal(readFileSync(file, "utf8"), "{not json");
});

test("listKeys never returns the raw key", () => {
  fresh();
  saveKey("openai", KEY_A);
  saveKey("openai", KEY_B);
  const keys = listKeys("openai");
  const text = JSON.stringify(keys);
  assert.ok(!text.includes(KEY_A));
  assert.ok(!text.includes(KEY_B));
  assert.deepEqual(keys.map((key) => key.masked).sort(), [maskKey(KEY_A), maskKey(KEY_B)].sort());
});
