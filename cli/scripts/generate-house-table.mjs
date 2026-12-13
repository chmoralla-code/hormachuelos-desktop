// Generate the CLI's house shelf from the desktop's own table.
//
// `src-tauri/src/config.rs` HOUSE_ALIASES is the one place a house name, its
// maker's price card and its flat deal are written, and `src/components/models.ts`
// holds the picker's price cards (HOUSE_PRICE_CARDS / HOUSE_LABEL_PRICE_CARDS).
//
// This script reads those tables and the rate formula and writes
// `cli/src/house-table.mjs`. Run it after any config.rs or models.ts card change:
//
//   node cli/scripts/generate-house-table.mjs
//
// `--check` exits 1 when the generated file is stale, which the CLI test suite
// runs so a hand edit or a forgotten regeneration cannot land.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = join(ROOT, "src-tauri", "src", "config.rs");
const USAGE = join(ROOT, "src-tauri", "src", "usage.rs");
const MODELS = join(ROOT, "src", "components", "models.ts");
const OUTPUT = join(ROOT, "cli", "src", "house-table.mjs");

const number = (text) => Number(String(text).replace(/_/g, ""));

/** Every `const NAME: f64 = 1.0;` / `const NAME: u64 = 1;` in a Rust file. */
function consts(source) {
  const found = new Map();
  for (const match of source.matchAll(/^(?:pub )?const ([A-Z0-9_]+): (?:f64|u64) = ([0-9_.]+);/gm)) {
    found.set(match[1], number(match[2]));
  }
  return found;
}

/** The `pub const NAME: &str = "...";` values, for alias ids named by constant. */
function idConstants(source) {
  const found = new Map();
  for (const match of source.matchAll(/^(?:pub )?const ([A-Z0-9_]+): &str = "([^"]+)";/gm)) {
    found.set(match[1], match[2]);
  }
  return found;
}

