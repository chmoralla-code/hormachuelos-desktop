import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { OPENCODE_GO_OWN, OWN_KEY_ROWS } from "../../cli/src/own-keys.mjs";
import { OWN_KEY_ONLY_PROVIDERS } from "./own-key-providers.ts";
import { providerMark } from "./provider-logos.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const rust = read("../../src-tauri/src/llm/mod.rs");
const registry = read("./connect-registry.ts");
const models = read("./models.ts");
const config = read("../../src-tauri/src/config.rs");

/** The engine's table: id, label, address, test model and key variable per row. */
const engineRows = [
  ...rust.matchAll(
    /Compatible \{\s*id: "(\w+)",\s*label: "([^"]+)",\s*base_url: "([^"]+)",\s*model: "([^"]+)",\s*env_var: "([A-Z0-9_]+)",\s*\}/g
  )
].map(([, id, label, base, model, env]) => ({ id, label, base, model, env }));

/** The connect screen's keyProvider rows. */
const screenRows = [...registry.matchAll(/keyProvider\(\{([\s\S]*?)\n  \}\)/g)].map(([, body]) => {
  const field = (name) => new RegExp(`\\b${name}: "([^"]*)"`).exec(body)?.[1];
  return { id: field("id"), name: field("name"), company: field("company"), console: field("console"), env: field("env") };
});

test("the engine's table is read whole", () => {
  assert.ok(engineRows.length >= 10, `read ${engineRows.length} engine rows`);
  assert.equal(new Set(engineRows.map((row) => row.id)).size, engineRows.length);
  assert.equal(rust.match(/pub const OPENCODE_GO_OWN: &str = "(\w+)"/)?.[1], OPENCODE_GO_OWN);
});

test("every engine row is on the connect screen, in the terminal and in models.ts, the same way", () => {
  for (const row of engineRows) {
    const screen = screenRows.find((entry) => entry.id === row.id);
    assert.ok(screen, `${row.id} is missing from connect-registry.ts`);
    assert.equal(screen.name, row.label, `${row.id}: the screen names it as the engine does`);
    assert.equal(screen.env, row.env, `${row.id}: the key variable`);

    const terminal = OWN_KEY_ROWS.find((entry) => entry.id === row.id);
    assert.ok(terminal, `${row.id} is missing from cli/src/own-keys.mjs`);
    assert.equal(terminal.name, row.label);
    assert.equal(terminal.envVar, row.env);
    assert.equal(terminal.base, row.base, `${row.id}: the terminal calls the engine's address`);

    assert.ok(OWN_KEY_ONLY_PROVIDERS.includes(row.id), `${row.id} is missing from own-key-providers.ts`);
  }
});

test("the user's own OpenCode Go plan is the one row that is not a plain table row", () => {
  const screen = screenRows.find((entry) => entry.id === OPENCODE_GO_OWN);
  const terminal = OWN_KEY_ROWS.find((entry) => entry.id === OPENCODE_GO_OWN);
  assert.ok(screen && terminal && OWN_KEY_ONLY_PROVIDERS.includes(OPENCODE_GO_OWN));
  assert.equal(screen.name, "OpenCode Go");
  assert.equal(terminal.name, "OpenCode Go");
  assert.equal(screen.env, "OPENCODE_GO_API_KEY");
  assert.equal(terminal.envVar, "OPENCODE_GO_API_KEY");
  // The engine reads that variable for it, and routes it to the gateway's address.
  assert.ok(config.includes('crate::llm::OPENCODE_GO_OWN => Some("OPENCODE_GO_API_KEY")'));
  assert.equal(terminal.base, "https://opencode.ai/zen/go/v1");
  assert.ok(rust.includes('"opencode-go" => "https://opencode.ai/zen/go/v1"'));
});

test("no list holds a row the others lack", () => {
  const engine = new Set([...engineRows.map((row) => row.id), OPENCODE_GO_OWN]);
  assert.deepEqual([...engine].sort(), [...OWN_KEY_ONLY_PROVIDERS].sort(), "own-key-providers.ts");
  assert.deepEqual([...engine].sort(), screenRows.map((row) => row.id).sort(), "connect-registry.ts");
  assert.deepEqual([...engine].sort(), OWN_KEY_ROWS.map((row) => row.id).sort(), "cli/src/own-keys.mjs");
  assert.ok(models.includes("...OWN_KEY_ONLY_PROVIDERS"), "models.ts reads the list");
});

test("the house row wears the app's own icon: a tile, an H and a bar, not one flat square", () => {
  assert.ok(registry.includes('company: "HORMACHUELOS"'), "the house row names itself as its company");
  const mark = providerMark("HORMACHUELOS");
  assert.equal((mark.match(/<path /g) ?? []).length, 3, "tile, H and bar");
  const colours = new Set([...mark.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(colours.size >= 3, `three colours, got ${[...colours].join(" ")}`);
});

test("a key page is a plain https address", () => {
  for (const row of [...screenRows, ...OWN_KEY_ROWS.map((entry) => ({ id: entry.id, console: entry.console }))]) {
    assert.match(row.console, /^https:\/\/[^\s]+$/, `${row.id}: key page`);
  }
  for (const row of OWN_KEY_ROWS) {
    const screen = screenRows.find((entry) => entry.id === row.id);
    assert.equal(screen.console, row.console, `${row.id}: the terminal and the screen send people to one page`);
  }
});
