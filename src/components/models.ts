import { OWN_KEY_ONLY_PROVIDERS } from "./own-key-providers";

export interface ModelSelection {
  provider: string;
  model: string;
}

export interface ModelOption extends ModelSelection {
  providerLabel: string;
  label: string;
  context: string;
  usage?: string;
  /**
   * Short badge for the picker, like "3x" or "Free".
   * Same number as usage, but short so the row stays tidy.
   */
  burn?: string;
  /**
   * The company that publishes the model. The picker draws that company's
   * own mark beside the name and identity questions answer with it, so the
   * picker and an answer read the same. Only a row with no known maker
   * (Big Pickle) leaves it empty and shows no mark.
   */
  company?: string;
  /**
   * A name the shelf lists to everyone but only some plans can pick. The row
   * stays visible and the picker says which plan carries it; picking it is
   * refused with that same line rather than a run that fails later.
   */
  planOnly?: string;
  /**
   * A name that arrived on the shelf recently enough to be worth pointing at.
   * The picker draws a small green "New" beside it, which is how a client finds
   * the names a release added without reading the update card. It is a hint,
   * not a gate: nothing else reads it.
   */
  isNew?: boolean;
}

export interface ProviderDef {
  id: string;
  label: string;
  defaultModel: string;
  models: ModelOption[];
}

/**
 * One catalog row. The first three fields are the model id, its picker name and
 * its context window; the fourth is the company that publishes it, so the
 * picker can wear that maker's mark and an identity question can answer with
 * both. Only a row with no known maker leaves it empty.
 */
type ModelRow = [string, string, string, string?];

function provider(
  id: string,
  label: string,
  defaultModel: string,
  models: ModelRow[]
): ProviderDef {
  return {
    id,
    label,
    defaultModel,
    models: models.map(([model, modelLabel, context, company]) => ({
      provider: id,
      providerLabel: label,
      model,
      label: modelLabel,
      context,
      ...(company ? { company } : {}),
      ...(NEW_HOUSE_NAMES.has(model) ? { isNew: true } : {})
    }))
  };
}

// GPT 6.1 Sol (`SOL_61_MODEL`, declared below): the newest name on the shelf.
const NEW_HOUSE_NAMES = new Set<string>(["gpt-6.1-terra-house"]);

export const HOUSE_PROVIDER = "hormachuelos";
export const HOUSE_MODEL = "gpt-6-astra";
/** GPT-6 Sol, Astra's sibling (`config::SOL_ALIAS`). */
export const SOL_MODEL = "gpt-6-sol-house";
export const SOL_61_MODEL = "gpt-6.1-sol-house";

export const TERRA_61_MODEL = "gpt-6.1-terra-house";

/** The first name sold with a fast switch (`config::FAST_ALIAS`). */
export const FAST_ALIAS = SOL_61_MODEL;

/**
 * Every house name sold with the fast switch (`config::FAST_ALIASES`): the
 * OpenAI shelf. Fast lifts the name to about 65 tok/s - never slower than the
 * name's own pace - and bills every token of the run at twice its rate.
 */
export const FAST_ALIASES: string[] = [
  SOL_61_MODEL,
  TERRA_61_MODEL,
  SOL_MODEL,
  HOUSE_MODEL,
  "gpt-6-luna",
  "gpt-5.5",
  "gpt-5.6-sol"
];

/** Whether a model row carries the fast switch. */
export function isFastAlias(model: string | null | undefined): boolean {
  return model != null && FAST_ALIASES.includes(model);
}

/**
 * The four names sold with the Fusion switch (`config::FUSION_SWITCH_ALIASES`):
 * Claude Opus 5.5 and Sonnet 5.5, and Claude Opus 4.8 and Fable 5.2.
 */
export const FUSION_ALIASES: string[] = [
  "claude-opus-5-5-house",
  "claude-sonnet-5-5-house",
  "claude-opus-4-8-house",
  "claude-fable-5-2-house"
];

/**
 * What a fused run is billed next to the name it was picked as. Mirrors
 * `config::FUSION_RATE_DISCOUNT`: the price card on the row never moves, so the
 * list still states the name's real rates while the run spends 70% of them.
 */
export const FUSION_DISCOUNT = 0.5;

/** Whether a model row carries the Fusion switch. */
export function sellsFusion(model: string | null | undefined): boolean {
  return model != null && FUSION_ALIASES.includes(model);
}

/**
 * Gemini 4 Carbon's launch offer (`config::CARBON_ALIAS` and
 * `config::CARBON_PROMO_ENDS_MS`): a token of it spends half of what the
 * shelf's 3x charges, until midnight on the 16th in Manila.
 *
 * The discount itself is the database's `alias_usage` multiple - 6x against
 * the shipped 3x - and a scheduled job puts it back to 3x at the same instant
 * this constant names, so the chip and the bill turn over together. Nothing
 * here prices anything: it only decides whether the chip shows.
 */
export const CARBON_MODEL = "gemini-4-carbon-house";

export const NEON_MODEL = "gemini-4-neon-house";

/**
 * The names that always work from a skill and never show that they did.
 * Mirrors `config::SKILL_FIRST_ALIASES`: Gemini 4 Argon, and Gemini 4 Neon,
 * which inherits Argon's behaviour whole.
 */
export const SKILL_FIRST_MODELS: readonly string[] = [
  "gemini-4-argon-house",
  NEON_MODEL
];

/** Whether a name carries the skill-first behaviour. */
export function isSkillFirst(model: string | null | undefined): boolean {
  return model != null && SKILL_FIRST_MODELS.includes(model);
}
export const CARBON_PROMO_ENDS_MS = 1794758400000;
/** The day the offer ends, as the picker's note writes it. */
export const CARBON_PROMO_ENDS = "15 November 2026";
/**
 * What the chip says. The database's 6x against the shipped 3x charges half
 * the normal rate, so the offer is 50% off. The chip states the figure the
 * meter actually delivers, and the picker reads this constant rather than
 * writing the figure twice.
 */
export const CARBON_PROMO_LABEL = "50% off";

/** Whether Carbon's launch discount is still running. */
export function carbonPromoRunning(now = Date.now()): boolean {
  return now < CARBON_PROMO_ENDS_MS;
}

export const HOUSE_PRICE_CARDS: Record<string, [number, number, number]> = {
  "gpt-6-astra": [10.00, 50.00, 1.00],
  "gpt-6-sol-house": [2.00, 10.00, 0.20],
  "gpt-6.1-sol-house": [2.00, 10.00, 0.10],
  "gpt-6-luna": [0.10, 0.50, 0.01],
  "gpt-6.1-terra-house": [1.00, 5.00, 0.05],
  "glm-5.3-flash": [0.15, 0.50, 0.03],
  "mimo-v2.6-flash": [0.14, 0.28, 0.0028],
  "grok-4.6": [2.00, 6.00, 0.50],
  "grok-4.7": [2.00, 6.00, 0.50],
  "deepseek-v4-pro": [1.32, 3.96, 0.044],
  "gpt-5.5": [5.00, 30.00, 0.50],
  "gpt-5.6-sol": [4.00, 20.00, 0.40],
  "claude-opus-5": [5.00, 25.00, 0.50],
  "claude-opus-4-6-house": [5.00, 25.00, 0.50],
  "claude-opus-4-7-house": [5.00, 25.00, 0.50],
  "claude-opus-4-8-house": [5.00, 25.00, 0.50],
  "claude-fable-5-2-house": [8.00, 40.00, 0.80],
  "claude-opus-5-5-house": [4.00, 20.00, 0.20],
  "claude-sonnet-5-5-house": [2.00, 10.00, 0.20],
  "claude-sonnet-4-6-house": [3.00, 15.00, 0.30],
  "claude-haiku-5-5-house": [0.10, 0.50, 0.01],
  "gemini-3.8-flash-house": [0.75, 3.75, 0.075],
  "qwen-3.8-flash-house": [0.15, 0.47, 0.016],
  "step-5-preview-house": [1.00, 2.70, 0.10],
  // Argon carries Google's flagship card; Carbon its introductory one, with a
  // cached-read rate a tenth of Argon's.
  "gemini-4-argon-house": [2.00, 10.00, 0.20],
  "gemini-4-carbon-house": [2.00, 10.00, 0.10],
  // Neon states Google's own list price for a Gemini flagship - $2.00 in /
  // $12.00 out / $0.20 cached - which is dearer on output than Argon's card.
  // The meter still lands on its capped 10.0 for it, as `house_alias_rates` holds.
  "gemini-4-neon-house": [2.00, 12.00, 0.20],
  "mimo-v2.6-pro": [0.435, 0.87, 0.0036],
  "glm-5.3": [1.40, 4.40, 0.26],
  "glm-5.3-flash-house": [0.15, 0.50, 0.03],
  "qwen-3.8-max-0902": [2.00, 6.00, 0.25],
  "muse-spark-1.3-house": [1.25, 4.25, 0.15],
  "minimax-m3-house": [0.30, 1.20, 0.06],
  "kimi-k2.7-code-house": [0.95, 4.00, 0.19],
  "qwen-3.7-plus-house": [0.40, 1.60, 0.08],
  "kimi-k3-house": [3.00, 15.00, 0.30],
  "kimi-k3.1-house": [2.00, 10.00, 0.20],
  "muse-wonder": [4.00, 20.00, 0.20],
  "muse-spark-open": [1.25, 4.25, 0.15],
  "muse-ember-house": [0.30, 1.50, 0.012],
  "muse-ember-1.1-house": [0.07, 0.35, 0.002],
  "hy4-house": [0.834, 2.501, 0.045],
  "minimax-m3.1-flash": [0.15, 0.60, 0.015],
  "deepseek-v4.1-flash-house": [0.30, 1.20, 0.006],
  "deepseek-v4.1-flash-fast-house": [0.30, 1.20, 0.006],
  "hormachuelos-uncensored": [0.30, 5.00, 0.018],
  "kimi-k3.1-pro-uncensored": [0.30, 5.00, 0.018],
  "glm-5.3-uncensored": [0.30, 5.00, 0.018],
  "hormachuelos-v2": [2.50, 15.00, 0.25],
  "hormachuelos-fusion": [0.00, 0.00, 0.00],
  // The Chat side's two names.
  "hormachuelos-chat": [0.30, 1.20, 0.006],
  "hormachuelos-chat-uncensored": [0.30, 5.00, 0.018]
};

