// The effort stops each house name sells, and where a saved level lands on them:
//   node --test src/components/effort-ladders.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

// Let Node's native TypeScript loader resolve extensionless `./own-key-providers` inside models.ts.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, nextResolve) {
        try {
          return await nextResolve(specifier, context);
        } catch (err) {
          if (specifier.startsWith("./") && !specifier.endsWith(".ts")) {
            return nextResolve(specifier + ".ts", context);
          }
          throw err;
        }
      }
    `)
);

const { effortIndexFor, effortLevelsFor, HOUSE_PROVIDER } = await import("./models.ts");

const mimo = effortLevelsFor({ provider: HOUSE_PROVIDER, model: "mimo-v2.6-flash" });

test("MiMo V2.6 Flash sells Xiaomi's two states: None (reasoning off) and High (on)", () => {
  assert.deepEqual(
    mimo.map((level) => level.id),
    ["none", "high"]
  );
});

test("on MiMo V2.6 Flash only None turns reasoning off; every other level lands on High", () => {
  assert.equal(mimo[effortIndexFor(mimo, "none")].id, "none");
  for (const saved of ["light", "low", "medium", "high", "xhigh", "max", "ultra"]) {
    assert.equal(mimo[effortIndexFor(mimo, saved)].id, "high", saved);
  }
});

const ids = (provider, model) => effortLevelsFor({ provider, model }).map((level) => level.id);

test("Claude gets Extra High where Anthropic sells it, on the house and on an own key", () => {
  assert.deepEqual(ids(HOUSE_PROVIDER, "claude-opus-5-5-house"), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(ids(HOUSE_PROVIDER, "claude-opus-4-7-house"), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(ids(HOUSE_PROVIDER, "claude-sonnet-4-6-house"), ["low", "medium", "high", "max"]);
  assert.deepEqual(ids("anthropic", "claude-sonnet-5-5"), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(ids("anthropic", "claude-opus-4-6"), ["low", "medium", "high", "max"]);
});

test("OpenAI and Gemini show the levels their own APIs take", () => {
  assert.deepEqual(ids("openai", "gpt-5.4-mini"), ["none", "low", "medium", "high", "xhigh"]);
  assert.deepEqual(ids("openai", "gpt-5.1"), ["none", "low", "medium", "high"]);
  assert.deepEqual(ids("openai", "o3"), ["low", "medium", "high"]);
  assert.deepEqual(ids("gemini", "gemini-3-pro-preview"), ["low", "high"]);
  assert.deepEqual(ids("gemini", "gemini-3-flash"), ["none", "low", "medium", "high"]);
  assert.deepEqual(ids("gemini", "gemini-2.5-flash"), ["none", "low", "medium", "high", "max"]);
});
