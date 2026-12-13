// Talking to a model, the same way the desktop app does: an OpenAI-compatible
// chat-completions stream for most models, an Anthropic Messages stream for
// the Claude/Qwen families the gateways only serve that way, `reasoning_effort`
// forwarded only where the app forwards it, and the same usage reading from the
// stream so token accounting is real data rather than a guess.

import { DEVICE_HEADER, deviceFingerprint } from "./cloud.mjs";
import { CLI_VERSION } from "./config.mjs";
import { HOUSE_ALIAS_ROWS, LABEL_PRICE_CARDS, PROMISED_MULTIPLE } from "./house-table.mjs";
import { OPENCODE_GO_OWN, OWN_KEY_ROWS } from "./own-keys.mjs";
import { scrub } from "./scrub.mjs";

export const CLI_USER_AGENT = `hormachuelos/cli/${CLI_VERSION}/cli`;

/** The free model of the app and the CLI: the account's free daily Haiku time. */
export const FREE_HAIKU_MODEL = "claude-haiku-5-5-house";
export const FREE_MODELS = [FREE_HAIKU_MODEL, "deepseek-v4.1-flash-house"];

/** Whether `model` runs on the daily free time first. */
export function isFreeModel(model) {
  return FREE_MODELS.includes(model);
}

/**
 * The gateway's own sentence when it turned a Free Haiku run away (time used
 * up, paused, a chat too long for it...), out of whatever wraps it; null for
 * anything else. Openings match `freeRefusal` and `HAIKU_TOO_LONG` in
 * supabase/functions/llm-proxy/free-haiku.mjs: "Free time ..." and "... for
 * the free models" since the second free name, "Free Haiku ..." and "... for
 * Haiku 5.5" from a gateway before it.
 */
export function freeHaikuRefusal(text) {
  return /(?:Free (?:Haiku|time)|This chat is too long for (?:Haiku 5\.5|the free models))[^\n"}]*/.exec(String(text ?? ""))?.[0].trim() ?? null;
}

const BASE_URLS = {
  // The providers a user connects with their own key (connect.mjs).
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  // Google's OpenAI-compatible door, so Gemini rides the chat shape below.
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
  deepseek: "https://api.deepseek.com",
  commandcode: "https://api.commandcode.ai/provider/v1",
  opencode: "https://opencode.ai/zen/v1",
  ollama: "https://ollama.com/v1",
  meta: "https://api.meta.ai/v1",
  // The named own-key providers (own-keys.mjs).
  ...Object.fromEntries(OWN_KEY_ROWS.map((row) => [row.id, row.base])),
  hormachuelos: "https://harkwgkotfovpsctoxuy.supabase.co/functions/v1/llm-proxy"
};

// The house gateway on Cloudflare Workers: the same function code, streaming
// for as long as the client stays instead of Supabase's 400 s cut. Tried first,
// exactly the order the desktop app uses, with the Supabase function as the
// fallback when the worker is down or was built before the name existed.
const HOUSE_EDGE = "https://hormachuelos-gateway.chmoralla.workers.dev/functions/v1/llm-proxy";

const HOUSE_MODEL = "house/default";
const HOUSE_ALIASES = new Map(HOUSE_ALIAS_ROWS.map(([id]) => [id, HOUSE_MODEL]));

/** Every shelf id the CLI treats as a house name, for audits and tests. */
export const HOUSE_MODEL_IDS = [...HOUSE_ALIASES.keys()];

export function isHouseModel(model) {
  return HOUSE_ALIASES.has(String(model));
}

const FLASH = { input: 0.1, output: 0.2, cache: 0.002 };

// The shape agent traffic arrives in: fresh input, output and cached tokens per
// 50,010 of traffic - the same "typical cache-heavy agent request" the plan
// budgets are sized against in src-tauri/src/usage.rs.
const TYPICAL_MIX = { input: 850, output: 160, cache: 49_000 };



/**
 * What each house name costs against a plan window, in allowance units per real
 * token, at the shipped multiple. Generated from `config.rs` `HouseAlias::deal`
 * and the formula in usage.rs (cli/scripts/generate-house-table.mjs); a name's
 * dashboard multiple then scales it in `rateFor`, exactly as `usage.rs` does.
 */
export const HOUSE_RATES = new Map(HOUSE_ALIAS_ROWS.map(([id, rate]) => [id, rate]));
const HOUSE_CARDS = new Map(HOUSE_ALIAS_ROWS.map(([id, , , card]) => [id, card]));
const SERVER_CARDS = new Map();
const RENAMED_CARDS = new Map();

/** The model id a provider call must carry; alias names resolve here. */
export function resolveModel(model) {
  return HOUSE_ALIASES.get(String(model)) ?? model;
}

// The dashboard's usage multiples, by house id, read at sign-in and on the
// refresh tick (app.mjs applyAliasUsage). A name absent carries the shipped 3x.
const ALIAS_MULTIPLES = new Map();
const SHIPPED_MULTIPLE = PROMISED_MULTIPLE;

const FLASH_BLEND =
  (TYPICAL_MIX.input * FLASH.input +
    TYPICAL_MIX.output * FLASH.output +
    TYPICAL_MIX.cache * FLASH.cache) /
  (TYPICAL_MIX.input + TYPICAL_MIX.output + TYPICAL_MIX.cache);
const CUT_DIVISOR =
  PROMISED_MULTIPLE /
  ((((420_000_000 * 52) / 12) / 1_000_000) * FLASH_BLEND * (62 / 280));

function blendOf(card) {
  return (
    (TYPICAL_MIX.input * card[0] +
      TYPICAL_MIX.output * card[1] +
      TYPICAL_MIX.cache * card[2]) /
    (TYPICAL_MIX.input + TYPICAL_MIX.output + TYPICAL_MIX.cache)
  );
}

function priceRateFromCard(card) {
  return Math.min(10, Math.max(0.5, blendOf(card) / FLASH_BLEND / CUT_DIVISOR));
}

/** Replace the dashboard's multiples; an empty list restores the shipped 3x. */
export function setAliasMultiples(entries) {
  ALIAS_MULTIPLES.clear();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = String(entry?.aliasId ?? "").trim();
    const multiple = Number(entry?.multiple);
    if (id && Number.isFinite(multiple) && multiple > 0) ALIAS_MULTIPLES.set(id, multiple);
  }
}