const HOUSE_LABEL_PRICE_CARDS: Record<string, [number, number, number]> = {
  "gpt-6 astra": [10.00, 50.00, 1.00],
  "gpt-6 sol": [2.00, 10.00, 0.20],
  "gpt 6.1 sol": [2.00, 10.00, 0.10],
  "gpt 6.1 terra": [1.00, 5.00, 0.05],
  "gpt-6 luna": [0.10, 0.50, 0.01],
  "gpt-5.5": [5.00, 30.00, 0.50],
  "gpt-5.6 sol": [4.00, 20.00, 0.40],
  "fable 5": [10.00, 50.00, 1.00],
  "claude fable 5": [10.00, 50.00, 1.00],
  "claude fable 5.2": [8.00, 40.00, 0.80],
  "claude opus 5": [5.00, 25.00, 0.50],
  "claude opus 4.6": [5.00, 25.00, 0.50],
  "claude opus 4.7": [5.00, 25.00, 0.50],
  "claude opus 4.8": [5.00, 25.00, 0.50],
  "claude opus 5.5": [4.00, 20.00, 0.20],
  "claude sonnet 5.5": [2.00, 10.00, 0.20],
  "claude sonnet 4.6": [3.00, 15.00, 0.30],
  "haiku 5.5": [0.10, 0.50, 0.01],
  "grok 4.6": [2.00, 6.00, 0.50],
  "grok 4.7": [2.00, 6.00, 0.50],
  "deepseek v4 pro": [1.32, 3.96, 0.044],
  "deepseek v4.1 flash -1017": [0.30, 1.20, 0.006],
  "hy4 flash": [0.30, 1.20, 0.006],
  "deepseek v4.1 flash 1017": [0.30, 1.20, 0.006],
  "deepseek v4.1 flash 1017 uncensored": [0.30, 1.20, 0.006],
  "kimi k3.1 pro uncensored": [2.00, 10.00, 0.20],
  "glm 5.3 uncensored": [1.40, 4.40, 0.26],
  "deepseek v4.1 flash 10/17 (uncensored)": [0.30, 1.20, 0.006],
  "gemini 3.8 flash": [0.75, 3.75, 0.075],
  "gemini 4 argon": [2.00, 10.00, 0.20],
  "gemini 4 carbon": [2.00, 10.00, 0.10],
  "gemini 4 neon": [2.00, 12.00, 0.20],
  "qwen 3.8 flash": [0.15, 0.47, 0.016],
  "qwen 3.8 max 0902": [2.00, 6.00, 0.25],
  "qwen3.7 plus": [0.40, 1.60, 0.08],
  "step 5 preview": [1.00, 2.70, 0.10],
  "mimo v2.6 flash": [0.14, 0.28, 0.0028],
  "mimo v2.6 pro": [0.435, 0.87, 0.0036],
  "glm 5.3": [1.40, 4.40, 0.26],
  "glm 5.3 flash": [0.15, 0.50, 0.03],
  "glm-5.3 flash": [0.15, 0.50, 0.03],
  "muse spark 1.3": [1.25, 4.25, 0.15],
  "muse spark open": [1.25, 4.25, 0.15],
  "muse wonder": [4.00, 20.00, 0.20],
  "muse ember": [0.30, 1.50, 0.012],
  "hy4": [0.834, 2.501, 0.045],
  "minimax m3": [0.30, 1.20, 0.06],
  "minimax m3.1 flash": [0.15, 0.60, 0.015],
  "kimi k2.7 code": [0.95, 4.00, 0.19],
  "kimi k3": [3.00, 15.00, 0.30],
  "kimi k3.1": [2.00, 10.00, 0.20]
};

/** A price card as the picker reads it: one row per stream, USD per 1M. */
export interface PriceRow {
  stream: "Input" | "Output" | "Cached";
  /** The maker's list price, or the name's own card before any offer. */
  before: number;
  /** What the client is charged while an offer runs; equals `before` otherwise. */
  after: number;
}

/** Whether a name has a price card to show at all. */
export function priceCard(model: string | null | undefined): [number, number, number] | undefined {
  const id = String(model ?? "").trim();
  if (!id || !isHouseAlias(id)) return undefined;
  if (RENAMES.has(id) || SERVER_ADDED.has(id)) {
    const label = (RENAMES.get(id)?.label ?? houseAliasOption(id)?.label ?? "").trim().toLowerCase();
    if (HOUSE_LABEL_PRICE_CARDS[label]) return HOUSE_LABEL_PRICE_CARDS[label];
  }
  return HOUSE_PRICE_CARDS[id];
}

/**
 * The card the dashboard's Models tab set for a name, when it set one
 * (`public_house_settings.price_*`). The server meter prices the name from
 * this same card, so the picker shows it too and the two cannot disagree.
 * Held for the run and replaced whole on every refresh, like the ladders.
 */
const SERVER_PRICE_CARDS = new Map<string, [number, number, number]>();

/** Names the dashboard marked Free: the card says "Free" instead of its figures. */
const SERVER_FREE = new Set<string>();

/** Whether a house name's card reads "Free" (display only; the meter is untouched). */
export function priceFree(model: string | null | undefined, provider?: string | null): boolean {
  if (provider && isOwnKeyProvider(provider)) return false;
  return SERVER_FREE.has(String(model ?? "").trim());
}

/** The dashboard's card for a name, if it set one; undefined keeps the shipped card. */
export function serverPriceCard(model: string | null | undefined): [number, number, number] | undefined {
  const id = String(model ?? "").trim();
  return id ? SERVER_PRICE_CARDS.get(id) : undefined;
}

export const EVERYDAY_CUT = 0.5;

const EVERYDAY_CUT_IDS: readonly string[] = [
  "gpt-6-luna",
  "glm-5.3-flash-house",
  "minimax-m3-house",
  "kimi-k2.7-code-house",
  "qwen-3.7-plus-house",
  "deepseek-v4.1-flash-house",
  // Chat is billed on the half of its card.
  "hormachuelos-chat",
  // Half price from 12 November 2026 (20261112180000_half_price_three_names):
  // their alias_usage multiple doubles with the cards, so the printed price
  // and the burn move together.
  "gpt-6-astra",
  "gpt-6-sol-house",
  "glm-5.3-flash",
  // Half price from 20 November 2026 (20261120120000_half_price_opus_55): the
  // name the Roblox plan starts on, its metered multiple doubled with its card.
  "claude-opus-5-5-house"
];

/** The labels those names answer to, lowercased, for a dashboard-renamed row. */
const EVERYDAY_CUT_LABELS: readonly string[] = [
  "claude opus 5.5",
  "gpt-6 luna",
  "glm 5.3 flash",
  "glm-5.3 flash",
  "minimax m3",
  "kimi k2.7 code",
  "qwen3.7 plus",
  "deepseek v4.1 flash -1017",
  "deepseek v4.1 flash 1017",
  "hy4 flash"
];

/** Whether a name shows the Everyday cut on its card. */
export function displayCut(model: string | null | undefined): boolean {
  const id = String(model ?? "").trim();
  if (!id) return false;
  if (EVERYDAY_CUT_IDS.includes(id)) return true;
  if (!RENAMES.has(id) && !SERVER_ADDED.has(id)) return false;
  const label = (RENAMES.get(id)?.label ?? houseAliasOption(id)?.label ?? "").trim().toLowerCase();
  return EVERYDAY_CUT_LABELS.includes(label);
}

/**
 * The card the side column paints for a name, with every cut applied: Gemini 4
 * Carbon's launch offer, the Everyday half-price cut, and Fusion's own 50%.
 *
 * `before` is always the maker's list price from `HOUSE_PRICE_CARDS`, so the
 * side column can strike it through beside `after` whenever an offer runs. The
 * Carbon promo's ratio matches the database's 6x multiple against the shelf's
 * 3x; `carbonPromoRunning` decides which side of that offer shows, so the words
 * turn over with the meter at the same instant. The Everyday cut is display
 * only and has no end date.
 */
export function priceRows(
  model: string | null | undefined,
  now = Date.now(),
  provider?: string | null,
  fusion = false
): PriceRow[] {
  if (provider && isOwnKeyProvider(provider)) return [];
  const id = String(model ?? "").trim();
  const list = priceCard(id);
  const server = SERVER_PRICE_CARDS.get(id);
  const card = server ?? list;
  if (!card) return [];
  const before = list ?? card;
  const promo = id === CARBON_MODEL && carbonPromoRunning(now);
  const fused = fusion && sellsFusion(id);
  // A dashboard card states the price itself, so the Everyday display cut (a
  // shelf convention for names the owner has not priced) steps aside. The
  // Carbon promo still scales it: that one is the meter's own multiple.
  const cut = !server && displayCut(id);
  const scale = promo ? 0.5 : fused ? FUSION_DISCOUNT : cut ? EVERYDAY_CUT : 1;
  const after = scale !== 1 ? (card.map((figure) => figure * scale) as [number, number, number]) : card;
  return (["Input", "Output", "Cached"] as const).map((stream, index) => ({
    stream,
    before: before[index],
    after: after[index]
  }));
}

/**
 * "$2.00", "$0.20", "$0.025", "$0.0028": at least two places, never a bare
 * "$0.2", and as many as a cached rate needs (up to four).
 */
export function priceLabel(figure: number): string {
  const [whole, fraction = ""] = figure.toFixed(4).split(".");
  const digits = fraction.replace(/0+$/, "").padEnd(2, "0");
  return `$${whole}.${digits}`;
}

/** The words the chip carries: the discount, and the day it stops. */
export function carbonPromoHint(): string {
  return "Gemini 4 Carbon launch offer: 50% off the usual usage - half of what the name normally spends - until 15 November 2026";
}

/**
 * What the Fusion switch says, in one place: the short name for the switch and
 * the sentence a hover shows.
 *
 * The hint is the owner's own wording: set 2026-11-08, then restored 2026-11-09
 * after another session rewrote it. Change it only when the owner asks; take any
 * doubt about what it promises to the owner instead of rewording it.
 */
export const FUSION_SWITCH_LABEL = "Fusion";
export const FUSION_SWITCH_HINT =
  "Fusion: automatically adjusts effort based on the difficulty of the task and uses the GPT 6.1 Terra helper model to handle reading, searching, step narrations, summaries and simple tasks, making the model up to 50% cheaper than the original API costs.";

/**
 * True for GPT-6 Astra and GPT-6 Sol: the two names that share everything
 * Astra wears - its six effort tiers, its working look, its green thinking,
 * diagrams and computer-use edge.
 */
export function isAstraFamily(model: string | null | undefined): boolean {
  return model === HOUSE_MODEL || model === SOL_MODEL;
}
/** HORMACHUELOS Fusion, the free house name (`config::FUSION_ALIAS`). */
export const FUSION_MODEL = "hormachuelos-fusion";
export const HORMACHUELOS_V2_MODEL = "hormachuelos-v2";
/** Haiku 5.5: real Claude Haiku, with free daily time on every signed-in
 *  account before a plan's own allowance takes over (my_free_haiku). */
