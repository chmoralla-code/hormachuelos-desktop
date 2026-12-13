// The Chat side's two house names, and the Code picker's refusal to list them:
//   node --test src/components/chat-models.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

// Let Node's native TypeScript loader resolve extensionless `./own-key-providers` inside models.ts (and `../platform` in settings.ts).
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, nextResolve) {
        try {
          return await nextResolve(specifier, context);
        } catch (err) {
          if ((specifier.startsWith("./") || specifier.startsWith("../")) && !specifier.endsWith(".ts")) {
            return nextResolve(specifier + ".ts", context);
          }
          throw err;
        }
      }
    `)
);

const {
  CHAT_MODELS,
  HOUSE_ALIAS_MODELS,
  HOUSE_PRICE_CARDS,
  HOUSE_PROVIDER,
  allowedModelOptions,
  codeModelOptions,
  codePickerShows,
  providerDefinition
} = await import("./models.ts");

// settings.ts reads `window` while it loads, and its model list needs only a bare `document.createElement`.
globalThis.window ??= globalThis;
globalThis.document ??= { createElement: (tag) => ({ tag }) };
const { SettingsModal } = await import("./settings.ts");

test("both chat names are house names with their own cards", () => {
  assert.deepEqual([...CHAT_MODELS], ["hormachuelos-chat", "hormachuelos-chat-uncensored"]);
  for (const id of CHAT_MODELS) assert.ok(HOUSE_ALIAS_MODELS.includes(id));
  assert.deepEqual(HOUSE_PRICE_CARDS["hormachuelos-chat"], [0.30, 1.20, 0.006]);
  assert.deepEqual(HOUSE_PRICE_CARDS["hormachuelos-chat-uncensored"], [0.30, 5.00, 0.018]);
});

test("the Code picker never lists a chat name", () => {
  assert.equal(codePickerShows("hormachuelos-chat"), false);
  assert.equal(codePickerShows("deepseek-v4.1-flash-house"), true);
});

test("no Code-side or phone list ever returns a chat name, even when the account is granted both", () => {
  // The shapes main.ts and the picker pass: the account's provider list and its granted model list.
  const grant = ["deepseek-v4.1-flash-house", "hormachuelos-uncensored", ...CHAT_MODELS];
  const code = codeModelOptions(null, grant).map((option) => option.model);
  assert.deepEqual(code.filter((model) => CHAT_MODELS.includes(model)), []);
  assert.ok(code.includes("deepseek-v4.1-flash-house"));
  // The Chat side reads the unfiltered list, so the grant did reach it.
  const all = allowedModelOptions(null, grant).map((option) => option.model);
  for (const id of CHAT_MODELS) assert.ok(all.includes(id), id);
});

test("the Settings model list never offers a chat name", () => {
  const options = [];
  const modal = Object.create(SettingsModal.prototype);
  modal.modelSelect = { innerHTML: "", appendChild: (option) => options.push(option) };
  modal.populateModelOptions(providerDefinition(HOUSE_PROVIDER));
  const models = options.map((option) => option.value);
  assert.deepEqual(models.filter((model) => CHAT_MODELS.includes(model)), []);
  assert.ok(models.includes("deepseek-v4.1-flash-house"));
});