/** Replace dashboard price_* cards (`public_house_settings`); empty clears. */
export function setServerHouseCards(entries) {
  SERVER_CARDS.clear();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = String(entry?.aliasId ?? "").trim();
    const price = entry?.price;
    if (
      id &&
      Array.isArray(price) &&
      price.length === 3 &&
      price.every((v) => Number.isFinite(Number(v)) && Number(v) >= 0)
    ) {
      SERVER_CARDS.set(id, price.map(Number));
    }
  }
}

/** Adopt renamed label cards (`public_alias_labels`); empty clears. */
export function setAliasLabelCards(entries) {
  RENAMED_CARDS.clear();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = String(entry?.aliasId ?? "").trim();
    const label = String(entry?.label ?? "").trim().toLowerCase();
    const card = label ? LABEL_PRICE_CARDS[label] : null;
    if (id && card) RENAMED_CARDS.set(id, card);
  }
}

/** The active [input, output, cache] price card for `model`, if any. */
export function priceCardFor(model) {
  const id = String(model ?? "").trim();
  return SERVER_CARDS.get(id) ?? RENAMED_CARDS.get(id) ?? HOUSE_CARDS.get(id) ?? null;
}

/**
 * The allowance a house name costs per real token; one for one for every row
 * outside the family. The dashboard's multiple scales it exactly as
 * usage.rs rate_for does: 3x keeps the shipped rate, 6x halves it, and the
 * figure is held to the 0.5-50 band the server applies in house_weight.
 */
export function rateFor(model) {
  const id = String(model ?? "").trim();
  const server = SERVER_CARDS.get(id);
  const base = server ? priceRateFromCard(server) : HOUSE_RATES.get(id);
  if (base == null) return 1;
  const multiple = Math.min(50, Math.max(0.5, ALIAS_MULTIPLES.get(id) ?? SHIPPED_MULTIPLE));
  return base * (SHIPPED_MULTIPLE / multiple);
}

// The existing plan's peak windows: 01:00-04:00 and 06:00-10:00 UTC,
// Monday to Friday. Muse has no provider-side peak surcharge, but the plan
// still counts tokens double then. Mirrors `is_peak` in src-tauri/src/usage.rs.
export function isPeak(at = Date.now()) {
  const day = Math.floor(at / 86_400_000);
  const hour = Math.floor((at % 86_400_000) / 3_600_000);
  // 0 = Monday: the epoch, 1970-01-01, was a Thursday.
  const weekday = (day + 3) % 7;
  return weekday < 5 && ((hour >= 1 && hour <= 3) || (hour >= 6 && hour <= 9));
}

