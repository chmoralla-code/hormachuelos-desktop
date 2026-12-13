// Display-only provider price cards for every house model:
//   node --test src/components/price-cards.test.mjs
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

const {
  CARBON_MODEL,
  CARBON_PROMO_ENDS_MS,
  displayCut,
  FUSION_DISCOUNT,
  FUSION_SWITCH_HINT,
  HOUSE_ALIAS_MODELS,
  HOUSE_PROVIDER,
  priceCard,
  priceLabel,
  priceRows,
  setAliasRenames,
  setServerHouseSettings
} = await import("./models.ts");

test("every house model has an original provider price card with Input, Output, and Cached rows", () => {
  assert.ok(HOUSE_ALIAS_MODELS.length >= 42, `expected all house aliases, got ${HOUSE_ALIAS_MODELS.length}`);
  for (const id of HOUSE_ALIAS_MODELS) {
    const card = priceCard(id);
    assert.ok(card, `${id} is missing a price card`);
    assert.equal(card.length, 3, `${id} must state [input, output, cached]`);
    for (const value of card) {
      assert.equal(typeof value, "number", `${id} price must be numeric`);
      assert.ok(Number.isFinite(value) && value >= 0, `${id} price must be non-negative`);
    }

    const rows = priceRows(id, CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER);
    assert.deepEqual(
      rows.map((r) => r.stream),
      ["Input", "Output", "Cached"],
      `${id} must render Input, Output, Cached`
    );
    for (const row of rows) {
      assert.match(priceLabel(row.after), /^\$\d+\.\d{2,4}$/, `${id} formatted price`);
    }
  }
});

test("previously flat-priced house models show their real provider company list prices", () => {
  assert.deepEqual(priceCard("gpt-6-astra"), [10.0, 50.0, 1.0]);
  assert.deepEqual(priceCard("gpt-6-sol-house"), [2.0, 10.0, 0.2]);
  assert.deepEqual(priceCard("gpt-6.1-sol-house"), [2.0, 10.0, 0.1]);
  assert.deepEqual(priceCard("claude-opus-5-5-house"), [4.0, 20.0, 0.2]);
  assert.deepEqual(priceCard("claude-sonnet-5-5-house"), [2.0, 10.0, 0.2]);
  assert.deepEqual(priceCard("claude-opus-4-8-house"), [5.0, 25.0, 0.5]);
  assert.deepEqual(priceCard("claude-fable-5-2-house"), [8.0, 40.0, 0.8]);
});

test("newly listed Meta and Tencent house names keep their dashboard cards", () => {
  assert.deepEqual(priceCard("muse-ember-house"), [0.3, 1.5, 0.012]);
  assert.deepEqual(priceCard("hy4-house"), [0.834, 2.501, 0.045]);
});

test("Gemini 4 Carbon keeps its 50% launch discount before expiry and list price after", () => {
  const during = priceRows(CARBON_MODEL, CARBON_PROMO_ENDS_MS - 1000, HOUSE_PROVIDER);
  assert.deepEqual(
    during.map((r) => [r.before, r.after]),
    [
      [2.0, 1.0],
      [10.0, 5.0],
      [0.1, 0.05]
    ]
  );

  const after = priceRows(CARBON_MODEL, CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER);
  assert.deepEqual(
    after.map((r) => [r.before, r.after]),
    [
      [2.0, 2.0],
      [10.0, 10.0],
      [0.1, 0.1]
    ]
  );
});

test("everyday names strike their list price beside a 50% cut", () => {
  assert.deepEqual(priceCard("gpt-6-luna"), [0.1, 0.5, 0.01]);
  assert.deepEqual(priceCard("glm-5.3-flash-house"), [0.15, 0.5, 0.03]);
  assert.deepEqual(priceCard("minimax-m3-house"), [0.3, 1.2, 0.06]);
  assert.deepEqual(priceCard("kimi-k2.7-code-house"), [0.95, 4.0, 0.19]);
  assert.deepEqual(priceCard("qwen-3.7-plus-house"), [0.4, 1.6, 0.08]);
  assert.deepEqual(priceCard("deepseek-v4.1-flash-house"), [0.3, 1.2, 0.006]);

  assert.equal(displayCut("kimi-k2.7-code-house"), true);
  // The three half-price names of 12 November 2026: the picker cuts their card
  // and the database doubles their alias_usage multiple, so the printed price
  // and the allowance a run spends move together.
  assert.equal(displayCut("gpt-6-astra"), true);
  assert.equal(displayCut("gpt-6-sol-house"), true);
  assert.equal(displayCut("glm-5.3-flash"), true);
  assert.equal(displayCut("gpt-5.5"), false);
  const halfAstra = priceRows("gpt-6-astra", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER);
  assert.deepEqual(
    halfAstra.map((r) => [r.before, r.after]),
    [
      [10.0, 5.0],
      [50.0, 25.0],
      [1.0, 0.5]
    ]
  );

  const rows = priceRows("deepseek-v4.1-flash-house", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER);
  assert.deepEqual(
    rows.map((r) => [r.before, r.after]),
    [
      [0.3, 0.15],
      [1.2, 0.6],
      [0.006, 0.003]
    ]
  );

  try {
    setAliasRenames([{ aliasId: "deepseek-v4-pro", label: "DeepSeek V4.1 flash -1017", company: "DeepSeek" }]);
    assert.equal(displayCut("deepseek-v4-pro"), true);
    const renamed = priceRows("deepseek-v4-pro", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER);
    assert.deepEqual(
      renamed.map((r) => [r.before, r.after]),
      [
        [0.3, 0.15],
        [1.2, 0.6],
        [0.006, 0.003]
      ]
    );
  } finally {
    setAliasRenames([]);
  }
});

