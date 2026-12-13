// /connect in the terminal: which providers can be connected with the user's
// own key, and where that key is kept.
//
// The shape is the one a connect flow wants: a provider has a list of
// *methods*, and a method is one way to become connected - a sign-in that opens
// a browser (`oauth`), an API key typed here (`key`), a variable the process
// already carries (`env`). Keys sort last everywhere, because a sign-in is the
// shorter path and a pasted key is the fallback.
//
// Three rules this file holds to:
//
//  1. A key is never printed, never put in a card, never written to the
//     transcript and never logged. The only time it is read is the moment a
//     request is built. `maskKey` is what the screen shows instead.
//  2. A provider connected here runs on the user's own key: its models join
//     /models, nothing it spends is reported to the plan, and no key the
//     account hands out ever replaces it. The net in scrub.mjs still blanks
//     plumbing names in model text; the names in this list are menu labels.
//  3. The store is `keys.json` next to the CLI's own config, written 0600 and
//     replaced whole through a temporary neighbour, so a crash mid-write
//     cannot leave half a key behind.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { renameWithRetry } from "./config.mjs";
import { OPENCODE_GO_OWN, OWN_KEY_ROWS } from "./own-keys.mjs";

const DIR = join(homedir(), ".hormachuelos", "cli");
const KEYS_PATH = join(DIR, "keys.json");

/**
 * Where each provider's key is tested, and which shape its header takes. A
 * provider absent here cannot be tested from the terminal; its key is still
 * stored, and the run is the thing that proves it.
 */
const ENDPOINTS = {
  anthropic: { url: "https://api.anthropic.com/v1/models?limit=1000", auth: "anthropic" },
  openai: { url: "https://api.openai.com/v1/models", auth: "bearer" },
  // The models list is public; the key's own page is what proves the key.
  openrouter: { url: "https://openrouter.ai/api/v1/key", auth: "bearer" },
  deepseek: { url: "https://api.deepseek.com/models", auth: "bearer" },
  // In a header, never the query string, so the key stays out of URLs.
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", auth: "google" },
  ollama: { url: "https://ollama.com/v1/models", auth: "bearer" },
  meta: { url: "https://api.meta.ai/v1/models", auth: "bearer" },
  opencode: { url: "https://opencode.ai/zen/v1/models", auth: "bearer" },
  commandcode: { url: "https://api.commandcode.ai/alpha/whoami", auth: "commandcode" },
  // The named own-key providers: each one's own /models (own-keys.mjs).
  ...Object.fromEntries(OWN_KEY_ROWS.map((row) => [row.id, { url: `${row.base}/models`, auth: "bearer" }]))
};

/** Where each provider lists its models, when that is not the test endpoint. */
const MODEL_LISTS = {
  openrouter: "https://openrouter.ai/api/v1/models",
  commandcode: "https://api.commandcode.ai/provider/v1/models"
};

/**
 * The providers `/connect` offers, in the order the list reads.
 *
 * `engine` is the provider id a model row carries in `catalog.json`, so a key
 * saved under an id here is the key a run for that row will look up. The house
 * id is the account itself: its "method" is the sign-in `/login` already does.
 */