const STREAM_WEIGHTS = (() => {
  const total = TYPICAL_MIX.input + TYPICAL_MIX.output + TYPICAL_MIX.cache;
  const typical =
    (TYPICAL_MIX.input * FLASH.input +
      TYPICAL_MIX.output * FLASH.output +
      TYPICAL_MIX.cache * FLASH.cache) /
    total;
  return {
    input: FLASH.input / typical,
    output: FLASH.output / typical,
    cache: FLASH.cache / typical
  };
})();

/**
 * How many allowance tokens a call costs: each stream at its own weight and the
 * name's rate, doubled inside the weekday peak windows the way the app counts
 * it. The CLI reports to the same account window, so it must weigh a call
 * exactly as the desktop does or a plan would stretch further from the terminal.
 *
 * Rounded to a whole token before the peak doubling, which is the order the app
 * uses - the weights are fractional, so rounding on the other side of the
 * doubling would drift a token away from it on every call.
 */
export function streamWeightsFor(model) {
  const card = priceCardFor(model);
  if (card) {
    const typical = blendOf(card);
    if (typical > 0) {
      return {
        input: card[0] / typical,
        output: card[1] / typical,
        cache: card[2] / typical
      };
    }
  }
  return STREAM_WEIGHTS;
}

const HAIKU_LONG_CONTEXT_TOKENS = 100_000;
const HAIKU_LONG_CONTEXT_MULTIPLIER = 5;

export function weightedTokens(model, usage, at = Date.now()) {
  const id = String(model ?? "").trim();
  const input = Math.max(0, Number(usage?.input) || 0);
  const output = Math.max(0, Number(usage?.output) || 0);
  const cache = Math.max(0, Number(usage?.cache) || 0);
  const weights = streamWeightsFor(id);
  const spent = input * weights.input + output * weights.output + cache * weights.cache;
  const longContext =
    id === FREE_HAIKU_MODEL && input + cache > HAIKU_LONG_CONTEXT_TOKENS
      ? HAIKU_LONG_CONTEXT_MULTIPLIER
      : 1;
  const base = Math.round(spent * rateFor(id)) * longContext;
  return isPeak(at) ? base * 2 : base;
}

const EFFORTS = new Set(["low", "medium", "high", "max"]);
const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 524]);

export function baseUrlFor(provider) {
  return BASE_URLS[provider] ?? "";
}

function chatTargets(provider, base) {
  const path = (root) => `${String(root).replace(/\/+$/, "")}/chat/completions`;
  if (provider !== "hormachuelos") return path(base);
  return [path(HOUSE_EDGE), path(base)];
}

export function shapeFor(provider, model) {
  const name = String(model ?? "").toLowerCase();
  if (provider === "hormachuelos") return "openai";
  if (provider === "commandcode" && name.startsWith("claude")) return "anthropic";
  if (provider === "opencode" || provider === OPENCODE_GO_OWN) {
    if (name.startsWith("claude") || name.startsWith("qwen")) return "anthropic";
    if (name.startsWith("gemini") || name.startsWith("gpt") || name.startsWith("grok") || name.startsWith("muse")) {
      return "unsupported";
    }
    return "openai";
  }
  if (provider === "anthropic") return "anthropic";
  return "openai";
}

/** "claude-opus-4-6" is [4, 6], "claude-sonnet-5" is [5, 0]; a date is not a release. */
function claudeVersion(model) {
  const match = /(?:opus|sonnet|haiku)-(\d+)(?:[-.](\d+))?/.exec(String(model ?? "").toLowerCase());
  if (!match) return null;
  const minor = Number(match[2] ?? 0);
  return [Number(match[1]), minor < 100 ? minor : 0];
}

/** Claude 4.6 and every later model think adaptively; Fable and Mythos always. */
export function adaptiveThinking(model) {
  if (/fable|mythos/i.test(String(model))) return true;
  const version = claudeVersion(model);
  return Boolean(version) && (version[0] >= 5 || (version[0] === 4 && version[1] >= 6));
}

/** From 4.7 on the thought is omitted unless a summary is asked for. */
function summarizedThinking(model) {
  if (/fable|mythos/i.test(String(model))) return true;
  const version = claudeVersion(model);
  return Boolean(version) && (version[0] >= 5 || (version[0] === 4 && version[1] >= 7));
}

