// The terminal's burn, held to the desk's.
//
// rateFor() is what weightedTokens() multiplies a run by before it is reported,
// so a drift here charges a plan differently from the app. The half price is
// the case that would hide: the picker's card halves in the app and the site,
// the database carries it as a doubled alias_usage multiple, and the CLI must
// land on the same figure - 3x is the shipped rate, 6x is half of it.
//
//   node --test cli/test/rates.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HOUSE_MODEL_IDS, HOUSE_RATES, isHouseModel, rateFor, setAliasLabelCards, setAliasMultiples, setServerHouseCards, streamWeightsFor, weightedTokens } from "../src/llm.mjs";
import { houseTableIsCurrent } from "../scripts/generate-house-table.mjs";

const catalogIds = JSON.parse(readFileSync(new URL("../src/catalog.json", import.meta.url), "utf8"))
  .providers.flatMap((provider) => provider.models.map((model) => model.model));

/** The three names on 12 November 2026's half price, at the shipped 3x. */
const HALF_PRICE = [
  ["gpt-6-astra", 3],
  ["gpt-6-sol-house", 3],
  ["glm-5.3-flash", 4.505982]
];

const close = (actual, expected) => Math.abs(actual - expected) < 1e-6;

test("the half-price names halve the terminal's burn at 6x", () => {
  for (const [id, rate] of HALF_PRICE) {
    setAliasMultiples([{ aliasId: id, multiple: 3 }]);
    assert.ok(close(rateFor(id), rate), `${id} at 3x reads ${rateFor(id)}, not ${rate}`);

    setAliasMultiples([{ aliasId: id, multiple: 6 }]);
    assert.ok(close(rateFor(id), rate / 2), `${id} at 6x reads ${rateFor(id)}, not ${rate / 2}`);
  }
  setAliasMultiples([]);
});

test("a name with no fetched multiple keeps the shipped 3x", () => {
  setAliasMultiples([{ aliasId: "gpt-6-luna", multiple: 6 }]);
  // The list is the whole answer: a name absent from it is not scaled by
  // another row's multiple.
  assert.equal(rateFor("gpt-6-astra"), 3);
  assert.ok(close(rateFor("gpt-6-luna"), 1.759415 / 2));

  setAliasMultiples([]);
  assert.equal(rateFor("gpt-6-astra"), 3);
  assert.ok(close(rateFor("gpt-6-luna"), 1.759415));
});

test("the multiple stays inside the 0.5-50 band the server applies", () => {
  setAliasMultiples([{ aliasId: "gpt-6-astra", multiple: 1 }]);
  assert.equal(rateFor("gpt-6-astra"), 9); // 3 * 3 / 1

  setAliasMultiples([{ aliasId: "gpt-6-astra", multiple: 100 }]);
  assert.ok(close(rateFor("gpt-6-astra"), (3 * 3) / 50), "held to the ceiling of 50");

  setAliasMultiples([]);
});

test("every house name the CLI runs carries a rate", () => {
  const missing = HOUSE_MODEL_IDS.filter((id) => !HOUSE_RATES.has(id));
  assert.deepEqual(missing, [], "shelf names with no rate are reported 1:1 by the CLI");
});

test("the shelf's figures match the server's house_alias_rates at 3x", () => {
  setAliasMultiples([]);
  // house_alias_rates rows the server meters with; the app states the same
  // figures through HouseAlias::deal, and the CLI has to agree with both.
  const table = {
    "gpt-6-astra": 3,
    "gpt-6-sol-house": 3,
    "gpt-6.1-sol-house": 5,
    "glm-5.3-flash": 4.505982,
    "claude-haiku-5-5-house": 1.759415,
    "qwen-3.8-flash-house": 2.650404,
    "deepseek-v4.1-flash-house": 0.995211,
    "gemini-4-carbon-house": 10,
    "claude-opus-5-5-house": 43.56843,
    "claude-opus-4-8-house": 43.56843,
    "claude-fable-5-2-house": 43.56843,
    "claude-sonnet-5-5-house": 34.801612,
    "hormachuelos-v2": 5,
    "hormachuelos-fusion": 0
  };
  for (const [id, rate] of Object.entries(table)) {
    assert.ok(close(rateFor(id), rate), `${id} reads ${rateFor(id)}, not ${rate}`);
  }
});

test("every -house name the catalog sells runs on the gateway", () => {
  // A catalog row the desktop compiles as an alias but this list does not know
  // is sent to the row's own provider with the raw id: no gateway, no account
  // route, and rateFor reports it 1:1. Claude Opus 4.8 and Fable 5.2 were both.
  const missing = catalogIds.filter((id) => /-house$/.test(id) && !isHouseModel(id));
  assert.deepEqual(missing, [], "these would resolve as provider models and report 1:1");
});