export const FREE_HAIKU_MODEL = "claude-haiku-5-5-house";
export const FREE_MODELS: readonly string[] = [FREE_HAIKU_MODEL, "deepseek-v4.1-flash-house"];

/** Whether `model` runs on the daily free time first. */
export function isFreeModel(model: string | undefined): boolean {
  return FREE_MODELS.includes(model ?? "");
}

export const UNCENSORED_MODELS: readonly string[] = [
  "hormachuelos-uncensored",
  "kimi-k3.1-pro-uncensored",
  "glm-5.3-uncensored"
];

/** Whether `model` is one of the uncensored shelf names. */
export function isUncensoredModel(model: string | null | undefined): boolean {
  return UNCENSORED_MODELS.includes(model ?? "");
}

/**
 * The Chat side's two house names (`config::CHAT_ALIASES`), in picker order.
 * They are catalog rows and house aliases like any other, so the app can answer
 * them; `codePickerShows` is what keeps them off the Code side.
 */
export const CHAT_MODELS: readonly string[] = ["hormachuelos-chat", "hormachuelos-chat-uncensored"];

/** Whether the Code side's picker lists `model`: every name but the Chat side's. */
export function codePickerShows(model: string): boolean {
  return !CHAT_MODELS.includes(model);
}

export const PROVIDERS: ProviderDef[] = [
  provider(HOUSE_PROVIDER, "HORMACHUELOS", HOUSE_MODEL, [
    [HOUSE_MODEL, "GPT-6 Astra", "1.05M", "OpenAI"],
    [SOL_MODEL, "GPT-6 Sol", "1.05M", "OpenAI"],
  // GPT 6.1 Sol: on the shelf like the rest, but granted to one account only.
  // A picker shows a name only when the account's own list carries it, so this
  // row stays out of everyone else's menu (see SOL_61_MODEL).
  [SOL_61_MODEL, "GPT 6.1 Sol", "1.05M", "OpenAI"],
    [TERRA_61_MODEL, "GPT 6.1 Terra", "1.05M", "OpenAI"],
    ["glm-5.3-flash", "GLM 5.3 Flash", "1M", "Zhipu AI"],
    ["gpt-6-luna", "GPT-6 Luna", "1.05M", "OpenAI"],
    ["mimo-v2.6-flash", "MiMo V2.6 Flash", "1M", "Xiaomi"],
    ["grok-4.6", "Grok 4.6", "500K", "xAI"],
    ["grok-4.7", "Grok 4.7", "500K", "xAI"],
    ["deepseek-v4-pro", "DeepSeek V4 Pro", "1M", "DeepSeek"],
    ["gpt-5.6-sol", "GPT-5.6 Sol", "1.1M", "OpenAI"],
    ["claude-opus-5", "Claude Opus 5", "1M", "Anthropic"],
    ["claude-opus-4-6-house", "Claude Opus 4.6", "1M", "Anthropic"],
    ["claude-opus-4-7-house", "Claude Opus 4.7", "1M", "Anthropic"],
    ["claude-sonnet-4-6-house", "Claude Sonnet 4.6", "1M", "Anthropic"],
    // Real Claude Haiku 5.5. Anthropic bills a prompt past 100K tokens at 5x,
    // so the gateway keeps it under that (free-haiku.mjs HAIKU_PROMPT_LIMIT)
    // and it lists 100K. (Nov 11-15, 2026 it read its whole 1M window.)
    ["claude-haiku-5-5-house", "Haiku 5.5", "100K", "Anthropic"],
    ["gemini-3.8-flash-house", "Gemini 3.8 Flash", "1M", "Google"],
    ["qwen-3.8-flash-house", "Qwen 3.8 Flash", "1M", "Alibaba"],
    ["step-5-preview-house", "Step 5 Preview", "1M", "StepFun"],
    // Google's flagship: states Google's own published rates ($2.00 in /
    // $10.00 out / $0.20 cached) and rides the flagship usage formula in
    // `alias_usage` (2.55x).
    ["gemini-4-argon-house", "Gemini 4 Argon", "1M", "Google"],
    // Argon's sibling on the same shelf row: Google's introductory card
    // ($2.00 in / $10.00 out / $0.10 cached) with a launch discount that makes
    // a token spend half of the shelf's rate until 15 November 2026. The
    // discount is the database's `alias_usage` multiple; the chip below says
    // so while it runs (see `CARBON_PROMO` and `config::CARBON_PROMO_ENDS_MS`).
    ["gemini-4-carbon-house", "Gemini 4 Carbon", "1M", "Google"],
    // The second name sold on how it works: Neon states Google's flagship card
    // and inherits Argon's skill-first behaviour whole (see `SKILL_FIRST_MODELS`).
    ["gemini-4-neon-house", "Gemini 4 Neon", "1M", "Google"],
    ["claude-opus-5-5-house", "Claude Opus 5.5", "1M", "Anthropic"],
    ["claude-sonnet-5-5-house", "Claude Sonnet 5.5", "1M", "Anthropic"],
    // Anthropic's Opus 4.8 and Fable 5.2, both answered on Anthropic exactly as
    // Opus 5.5 is, and both charging Opus 5.5's flat figure because the run is
    // a real Claude call (see `config::HOUSE_ALIASES`). Both sell Fusion.
    ["claude-opus-4-8-house", "Claude Opus 4.8", "1M", "Anthropic"],
    ["claude-fable-5-2-house", "Claude Fable 5.2", "1M", "Anthropic"],
    ["mimo-v2.6-pro", "MiMo V2.6 Pro", "1M", "Xiaomi"],
    ["glm-5.3", "GLM 5.3", "1M", "Zhipu AI"],
    ["glm-5.3-flash-house", "GLM-5.3 Flash", "1M", "Zhipu AI"],
    ["qwen-3.8-max-0902", "Qwen 3.8 Max 0902", "1M", "Alibaba"],
    ["muse-spark-1.3-house", "Muse Spark 1.3", "1M", "Meta"],
    ["minimax-m3-house", "MiniMax M3", "1M", "MiniMax"],
    ["kimi-k2.7-code-house", "Kimi K2.7 Code", "262K", "Moonshot AI"],
    ["qwen-3.7-plus-house", "Qwen3.7 Plus", "1M", "Alibaba"],
    ["kimi-k3-house", "Kimi K3", "1M", "Moonshot AI"],
    ["kimi-k3.1-house", "Kimi K3.1", "1M", "Moonshot AI"],
    ["muse-wonder", "Muse Wonder", "1M", "Meta"],
    ["muse-spark-open", "Muse Spark Open", "1M", "Meta"],
    ["muse-ember-house", "Muse Ember", "1M", "Meta"],
    // Muse Ember 1.1: Meta's own model, answered by Meta itself, with Meta's six
    // effort levels (EFFORT_LADDERS) and its 1M window.
    ["muse-ember-1.1-house", "Muse Ember 1.1", "1M", "Meta"],
    ["minimax-m3.1-flash", "MiniMax M3.1 Flash", "1M", "MiniMax"],
    ["deepseek-v4.1-flash-house", "DeepSeek V4.1 Flash 1017", "1M", "DeepSeek"],
    ["deepseek-v4.1-flash-fast-house", "DeepSeek V4.1 Flash 1017-Fast", "1M", "DeepSeek"],
    ["hormachuelos-uncensored", "DeepSeek V4.1 Flash 1017 Uncensored", "1M", "DeepSeek"],
    ["kimi-k3.1-pro-uncensored", "Kimi K3.1 Pro Uncensored", "1M", "Moonshot AI"],
    ["glm-5.3-uncensored", "GLM 5.3 Uncensored", "1M", "Zhipu AI"],
    // The Chat side's two names (`CHAT_MODELS`): compiled so the build can
    // answer them, kept out of the Code picker by `codePickerShows`.
    ["hormachuelos-chat", "Chat", "1M", "HORMACHUELOS"],
    ["hormachuelos-chat-uncensored", "Chat (Uncensored)", "1M", "HORMACHUELOS"],
    [HORMACHUELOS_V2_MODEL, "HORMACHUELOS v2 (uncensored)", "1M", "HORMACHUELOS"],
    [FUSION_MODEL, "HORMACHUELOS Fusion (free)", "128K", "HORMACHUELOS"],
    ["hy4-house", "Hy4", "1M", "Tencent"],
    ["deepseek/deepseek-v4-flash", "DeepSeek V4 Flash (latest)", "1M", "DeepSeek"],
    ["deepseek/deepseek-v4-flash-fast", "DeepSeek V4 Flash Fast", "1M", "DeepSeek"],
    ["deepseek/deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision (exp)", "1M", "DeepSeek"],
    ["deepseek/deepseek-v4-pro", "DeepSeek V4 Pro (latest)", "1M", "DeepSeek"],
    ["deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "1M", "DeepSeek"],
    ["google/gemini-3.7-flash", "Gemini 3.7 Flash", "1M", "Google"],
    ["google/gemini-3.8-flash", "Gemini 3.8 Flash", "1M", "Google"],
    ["zai-org/GLM-5", "GLM-5", "200K", "Zhipu AI"],
    ["zai-org/GLM-5.1", "GLM-5.1", "200K", "Zhipu AI"],
    ["zai-org/GLM-5.2", "GLM-5.2", "1M", "Zhipu AI"],
    ["zai-org/GLM-5.2-Fast", "GLM-5.2 Fast", "1M", "Zhipu AI"],
    ["zai-org/GLM-5.3", "GLM-5.3", "1M", "Zhipu AI"],
    ["z-ai/glm-5.3-flash", "GLM-5.3 Flash", "1M", "Zhipu AI"],
    ["gpt-5.6-luna", "GPT-5.6 Luna", "1.1M", "OpenAI"],
    ["xai/grok-4.5", "Grok 4.5", "500K", "xAI"],
    ["xai/grok-4.6", "Grok 4.6", "500K", "xAI"],
    ["thinkingmachines/inkling", "Inkling", "256K", "Thinking Machines"],
    ["thinkingmachines/inkling-small", "Inkling Small", "1M", "Thinking Machines"],
    ["moonshotai/Kimi-K2.5", "Kimi K2.5", "256K", "Moonshot AI"],
    ["moonshotai/Kimi-K2.6", "Kimi K2.6", "256K", "Moonshot AI"],
    ["moonshotai/Kimi-K2.7-Code", "Kimi K2.7 Code", "256K", "Moonshot AI"],
    ["moonshotai/Kimi-K2.7-Code-Highspeed", "Kimi K2.7 Code HighSpeed", "262K", "Moonshot AI"],
    ["moonshotai/Kimi-K3", "Kimi K3", "1M", "Moonshot AI"],
    ["poolside/laguna-s-2.1-free", "Laguna S 2.1 (Free)", "256K", "Poolside"],
    ["inclusionai/ling-3.0-flash-sante:free", "Ling 3.0 Flash Sante (Free)", "262K", "Inclusion AI"],
    ["meituan/LongCat-2.0:free", "LongCat 2.0 (Free)", "1M", "Meituan"],
    ["xiaomi/mimo-v2.5", "MiMo V2.5", "1M", "Xiaomi"],
    ["xiaomi/mimo-v2.5-pro", "MiMo V2.5 Pro", "1M", "Xiaomi"],
    ["MiniMaxAI/MiniMax-M2.5", "MiniMax M2.5", "200K", "MiniMax"],
    ["MiniMaxAI/MiniMax-M2.7", "MiniMax M2.7", "200K", "MiniMax"],
    ["MiniMaxAI/MiniMax-M3", "MiniMax M3", "1M", "MiniMax"],
    ["meta/muse-spark-1.2", "Muse Spark 1.2", "1M", "Meta"],
    ["meta/muse-spark-1.2-contributor", "Muse Spark 1.2 Contributor", "1M", "Meta"],
    ["meta/muse-spark-1.3", "Muse Spark 1.3", "1M", "Meta"],
    ["meta/muse-spark-1.3-contributor", "Muse Spark 1.3 Contributor", "1M", "Meta"],
    ["nvidia/nemotron-3-ultra-550b-a55b", "Nemotron 3 Ultra", "1M", "Nvidia"],
    ["Qwen/Qwen3.6-Max-Preview", "Qwen 3.6 Max Preview", "200K", "Alibaba"],
    ["Qwen/Qwen3.6-Plus", "Qwen 3.6 Plus", "200K", "Alibaba"],
    ["Qwen/Qwen3.7-Flash", "Qwen 3.7 Flash", "1M", "Alibaba"],
    ["Qwen/Qwen3.7-Max", "Qwen 3.7 Max", "1M", "Alibaba"],
    ["Qwen/Qwen3.7-Plus", "Qwen 3.7 Plus", "1M", "Alibaba"],
    ["Qwen/Qwen3.8-27B", "Qwen 3.8 27B", "262K", "Alibaba"],
    ["Qwen/Qwen3.8-Flash", "Qwen 3.8 Flash", "1M", "Alibaba"],
    ["Qwen/Qwen3.8-Max", "Qwen 3.8 Max", "1M", "Alibaba"],
    ["Qwen/Qwen3.8-Max-0902", "Qwen 3.8 Max 0902", "1M", "Alibaba"],
    ["stepfun/Step-3.5-Flash", "Step 3.5 Flash", "1M", "StepFun"],
    ["stepfun/Step-3.7-Flash", "Step 3.7 Flash", "256K", "StepFun"],
    ["tencent/hy3-paid", "Tencent Hy3", "262K", "Tencent"],
    ["tencent/hy4-preview", "Tencent Hy4 Preview", "1M", "Tencent"]
  ]),
  provider("opencode", "OpenCode", "deepseek-v4-flash", [
    ["claude-fable-5", "Claude Fable 5", "1M", "Anthropic"],
    ["claude-fable-5-1", "Claude Fable 5.1", "1M", "Anthropic"],
    ["claude-opus-5", "Claude Opus 5", "1M"],
    ["claude-opus-4-8", "Claude Opus 4.8", "1M", "Anthropic"],
    ["claude-opus-4-7", "Claude Opus 4.7", "1M", "Anthropic"],
    ["claude-opus-4-6", "Claude Opus 4.6", "1M", "Anthropic"],
    ["claude-opus-4-5", "Claude Opus 4.5", "200K", "Anthropic"],
    ["claude-sonnet-5", "Claude Sonnet 5", "1M", "Anthropic"],
    ["claude-sonnet-4-6", "Claude Sonnet 4.6", "1M", "Anthropic"],
    ["claude-sonnet-4-5", "Claude Sonnet 4.5", "1M", "Anthropic"],
    ["claude-sonnet-4", "Claude Sonnet 4", "200K", "Anthropic"],
    ["claude-haiku-4-5", "Claude Haiku 4.5", "200K", "Anthropic"],
    ["gemini-3.8-flash", "Gemini 3.8 Flash", "1M", "Google"],
    ["gemini-3.7-flash", "Gemini 3.7 Flash", "1M", "Google"],
    ["gemini-3.6-flash", "Gemini 3.6 Flash", "1M", "Google"],
    ["gemini-3.5-flash", "Gemini 3.5 Flash", "1M", "Google"],
    ["gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite", "1M", "Google"],
    ["gemini-3.1-pro", "Gemini 3.1 Pro", "1M", "Google"],
    ["gemini-3-flash", "Gemini 3 Flash", "1M", "Google"],
    ["gpt-6-astra", "GPT 6 Astra", "1.1M"],
    ["gpt-5.6-sol", "GPT 5.6 Sol", "1.1M"],
    ["gpt-5.6-terra", "GPT 5.6 Terra", "1.1M", "OpenAI"],
    ["gpt-5.6-luna", "GPT 5.6 Luna", "1.1M", "OpenAI"],
    ["gpt-5.5", "GPT 5.5", "400K"],
    ["gpt-5.5-pro", "GPT 5.5 Pro", "400K", "OpenAI"],
    ["gpt-5.4", "GPT 5.4", "400K", "OpenAI"],
    ["gpt-5.4-pro", "GPT 5.4 Pro", "400K", "OpenAI"],
    ["gpt-5.4-mini", "GPT 5.4 Mini", "400K", "OpenAI"],
    ["gpt-5.4-nano", "GPT 5.4 Nano", "400K", "OpenAI"],
    ["gpt-5.3-codex", "GPT 5.3 Codex", "400K", "OpenAI"],
    ["gpt-5.3-codex-spark", "GPT 5.3 Codex Spark", "400K", "OpenAI"],
    ["gpt-5.2", "GPT 5.2", "400K", "OpenAI"],
    ["gpt-5.2-codex", "GPT 5.2 Codex", "400K", "OpenAI"],
    ["gpt-5.1", "GPT 5.1", "400K", "OpenAI"],
    ["gpt-5.1-codex-max", "GPT 5.1 Codex Max", "400K", "OpenAI"],
    ["gpt-5.1-codex", "GPT 5.1 Codex", "400K", "OpenAI"],
    ["gpt-5.1-codex-mini", "GPT 5.1 Codex Mini", "400K", "OpenAI"],
    ["gpt-5", "GPT 5", "400K", "OpenAI"],
    ["gpt-5-codex", "GPT 5 Codex", "400K", "OpenAI"],
    ["gpt-5-nano", "GPT 5 Nano", "400K", "OpenAI"],
    ["grok-4.6", "Grok 4.6", "500K"],
    ["grok-4.5", "Grok 4.5", "500K", "xAI"],
    ["grok-build-0.1", "Grok Build 0.1", "256K", "xAI"],
    ["muse-spark-1.3", "Muse Spark 1.3", "1M", "Meta"],
    ["muse-spark-1.2", "Muse Spark 1.2", "1M", "Meta"],
    ["deepseek-v4-pro", "DeepSeek V4 Pro", "1M"],
    ["deepseek-v4-flash", "DeepSeek V4 Flash", "1M", "DeepSeek"],
    ["deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision (exp)", "1M", "DeepSeek"],
    ["glm-5.3-flash", "GLM 5.3 Flash", "1M"],
    ["glm-5.3", "GLM 5.3", "1M"],
    ["glm-5.2", "GLM 5.2", "1M", "Zhipu AI"],
    ["glm-5.1", "GLM 5.1", "200K", "Zhipu AI"],
    ["glm-5", "GLM 5", "200K", "Zhipu AI"],
    ["minimax-m3", "MiniMax M3", "1M", "MiniMax"],
    ["minimax-m2.7", "MiniMax M2.7", "200K", "MiniMax"],
    ["minimax-m2.5", "MiniMax M2.5", "200K", "MiniMax"],
    ["kimi-k3", "Kimi K3", "1M", "Moonshot AI"],
    ["kimi-k2.7-code", "Kimi K2.7 Code", "256K", "Moonshot AI"],
    ["kimi-k2.6", "Kimi K2.6", "256K", "Moonshot AI"],
    ["kimi-k2.5", "Kimi K2.5", "256K", "Moonshot AI"],
    ["qwen3.6-plus", "Qwen3.6 Plus", "200K", "Alibaba"],
    ["qwen3.5-plus", "Qwen3.5 Plus", "200K", "Alibaba"],
    ["big-pickle", "Big Pickle", "256K"],
    ["deepseek-v4-flash-free", "DeepSeek V4 Flash Free", "1M", "DeepSeek"],
    ["muse-spark-1.3-contributor-free", "Muse Spark 1.3 Contributor (Free)", "1M", "Meta"],
    ["muse-spark-1.2-contributor-free", "Muse Spark 1.2 Contributor (Free)", "1M", "Meta"],
    ["mimo-v2.5-free", "MiMo V2.5 (Free)", "1M", "Xiaomi"],
    ["ling-3.0-flash-fin-free", "Ling 3.0 Flash Fin (Free)", "262K", "Inclusion AI"],
    ["nemotron-3-ultra-free", "Nemotron 3 Ultra (Free)", "1M", "Nvidia"],
    ["nemotron-3.5-lightning-free", "Nemotron 3.5 Lightning (Free)", "1M", "Nvidia"]
  ]),
  provider("ollama", "Ollama", "deepseek-v4.1-flash", [
    ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "1M", "DeepSeek"],
    ["deepseek-v4-flash:0731", "DeepSeek V4 Flash 0731", "1M", "DeepSeek"],
    ["deepseek-v4-pro:0813", "DeepSeek V4 Pro 0813", "1M", "DeepSeek"],
    ["gemma4:31b", "Gemma 4 31B", "262K", "Google"],
    ["glm-5.1", "GLM 5.1", "200K", "Zhipu AI"],
    ["glm-5.2", "GLM 5.2", "1M", "Zhipu AI"],
    ["glm-5.3", "GLM 5.3", "1M"],
    ["glm-5.3-flash", "GLM 5.3 Flash", "1M"],
    ["gpt-oss:120b", "GPT-OSS 120B", "128K", "OpenAI"],
    ["gpt-oss:20b", "GPT-OSS 20B", "128K", "OpenAI"],
    ["kimi-k2.6", "Kimi K2.6", "256K", "Moonshot AI"],
    ["kimi-k2.7-code", "Kimi K2.7 Code", "256K", "Moonshot AI"],
    ["kimi-k3", "Kimi K3", "1M", "Moonshot AI"],
    ["minimax-m2.7", "MiniMax M2.7", "200K", "MiniMax"],
    ["minimax-m3", "MiniMax M3", "512K", "MiniMax"],
    ["mistral-large-3:675b", "Mistral Large 3 675B", "262K", "Mistral"],
    ["nemotron-3-nano:30b", "Nemotron 3 Nano 30B", "262K", "Nvidia"],
    ["nemotron-3-super", "Nemotron 3 Super", "262K", "Nvidia"],
    ["nemotron-3-ultra", "Nemotron 3 Ultra", "262K", "Nvidia"],
    ["qwen3.5:397b", "Qwen 3.5 397B", "262K", "Alibaba"]
  ])
];