/** Parse a `Record<string, [number, number, number]>` map from models.ts. */
function parseCardMap(source, marker) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`models.ts has no ${marker}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  const map = new Map();
  for (const match of source.slice(open, end).matchAll(/"([^"]+)":\s*\[([^\]]+)\]/g)) {
    const triple = match[2].split(",").map((s) => Number(s.trim()));
    if (triple.length !== 3 || triple.some((n) => !Number.isFinite(n))) {
      throw new Error(`bad price triple for ${match[1]}`);
    }
    map.set(match[1], triple);
  }
  return map;
}

/** The usage.rs figures the rate formula is built from. */
function formula() {
  const source = readFileSync(USAGE, "utf8");
  const values = consts(source);
  const need = (name) => {
    const value = values.get(name);
    if (value === undefined) throw new Error(`usage.rs has no ${name}`);
    return value;
  };
  const mix = /const TYPICAL_MIX: \(f64, f64, f64\) = \(([^)]+)\);/.exec(source);
  if (!mix) throw new Error("usage.rs has no TYPICAL_MIX");
  const typical = mix[1].split(",").map((part) => number(part.trim()));
  if (typical.length !== 3) throw new Error("TYPICAL_MIX is not a triple");

  return {
    flash: {
      input: need("BASE_INPUT_USD_PER_M"),
      output: need("BASE_OUTPUT_USD_PER_M"),
      cache: need("BASE_CACHE_USD_PER_M")
    },
    typical: { input: typical[0], output: typical[1], cache: typical[2] },
    usdToPhp: need("USD_TO_PHP"),
    planPricePhp: need("PLAN_PRICE_PHP"),
    promisedMultiple: need("PROMISED_MULTIPLE"),
    weeklyTokens: need("PLUS_WEEKLY_TOKENS"),
    floor: need("RATE_FLOOR"),
    ceiling: need("RATE_CEILING")
  };
}

/** `src-tauri/src/config.rs` HOUSE_ALIASES, in picker order. */
export function houseRows() {
  const source = readFileSync(CONFIG, "utf8");
  const start = source.indexOf("pub const HOUSE_ALIASES: &[HouseAlias] = &[");
  if (start < 0) throw new Error("config.rs has no HOUSE_ALIASES table");
  const end = source.indexOf("\n];", start);
  if (end < 0) throw new Error("HOUSE_ALIASES is not closed");
  const region = source.slice(start, end);
  const ids = idConstants(source);
  const values = consts(source);

  const rows = [];
  for (const match of region.matchAll(/HouseAlias \{([\s\S]*?)\n {4}\}/g)) {
    const block = match[1];
    const idMatch = /id: (?:(?<const>[A-Z0-9_]+)|"(?<literal>[^"]+)")/.exec(block);
    if (!idMatch) throw new Error("a HouseAlias row has no id");
    const id = idMatch.groups.const ? ids.get(idMatch.groups.const) : idMatch.groups.literal;
    if (!id) throw new Error(`cannot resolve id ${idMatch.groups.const ?? idMatch.groups.literal}`);

    const deal = /deal: (?<kind>flat|published)\((?<args>[^)]*)\)/.exec(block);
    if (!deal) throw new Error(`${id} has no deal`);
    const args = deal.groups.args.split(",").map((arg) => {
      const text = arg.trim();
      if (!/^[A-Z0-9_]+$/.test(text)) return number(text);
      const value = values.get(text);
      if (value === undefined) throw new Error(`${id}: cannot resolve ${text}`);
      return value;
    });

    rows.push({ id, kind: deal.groups.kind, args });
  }
  return rows;
}

/** The allowance a row costs at the shipped multiple, exactly as usage.rs reads it. */
function rate(row, f) {
  if (row.kind === "flat") return row.args[0];

  const blend = ({ input, output, cache }) =>
    (f.typical.input * input + f.typical.output * output + f.typical.cache * cache) /
    (f.typical.input + f.typical.output + f.typical.cache);
  const flashBlend = blend(f.flash);
  const monthlyTokens = (f.weeklyTokens * 52) / 12;
  const baseMultiple = (monthlyTokens / 1_000_000) * flashBlend * (f.usdToPhp / f.planPricePhp);
  const cutDivisor = f.promisedMultiple / baseMultiple;
  const [input, output, cache] = row.args;
  const ratio = blend({ input, output, cache }) / flashBlend / cutDivisor;
  return Math.min(f.ceiling, Math.max(f.floor, ratio));
}

/** The generated module's text. */
export function renderHouseTable() {
  const f = formula();
  const modelsSource = readFileSync(MODELS, "utf8");
  const cards = parseCardMap(modelsSource, "export const HOUSE_PRICE_CARDS");
  const labelCards = parseCardMap(modelsSource, "const HOUSE_LABEL_PRICE_CARDS");
  const rows = houseRows().map((row) => {
    const card = cards.get(row.id) ?? (row.kind === "published" ? row.args : null);
    if (!card) throw new Error(`models.ts HOUSE_PRICE_CARDS is missing ${row.id}`);
    return [row.id, rate(row, f), row.kind, card];
  });
  const width = Math.max(...rows.map(([id]) => id.length));

  const lines = [
    "// Generated by cli/scripts/generate-house-table.mjs - do not edit by hand.",
    "//",
    "// Source: src-tauri/src/config.rs HOUSE_ALIASES (every house name, its deal),",
    "// src-tauri/src/usage.rs (the blend, the plan's cut and the 0.5-10 band), and",
    "// src/components/models.ts (the picker's [input, output, cache] price cards).",
    "// Regenerate after a config.rs or models.ts card change:",
    "//",
    "//   node cli/scripts/generate-house-table.mjs",
    "",
    `/** The shipped multiple every row is sized on (usage.rs PROMISED_MULTIPLE). */`,
    `export const PROMISED_MULTIPLE = ${f.promisedMultiple};`,
    "",
    "/**",
    " * Every house name, in picker order: [alias id, allowance units per token at",
    " * PROMISED_MULTIPLE, deal kind, [input, output, cache] USD/1M picker card].",
    " * A `flat` row is the house's own price; a `published` row is the maker's",
    " * card through usage.rs's blend and cut.",
    " */",
    "export const HOUSE_ALIAS_ROWS = ["
  ];
  rows.forEach(([id, value, kind, card], index) => {
    const cell = `${JSON.stringify(id)},`.padEnd(width + 3);
    const tail = index === rows.length - 1 ? "" : ",";
    lines.push(`  [${cell} ${String(value)}, ${JSON.stringify(kind)}, ${JSON.stringify(card)}]${tail}`);
  });
  lines.push("];", "");
  lines.push("/** Picker cards keyed by lowercased label, for dashboard-renamed rows. */");
  lines.push("export const LABEL_PRICE_CARDS = {");
  const labelEntries = [...labelCards.entries()];
  labelEntries.forEach(([label, card], index) => {
    const tail = index === labelEntries.length - 1 ? "" : ",";
    lines.push(`  ${JSON.stringify(label)}: ${JSON.stringify(card)}${tail}`);
  });
  lines.push("};", "");
  return lines.join("\n");
}

/** True when `cli/src/house-table.mjs` is exactly what the sources say. */
export function houseTableIsCurrent() {
  let onDisk;
  try {
    onDisk = readFileSync(OUTPUT, "utf8");
  } catch {
    return false;
  }
  return onDisk.replace(/\r\n/g, "\n") === renderHouseTable();
}

const main =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (main) {
  const text = renderHouseTable();
  if (process.argv.includes("--check")) {
    if (!houseTableIsCurrent()) {
      console.error("cli/src/house-table.mjs is stale - run node cli/scripts/generate-house-table.mjs");
      process.exit(1);
    }
    console.log("cli/src/house-table.mjs is current");
  } else {
    writeFileSync(OUTPUT, text, "utf8");
    console.log(`wrote cli/src/house-table.mjs (${(houseRows()).length} house names)`);
  }
}
