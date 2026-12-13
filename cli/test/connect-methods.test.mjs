// The list a provider's /connect screen shows: what can be done with the keys
// already saved, and how a new one is added.
//
//   node --test cli/test/connect-methods.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The store reads the home folder once at load: point it at a scratch folder
// first, and make sure no real key variable decides what the list shows.
const home = mkdtempSync(join(tmpdir(), "horma-methods-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
delete process.env.OPENAI_API_KEY;
const { connectProvider, maskKey, methodItems, saveKey } = await import("../src/connect.mjs");

const signedOut = { signedIn: false, email: "" };
const KEY_A = "sk-aaaaaaaaaaaaaaaaaaaaaaaa";
const KEY_B = "sk-bbbbbbbbbbbbbbbbbbbbbbbb";

function fresh() {
  rmSync(join(home, ".hormachuelos"), { recursive: true, force: true });
}

test("no saved key lists the environment read and the paste", () => {
  fresh();
  const items = methodItems(connectProvider("openai"), signedOut);
  assert.deepEqual(items.map((item) => item.method), ["env", "edit"]);
});

test("two saved keys list each one to use, one to add, each to remove, and a test", () => {
  fresh();
  const idA = saveKey("openai", KEY_A);
  const idB = saveKey("openai", KEY_B);
  const items = methodItems(connectProvider("openai"), signedOut);
  const of = (method) => items.filter((item) => item.method === method);

  const use = of("activate");
  assert.deepEqual(use.map((item) => item.keyId).sort(), [idA, idB].sort());
  assert.ok(use.find((item) => item.keyId === idB).right.includes(maskKey(KEY_B)));
  assert.equal(of("add").length, 1);
  assert.deepEqual(of("remove").map((item) => item.keyId).sort(), [idA, idB].sort());
  assert.equal(of("test").length, 1);
  assert.ok(items.every((item) => item.provider === "openai"));
});

test("the house provider offers only the sign-in", () => {
  fresh();
  const items = methodItems(connectProvider("hormachuelos"), signedOut);
  assert.deepEqual(items.map((item) => item.method), ["login"]);
});

test("no row text contains a raw key", () => {
  fresh();
  saveKey("openai", KEY_A);
  saveKey("openai", KEY_B);
  const text = JSON.stringify(methodItems(connectProvider("openai"), signedOut));
  assert.ok(!text.includes(KEY_A));
  assert.ok(!text.includes(KEY_B));
});