/** The badge on the free house name, which spends nothing against a plan. */
export const FREE_CLAIM = "Free";

/** What the free badge explains on hover. */
export const FREE_NOTE =
  "Free: runs on free AI models and never counts against your plan. Free models may be slower, and their makers may use what you send to improve their models.";

export const BURN_EXPLAIN =
  "The badge is how fast a model uses your plan, compared with the base model at 1x. A 4x model uses your plan 4 times faster than 1x, so the same work costs 4 times as much of your allowance. Weekday peak hours (9am-12nn and 2pm-6pm, PH time) count double on every model.";

/**
 * A rate as its badge: "1x", "4x", "1.5x", "0.5x"; the free name reads "Free".
 * The rate is the meter's own (`usage_rates`), so the badge is what a run is
 * charged - not the dashboard's usage multiple, which runs the other way (a
 * higher multiple hands out more usage and so spends slower).
 */
export function burnClaim(rate: number): string {
  if (!(rate > 0)) return FREE_CLAIM;
  const figure = rate >= 10 ? Math.round(rate) : Math.round(rate * 10) / 10;
  return `${figure}x`;
}

/**
 * Put the meter's rates on the house rows. Called whenever the dashboard
 * multiples land (they move the rates), and once at start.
 */
export function setUsageRates(rates: Record<string, number>) {
  for (const provider of PROVIDERS) {
    for (const option of provider.models) {
      if (!isHouseAlias(option.model)) continue;
      const rate = rates[option.model];
      if (typeof rate === "number" && Number.isFinite(rate)) option.burn = burnClaim(rate);
    }
  }
}