test("the rate table is generated from config.rs, not hand-kept", () => {
  assert.ok(houseTableIsCurrent(), "run: node cli/scripts/generate-house-table.mjs");
});

test("every house model weights in/out/cache by its picker card while preserving typical-mix quota", () => {
  setAliasMultiples([]);
  setAliasLabelCards([]);
  setServerHouseCards([]);
  const offPeak = Date.UTC(2026, 10, 14, 12, 0, 0); // Saturday UTC

  const sIn = weightedTokens("claude-sonnet-5-5-house", { input: 10_000_000, output: 0, cache: 0 }, offPeak);
  const sOut = weightedTokens("claude-sonnet-5-5-house", { input: 0, output: 10_000_000, cache: 0 }, offPeak);
  const sCache = weightedTokens("claude-sonnet-5-5-house", { input: 0, output: 0, cache: 10_000_000 }, offPeak);
  assert.ok(Math.abs(sOut / sIn - 5.0) < 0.01, `Sonnet out/in ${sOut / sIn}`);
  assert.ok(Math.abs(sCache / sIn - 0.1) < 0.005, `Sonnet cache/in ${sCache / sIn}`);

  // At TYPICAL_MIX (850, 160, 49000), weightedTokens equals round(50010 * rateFor(id)) for every model.
  for (const id of HOUSE_MODEL_IDS) {
    const spent = weightedTokens(id, { input: 850, output: 160, cache: 49_000 }, offPeak);
    const want = Math.round(50_010 * rateFor(id));
    assert.ok(Math.abs(spent - want) <= 2, `${id}: spent ${spent}, expected ${want}`);

    // At 1000x TYPICAL_MIX (>100K prompt tokens), Haiku 5.5 moves to its 5x tier.
    const tier = id === "claude-haiku-5-5-house" ? 5 : 1;
    const scaled = weightedTokens(id, { input: 850_000, output: 160_000, cache: 49_000_000 }, offPeak);
    const scaledWant = Math.round(50_010_000 * rateFor(id)) * tier;
    assert.ok(Math.abs(scaled - scaledWant) <= 2 * tier, `${id}: spent ${scaled}, expected ${scaledWant}`);
  }

  setAliasLabelCards([{ aliasId: "glm-5.3-flash", label: "FABLE 5" }]);
  const wFable = streamWeightsFor("glm-5.3-flash");
  assert.ok(Math.abs(wFable.output / wFable.input - 5.0) < 1e-6);
  setAliasLabelCards([]);
});

test("Haiku 5.5 applies 5x weight above 100K input+cache before peak doubling", () => {
  const offPeak = Date.UTC(2026, 10, 14, 12, 0, 0); // Saturday UTC
  const peak = Date.UTC(2026, 8, 22, 2, 0, 0); // Tuesday 02:00 UTC
  try {
    setAliasMultiples([{ aliasId: "claude-haiku-5-5-house", multiple: 1 }]);
    setAliasLabelCards([]);
    setServerHouseCards([]);

    const weights = streamWeightsFor("claude-haiku-5-5-house");
    const rate = rateFor("claude-haiku-5-5-house");
    const raw = (u) =>
      Math.round((u.input * weights.input + u.output * weights.output + u.cache * weights.cache) * rate);

    // 100,000 input+cache stays at 1x (even with extra output tokens).
    const atLimit = { input: 100_000, output: 0, cache: 0 };
    assert.equal(weightedTokens("claude-haiku-5-5-house", atLimit, offPeak), raw(atLimit));

    const splitAtLimit = { input: 50_000, output: 80_000, cache: 50_000 };
    assert.equal(weightedTokens("claude-haiku-5-5-house", splitAtLimit, offPeak), raw(splitAtLimit));

    // 100,001 input+cache crosses into the 5x tier, before peak 2x.
    const overLimit = { input: 100_001, output: 0, cache: 0 };
    assert.equal(weightedTokens("claude-haiku-5-5-house", overLimit, offPeak), raw(overLimit) * 5);
    assert.equal(weightedTokens(" claude-haiku-5-5-house ", overLimit, peak), raw(overLimit) * 5 * 2);

    const splitOverLimit = { input: 50_001, output: 80_000, cache: 50_000 };
    assert.equal(weightedTokens("claude-haiku-5-5-house", splitOverLimit, offPeak), raw(splitOverLimit) * 5);

    // Other models stay 1x above 100K.
    const otherWeights = streamWeightsFor("claude-sonnet-5-5-house");
    const otherRate = rateFor("claude-sonnet-5-5-house");
    const otherOver = Math.round((100_001 * otherWeights.input) * otherRate);
    assert.equal(weightedTokens("claude-sonnet-5-5-house", overLimit, offPeak), otherOver);
  } finally {
    setAliasMultiples([]);
  }
});