test("dashboard-renamed house models follow the renamed model's official provider price", () => {
  try {
    setAliasRenames([
      { aliasId: "glm-5.3-flash", label: "FABLE 5", company: "Anthropic" },
      { aliasId: "deepseek-v4-pro", label: "DeepSeek V4.1 flash -1017", company: "DeepSeek" }
    ]);
    assert.deepEqual(priceCard("glm-5.3-flash"), [10.0, 50.0, 1.0]);
    assert.deepEqual(priceCard("deepseek-v4-pro"), [0.3, 1.2, 0.006]);
  } finally {
    setAliasRenames([]);
  }
  assert.deepEqual(priceCard("glm-5.3-flash"), [0.15, 0.5, 0.03]);
});

test("own-key providers and non-house served ids do not show house price cards", () => {
  assert.deepEqual(priceRows("gpt-5.5", CARBON_PROMO_ENDS_MS + 1000, "openai"), []);
  assert.deepEqual(priceRows("gpt-5.5", CARBON_PROMO_ENDS_MS + 1000, "custom-mykey"), []);
  assert.deepEqual(priceRows("big-pickle", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER), []);
});

test("Fusion ON cuts the 4 Fusion models' price cards by 50% and leaves non-Fusion models unchanged", () => {
  assert.equal(FUSION_DISCOUNT, 0.5);
  assert.match(FUSION_SWITCH_HINT, /50% cheaper/);

  const t = CARBON_PROMO_ENDS_MS + 1000;
  assert.deepEqual(
    priceRows("claude-sonnet-5-5-house", t, HOUSE_PROVIDER, true).map((r) => [r.before, r.after]),
    [
      [2.0, 1.0],
      [10.0, 5.0],
      [0.2, 0.1]
    ]
  );
  assert.deepEqual(
    priceRows("claude-opus-5-5-house", t, HOUSE_PROVIDER, true).map((r) => [r.before, r.after]),
    [
      [4.0, 2.0],
      [20.0, 10.0],
      [0.2, 0.1]
    ]
  );
  assert.deepEqual(
    priceRows("claude-opus-4-8-house", t, HOUSE_PROVIDER, true).map((r) => [r.before, r.after]),
    [
      [5.0, 2.5],
      [25.0, 12.5],
      [0.5, 0.25]
    ]
  );
  assert.deepEqual(
    priceRows("claude-fable-5-2-house", t, HOUSE_PROVIDER, true).map((r) => [r.before, r.after]),
    [
      [8.0, 4.0],
      [40.0, 20.0],
      [0.8, 0.4]
    ]
  );

  // Non-Fusion model ignores stale fusion=true flag.
  assert.deepEqual(
    priceRows("gpt-5.5", t, HOUSE_PROVIDER, true).map((r) => [r.before, r.after]),
    [
      [5.0, 5.0],
      [30.0, 30.0],
      [0.5, 0.5]
    ]
  );
});

test("the dashboard's price card replaces the shipped one on the next refresh", () => {
  try {
    setServerHouseSettings([
      { aliasId: "glm-5.3-flash-house", efforts: null, fast: false, price: [0.12, 0.4, 0.02] }
    ]);
    assert.deepEqual(
      priceRows("glm-5.3-flash-house", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER).map((r) => [r.before, r.after]),
      [
        [0.15, 0.12],
        [0.5, 0.4],
        [0.03, 0.02]
      ]
    );
    assert.equal(displayCut("glm-5.3-flash-house"), true);
  } finally {
    setServerHouseSettings([]);
  }
  assert.deepEqual(
    priceRows("glm-5.3-flash-house", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER).map((r) => [r.before, r.after]),
    [
      [0.15, 0.075],
      [0.5, 0.25],
      [0.03, 0.015]
    ]
  );
});

test("a dashboard-added name shows the card the dashboard set", () => {
  try {
    setServerHouseSettings([
      { aliasId: "brand-new-house", efforts: null, fast: false, price: [1.0, 2.5, 0.1] }
    ]);
    assert.deepEqual(
      priceRows("brand-new-house", CARBON_PROMO_ENDS_MS + 1000, HOUSE_PROVIDER).map((r) => [r.before, r.after]),
      [
        [1.0, 1.0],
        [2.5, 2.5],
        [0.1, 0.1]
      ]
    );
  } finally {
    setServerHouseSettings([]);
  }
});