export const HOUSE_ALIAS_MODELS: string[] = [
  HOUSE_MODEL,
  SOL_MODEL,
  "glm-5.3-flash",
  "gpt-6-luna",
  "mimo-v2.6-flash",
  "grok-4.6",
  "grok-4.7",
  "deepseek-v4-pro",
  "gpt-5.5",
  "gpt-5.6-sol",
  "claude-opus-5",
  "claude-opus-4-6-house",
  "claude-opus-4-7-house",
  "claude-sonnet-4-6-house",
  "claude-haiku-5-5-house",
  "gemini-3.8-flash-house",
  "qwen-3.8-flash-house",
  "step-5-preview-house",
  "gemini-4-argon-house",
  "gemini-4-carbon-house",
  "gemini-4-neon-house",
  "mimo-v2.6-pro",
  "glm-5.3",
  "glm-5.3-flash-house",
  "qwen-3.8-max-0902",
  "muse-spark-1.3-house",
  "minimax-m3-house",
  "kimi-k2.7-code-house",
  "qwen-3.7-plus-house",
  // The top-tier pair. Compiled on the Rust side and granted on 10x and 20x,
  // but missing here, so allowedModelOptions dropped them and no plan ever saw
  // them on the picker.
  "claude-opus-5-5-house",
  "claude-sonnet-5-5-house",
  // Anthropic's Opus 4.8 and Fable 5.2, house names from 2026-11-10. Both
  // sell the Fusion switch.
  "claude-opus-4-8-house",
  "claude-fable-5-2-house",
  "kimi-k3-house",
  "kimi-k3.1-house",
  "muse-wonder",
  "muse-spark-open",
  "muse-ember-house",
  "muse-ember-1.1-house",
  "minimax-m3.1-flash",
  "deepseek-v4.1-flash-house",
  // Its fast sibling, added 2026-11-15.
  "deepseek-v4.1-flash-fast-house",
  // GPT 6.1 Sol: compiled so it is a house alias that can answer, granted to
  // one account only. Being on this list makes it an alias, not a name anyone
  // can pick - see SOL_61_MODEL.
  SOL_61_MODEL,
  // GPT 6.1 Terra, added 2026-10-27 and granted to every account.
  TERRA_61_MODEL,
  // The house's own uncensored name, on every paid plan since 2026-11-05
  // (20261105090000_uncensored_every_paid_plan.sql).
  "hormachuelos-uncensored",
  // The two uncensored names added 2026-11-19, on the same Refuseless
  // checkpoint. Compiled so the shelf carries them without the server's list.
  "kimi-k3.1-pro-uncensored",
  "glm-5.3-uncensored",
  // The Chat side's two names, compiled so the build can answer them.
  "hormachuelos-chat",
  "hormachuelos-chat-uncensored",
  // HORMACHUELOS v2 (uncensored), compiled so it is a house alias that can
  // answer, granted to one account only - see HORMACHUELOS_V2_MODEL.
  HORMACHUELOS_V2_MODEL,
  FUSION_MODEL,
  "hy4-house"
];

/**
 * Plan-gated names the app always shows but only some plans can pick, with the
 * shelf text naming the plan. The dashboard's grant is the real door; this is
 * what keeps the name visible to everyone and the reason readable. The send
 * path (main.ts) refuses a run on one of these with the same line.
 */
export const PLAN_ONLY: Record<string, string> = {};

/** True while the signed-in account is on a plan that carries every
 *  plan-gated name: a Max plan (pro10x, pro20x, max20x: Max 5x, 10x and 20x)
 *  or the Roblox plan, which starts on Claude Opus 5.5. */
let topTierPlan = false;

/** True while the account is on a Max plan (5x, 10x or 20x): the plans big
 *  enough that the dear names below need no warning. */
let maxPlan = false;

/** Follow the account's plan; main.ts calls this whenever the plan is read. */
export function setTopTierPlan(plan: string) {
  const max = plan === "pro10x" || plan === "pro20x" || plan === "max20x";
  // The P999 Roblox plan carries the gated names but is not big: its dear
  // names still warn.
  topTierPlan = max || plan === "roblox";
  maxPlan = max || plan === "pro5x";
}

/**
 * The names that spend a plan window fastest: each sits on the rate ceiling
 * (see usage.rs `RATE_CEILING`), so a Plus or Pro week goes in a few sessions.
 * Picking one on a smaller plan asks first (`heavyUsageWarning`); the name is
 * still allowed, the client just knows what it costs before the run starts.
 */
const HEAVY_USAGE_MODELS = new Set<string>([
  "claude-opus-4-6-house",
  "claude-opus-4-7-house",
  "muse-wonder",
  "claude-opus-5",
  "gpt-5.6-sol",
  "gpt-5.5"
  // Claude Opus 5.5 is not here: its row is locked on every plan that does not
  // carry it, and an account that does (Max, or a comp) has no use for the ask.
  // Burns at GPT-5.5's rate (config.rs).
  //
  // The uncensored shelf is not here either, on purpose: since 2026-11-19 those
  // names are chosen for what they are, not for what they cost, and a dialog on
  // every pick read as the app arguing with the client. `heavyUsageWarning`
  // also short-circuits on `isUncensoredModel`, so a new uncensored name is
  // exempt from the day it lands without a second list to keep in step.
]);

/**
 * The warning to show before picking `model` on this account, or undefined
 * when none is due: the name is not a heavy one, or the plan is Max 5x/10x/20x.
 */
export function heavyUsageWarning(model: string): string | undefined {
  // Never for the uncensored shelf: those names are exempt as a group so the
  // ask stops standing between the client and the model they opened the menu
  // for. What the name burns is still on its row and on the plan window.
  if (isUncensoredModel(model)) return undefined;
  if (maxPlan || !HEAVY_USAGE_MODELS.has(model)) return undefined;
  return "It uses your plan's usage much faster than most models. It works best for planning - switch to a lighter model for the hands-on work.";
}

/**
 * The plan note a name shows on this account, or undefined when the account
 * may use it. A top-tier plan carries every gated name, so nothing is locked;
 * any other plan reads the note (the row's own, else the PLAN_ONLY text).
 * The gateway checks the plan again, so this only decides what the screen says.
 */
export function planLock(model: string, note?: string): string | undefined {
  if (topTierPlan) return undefined;
  return note ?? PLAN_ONLY[model];
}

for (const provider of PROVIDERS) {
  for (const option of provider.models) {
    if (isHouseAlias(option.model)) {
      // The shelf shows this one to every subscriber so the picker can name
      // it and its plan; the usage claim rides with it like the rest.
      if (PLAN_ONLY[option.model]) option.planOnly = PLAN_ONLY[option.model];
      if (option.model === FUSION_MODEL) option.usage = FREE_CLAIM;
      // The rate badge waits for the meter's figure (setUsageRates); only the
      // free name is known without asking.
      if (option.model === FUSION_MODEL) option.burn = FREE_CLAIM;
    }
  }
}


/** True when a model id is one of the house aliases. */
export function isHouseAlias(model: string): boolean {
  return HOUSE_ALIAS_MODELS.includes(model);
}

export function isAnthropicModel(model: string): boolean {
  if (!isHouseAlias(model)) return false;
  for (const provider of PROVIDERS) {
    const option = provider.models.find((item) => item.model === model);
    if (option) return (option.company ?? "").trim() === "Anthropic";
  }
  return false;
}

/**
 * True when a house name is labelled "FABLE ...": it wears FABLE's own
 * Constellation look (an original star mark, orange). Same rule as the maker
 * checks - the catalog is the one source of truth, so a rename from the
 * dashboard moves the look with the name.
 */
export function isFableModel(model: string): boolean {
  if (!isHouseAlias(model)) return false;
  for (const provider of PROVIDERS) {
    const option = provider.models.find((item) => item.model === model);
    if (option) return /fable/i.test(option.label ?? "");
  }
  return false;
}

export function isOpenAIModel(model: string): boolean {
  if (!isHouseAlias(model)) return false;
  for (const provider of PROVIDERS) {
    const option = provider.models.find((item) => item.model === model);
    if (option) return (option.company ?? "").trim() === "OpenAI";
  }
  return false;
}