export const CONNECT_PROVIDERS = [
  {
    id: "hormachuelos",
    name: "HORMACHUELOS",
    blurb: "Your account - what /login signs in.",
    console: "https://hormachuelos.com",
    methods: [
      {
        id: "login",
        type: "oauth",
        label: "Sign in to your account",
        hint: "Runs /login: the browser approves this PC."
      }
    ]
  },
  {
    id: "anthropic",
    name: "Anthropic",
    blurb: "Claude models, billed to your Anthropic account.",
    console: "https://console.anthropic.com/settings/keys",
    envVar: "ANTHROPIC_API_KEY",
    placeholder: "sk-ant-...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "openai",
    name: "OpenAI",
    blurb: "GPT models, billed to your OpenAI account.",
    console: "https://platform.openai.com/api-keys",
    envVar: "OPENAI_API_KEY",
    placeholder: "sk-proj-...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    // The engine's own id for Google's models, so a saved key is the one a run
    // looks up (`llm::provider_label`). The name is what a person reads.
    id: "gemini",
    name: "Google",
    blurb: "Gemini models through Google's own API.",
    console: "https://aistudio.google.com/apikey",
    envVar: "GEMINI_API_KEY",
    placeholder: "AIza...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    blurb: "One key for most makers' models.",
    console: "https://openrouter.ai/keys",
    envVar: "OPENROUTER_API_KEY",
    placeholder: "sk-or-...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    blurb: "DeepSeek models, billed to your own account.",
    console: "https://platform.deepseek.com/api_keys",
    envVar: "DEEPSEEK_API_KEY",
    placeholder: "sk-...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "meta",
    name: "Meta",
    blurb: "Muse models through Meta's own API.",
    envVar: "META_API_KEY",
    placeholder: "LLM_...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "ollama",
    name: "Ollama",
    blurb: "Ollama's cloud lineup, on your own key.",
    console: "https://ollama.com/settings/keys",
    envVar: "OLLAMA_API_KEY",
    placeholder: "ollama key",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "commandcode",
    name: "Command Code",
    blurb: "Command Code's model lineup, on your own key.",
    console: "https://commandcode.ai",
    envVar: "COMMAND_CODE_API_KEY",
    placeholder: "Command Code key",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  {
    id: "opencode",
    name: "OpenCode Zen",
    blurb: "OpenCode's Zen models, billed to your own account.",
    console: "https://opencode.ai/auth",
    envVar: "OPENCODE_API_KEY",
    placeholder: "sk-...",
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  },
  ...OWN_KEY_ROWS.map((row) => ({
    id: row.id,
    name: row.name,
    blurb: row.blurb,
    console: row.console,
    envVar: row.envVar,
    placeholder: row.placeholder,
    methods: [{ id: "api-key", type: "key", label: "API key" }]
  }))
];

/** True for a provider whose runs use the key connected here, never the account's. */
export function isOwnKeyProvider(id) {
  return id !== "hormachuelos" && connectProvider(id) !== undefined && keyForRun(id) !== null;
}

/** The row for one id, or undefined for an id this CLI does not offer. */
export function connectProvider(id) {
  return CONNECT_PROVIDERS.find((provider) => provider.id === id);
}

// ── the store ───────────────────────────────────────────────────────────────

/**
 * One provider's entry as `{ active, items }`. The first version of the file
 * kept a bare string per provider; that reads as one key labelled "default".
 * Null for an entry with nothing usable in it.
 */
function lift(value) {
  if (typeof value === "string") {
    const key = value.trim();
    return key ? { active: "k1", items: [{ id: "k1", label: "default", type: "key", value: key }] } : null;
  }
  if (!value || typeof value !== "object" || !Array.isArray(value.items)) return null;
  const items = value.items.filter((item) => item && typeof item.id === "string");
  if (!items.length) return null;
  const active = items.some((item) => item.id === value.active) ? value.active : items[items.length - 1].id;
  return { active, items };
}

/**
 * The store as `{ provider: { active, items } }`, or null when a file is there
 * but cannot be read: a store that fails to parse must not be overwritten by
 * the next save, or every other provider's key in it would be lost.
 */
function readRaw() {
  let text;
  try {
    text = readFileSync(KEYS_PATH, "utf8");
  } catch (error) {
    // First run, or a deleted file: an empty store.
    return error?.code === "ENOENT" ? {} : null;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = {};
  for (const [provider, value] of Object.entries(raw)) {
    const entry = provider === "_v" ? null : lift(value);
    if (entry) keys[provider] = entry;
  }
  return keys;
}

/** "default" for a provider's first key, then "key 2", "key 3" - never one in use. */
function nextLabel(items) {
  if (!items.length) return "default";
  for (let n = items.length + 1; ; n += 1) {
    const label = `key ${n}`;
    if (!items.some((item) => item.label === label)) return label;
  }
}

function writeRaw(keys) {
  mkdirSync(DIR, { recursive: true });
  const temp = `${KEYS_PATH}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ _v: 2, ...keys }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameWithRetry(temp, KEYS_PATH);
    return true;
  } catch {
    // The key is not on disk, so nothing is half-written either.
    try {
      rmSync(temp, { force: true });
    } catch {
      /* the temp file was never made */
    }
    return false;
  }
}

/**
 * The active key pasted for one of these providers, or null. Trims, and treats
 * a blank value as no key at all, the same way the app's keyring reader does.
 */
export function storedKey(provider) {
  const entry = (readRaw() ?? {})[String(provider ?? "").trim()];
  const item = entry?.items.find((candidate) => candidate.id === entry.active);
  return typeof item?.value === "string" && item.value.trim() ? item.value.trim() : null;
}

/** Every key saved for a provider, masked, in the order they were saved. */
export function listKeys(provider) {
  const entry = (readRaw() ?? {})[String(provider ?? "").trim()];
  return (entry?.items ?? [])
    .filter((item) => typeof item.value === "string")
    .map((item) => ({ id: item.id, label: item.label, masked: maskKey(item.value), active: item.id === entry.active }));
}

/**
 * Save a key for a provider and make it the active one. A key already saved is
 * not added twice, only made active. Returns the key's id, or false when it
 * could not be written.
 */
export function saveKey(provider, key) {
  const name = String(provider ?? "").trim();
  const value = String(key ?? "").trim();
  if (!name || !value) return false;
  const keys = readRaw();
  if (!keys) return false;
  const entry = keys[name] ?? { active: null, items: [] };
  let item = entry.items.find((candidate) => candidate.value === value);
  if (!item) {
    item = { id: randomUUID().slice(0, 8), label: nextLabel(entry.items), type: "key", value };
    entry.items.push(item);
  }
  entry.active = item.id;
  keys[name] = entry;
  return writeRaw(keys) ? item.id : false;
}

/** Make one saved key the one runs use. False for an id that is not saved. */
export function activateKey(provider, id) {
  const name = String(provider ?? "").trim();
  const keys = readRaw();
  if (!keys) return false;
  const entry = keys[name];
  if (!entry?.items.some((item) => item.id === id)) return false;
  entry.active = id;
  return writeRaw(keys);
}

/**
 * Forget one saved key, or every key for the provider when no id is given. The
 * newest key left becomes the active one. True when nothing is left to forget.
 */
export function clearKey(provider, id) {
  const name = String(provider ?? "").trim();
  const keys = readRaw();
  if (!keys) return false;
  const entry = keys[name];
  if (!entry) return true;
  if (id === undefined) {
    delete keys[name];
    return writeRaw(keys);
  }
  const left = entry.items.filter((item) => item.id !== id);
  if (left.length === entry.items.length) return true;
  if (!left.length) delete keys[name];
  else {
    entry.items = left;
    if (entry.active === id) entry.active = left[left.length - 1].id;
  }
  return writeRaw(keys);
}

/** A key the environment already carries, for a provider that names one. */
function envKey(provider) {
  const name = connectProvider(provider)?.envVar;
  if (!name) return null;
  const value = String(process.env[name] ?? "").trim();
  return value || null;
}

/**
 * Where a provider's credential comes from. `source` is the sentence a row
 * shows: `stored` (a key this CLI saved), `environment` (a variable), `account`
 * (the signed-in session, for the house id) or null.
 */
export function keyState(provider, { signedIn = false } = {}) {
  if (provider === "hormachuelos" && signedIn) {
    return { provider, source: "account", ready: true, label: "signed in" };
  }
  const saved = storedKey(provider);
  if (saved) return { provider, source: "stored", ready: true, label: maskKey(saved) };
  if (envKey(provider)) return { provider, source: "environment", ready: true, label: `${connectProvider(provider)?.envVar} · set` };
  return { provider, source: null, ready: false, label: "not connected" };
}

/**
 * The rows of one provider's connect screen. `method` says what a row does and
 * `keyId` names the saved key it acts on. Built from the store and the
 * environment alone, so it can be read without the screen.
 */
export function methodItems(provider, { signedIn = false, email = "" } = {}) {
  const current = keyState(provider.id, { signedIn });
  const row = (label, right, method, keyId) => ({ label, right, method, provider: provider.id, ...(keyId ? { keyId } : {}) });
  if (current.source === "stored") {
    const keys = listKeys(provider.id);
    const items = [];
    // One key has nothing to switch to: the rows to use a key start at two.
    if (keys.length > 1) {
      for (const key of keys) items.push(row(`Use ${key.label}`, key.active ? `in use · ${key.masked}` : key.masked, "activate", key.id));
    }
    items.push(row("Add another key", "stored on this PC", "add"));
    for (const key of keys) items.push(row(`Remove ${key.label}`, key.masked, "remove", key.id));
    items.push(row("Test the active key", "ask the provider", "test"));
    return items;
  }
  if (current.source === "environment") {
    return [
      row("Use the environment variable", `${provider.envVar} · already set`, "env"),
      row("Save a key here instead", "stored on this PC", "edit")
    ];
  }
  if (current.source === "account") return [row("Sign in again", `signed in as ${email || "this PC"}`, "login")];
  const items = [];
  if (provider.id === "hormachuelos") items.push(row("Sign in to your account", "the browser approves this PC", "login"));
  if (provider.envVar) items.push(row(`Read ${provider.envVar}`, "nothing is stored", "env"));
  if (provider.id !== "hormachuelos") items.push(row("Paste an API key", provider.placeholder ?? "stored on this PC", "edit"));
  return items;
}

/**
 * What a key looks like on screen: the first six characters and the last four,
 * never the middle. Short keys are masked whole rather than shown.
 */
export function maskKey(key) {
  const value = String(key ?? "");
  if (!value) return "";
  if (value.length <= 12) return "•".repeat(value.length);
  // A short key keeps its end only: six plus four of sixteen is most of it.
  if (value.length < 24) return `…${value.slice(-4)}`;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/** The key a run should use for a provider: saved first, then the environment. */
export function keyForRun(provider) {
  return storedKey(provider) ?? envKey(provider);
}

/**
 * Try a key against the provider's own endpoint. Resolves to
 * `{ ok: true }` or `{ ok: false, reason }` where the reason is a sentence the
 * terminal can print - the key itself never appears in either.
 */
export async function testKey(provider, key) {
  const endpoint = ENDPOINTS[provider];
  if (!endpoint) return { ok: null, reason: "This provider has no test from the terminal." };
  const value = String(key ?? "").trim();
  if (!value) return { ok: false, reason: "No key to test." };

  try {
    const response = await fetch(endpoint.url, { headers: authHeaders(endpoint.auth, value), signal: AbortSignal.timeout(15_000) });
    if (response.ok) return { ok: true };
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: "That key was refused - check it was copied whole." };
    }
    return { ok: false, reason: `The provider answered ${response.status}.` };
  } catch {
    return { ok: false, reason: "Could not reach the provider - check your connection." };
  }
}

function authHeaders(auth, key) {
  if (auth === "anthropic") return { "x-api-key": key, "anthropic-version": "2023-06-01" };
  if (auth === "google") return { "x-goog-api-key": key };
  if (auth === "commandcode") {
    return { authorization: `Bearer ${key}`, "x-command-code-version": "1.53.1", "x-cli-environment": "production" };
  }
  return { authorization: `Bearer ${key}` };
}

/**
 * The models a connected key reaches, as `{ model, label, context }` rows for
 * /models, newest first. Empty when the provider gives no list or it cannot be
 * read; the key itself never appears in anything returned.
 */
export async function listModels(provider, key) {
  const endpoint = ENDPOINTS[provider];
  if (!endpoint || !key) return [];
  const url = MODEL_LISTS[provider] ?? endpoint.url;
  const auth = provider === "commandcode" || provider === "openrouter" ? "bearer" : endpoint.auth;
  let payload;
  try {
    const response = await fetch(url, { headers: authHeaders(auth, key), signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return [];
    payload = await response.json();
  } catch {
    return [];
  }
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
  const context = (row) => Number(row.max_input_tokens ?? row.context_length ?? row.inputTokenLimit ?? 0) || 0;
  const picked = rows
    .filter((row) => {
      const id = String(row?.id ?? row?.name ?? "");
      if (!id) return false;
      if (provider === "anthropic") return !id.startsWith("claude-3");
      if (provider === "gemini") {
        return id.startsWith("models/gemini") && (row.supportedGenerationMethods ?? []).includes("generateContent");
      }
      if (provider === "openrouter") return (row.supported_parameters ?? []).includes("tools");
      if (provider === "openai") {
        return /^(gpt-|o1|o3|o4|chatgpt-)/.test(id) && !/audio|realtime|tts|transcribe|image|search|embedding|moderation|instruct|codex|-pro|deep-research|computer-use/.test(id);
      }
      if (provider === "opencode" || provider === OPENCODE_GO_OWN) return !id.startsWith("gemini");
      // The same list carries image, voice and segmentation models: chat rows only.
      if (provider === "meta") return id.startsWith("muse-") && !/image|voice|transcribe/.test(id);
      return true;
    })
    .sort((a, b) => (Number(b.created) || 0) - (Number(a.created) || 0))
    .map((row) => {
      const model = String(row.id ?? row.name).replace(/^models\//, "");
      return {
        model,
        label: String(row.display_name ?? row.displayName ?? row.name ?? model).replace(/^models\//, ""),
        context: context(row) ? formatContext(context(row)) : ""
      };
    });
  return picked.slice(0, 300);
}

function formatContext(tokens) {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`;
}

/** The word for where a credential came from, for a card. */
export function sourceWords(source) {
  if (source === "stored") return "saved on this PC";
  if (source === "environment") return "read from the environment";
  if (source === "account") return "your signed-in account";
  return "not connected";
}
