// A row on the user's own key never goes to the house gateway, even when its
// id matches a house name: the gateway would receive the user's key.
//
//   node --test cli/test/own-key.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { wireTarget } from "../src/engine.mjs";
import { listModels } from "../src/connect.mjs";
import { baseUrlFor, isHouseModel } from "../src/llm.mjs";

const HOUSE_NAME = "gpt-6.1-terra-house";

test("a house name on the shelf goes to the gateway under its alias id", () => {
  assert.ok(isHouseModel(HOUSE_NAME));
  assert.deepEqual(wireTarget({ provider: "hormachuelos", model: HOUSE_NAME }), {
    house: true,
    wireProvider: "hormachuelos",
    wireModel: HOUSE_NAME
  });
});

test("the same id on the user's own key stays with their provider, unresolved", () => {
  assert.deepEqual(wireTarget({ provider: "openai", model: HOUSE_NAME, own: true }), {
    house: false,
    wireProvider: "openai",
    wireModel: HOUSE_NAME
  });
});

test("an own-key row that is no house name keeps its provider and id", () => {
  assert.deepEqual(wireTarget({ provider: "openai", model: "gpt-4.1", own: true }), {
    house: false,
    wireProvider: "openai",
    wireModel: "gpt-4.1"
  });
});

test("a Meta key lists only its chat models, and runs go to Meta's own API", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: ["muse-ember-1.0", "sam-3.1", "muse-image-1.0", "muse-voice-transcribe-1.0", "muse-spark-1.3"].map((id) => ({ id })) }));
  try {
    const models = await listModels("meta", "test-key");
    assert.deepEqual(models.map((row) => row.model), ["muse-ember-1.0", "muse-spark-1.3"]);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(baseUrlFor("meta"), "https://api.meta.ai/v1");
});

test("the named own-key providers connect, list and run on their own addresses", async () => {
  const { OWN_KEY_ROWS, OPENCODE_GO_OWN } = await import("../src/own-keys.mjs");
  const { CONNECT_PROVIDERS } = await import("../src/connect.mjs");
  const { shapeFor } = await import("../src/llm.mjs");

  // Ids the app, or an older install, already runs on: a user's own row never shares one.
  const taken = ["hormachuelos", "opencode", "opencode-go", "opendesign", "ollama", "commandcode", "meta", "anthropic", "openai", "gemini", "deepseek", "openrouter"];
  const ids = new Set();
  const vars = new Set();
  for (const row of OWN_KEY_ROWS) {
    assert.ok(!ids.has(row.id) && !vars.has(row.envVar), `${row.id} is listed twice`);
    ids.add(row.id);
    vars.add(row.envVar);
    assert.ok(!taken.includes(row.id), `${row.id} is an id the app already runs on`);
    assert.match(row.base, /^https:\/\/[^/]+.*[^/]$/, `${row.id}: address`);
    assert.match(row.envVar, /^[A-Z0-9_]+$/);
    // It is on the connect list, as a key row, with the address /models and runs use.
    const listed = CONNECT_PROVIDERS.find((provider) => provider.id === row.id);
    assert.ok(listed, `${row.id} is missing from /connect`);
    assert.equal(listed.envVar, row.envVar);
    assert.deepEqual(listed.methods.map((method) => method.type), ["key"]);
    assert.equal(baseUrlFor(row.id), row.base);
  }
  assert.equal(OPENCODE_GO_OWN, "opencodego");
  assert.ok(OWN_KEY_ROWS.some((row) => row.id === "opendesigncloud" && row.base === "https://amr-link.open-design.ai/v1"));

  // The Go plan speaks the gateway's shapes: Claude and Qwen on Messages, the rest on chat.
  assert.equal(shapeFor("opencodego", "qwen3.8-max"), "anthropic");
  assert.equal(shapeFor("opencodego", "claude-haiku-5-5"), "anthropic");
  assert.equal(shapeFor("opencodego", "kimi-k3"), "openai");
  assert.equal(shapeFor("opencodego", "gemini-4-argon"), "unsupported");
  assert.equal(shapeFor("groq", "openai/gpt-oss-120b"), "openai");

  // A key is listed against the provider's own /models, newest first; the Go plan hides what the terminal cannot run.
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, options) => {
    asked.push([String(url), options?.headers?.authorization]);
    return new Response(JSON.stringify({ data: [{ id: "kimi-k3", created: 2 }, { id: "gemini-4-argon", created: 3 }, { id: "glm-5.2", created: 1 }] }));
  };
  try {
    assert.deepEqual((await listModels("opencodego", "k1")).map((row) => row.model), ["kimi-k3", "glm-5.2"]);
    assert.deepEqual((await listModels("groq", "k2")).map((row) => row.model), ["gemini-4-argon", "kimi-k3", "glm-5.2"]);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(asked, [
    ["https://opencode.ai/zen/go/v1/models", "Bearer k1"],
    ["https://api.groq.com/openai/v1/models", "Bearer k2"]
  ]);
});