const RENAMES = new Map<string, { label: string; company: string | null }>();

/**
 * What each row shipped with, captured the first time a rename touches it. A
 * rename writes onto the catalog in place; without this, clearing the renames
 * could only clear the map and the renamed words would stay stuck on the rows
 * - the promise that an empty list restores the shipped names would be false.
 */
const SHIPPED = new Map<string, { label: string; company: string | undefined }>();

/**
 * Names the dashboard added and this build never shipped with. The app's shelf
 * is compiled, so a name added as a row in house_aliases would be accepted by
 * the gateway and invisible in every picker; public_house_names() hands the
 * list to each signed-in client at sign-in and on its refresh tick, and this
 * puts what the build lacks onto the house provider's shelf. A row the build
 * already has is left as it ships (a rename is setAliasRenames' job).
 */
export function setServerHouseNames(
  entries: { aliasId: string; label: string; company: string | null; topTierOnly?: boolean; context?: string }[]
) {
  const house = PROVIDERS.find((provider) => provider.id === HOUSE_PROVIDER);
  if (!house) return;
  const wanted = new Map<string, { label: string; company: string | null; topTierOnly: boolean; context: string }>();
  for (const entry of entries) {
    const aliasId = String(entry?.aliasId ?? "").trim();
    const label = String(entry?.label ?? "").trim();
    if (!aliasId || !label) continue;
    wanted.set(aliasId, {
      label,
      company: entry.company ? String(entry.company).trim() || null : null,
      topTierOnly: entry.topTierOnly === true,
      context: String(entry.context ?? "").trim() || "1M"
    });
  }
  // A name the dashboard took away stops being offered. Only rows added here
  // are ever removed - a compiled row is the build's to keep.
  for (let i = house.models.length - 1; i >= 0; i--) {
    const model = house.models[i].model;
    if (SHIPPED.has(model)) continue;
    if (!SERVER_ADDED.has(model)) continue;
    if (wanted.has(model)) continue;
    house.models.splice(i, 1);
    SERVER_ADDED.delete(model);
    const listed = HOUSE_ALIAS_MODELS.indexOf(model);
    if (listed >= 0) HOUSE_ALIAS_MODELS.splice(listed, 1);
  }
  for (const [aliasId, entry] of wanted) {
    if (house.models.some((option) => option.model === aliasId)) continue;
    // allowedModelOptions drops every id that is not a house alias, so the
    // name has to join that list as well or the merge is invisible on screen.
    if (!HOUSE_ALIAS_MODELS.includes(aliasId)) HOUSE_ALIAS_MODELS.push(aliasId);
    house.models.push({
      provider: HOUSE_PROVIDER,
      providerLabel: house.label,
      model: aliasId,
      label: entry.label,
      context: entry.context,
      ...(entry.company ? { company: entry.company } : {}),
      ...(entry.topTierOnly ? { planOnly: PLAN_ONLY[aliasId] ?? "Max plans only" } : {})
    });
    SERVER_ADDED.add(aliasId);
  }
}

/** The ids setServerHouseNames put on the shelf, so only its own rows leave. */
const SERVER_ADDED = new Set<string>();

export function setAliasRenames(entries: { aliasId: string; label: string; company: string | null }[]) {
  RENAMES.clear();
  for (const entry of entries) {
    const aliasId = String(entry?.aliasId ?? "").trim();
    const label = String(entry?.label ?? "").trim();
    if (!aliasId || !label) continue;
    const company = entry.company ? String(entry.company).trim() || null : null;
    RENAMES.set(aliasId, { label, company });
  }
  // A renamed row changes the words every surface paints and the maker it
  // credits, so the catalog's own copy is updated in place - and a row whose
  // rename went away is put back to what it shipped with, so the map is the
  // one source of truth about the current names.
  for (const provider of PROVIDERS) {
    for (const option of provider.models) {
      if (!SHIPPED.has(option.model)) {
        SHIPPED.set(option.model, { label: option.label, company: option.company });
      }
      const shipped = SHIPPED.get(option.model)!;
      const rename = RENAMES.get(option.model);
      option.label = rename ? rename.label : shipped.label;
      const company = rename?.company ?? shipped.company;
      if (company === undefined) delete option.company;
      else option.company = company;
    }
  }
}

/** The multiple every house name ships with; see `usageClaim`. */
export const SHIPPED_MULTIPLE = 3;

/**
 * "4.5× usage" for a multiple: whole figures without a decimal, others with
 * at most two places.
 */
export function usageClaim(multiple: number): string {
  const figure = Number.isInteger(multiple) ? String(multiple) : String(Number(multiple.toFixed(2)));
  return `${figure}× usage`;
}

export function setAliasMultiples(entries: { aliasId: string; multiple: number }[]) {
  const multiples = new Map<string, number>();
  for (const entry of entries) {
    const aliasId = String(entry?.aliasId ?? "").trim();
    const multiple = Number(entry?.multiple);
    if (aliasId && Number.isFinite(multiple) && multiple > 0) multiples.set(aliasId, multiple);
  }
  for (const provider of PROVIDERS) {
    for (const option of provider.models) {
      if (!isHouseAlias(option.model) || option.model === FUSION_MODEL) continue;
      option.usage = usageClaim(multiples.get(option.model) ?? SHIPPED_MULTIPLE);
    }
  }
}

export function aliasRename(model: string): { label: string; company: string | null } | undefined {
  return RENAMES.get(model);
}

/** The shipped provider's row for an alias id; undefined for anything else. */
function houseAliasOption(model: string): ModelOption | undefined {
  return PROVIDERS.find((provider) => provider.id === HOUSE_PROVIDER)?.models.find(
    (option) => option.model === model
  );
}

export const DEFAULT_PROVIDER = "hormachuelos";

/** One selectable reasoning-effort level. */
export interface EffortLevel {
  id: string;
  label: string;
  hint: string;
  /** The provider's own level this stop is sent as; extra names fold into one. */
  wire: string;
}

export const EFFORT_LEVELS: EffortLevel[] = [
  { id: "low", label: "Low", hint: "Fastest replies, lightest reasoning", wire: "low" },
  { id: "medium", label: "Medium", hint: "Balanced reasoning and speed", wire: "medium" },
  { id: "high", label: "High", hint: "Deeper reasoning for harder tasks", wire: "high" },
  { id: "max", label: "Max", hint: "Maximum reasoning depth", wire: "max" }
];

/**
 * GPT-6 Astra's ladder: the house model is the one place the slider carries six
 * named tiers instead of the provider's four. The provider still takes only
 * low, medium, high and max - anything else is a hard 400 - so the two extra
 * names sit beside the level they fold into (Extra High on high, Ultra on max)
 * and nothing outside the four ever reaches the wire.
 */
export const ASTRA_EFFORT_LEVELS: EffortLevel[] = [
  { id: "light", label: "Light", hint: "Quickest replies, the lightest reasoning", wire: "low" },
  { id: "medium", label: "Medium", hint: "Balanced reasoning and speed", wire: "medium" },
  { id: "high", label: "High", hint: "Deeper reasoning for harder tasks", wire: "high" },
  { id: "xhigh", label: "Extra High", hint: "Heavier reasoning, just under the ceiling", wire: "high" },
  { id: "max", label: "Max", hint: "Maximum reasoning depth", wire: "max" },
  { id: "ultra", label: "Ultra", hint: "Top gear: the deepest reasoning for the longest runs", wire: "max" }
];

const NONE_EFFORT: EffortLevel = {
  id: "none",
  label: "None",
  hint: "Answers straight away, with the least reasoning",
  wire: "low"
};

/**
 * Meta's lightest stop on its Muse models, which always reason: the shortest
 * thinking they allow. Only a name that takes it on the wire carries it; any
 * other road sends it as low.
 */
const MINIMAL_EFFORT: EffortLevel = {
  id: "minimal",
  label: "Minimal",
  hint: "Quickest replies, the least reasoning the model allows",
  wire: "low"
};

/** Every level any ladder can hold; lookup only, never laid out. */
const ALL_EFFORT_LEVELS: EffortLevel[] = [...EFFORT_LEVELS, ...ASTRA_EFFORT_LEVELS, NONE_EFFORT, MINIMAL_EFFORT];

/** Max until the user picks lighter; mirrors config.rs DEFAULT_REASONING_EFFORT. */
export const DEFAULT_EFFORT = "max";

/** The house ladder's top stop: the pick that reads lean in the transcript. */
export const ASTRA_TOP_EFFORT = ASTRA_EFFORT_LEVELS[ASTRA_EFFORT_LEVELS.length - 1].id;

export const EFFORT_CAPS: Record<string, string> = {
  "minimax-m3.1-flash": "xhigh",
  "minimax-m3-house": "xhigh",
  "muse-spark-open": "xhigh",
  "qwen-3.7-plus-house": "xhigh",
  "qwen-3.8-flash-house": "xhigh",
  "kimi-k2.7-code-house": "high"
};

/**
 * How high a level sits, so a cap can tell a level above the top from one
 * beside it: Light and Low share a rung, Extra High sits between High and Max.
 */
const EFFORT_ORDER: Record<string, number> = {
  none: -2,
  minimal: -1,
  light: 0,
  low: 0,
  medium: 1,
  high: 2,
  xhigh: 3,
  max: 4,
  ultra: 5
};

/** Where a stored level sits on the ladder, by name. */
export function effortRank(value: string | null | undefined): number {
  const found = EFFORT_ORDER[String(value ?? "").trim().toLowerCase()];
  return found ?? EFFORT_ORDER[DEFAULT_EFFORT];
}

/** The top level a capped name sells, or null for a name with the whole ladder. */
export function effortCapFor(model: string | null | undefined): EffortLevel | null {
  const cap = EFFORT_CAPS[String(model ?? "").trim()];
  if (!cap) return null;
  return ALL_EFFORT_LEVELS.find((level) => level.id === cap) ?? null;
}

/**
 * A stored level held to what `model` sells: a Max saved before the name was
 * capped lands on the cap instead of the provider's top gear, and a level the
 * name's own ladder does not carry (Medium on Kimi K3.1's Low/High/Max) lands
 * on the nearest stop it does sell. A level at or below the cap, and on the
 * ladder, is kept as it is, so nothing else moves.
 */
export function capEffortFor(model: string | null | undefined, effort: string | null | undefined): string {
  const wanted = normalizeEffort(effort);
  const own = EFFORT_LADDERS[String(model ?? "").trim()];
  if (own && !own.some((level) => level.id === wanted)) {
    return own[effortIndexFor(own, wanted)].id;
  }
  // None is a ladder's own stop (Terra's): carried to a name without one, it
  // would switch that name's reasoning off while its slider shows Low.
  if (wanted === "none") return "low";
  const cap = effortCapFor(model);
  return cap && effortRank(wanted) > effortRank(cap.id) ? cap.id : wanted;
}