export function isReasoningModel(model) {
  const name = String(model ?? "").toLowerCase();
  return (
    name.includes("o1") ||
    name.includes("o3") ||
    name.includes("o4") ||
    name.includes("deepseek-r") ||
    name.includes("glm-5") ||
    name.includes("reasoner")
  );
}

/** Same policy as the app: four levels, only where the endpoint takes them. */
function supportsReasoningEffort(provider, model) {
  if (provider === "hormachuelos") return true;
  if (provider === "opencode") return false;
  // The Go gateway takes all four levels (the app forwards them there too).
  if (provider === "commandcode" || provider === "ollama" || provider === OPENCODE_GO_OWN) return true;
  return isReasoningModel(model);
}

function statusMessage(status) {
  if (status === 400) return "The model service refused that request (400).";
  if (status === 401 || status === 403) return "Your sign-in is no longer accepted - type /login to reconnect.";
  if (status === 402) return "This account has no credit left for that model.";
  if (status === 404) return "That model is not available right now - pick another one.";
  if (status === 408) return "The request timed out - try again.";
  if (status === 413) return "The conversation is too large for that model - pick one with a bigger context window.";
  if (status === 429) return "The model is busy right now (429).";
  if (status >= 500) return `The model service had a problem (${status}). Try again in a moment.`;
  return `The model service refused the request (${status}).`;
}

function detailFrom(text) {
  let detail = "";
  try {
    const body = JSON.parse(text);
    detail =
      body?.error?.message ??
      body?.message ??
      body?.error_description ??
      (typeof body?.error === "string" ? body.error : "");
  } catch {
    detail = text;
  }
  detail = scrub(String(detail ?? "")).replace(/\s+/g, " ").trim();
  return detail.slice(0, 240);
}

function failureText(status, text) {
  const detail = text ? detailFrom(text) : "";
  const head = statusMessage(status);
  return detail ? `${head} ${detail}` : head;
}

function retryAfterMs(response) {
  const header = response.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(10_000, seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.min(10_000, Math.max(0, date - Date.now()));
  return null;
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    // A stop that landed before the wait began still counts.
    if (signal?.aborted) return reject(new Error("aborted"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      },
      { once: true }
    );
  });
}

async function* send(urls, init, signal) {
  const targets = Array.isArray(urls) ? urls : [urls];
  for (let target = 0; target < targets.length; target += 1) {
    const url = targets[target];
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await fetch(url, init);
      } catch (error) {
        if (signal?.aborted || target === targets.length - 1) throw error;
        break;
      }
      if (response.ok) return response;
      const text = await response.text().catch(() => "");
      // Free Haiku turning a run away is the account speaking, in its own
      // words: never retried, never re-worded as a sign-in problem.
      const refused = freeHaikuRefusal(detailFrom(text));
      if (refused) throw new Error(refused);

      const hasOther = target < targets.length - 1;
      const workerFailed = response.status >= 500 && response.status <= 530;
      const workerUnknown = [404, 401, 403].includes(response.status);
      if (hasOther && (workerFailed || workerUnknown)) break;
      if (attempt >= 1 || !TRANSIENT_STATUS.has(response.status)) {
        throw new Error(failureText(response.status, text));
      }
      const wait = retryAfterMs(response) ?? 2000;
      yield { type: "status", text: `the model is busy - retrying in ${Math.max(1, Math.round(wait / 1000))}s` };
      await delay(wait, signal);
    }
  }
  throw new Error("The model service could not be reached - try again in a moment.");
}

/** SSE frames from a fetch body: one event payload per `data:` block. */
async function* sseEvents(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let carriage = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // A CRLF split across two chunks must not read as two line ends.
      const text = buffer + carriage + decoder.decode(value, { stream: true });
      carriage = text.endsWith("\r") ? "\r" : "";
      buffer = (carriage ? text.slice(0, -1) : text).replace(/\r\n?/g, "\n");
      let at;
      while ((at = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const payload = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (payload) yield payload;
      }
    }
  } finally {
    // Cancel, not just release: a body left after [DONE] or an error keeps its connection open.
    reader.cancel().catch(() => {});
  }
  const tail = buffer.trim();
  if (tail) {
    const payload = tail
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (payload) yield payload;
  }
}

const OPEN_TAG = "<think>";
const CLOSE_TAG = "</think>";
const SPECIAL_MARKER = "｜end▁of▁thinking｜";

