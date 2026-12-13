// Bridge's small rules: the approval level as an agent mode, which agent is
// used, and the model, effort and speed a chat keeps.
//   node --test src/bridge.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bridgeModeFor,
  effortName,
  fitSelection,
  loadBridgeAgent,
  loadBridgeSelection,
  loadBridgeSelectionFor,
  pickAgent,
  saveBridgeAgent,
  saveBridgeSelection,
  saveBridgeSelectionFor,
  selectionLabel
} from "./bridge.ts";

test("the approval level becomes the agent's mode, asking when unsure", () => {
  assert.equal(bridgeModeFor("ask"), "ask");
  assert.equal(bridgeModeFor("auto"), "auto");
  assert.equal(bridgeModeFor("full"), "full");
  assert.equal(bridgeModeFor(""), "ask");
  assert.equal(bridgeModeFor(undefined), "ask");
  // Plan mode wins over any level.
  assert.equal(bridgeModeFor("full", "plan"), "plan");
  assert.equal(bridgeModeFor("auto", "build"), "auto");
});

test("the picked agent stays while installed, else the first one", () => {
  const claude = { id: "claude", name: "Claude Code", version: "2.1" };
  const codex = { id: "codex", name: "Codex", version: null };
  assert.equal(pickAgent([claude, codex], "codex"), codex);
  assert.equal(pickAgent([claude, codex], "gone"), claude);
  assert.equal(pickAgent([claude], null), claude);
  assert.equal(pickAgent([], "claude"), null);
});

test("the agent pick survives a reload", () => {
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
  assert.equal(loadBridgeAgent(storage), null);
  saveBridgeAgent(storage, "claude");
  assert.equal(loadBridgeAgent(storage), "claude");
  assert.equal(loadBridgeAgent(null), null);
});

const models = [
  { value: "default", label: "Default (recommended)", description: "", efforts: ["low", "high", "ultrathink"], fast: true },
  { value: "sonnet", label: "Sonnet", description: "", efforts: ["low", "high", "ultrathink"], fast: false },
  { value: "tiny", label: "Tiny", description: "", efforts: [], fast: false }
];

test("a selection keeps only what the model offers", () => {
  assert.deepEqual(fitSelection(models, { model: "sonnet", effort: "high", fast: true }), {
    model: "sonnet",
    effort: "high",
    fast: false
  });
  assert.deepEqual(fitSelection(models, { model: "tiny", effort: "high", fast: false }), {
    model: "tiny",
    effort: null,
    fast: false
  });
  // A model no longer listed falls back to the agent's default.
  assert.deepEqual(fitSelection(models, { model: "gone", effort: "ultrathink", fast: true }), {
    model: null,
    effort: "ultrathink",
    fast: true
  });
  // No list yet: the selection stands.
  const kept = { model: "gone", effort: "max", fast: true };
  assert.deepEqual(fitSelection([], kept), kept);
});

test("the pill names the model, level and speed", () => {
  assert.equal(selectionLabel(models, { model: null, effort: null, fast: false }), "Default");
  assert.equal(selectionLabel(models, { model: "default", effort: "high", fast: true }), "Default · High · Fast");
  assert.equal(selectionLabel(models, { model: "sonnet", effort: "ultrathink", fast: false }), "Sonnet · Ultrathink");
  assert.equal(effortName("xhigh"), "Extra High");
});

test("the last selection survives a reload, and junk reads as the default", () => {
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
  assert.deepEqual(loadBridgeSelection(storage), { model: null, effort: null, fast: false });
  saveBridgeSelection(storage, { model: "sonnet", effort: "max", fast: true });
  assert.deepEqual(loadBridgeSelection(storage), { model: "sonnet", effort: "max", fast: true });
  items.set("hm.bridgeSelection", "{not json");
  assert.deepEqual(loadBridgeSelection(storage), { model: null, effort: null, fast: false });
});

test("a new provider gets a free id, as T3 Code derives it", async () => {
  const { newInstance, instanceIdFor, validInstanceId, validEnvName } = await import("./bridge.ts");
  assert.equal(newInstance("claude", []).id, "claude");
  assert.equal(newInstance("claude", ["claude"]).id, "claude_2");
  assert.equal(newInstance("claude", ["claude"]).enabled, true);
  assert.equal(instanceIdFor("codex", "Codex", "Codex", []), "codex");
  assert.equal(instanceIdFor("codex", "Codex", "Work account!", []), "codex_work_account");
  assert.equal(instanceIdFor("codex", "Codex", "Work", ["codex_work"]), "codex_work_2");
  assert.equal(newInstance("codex", [], "Work", "Codex").displayName, "Work");
  assert.ok(validInstanceId("claude-work_2"));
  assert.ok(!validInstanceId("2x"));
  assert.ok(validEnvName("ANTHROPIC_BASE_URL"));
  assert.ok(!validEnvName("A-B"));
});

test("the provider line reads like T3 Code's", async () => {
  const { providerLine, checkedAgo, shownVersion } = await import("./bridge.ts");
  const base = { installed: true, status: "ready", auth: { status: "authenticated", label: "Claude Team" }, message: null, checkedAt: 1 };
  assert.equal(providerLine(base), "Authenticated · Claude Team");
  assert.equal(providerLine({ ...base, auth: { status: "authenticated", label: null } }), "Authenticated");
  assert.equal(providerLine({ ...base, status: "error", auth: { status: "unauthenticated", label: null } }), "Not authenticated");
  assert.equal(providerLine({ ...base, status: "disabled" }), "Disabled");
  assert.equal(providerLine({ ...base, installed: false, status: "error" }), "Not found");
  assert.equal(providerLine({ ...base, status: "warning", auth: { status: "unknown", label: null } }), "Needs attention");
  assert.equal(providerLine({ ...base, checkedAt: 0 }), "Checking provider status");
  assert.equal(shownVersion("2.1.332 (Claude Code)"), "v2.1.332");
  assert.equal(shownVersion(null), "");
  assert.equal(checkedAgo(0, 30_000), "just now");
  assert.equal(checkedAgo(0, 20 * 60_000), "20m ago");
  assert.equal(checkedAgo(0, 3 * 3_600_000), "3h ago");
});

test("per-agent selections stay isolated and instance ids collide case-insensitively", async () => {
  const { instanceIdFor } = await import("./bridge.ts");
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
  saveBridgeSelectionFor(storage, "claude", { model: "sonnet", effort: "high", fast: true });
  saveBridgeSelectionFor(storage, "codex", { model: "gpt-5", effort: "low", fast: false });
  assert.deepEqual(loadBridgeSelectionFor(storage, "claude"), { model: "sonnet", effort: "high", fast: true });
  assert.deepEqual(loadBridgeSelectionFor(storage, "codex"), { model: "gpt-5", effort: "low", fast: false });
  items.set("hm.bridgeSelections", "{bad json");
  assert.deepEqual(loadBridgeSelectionFor(storage, "claude"), { model: null, effort: null, fast: false });
  assert.equal(instanceIdFor("claude", "Claude Code", "", ["Claude"]), "claude_2");
  assert.equal(instanceIdFor("codex", "Codex", "Work", ["CODEX_WORK"]), "codex_work_2");
});