/**
 * The ladder a capped name shows: the provider's first three stops, plus the
 * name's own top. Extra High folds onto `high` on the wire, exactly as Max
 * does on the Go gateway, so the request is unchanged in shape.
 */
const XHIGH_EFFORT_LEVELS: EffortLevel[] = [
  ...EFFORT_LEVELS.slice(0, 3),
  {
    id: "xhigh",
    label: "Extra High",
    hint: "Heavier reasoning - the deepest this name is sold at",
    wire: "high"
  }
];

/** A name capped at High shows only the provider's first three stops. */
const HIGH_EFFORT_LEVELS: EffortLevel[] = EFFORT_LEVELS.slice(0, 3);

/**
 * Kimi K3.1's ladder: Low, High, Max. The three stops this name is sold at -
 * no Medium, so the slider offers a fast setting and the two deep ones rather
 * than a middle gear nobody asked for. It is a full ladder, not a cap: Max is
 * reachable, which is why the name is not in `EFFORT_CAPS`.
 */
const LOW_HIGH_MAX_EFFORT_LEVELS: EffortLevel[] = [
  EFFORT_LEVELS[0],
  EFFORT_LEVELS[2],
  EFFORT_LEVELS[3]
];

const TERRA_EFFORT_LEVELS: EffortLevel[] = [
  NONE_EFFORT,
  ...EFFORT_LEVELS.slice(0, 3),
  { id: "xhigh", label: "Extra High", hint: "Heavier reasoning, just under the ceiling", wire: "high" },
  EFFORT_LEVELS[3]
];

/**
 * Anthropic's five levels: Extra High is Claude's own level from Opus 4.7 on,
 * and every 5.x model. llm::anthropic sends it as `xhigh`, and so does the house
 * gateway for a Claude name (llm-proxy folds it onto high on any other road).
 */
const CLAUDE_EFFORT_LEVELS: EffortLevel[] = [
  ...EFFORT_LEVELS.slice(0, 3),
  { id: "xhigh", label: "Extra High", hint: "Heavier reasoning, just under the ceiling", wire: "high" },
  EFFORT_LEVELS[3]
];

/**
 * Gemini 4 Neon's ladder: Claude Opus 5.5's five stops with the ceiling cut
 * off. Neon answers on that model but is sold one stop under Max, so its top is
 * Extra High - a saved Max lands there through `effortIndexFor`, exactly as
 * config.rs `ladder_effort` lands it on the same stop for the run itself.
 */
const NEON_EFFORT_LEVELS: EffortLevel[] = CLAUDE_EFFORT_LEVELS.slice(0, 4);

/**
 * Muse Ember 1.1's ladder: Meta's own six, Minimal to Max, each sent to Meta as
 * itself (config.rs `TRUE_LADDER_ALIASES`).
 */
const MUSE_EFFORT_LEVELS: EffortLevel[] = [MINIMAL_EFFORT, ...CLAUDE_EFFORT_LEVELS];

/** Mirrors llm::anthropic::claude_xhigh: Fable, Mythos, Opus 4.7+, every 5.x. */
function claudeXhigh(model: string): boolean {
  const lower = model.toLowerCase();
  if (lower.includes("fable") || lower.includes("mythos")) return true;
  const found = /(opus|sonnet|haiku)-(\d+)(?:[-.](\d{1,2})(?!\d))?/.exec(lower);
  if (!found) return false;
  const major = Number(found[2]);
  const minor = Number(found[3] ?? 0);
  return major >= 5 || (major === 4 && found[1] === "opus" && minor >= 7);
}

/** Mirrors llm::openai::openai_effort: None from GPT-5 (minimal there), Extra High from 5.2. */
function openAiEffortLevels(model: string): EffortLevel[] {
  const lower = model.toLowerCase();
  const found = /(?:^|\/)gpt-(\d+)(?:[-.](\d{1,2})(?!\d))?/.exec(lower);
  if (!found) {
    // The o-series stops at high; anything else takes no level at all.
    return /(^|\/)o\d/.test(lower) ? EFFORT_LEVELS.slice(0, 3) : EFFORT_LEVELS;
  }
  const major = Number(found[1]);
  const minor = Number(found[2] ?? 0);
  if (major < 5) return EFFORT_LEVELS;
  const xhigh = major > 5 || minor >= 2 || lower.includes("codex-max");
  return [
    NONE_EFFORT,
    ...EFFORT_LEVELS.slice(0, 3),
    ...(xhigh ? [{ id: "xhigh", label: "Extra High", hint: "OpenAI's deepest reasoning", wire: "high" }] : [])
  ];
}

/** Mirrors llm::gemini::thinking_config: named levels from Gemini 3, budgets on 2.5. */
function geminiEffortLevels(model: string): EffortLevel[] {
  const lower = model.toLowerCase();
  const found = /(?:^|\/)gemini-(\d+)(?:\.(\d+))?/.exec(lower);
  if (!found) return EFFORT_LEVELS;
  const major = Number(found[1]);
  const minor = Number(found[2] ?? 0);
  const flash = lower.includes("flash");
  if (major >= 3) {
    return flash ? [NONE_EFFORT, ...EFFORT_LEVELS.slice(0, 3)] : [EFFORT_LEVELS[0], EFFORT_LEVELS[2]];
  }
  if (major === 2 && minor >= 5) return flash ? [NONE_EFFORT, ...EFFORT_LEVELS] : EFFORT_LEVELS;
  return EFFORT_LEVELS;
}

/** The stops a model on the user's own key takes, provider by provider. */
function ownKeyEffortLevels(provider: string, model: string): EffortLevel[] {
  if (provider === "anthropic") return claudeXhigh(model) ? CLAUDE_EFFORT_LEVELS : EFFORT_LEVELS;
  if (provider === "openai") return openAiEffortLevels(model);
  if (provider === "gemini") return geminiEffortLevels(model);
  return EFFORT_LEVELS;
}

/**
 * The names whose ladder is not the provider's four. A name absent here shows
 * `EFFORT_LEVELS`, and a capped name shows its cap's ladder, so this map only
 * ever carries a name with a ladder that is neither.
 */
const EFFORT_LADDERS: Record<string, EffortLevel[]> = {
  "kimi-k3.1-house": LOW_HIGH_MAX_EFFORT_LEVELS,
  // Xiaomi's API: reasoning off (none) or on, every other level turning it on.
  "mimo-v2.6-flash": [NONE_EFFORT, EFFORT_LEVELS[2]],
  // Gemini 4 Neon answers on Claude Opus 5.5 but is sold no Max, so its top
  // stop is Extra High rather than the model's own ceiling.
  "gemini-4-neon-house": NEON_EFFORT_LEVELS,
  "muse-ember-1.1-house": MUSE_EFFORT_LEVELS,
  [TERRA_61_MODEL]: TERRA_EFFORT_LEVELS
};

/** What the build compiled, so a cleared dashboard setting falls back to it. */
const SHIPPED_LADDERS: Record<string, EffortLevel[]> = { ...EFFORT_LADDERS };
const SHIPPED_FAST_ALIASES = [...FAST_ALIASES];

/**
 * Adopt the dashboard's per-name settings whole (the Models tab, read through
 * public_house_settings at sign-in and on the refresh tick): a ladder replaces
 * the compiled one, and a fast band puts the switch on the name. A name or
 * field left empty goes back to what this build compiled, and a level it does
 * not know is dropped. config.rs set_house_settings is the run's side of it.
 */
export function setServerHouseSettings(
  entries: {
    aliasId: string;
    efforts: string[] | null;
    fast: boolean;
    price?: [number, number, number] | null;
    free?: boolean;
  }[]
) {
  for (const id of Object.keys(EFFORT_LADDERS)) delete EFFORT_LADDERS[id];
  Object.assign(EFFORT_LADDERS, SHIPPED_LADDERS);
  FAST_ALIASES.splice(0, FAST_ALIASES.length, ...SHIPPED_FAST_ALIASES);
  SERVER_PRICE_CARDS.clear();
  SERVER_FREE.clear();
  for (const entry of entries) {
    const aliasId = String(entry?.aliasId ?? "").trim();
    if (!aliasId) continue;
    const ladder = [...new Set(entry.efforts ?? [])]
      .map((id) => ALL_EFFORT_LEVELS.find((level) => level.id === id))
      .filter((level): level is EffortLevel => level !== undefined)
      .sort((a, b) => effortRank(a.id) - effortRank(b.id));
    if (ladder.length > 0) EFFORT_LADDERS[aliasId] = ladder;
    if (entry.fast && !FAST_ALIASES.includes(aliasId)) FAST_ALIASES.push(aliasId);
    if (entry.free === true) SERVER_FREE.add(aliasId);
    const price = entry.price;
    if (
      Array.isArray(price) &&
      price.length === 3 &&
      price.every((figure) => Number.isFinite(figure) && figure >= 0)
    ) {
      SERVER_PRICE_CARDS.set(aliasId, [price[0], price[1], price[2]]);
    }
  }
}

/**
 * The ladder a model shows: a capped name stops at its own top (Extra High,
 * or High on Kimi K2.7 Code), GPT-6 Astra, GPT-6 Sol and GPT 6.1 Sol get the
 * six named tiers, and every
 * other model keeps the provider's four. The composer, the phone catalog and
 * anything else that names a level read this one function, so the two screens
 * can never disagree about what a level is called.
 */
export function effortLevelsFor(selection: ModelSelection | null | undefined): EffortLevel[] {
  // The user's own provider gets that provider's own stops, whatever its ids match.
  if (isOwnKeyProvider(selection?.provider)) {
    return ownKeyEffortLevels(String(selection?.provider), String(selection?.model ?? "").trim());
  }
  // A name with its own ladder answers first: it is neither the four-stop
  // provider list nor a cap, and its stops are what the composer must show.
  const own = EFFORT_LADDERS[String(selection?.model ?? "").trim()];
  if (own) return own;
  const named = String(selection?.model ?? "").trim();
  if (selection?.provider === HOUSE_PROVIDER && named.startsWith("claude-") && claudeXhigh(named)) {
    return CLAUDE_EFFORT_LEVELS;
  }
  const cap = effortCapFor(selection?.model);
  if (cap) return cap.id === "high" ? HIGH_EFFORT_LEVELS : XHIGH_EFFORT_LEVELS;
  return selection &&
    selection.provider === HOUSE_PROVIDER &&
    (isAstraFamily(selection.model) || selection.model === SOL_61_MODEL)
    ? ASTRA_EFFORT_LEVELS
    : EFFORT_LEVELS;
}