/**
 * Streaming-safe `<think>...</think>` splitter (src-tauri/src/llm/think_tags.rs):
 * reasoning inside the tags is handed back as reasoning, everything else as
 * text, and a tag split across two chunks is held until it completes.
 */
export class ThinkTags {
  #buffer = "";
  #inThink = false;

  push(chunk) {
    this.#buffer += chunk;
    return this.#drain(false);
  }

  flush() {
    return this.#drain(true);
  }

  #drain(final) {
    const out = [];
    for (;;) {
      const tag = this.#inThink ? CLOSE_TAG : OPEN_TAG;
      const atTag = this.#buffer.indexOf(tag);
      const atMarker = this.#buffer.indexOf(SPECIAL_MARKER);
      const marker = atMarker !== -1 && (atTag === -1 || atMarker < atTag);
      const at = marker ? atMarker : atTag;
      if (at !== -1) {
        if (at > 0) out.push({ type: this.#inThink ? "reasoning" : "text", text: this.#buffer.slice(0, at) });
        this.#buffer = this.#buffer.slice(at + (marker ? SPECIAL_MARKER : tag).length);
        if (!marker) this.#inThink = !this.#inThink;
        continue;
      }
      if (final) {
        if (this.#buffer) out.push({ type: this.#inThink ? "reasoning" : "text", text: this.#buffer });
        this.#buffer = "";
      } else {
        let hold = 0;
        for (const held of [tag, SPECIAL_MARKER]) {
          for (let len = Math.min(held.length - 1, this.#buffer.length); len > hold; len -= 1) {
            if (this.#buffer.endsWith(held.slice(0, len))) {
              hold = len;
              break;
            }
          }
        }
        const cut = this.#buffer.length - hold;
        if (cut > 0) {
          out.push({ type: this.#inThink ? "reasoning" : "text", text: this.#buffer.slice(0, cut) });
          this.#buffer = this.#buffer.slice(cut);
        }
      }
      break;
    }
    return out;
  }
}

export function openaiUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  // prompt_tokens already counts the cached ones; input is the rest.
  const cache = Number(usage.prompt_tokens_details?.cached_tokens) || 0;
  return {
    input: Math.max(0, (Number(usage.prompt_tokens) || 0) - cache),
    output: Number(usage.completion_tokens) || 0,
    cache
  };
}

function anthropicUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  return {
    input: Number(usage.input_tokens) || 0,
    output: Number(usage.output_tokens) || 0,
    cache: (Number(usage.cache_read_input_tokens) || 0) + (Number(usage.cache_creation_input_tokens) || 0)
  };
}

/**
 * One reply's usage from its reports. A later report is a running total
 * (Anthropic's message_delta, a gateway repeating usage), never an increment,
 * so each field keeps its largest value instead of adding up.
 */
export function mergeUsage(total, part) {
  if (!part) return total;
  return {
    input: Math.max(total.input, part.input),
    output: Math.max(total.output, part.output),
    cache: Math.max(total.cache, part.cache)
  };
}

function wireMessages(messages) {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => ({ role: message.role, content: String(message.content ?? "") }));
}

/**
 * One model call, streamed. Yields `{type:"text"|"reasoning"|"status"}` pieces
 * as they arrive and one `{type:"usage", usage:{input,output,cache}}` at the
 * end. Throws an Error whose message is safe to show - no plumbing names.
 */
export async function* chatStream({ provider, model, apiKey, effort, system, messages, signal, own = false }) {
  const house = !own && isHouseModel(model);
  const wireProvider = house ? "hormachuelos" : provider;
  const wireModel = house ? String(model) : own ? String(model) : resolveModel(model);
  const shape = shapeFor(wireProvider, wireModel);
  if (shape === "unsupported") {
    throw new Error("That model arrives in a later update - pick another one for now.");
  }
  const base = baseUrlFor(wireProvider).replace(/\/+$/, "");
  if (!base) throw new Error("No endpoint is configured for that model.");

  let level = String(effort ?? "").trim().toLowerCase();
  // OpenAI's own API tops out at "high" and refuses anything above it.
  if (wireProvider === "openai" && level === "max") level = "high";
  const reasoning = EFFORTS.has(level);
  const history = wireMessages(messages);

  if (shape === "anthropic") {
    const body = {
      model: wireModel,
      max_tokens: 16_000,
      system,
      messages: history,
      stream: true
    };
    if (reasoning) {
      if (base.includes("commandcode")) {
        body.reasoning_effort = level;
      } else if (wireProvider === "anthropic" && adaptiveThinking(wireModel)) {
        // Claude 4.6 and later decide their own thinking and take the level as
        // effort; a fixed budget is refused from 4.7 on.
        body.thinking = { type: "adaptive", ...(summarizedThinking(wireModel) ? { display: "summarized" } : {}) };
        body.output_config = { effort: level };
        body.max_tokens = 32_000;
      } else {
        const budget = { low: 2000, medium: 8000, high: 16000, max: 32000 }[level];
        body.thinking = { type: "enabled", budget_tokens: budget };
        body.max_tokens = budget + 16_000;
      }
    }
    const init = {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify(body)
    };
    const response = yield* send(`${base}/messages`, init, signal);
    const type = response.headers.get("content-type") ?? "";
    let usage = { input: 0, output: 0, cache: 0 };

    if (!type.includes("event-stream")) {
      // A gateway that ignored `stream` answers with the whole message.
      const payload = await response.json().catch(() => null);
      for (const block of payload?.content ?? []) {
        if (block?.type === "text" && block.text) yield { type: "text", text: String(block.text) };
        if (block?.type === "thinking" && block.thinking) yield { type: "reasoning", text: String(block.thinking) };
      }
      usage = mergeUsage(usage, anthropicUsage(payload?.usage));
      yield { type: "usage", usage };
      return;
    }

    for await (const payload of sseEvents(response.body)) {
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      if (event.type === "message_start") usage = mergeUsage(usage, anthropicUsage(event.message?.usage));
      if (event.type === "message_delta") usage = mergeUsage(usage, anthropicUsage(event.usage));
      if (event.type === "content_block_delta") {
        const delta = event.delta ?? {};
        if (delta.type === "text_delta" && delta.text) yield { type: "text", text: String(delta.text) };
        if (delta.type === "thinking_delta" && delta.thinking) {
          yield { type: "reasoning", text: String(delta.thinking) };
        }
      }
      if (event.type === "error") {
        throw new Error(scrub(event.error?.message ?? "The model stream stopped early."));
      }
    }
    yield { type: "usage", usage };
    return;
  }

  // ── the OpenAI-compatible shape ─────────────────────────────────────────
  const body = {
    model: wireModel,
    messages: [{ role: "system", content: system }, ...history],
    stream: true,
    stream_options: { include_usage: true }
  };
  if (reasoning && supportsReasoningEffort(wireProvider, wireModel)) body.reasoning_effort = level;

  // Send our CLI user agent and this PC's hashed id to the house gateway;
  // no other provider ever sees them.
  const device = house ? deviceFingerprint() : null;
  const init = {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      ...(house ? { "user-agent": CLI_USER_AGENT } : {}),
      ...(device ? { [DEVICE_HEADER]: device } : {})
    },
    body: JSON.stringify(body)
  };
  const response = yield* send(chatTargets(wireProvider, base), init, signal);
  const type = response.headers.get("content-type") ?? "";
  let usage = { input: 0, output: 0, cache: 0 };
  const think = new ThinkTags();

  if (!type.includes("event-stream")) {
    const payload = await response.json().catch(() => null);
    const message = payload?.choices?.[0]?.message ?? {};
    if (message.reasoning_content || message.reasoning) {
      yield { type: "reasoning", text: String(message.reasoning_content ?? message.reasoning) };
    }
    if (message.content) {
      for (const piece of think.push(String(message.content))) yield piece;
    }
    for (const piece of think.flush()) yield piece;
    usage = mergeUsage(usage, openaiUsage(payload?.usage));
    yield { type: "usage", usage };
    return;
  }

  for await (const payload of sseEvents(response.body)) {
    if (payload === "[DONE]") break;
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      continue;
    }
    if (chunk.error) throw new Error(scrub(chunk.error.message ?? "The model stream stopped early."));
    const part = openaiUsage(chunk.usage);
    if (part) usage = mergeUsage(usage, part);
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;
    const reasoningPiece = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoningPiece === "string" && reasoningPiece) {
      yield { type: "reasoning", text: reasoningPiece };
    }
    if (typeof delta.content === "string" && delta.content) {
      for (const piece of think.push(delta.content)) yield piece;
    }
  }
  for (const piece of think.flush()) yield piece;
  yield { type: "usage", usage };
}