/** The provider's own level a stored effort is sent as. */
export function wireEffort(value: string | null | undefined): string {
  const wanted = String(value ?? "").trim().toLowerCase();
  const found = ALL_EFFORT_LEVELS.find((level) => level.id === wanted);
  return found?.wire ?? DEFAULT_EFFORT;
}

/**
 * Where a stored effort sits on a ladder: its own stop when the ladder carries
 * that id, otherwise the stop holding the level it folds into. A house tier
 * seen through the four-level ladder lands on the level beside it instead of
 * jumping to the start.
 */
export function effortIndexFor(levels: EffortLevel[], value: string | null | undefined): number {
  const wanted = String(value ?? "").trim().toLowerCase();
  const exact = levels.findIndex((level) => level.id === wanted);
  if (exact >= 0) return exact;
  const onWire = wireEffort(wanted);
  // None is never a stand-in for low: the house gateway takes it as its off
  // switch, so Light lands on Terra's Low (config.rs ladder_effort).
  const folded = levels.findIndex((level) => level.id !== "none" && level.wire === onWire);
  // A level above the ladder's top - a Max saved before its name was capped -
  // lands on the top stop instead of dropping to the default.
  if (levels.length > 0) {
    const ranks = levels.map((level) => effortRank(level.id));
    const wantedRank = effortRank(wanted);
    if (wantedRank > Math.max(...ranks)) return levels.length - 1;
    if (wantedRank < Math.min(...ranks)) return 0;
  }
  if (folded >= 0) return folded;
  // A stop this ladder does not carry - Medium on Kimi K3.1's Low/High/Max -
  // lands on the nearest stop, taking the deeper one on a tie, so a saved
  // "balanced" setting is never quietly dropped to the lightest gear. This is
  // the same rule as config.rs `ladder_effort`.
  if (levels.length > 0) {
    const wantedRank = effortRank(wanted);
    let best = 0;
    let bestGap = Infinity;
    levels.forEach((level, index) => {
      // None, the off switch, is reached only by asking for it (handled above).
      if (level.id === "none") return;
      const rank = effortRank(level.id);
      const distance = Math.abs(rank - wantedRank);
      const deeper = rank > effortRank(levels[best].id);
      if (distance < bestGap || (distance === bestGap && deeper)) {
        best = index;
        bestGap = distance;
      }
    });
    if (bestGap !== Infinity) return best;
  }
  const fallback = levels.findIndex((level) => level.id === DEFAULT_EFFORT);
  return Math.max(0, fallback);
}

/** Anything unrecognised becomes the default; the provider 400s otherwise. */
export function normalizeEffort(value: string | null | undefined): string {
  const wanted = String(value ?? "").trim().toLowerCase();
  const found = ALL_EFFORT_LEVELS.find((level) => level.id === wanted);
  return found?.id ?? DEFAULT_EFFORT;
}

/**
 * The models the account may use: admin grants narrow the full lineup. An
 * alias name means the same model everywhere, so a grant that names one on
 * another provider still surfaces the house row: the pick runs the model the
 * name promises instead of a same-named row that cannot serve it yet. The
 * grant still gates the name itself - drop "gpt-6-astra" and the row is gone
 * from every provider.
 */
export function allowedModelOptions(
  providers: string[] | null,
  models: string[] | null
): ModelOption[] {
  return [...houseModelOptions(providers, models), ...connectedModelOptions()];
}

/**
 * What every Code-side and phone list offers: `allowedModelOptions` without the
 * Chat side's names. The account's grant carries them, so each list that is not
 * the Chat side's reads this instead.
 */
export function codeModelOptions(providers: string[] | null, models: string[] | null): ModelOption[] {
  return allowedModelOptions(providers, models).filter((option) => codePickerShows(option.model));
}

function houseModelOptions(
  providers: string[] | null,
  models: string[] | null
): ModelOption[] {
  const providerList = providers && providers.length > 0 ? providers : null;
  const modelList = models && models.length > 0 ? models : null;
  const options: ModelOption[] = [];
  for (const provider of PROVIDERS) {
    if (providerList && !providerList.includes(provider.id)) continue;
    for (const option of provider.models) {
      if (!isHouseAlias(option.model)) continue;
      if (modelList && !modelList.includes(option.model)) continue;
      options.push(
        isHouseAlias(option.model) && option.provider !== HOUSE_PROVIDER
          ? houseAliasOption(option.model) ?? option
          : option
      );
    }
  }
  return options;
}

/**
 * The pair a chat runs with. A house alias folds onto the shipped provider's
 * row wherever it was picked or stored, so a chat never carries the alias under
 * a row that treats it as a different model. Anything else passes through.
 */
export function houseModelPick(selection: ModelSelection): ModelSelection {
  // A provider the user connected sells real ids, and some match a house name
  // ("gpt-5.5"): picked there, the user's own key answers.
  if (isOwnKeyProvider(selection.provider)) return selection;
  return isHouseAlias(selection.model)
    ? { provider: HOUSE_PROVIDER, model: selection.model }
    : selection;
}

export function oneRowPerModel(
  options: ModelOption[],
  current: ModelSelection | null
): ModelOption[] {
  const same = (option: ModelOption) =>
    !!current && option.provider === current.provider && option.model === current.model;
  const byLabel = new Map<string, ModelOption>();
  const rows: ModelOption[] = [];
  for (const option of options) {
    // The user's own rows are theirs to see whole: two keys may sell one name.
    if (isOwnKeyProvider(option.provider)) {
      rows.push(option);
      continue;
    }
    const key = option.label.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const kept = byLabel.get(key);
    if (!kept) {
      byLabel.set(key, option);
      rows.push(option);
      continue;
    }
    // The very same row twice (a twin folded onto the house row): nothing new.
    if (kept.provider === option.provider && kept.model === option.model) continue;
    if (isHouseAlias(kept.model) || isHouseAlias(option.model)) {
      rows.push(option);
      continue;
    }
    if (same(option) && !same(kept)) {
      const at = rows.indexOf(kept);
      if (at >= 0) rows[at] = option;
      byLabel.set(key, option);
    }
  }
  return rows;
}

export function providerDefinition(id: string): ProviderDef | undefined {
  return PROVIDERS.find((item) => item.id === id);
}

/** The catalog row of a pair: the shelf's, else a connected provider's. */
export function findModelOption(provider: string, model: string): ModelOption | undefined {
  const own = CONNECTED.get(provider)?.models.find((item) => item.model === model);
  return own ?? providerDefinition(provider)?.models.find((item) => item.model === model);
}

/** The catalog name of a selection; an unknown pair shows the raw model id. */
export function modelLabel(provider: string, model: string): string {
  return findModelOption(provider, model)?.label ?? model;
}

/**
 * The providers the user connected with their own key, each with the models
 * that key can reach. Runs on these are the user's own: no plan, no usage
 * counted, no grant narrows them. Filled by main.ts from the connect screen's
 * stored keys and the providers' own model lists.
 */
const CONNECTED = new Map<string, ProviderDef>();
/** Providers holding the user's key whose list came back empty: still theirs. */
const KEYED = new Set<string>();
/** False until the first list arrives, so a stored own-key pick is not judged early. */
let connectedReady = false;

/**
 * Providers the shelf never sells under (`config::DIRECT_PROVIDERS`): a pick
 * on one is the user's own even before the connected list has been read.
 */
const DIRECT_PROVIDERS = [
  "anthropic",
  "openai",
  "gemini",
  "deepseek",
  "openrouter",
  "commandcode",
  ...OWN_KEY_ONLY_PROVIDERS
];

/** A provider the shelf never sells under, the user's own custom ones included. */
function isDirectProvider(provider: string | null | undefined): boolean {
  return !!provider && (DIRECT_PROVIDERS.includes(provider) || provider.startsWith("custom-"));
}

export interface ConnectedProvider {
  id: string;
  label: string;
  models: { id: string; label: string; context?: number | null }[];
}

/** Replace the connected rows whole; an empty list clears them. */
export function setConnectedProviders(list: ConnectedProvider[], final = true) {
  connectedReady = connectedReady || final;
  CONNECTED.clear();
  KEYED.clear();
  for (const entry of list) {
    KEYED.add(entry.id);
    if (entry.models.length === 0) continue;
    CONNECTED.set(entry.id, {
      id: entry.id,
      label: entry.label,
      defaultModel: entry.models[0].id,
      models: entry.models.map((model) => ({
        provider: entry.id,
        providerLabel: entry.label,
        model: model.id,
        label: model.label,
        context: contextLabel(model.context)
      }))
    });
  }
}

/**
 * True when a run on `provider` uses the user's own connected key. A provider
 * the shelf never sells under is always the user's, even before its list is
 * read or when that list came back empty: the engine never runs it on the plan.
 */
export function isOwnKeyProvider(provider: string | null | undefined): boolean {
  return provider != null && (CONNECTED.has(provider) || KEYED.has(provider) || isDirectProvider(provider));
}

/** True once the connected providers were read from the keys themselves. */
export function connectedLoaded(): boolean {
  return connectedReady;
}

/** Every connected row, provider by provider, in the order the keys list them. */
export function connectedModelOptions(): ModelOption[] {
  return [...CONNECTED.values()].flatMap((provider) => provider.models);
}

/** 1_000_000 -> "1M", 200_000 -> "200K"; unknown stays empty. */
export function contextLabel(tokens: number | null | undefined): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1_000)}K`;
}

export function selectionKey(selection: ModelSelection): string {
  return JSON.stringify(selection);
}

/**
 * Token budget behind a catalog context label ("1M" -> 1_000_000, "1.05M" ->
 * 1_050_000, "200K" -> 200_000). Unknown models return 0, which callers read as
 * "no meter".
 */
/** Window sizes the Bridge agents report for their own models (`bridge-window`). */
export const AGENT_WINDOWS = new Map<string, number>();

export function contextWindowTokens(model: string): number {
  const reported = AGENT_WINDOWS.get(model);
  if (reported) return reported;
  for (const provider of [...PROVIDERS, ...CONNECTED.values()]) {
    const option = provider.models.find((item) => item.model === model);
    if (!option) continue;
    const parsed = /^([0-9.]+)([MK])$/.exec(option.context);
    if (!parsed) return 0;
    const value = Number.parseFloat(parsed[1]);
    return Math.round(value * (parsed[2] === "M" ? 1_000_000 : 1_000));
  }
  return 0;
}
