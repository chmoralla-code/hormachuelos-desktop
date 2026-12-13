// The shop - its tiers, their prices and whether the free trial is open - read
// from the dashboard.
//
// A classic script, because the marketing pages are plain HTML: a price is an
// attribute on the number rather than a render step.
//
//   <span data-price="pro">₱560</span>
//   <span data-price="from">₱560</span>       the cheapest tier on sale
//   <span data-price="pro" data-price-suffix="/mo">₱560/mo</span>
//   <div class="plans" data-plan-cards>…</div>        rebuilt from the tiers
//   <div class="plans" data-plan-table>…</div>        the home page's compare table
//   <div data-plan-options>…</div>                    the account page's picker
//   <div class="trial" data-trial>…</div>   removed while trials are closed
//   <p data-trial-off hidden>…</p>          shown while trials are closed
//
// Everything is also printed in the HTML, so a page paints correctly before
// this file answers and stays correct if it never does - the request only ever
// replaces it with newer content, and a failure is silent on purpose.
//
// Nothing here decides what anyone pays. The price a buyer is charged is
// computed by create_order() in the database, from the same list this reads,
// so a changed price cannot show one number and charge another. Every word a
// tier carries goes on the page as text: nothing is parsed as markup. The one
// thing the renderer adds is the marker span around the house family's names,
// so the model a perk names reads as a product name and not as prose.
(function () {
  const RPC_URL =
    "https://harkwgkotfovpsctoxuy.supabase.co/rest/v1/rpc/public_config";
  const PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";

  /** The prices as printed in the HTML, in case the request never lands. */
  const DEFAULTS = { lite: 99, plus: 280, pro: 560, roblox: 999, pro5x: 1400, pro10x: 2800, pro20x: 5600, max20x: 11200 };

  /**
   * The house names as the app's picker lists them: the id every surface
   * keys on, the shipped name, and the maker whose mark leads it. This is the
   * list "Cost per model" opens - the models a plan carries, in the picker's
   * own order.
   *
   * What each name costs is in PRICE_CARDS below, by id, and the window its
   * maker publishes in CONTEXT_WINDOWS - both mirror the app's model picker, so
   * the page and the picker can never state two different prices.
   *
   * Mirrors src-tauri/src/config.rs HOUSE_ALIASES. A rename from the dashboard
   * overrides the words (never the id), which is what keeps this list reading
   * the same as the client's picker.
   */
  const HOUSE_MODELS = [
    // Astra joined the top tier: Max 10x and 20x only, for every account
    // (astra_top_tier.sql).
    { id: "gpt-6-astra", label: "GPT-6 Astra", company: "OpenAI", topTierOnly: true },
    { id: "gpt-6-sol-house", label: "GPT-6 Sol", company: "OpenAI" },
    // Renamed FABLE 5 from the dashboard; Max 10x/20x only now, alongside
    // Opus 5 (opus5_fable5_top_tier.sql).
    { id: "glm-5.3-flash", label: "GLM 5.3 Flash", company: "Zhipu AI", topTierOnly: true },
    { id: "gpt-6-luna", label: "GPT-6 Luna", company: "OpenAI" },
    { id: "mimo-v2.6-flash", label: "MiMo V2.6 Flash", company: "Xiaomi" },
    { id: "grok-4.6", label: "Grok 4.6", company: "xAI" },
    { id: "grok-4.7", label: "Grok 4.7", company: "xAI" },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", company: "DeepSeek" },
    { id: "gpt-5.5", label: "GPT-5.5", company: "OpenAI" },
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", company: "OpenAI" },
    { id: "claude-opus-5", label: "Claude Opus 5", company: "Anthropic", topTierOnly: true },
    { id: "claude-opus-4-6-house", label: "Claude Opus 4.6", company: "Anthropic" },
    { id: "claude-opus-4-7-house", label: "Claude Opus 4.7", company: "Anthropic" },
    { id: "claude-sonnet-4-6-house", label: "Claude Sonnet 4.6", company: "Anthropic" },
    { id: "claude-haiku-5-5-house", label: "Haiku 5.5", company: "Anthropic" },
    { id: "gemini-3.8-flash-house", label: "Gemini 3.8 Flash", company: "Google" },
    { id: "qwen-3.8-flash-house", label: "Qwen 3.8 Flash", company: "Alibaba" },
    { id: "step-5-preview-house", label: "Step 5 Preview", company: "StepFun" },
    { id: "gemini-4-argon-house", label: "Gemini 4 Argon", company: "Google" },
    // Argon's sibling: Google's introductory card, at half of the shelf's
    // rate until 15 November 2026 (the migration's 6x multiple, with a
    // scheduled revert to 3x). Then it is an ordinary name at 3x.
    { id: "gemini-4-carbon-house", label: "Gemini 4 Carbon", company: "Google" },
  { id: "gemini-4-neon-house", label: "Gemini 4 Neon", company: "Google" },
    // The 5.5 pair: on every paid plan from Oct 28 (Sonnet) and Nov 2 (Opus),
    // Max-plan names since Nov 8 (max20x_plan_opus55_max_only.sql).
    { id: "claude-opus-5-5-house", label: "Claude Opus 5.5", company: "Anthropic", topTierOnly: true },
    { id: "claude-sonnet-5-5-house", label: "Claude Sonnet 5.5", company: "Anthropic", topTierOnly: true },
    { id: "claude-opus-4-8-house", label: "Claude Opus 4.8", company: "Anthropic" },
    { id: "claude-fable-5-2-house", label: "Claude Fable 5.2", company: "Anthropic" },
    { id: "mimo-v2.6-pro", label: "MiMo V2.6 Pro", company: "Xiaomi" },
    { id: "glm-5.3", label: "GLM 5.3", company: "Zhipu AI" },
    { id: "glm-5.3-flash-house", label: "GLM-5.3 Flash", company: "Zhipu AI" },
    { id: "glm-5.4-house", label: "GLM-5.4", company: "Zhipu AI" },
    // MiniMax's M4 (3 Dec 2026), an Everyday name on OPENDESIGN PRO 100 first
    // (20261204170000_minimax_m4_everyday.sql).
    { id: "minimax-m4-house", label: "MiniMax M4", company: "MiniMax" },
    { id: "qwen-3.8-max-0902", label: "Qwen 3.8 Max 0902", company: "Alibaba" },
    { id: "muse-spark-1.3-house", label: "Muse Spark 1.3", company: "Meta" },
    { id: "minimax-m3-house", label: "MiniMax M3", company: "MiniMax" },
    { id: "kimi-k2.7-code-house", label: "Kimi K2.7 Code", company: "Moonshot AI" },
    { id: "qwen-3.7-plus-house", label: "Qwen3.7 Plus", company: "Alibaba" },
    { id: "kimi-k3-house", label: "Kimi K3", company: "Moonshot AI" },
    { id: "kimi-k3.1-house", label: "Kimi K3.1", company: "Moonshot AI" },
    { id: "muse-wonder", label: "Muse Wonder", company: "Meta" },
    { id: "muse-spark-open", label: "Muse Spark Open", company: "Meta" },
    { id: "muse-ember-house", label: "Muse Ember", company: "Meta" },
    { id: "muse-ember-1.1-house", label: "Muse Ember 1.1", company: "Meta" },
    { id: "hy4-house", label: "Hy4", company: "Tencent" },
    { id: "minimax-m3.1-flash", label: "MiniMax M3.1 Flash", company: "MiniMax" },
    { id: "deepseek-v4.1-flash-house", label: "DeepSeek V4.1 Flash 1017", company: "DeepSeek" },
    { id: "deepseek-v4.1-flash-fast-house", label: "DeepSeek V4.1 Flash 1017-Fast", company: "DeepSeek" },
    { id: "hormachuelos-uncensored", label: "DeepSeek V4.1 Flash 1017 Uncensored", company: "DeepSeek" },
    { id: "kimi-k3.1-pro-uncensored", label: "Kimi K3.1 Pro Uncensored", company: "Moonshot AI" },
    { id: "glm-5.3-uncensored", label: "GLM 5.3 Uncensored", company: "Zhipu AI" },
    // The desktop app's Chat side: two names on every paid plan.
    { id: "hormachuelos-chat", label: "Chat", company: "HORMACHUELOS" },
    { id: "hormachuelos-chat-uncensored", label: "Chat (Uncensored)", company: "HORMACHUELOS" },
    { id: "gpt-6.1-terra-house", label: "GPT 6.1 Terra", company: "OpenAI" },
  ];

  /** The company's mark, by the name the house list credits. */
  const MARKS = {
    OpenAI: "assets/providers/openai.svg",
    "Zhipu AI": "assets/providers/zai.svg",
    Xiaomi: "assets/providers/xiaomi.svg",
    xAI: "assets/providers/xai.svg",
    DeepSeek: "assets/providers/deepseek.svg",
    Anthropic: "assets/providers/anthropic.svg",
    Google: "assets/providers/google.svg",
    Alibaba: "assets/providers/alibaba.svg",
    Meta: "assets/providers/meta.svg",
    Tencent: "assets/providers/tencent.svg",
    MiniMax: "assets/providers/minimax.svg",
    "Moonshot AI": "assets/providers/moonshotai.svg",
    StepFun: "assets/providers/stepfun.svg",
  };

  /**
   * The window each name publishes, exactly as the app's picker lists it
   * (PROVIDERS in src/components/models.ts).
   */
  const CONTEXT_WINDOWS = {
    "gpt-6-astra": "1.05M",
    "gpt-6-sol-house": "1.05M",
    "glm-5.3-flash": "1M",
    "gpt-6-luna": "1.05M",
    "mimo-v2.6-flash": "1M",
    "grok-4.6": "500K",
    "grok-4.7": "500K",
    "deepseek-v4-pro": "1M",
    "gpt-5.5": "1M",
    "gpt-5.6-sol": "1.1M",
    "claude-opus-5": "1M",
    "claude-opus-4-6-house": "1M",
    "claude-opus-4-7-house": "1M",
    "claude-sonnet-4-6-house": "1M",
    "claude-haiku-5-5-house": "100K",
    "gemini-3.8-flash-house": "1M",
    "qwen-3.8-flash-house": "1M",
    "step-5-preview-house": "1M",
    "gemini-4-argon-house": "1M",
    "gemini-4-carbon-house": "1M",
  "gemini-4-neon-house": "1M",
    "claude-opus-5-5-house": "1M",
    "claude-sonnet-5-5-house": "1M",
    "claude-opus-4-8-house": "1M",
    "claude-fable-5-2-house": "1M",
    "mimo-v2.6-pro": "1M",
    "glm-5.3": "1M",
    "glm-5.3-flash-house": "1M",
    "glm-5.4-house": "232K",
    "minimax-m4-house": "1M",
    "qwen-3.8-max-0902": "1M",
    "muse-spark-1.3-house": "1M",
    "minimax-m3-house": "1M",
    "kimi-k2.7-code-house": "262K",
    "qwen-3.7-plus-house": "1M",
    "kimi-k3-house": "1M",
    "kimi-k3.1-house": "1M",
    "muse-wonder": "1M",
    "muse-spark-open": "1M",
    "muse-ember-house": "1M",
    "muse-ember-1.1-house": "1M",
    "hy4-house": "1M",
    "minimax-m3.1-flash": "1M",
    "deepseek-v4.1-flash-house": "1M",
    "deepseek-v4.1-flash-fast-house": "1M",
    "hormachuelos-uncensored": "1M",
    "kimi-k3.1-pro-uncensored": "1M",
    "glm-5.3-uncensored": "1M",
    "hormachuelos-chat": "1M",
    "hormachuelos-chat-uncensored": "1M",
    "gpt-6.1-terra-house": "1.05M",
  };

  const PRICE_CARDS = {
    "gpt-6-astra": [10, 50, 1],
    "gpt-6-sol-house": [2, 10, 0.2],
    "glm-5.3-flash": [0.15, 0.5, 0.03],
    "gpt-6-luna": [0.1, 0.5, 0.01],
    "mimo-v2.6-flash": [0.14, 0.28, 0.0028],
    "grok-4.6": [2, 6, 0.5],
    "grok-4.7": [2, 6, 0.5],
    "deepseek-v4-pro": [1.32, 3.96, 0.044],
    "gpt-5.5": [5, 30, 0.5],
    "gpt-5.6-sol": [4, 20, 0.4],
    "claude-opus-5": [5, 25, 0.5],
    "claude-opus-4-6-house": [5, 25, 0.5],
    "claude-opus-4-7-house": [5, 25, 0.5],
    "claude-sonnet-4-6-house": [3, 15, 0.3],
    "claude-haiku-5-5-house": [0.1, 0.5, 0.01],
    "gemini-3.8-flash-house": [0.75, 3.75, 0.075],
    "qwen-3.8-flash-house": [0.15, 0.47, 0.016],
    "step-5-preview-house": [1, 2.7, 0.1],
    "gemini-4-argon-house": [2, 10, 0.2],
    "gemini-4-carbon-house": [2, 10, 0.1],
    "gemini-4-neon-house": [2, 12, 0.2],
    "claude-opus-5-5-house": [4, 20, 0.2],
    "claude-sonnet-5-5-house": [2, 10, 0.2],
    "claude-opus-4-8-house": [5, 25, 0.5],
    "claude-fable-5-2-house": [8, 40, 0.8],
    "mimo-v2.6-pro": [0.435, 0.87, 0.0036],
    "glm-5.3": [1.4, 4.4, 0.26],
    "glm-5.3-flash-house": [0.15, 0.5, 0.03],
    "glm-5.4-house": [1.4, 4.4, 0.26],
    "minimax-m4-house": [0.8, 3.1, 0.05],
    "qwen-3.8-max-0902": [2, 6, 0.25],
    "muse-spark-1.3-house": [1.25, 4.25, 0.15],
    "minimax-m3-house": [0.3, 1.2, 0.06],
    "kimi-k2.7-code-house": [0.95, 4, 0.19],
    "qwen-3.7-plus-house": [0.4, 1.6, 0.08],
    "kimi-k3-house": [3, 15, 0.3],
    "kimi-k3.1-house": [2, 10, 0.2],
    "muse-wonder": [4, 20, 0.2],
    "muse-spark-open": [1.25, 4.25, 0.15],
    "muse-ember-house": [0.3, 1.5, 0.012],
    "muse-ember-1.1-house": [0.07, 0.35, 0.002],
    "hy4-house": [0.834, 2.501, 0.045],
    "minimax-m3.1-flash": [0.15, 0.6, 0.015],
    "deepseek-v4.1-flash-house": [0.3, 1.2, 0.006],
    "deepseek-v4.1-flash-fast-house": [0.3, 1.2, 0.006],
    "hormachuelos-uncensored": [0.3, 5.0, 0.018],
    "kimi-k3.1-pro-uncensored": [0.3, 5.0, 0.018],
    "glm-5.3-uncensored": [0.3, 5.0, 0.018],
    "hormachuelos-chat": [0.3, 1.2, 0.006],
    "hormachuelos-chat-uncensored": [0.3, 5.0, 0.018],
    "gpt-6.1-terra-house": [1, 5, 0.05],
  };

  const LABEL_PRICE_CARDS = {
    "gpt-6 astra": [10, 50, 1],
    "gpt-6 sol": [2, 10, 0.2],
    "gpt 6.1 sol": [2, 10, 0.1],
    "gpt 6.1 terra": [1, 5, 0.05],
    "gpt-6 luna": [0.1, 0.5, 0.01],
    "gpt-5.5": [5, 30, 0.5],
    "gpt-5.6 sol": [4, 20, 0.4],
    "fable 5": [10, 50, 1],
    "claude fable 5": [10, 50, 1],
    "claude fable 5.2": [8, 40, 0.8],
    "claude opus 5": [5, 25, 0.5],
    "claude opus 4.6": [5, 25, 0.5],
    "claude opus 4.7": [5, 25, 0.5],
    "claude opus 4.8": [5, 25, 0.5],
    "claude opus 5.5": [4, 20, 0.2],
    "claude sonnet 5.5": [2, 10, 0.2],
    "claude sonnet 4.6": [3, 15, 0.3],
    "haiku 5.5": [0.1, 0.5, 0.01],
    "grok 4.6": [2, 6, 0.5],
    "grok 4.7": [2, 6, 0.5],
    "deepseek v4 pro": [1.32, 3.96, 0.044],
    "deepseek v4.1 flash -1017": [0.3, 1.2, 0.006],
    "hy4 flash": [0.3, 1.2, 0.006],
    "deepseek v4.1 flash 1017": [0.3, 1.2, 0.006],
    "deepseek v4.1 flash 1017-fast": [0.3, 1.2, 0.006],
    "deepseek v4.1 flash 1017 uncensored": [0.3, 1.2, 0.006],
    "deepseek v4.1 flash 10/17 (uncensored)": [0.3, 1.2, 0.006],
    "kimi k3.1 pro uncensored": [2, 10, 0.2],
    "glm 5.3 uncensored": [1.4, 4.4, 0.26],
    "gemini 3.8 flash": [0.75, 3.75, 0.075],
    "gemini 4 argon": [2, 10, 0.2],
    "gemini 4 carbon": [2, 10, 0.1],
    "gemini 4 neon": [2, 12, 0.2],
    "qwen 3.8 flash": [0.15, 0.47, 0.016],
    "qwen 3.8 max 0902": [2, 6, 0.25],
    "qwen3.7 plus": [0.4, 1.6, 0.08],
    "step 5 preview": [1, 2.7, 0.1],
    "mimo v2.6 flash": [0.14, 0.28, 0.0028],
    "mimo v2.6 pro": [0.435, 0.87, 0.0036],
    "glm 5.3": [1.4, 4.4, 0.26],
    "glm 5.3 flash": [0.15, 0.5, 0.03],
    "glm-5.3 flash": [0.15, 0.5, 0.03],
    "muse spark 1.3": [1.25, 4.25, 0.15],
    "muse spark open": [1.25, 4.25, 0.15],
    "muse wonder": [4, 20, 0.2],
    "muse ember": [0.3, 1.5, 0.012],
    "muse ember 1.1": [0.07, 0.35, 0.002],
    "hy4": [0.834, 2.501, 0.045],
    "minimax m3": [0.3, 1.2, 0.06],
    "minimax m3.1 flash": [0.15, 0.6, 0.015],
    "kimi k2.7 code": [0.95, 4, 0.19],
    "kimi k3": [3, 15, 0.3],
    "kimi k3.1": [2, 10, 0.2],
  };

  /**
   * The one dated offer in the picker: Gemini 4 Carbon, shown at half of
   * Google's introductory card until midnight on the 16th in Manila
   * (models.ts CARBON_PROMO_ENDS_MS), the instant the meter's 6x multiple goes
   * back to 3x.
   */
  const OFFER_MODEL = "gemini-4-carbon-house";
  const OFFER_ENDS_MS = 1794758400000;
  const OFFER_ENDS = "15 November 2026";
  const OFFER_TAG = "Launch offer";
  const OFFER_CUT = 0.5;

  const CUT_IDS = new Set([
    // Claude Opus 5.5 at half price from 20 November 2026: the name the Roblox
    // plan starts on (20261120120000_half_price_opus_55.sql doubles its metered
    // multiple, so the printed half is the half a run spends).
    "claude-opus-5-5-house",
    "gpt-6-luna",
    "glm-5.3-flash-house",
    "minimax-m3-house",
    "kimi-k2.7-code-house",
    "qwen-3.7-plus-house",
    "deepseek-v4.1-flash-house",
    "hormachuelos-chat",
    "gpt-6-astra",
    "gpt-6-sol-house",
    "glm-5.3-flash",
  ]);
  const CUT_TAG = "50% off";

  /**
   * The labels the standing half price follows on a renamed row (models.ts
   * EVERYDAY_CUT_LABELS): a name renamed onto one of the Everyday labels wears
   * the cut too, the way the picker's displayCut() reads it.
   */
  const CUT_LABELS = new Set([
    "claude opus 5.5",
    "gpt-6 luna",
    "glm 5.3 flash",
    "glm-5.3 flash",
    "minimax m3",
    "kimi k2.7 code",
    "qwen3.7 plus",
    "deepseek v4.1 flash -1017",
    "deepseek v4.1 flash 1017",
    "hy4 flash",
  ]);

  /**
   * The perk line that opens the model list with what each model costs. It
   * replaced a "2×–12× usage on every model" range, which the shelf's own
   * figures (1× to 15.75×) no longer fitted: the list states each one instead.
   */
  const COST_LINE = "Cost per model";
  /** Lines every plan card carries on top of the dashboard's own list. */
  const EVERY_PLAN = ["Motion video creation"];

  /** What the cost list says above its rows. */
  const COST_NOTE =
    "Price per 1M tokens in US dollars - input, output and cache read - with each name's context window. A struck figure is the maker's list price; the one beside it is what the name costs now.";

  /**
   * The word the model list opens from in any other perk line the dashboard
   * writes. Matched as a whole word, so "models" or a maker's name is never
   * caught.
   */
  const MODEL_WORD = "model";

  const FREE_MINUTES = { free: 60, lite: 60, plus: 60, pro: 120, roblox: 120, pro5x: 150, pro10x: 180, pro20x: 180, max20x: 180 };
  const FREE_MODEL_IDS = ["claude-haiku-5-5-house", "deepseek-v4.1-flash-house"];

  /** A plan's free hours a day: 2.5 on Pro. */
  function freeHours(planId) {
    return (FREE_MINUTES[planId] ?? FREE_MINUTES.free) / 60;
  }

  /** "free and unlimited for 2.5 hours a day": a plan's free time, as its card says it. */
  function freeClaim(planId) {
    const hours = freeHours(planId);
    return `free and unlimited for ${hours} ${hours === 1 ? "hour" : "hours"} a day`;
  }

  /** The two free names as the shelf reads them right now (a rename wins). */
  function freeModelNames() {
    return FREE_MODEL_IDS.map((id) => {
      const model = HOUSE_MODELS.find((entry) => entry.id === id);
      return model ? houseWords(model).label : id;
    });
  }

  /** The hook every card leads with: both free names and the plan's free time. */
  function freeLine(planId) {
    return `${freeModelNames().join(" & ")} ${freeClaim(planId)}`;
  }

  /**
   * The extra phrases a perk line can carry that are not a house name in the
   * picker's own list: the plan's own size relative to Plus ("5× Plus usage"),
   * marked as a chip.
   */
  const SIZE_MARKS = ["5× Plus", "8× Plus", "14× Plus", "3× Plus"];

  const RENAMES = new Map();

  /**
   * The shelf's own card and window per name, from public_config's
   * `house_models` (house_aliases.price_input/output/cache and .context), by
   * id. A name the dashboard priced wins over the compiled card below, exactly
   * as it does in the app's picker; a name absent here keeps the compiled
   * values, so a database that has not run the migration still paints.
   */
  const SERVER_CARDS = new Map();
  const SERVER_CONTEXT = new Map();

  const MULTIPLES = new Map();
  const GLOBAL_HIDDEN = new Set();

  /** The words a house name reads as right now: the rename, else the shipped. */
  function houseWords(model) {
    const rename = RENAMES.get(model.id);
    return {
      label: rename?.label ?? model.label,
      company: rename?.company ?? model.company,
    };
  }

  /**
   * Every mark a perk line carries: the words, the class they wear, and
   * whether the match must stand alone as a word.
   *
   * A renamed name replaces its shipped spelling - marking both would light up
   * the old wording on a tier line the dashboard also reworded, and the page
   * would then point at a name the picker no longer shows.
   */
  function perkMarks() {
    return [
      ...HOUSE_MODELS.map((model) => [houseWords(model).label, "perk-model"]),
      // The whole line is the door, ahead of the bare word inside it.
      [COST_LINE, "perk-link"],
      // The plan's own size relative to Plus.
      ...SIZE_MARKS.map((words) => [words, "perk-mark"]),
      // The offer a plan's own line names, so "50% off" reads as a chip.
      [CUT_TAG, "perk-mark"],
      ...[...new Set(Object.keys(FREE_MINUTES).map(freeClaim))].map((claim) => [claim, "perk-mark"]),
      [MODEL_WORD, "perk-link", true],
    ];
  }

  /** Every mark at once, replaced when the dashboard's answer lands. */
  let PERK_MARKS = perkMarks();

  const prices = { ...DEFAULTS, from: DEFAULTS.pro };
  /** The tiers on sale, in the dashboard's order; empty until the list lands. */
  const plans = [];

  const peso = (amount) => "₱" + Number(amount).toLocaleString("en-PH");

  let settle = () => {};
  const ready = new Promise((resolve) => {
    settle = resolve;
  });

  /**
   * checkout.js reads this. `prices` and `plans` keep their identity on
   * purpose - they are filled in place, so a module that grabbed them early
   * still sees the update. `openModelList` is the same door the "model" link
   * presses, so another page's table can open the very same list.
   */
  window.HORMA_CONFIG = {
    prices,
    plans,
    trial: { enabled: true },
    ready,
    openModelList,
    freeLine,
    freeHours,
    everyPlan: EVERY_PLAN,
  };

  /** Every price on the page, and the one inside the description tag. */
  function paintPrices() {
    for (const node of document.querySelectorAll("[data-price]")) {
      const plan = node.getAttribute("data-price");
      // pay.html carries a bare data-price of its own, filled by checkout.js.
      // An attribute that is not a plan id is simply not ours to touch - and
      // neither is the meta below, which is text rather than an element.
      if (node.tagName === "META") continue;
      if (!Object.prototype.hasOwnProperty.call(prices, plan)) continue;
      node.textContent =
        peso(prices[plan]) + (node.getAttribute("data-price-suffix") || "");
    }
    for (const meta of document.querySelectorAll("meta[data-price]")) {
      const plan = meta.getAttribute("data-price");
      if (!Object.prototype.hasOwnProperty.call(prices, plan)) continue;
      const content = meta.getAttribute("content") || "";
      meta.setAttribute(
        "content",
        content.replace(/₱[\d,]+/, peso(prices[plan]))
      );
    }
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  /**
   * One perk line: the marks inside it - the ×3 claim, the house names, and the
   * word that opens the list - wear their span, the rest stays text. The whole
   * sentence rides in one inline span: the row is a flex box (the check mark and
   * the words), and its direct children each become a flex item of their own,
   * which would stack every name on a line by itself. The earliest match wins,
   * so a name is never cut in half.
   */
  function perkLine(feature) {
    const li = make("li");
    const line = make("span", "perk-text");
    li.appendChild(line);
    let rest = feature;
    while (rest) {
      let at = -1;
      let hit = null;
      for (const [words, className, wordOnly] of PERK_MARKS) {
        let index = rest.indexOf(words);
        // A mark that must stand alone as a word skips a half-match: "model"
        // never bites into "models" or into a maker's name.
        while (index >= 0 && wordOnly) {
          const before = index === 0 ? "" : rest[index - 1];
          const after = rest[index + words.length] ?? "";
          const isWord = !/[A-Za-z]/.test(before) && !/[A-Za-z]/.test(after);
          if (isWord) break;
          index = rest.indexOf(words, index + 1);
        }
        if (index >= 0 && (at < 0 || index < at)) {
          at = index;
          hit = { words, className };
        }
      }
      if (!hit) {
        line.appendChild(document.createTextNode(rest));
        break;
      }
      if (at > 0) line.appendChild(document.createTextNode(rest.slice(0, at)));
      if (hit.className === "perk-link") {
        line.appendChild(listButton(hit.words));
      } else {
        line.appendChild(make("span", hit.className, hit.words));
      }
      rest = rest.slice(at + hit.words.length);
    }
    return li;
  }

  /**
   * The word that opens the model list: blue and pressable, with the rest of
   * its sentence staying plain text. A button rather than a link, because it
   * opens a panel instead of going anywhere.
   */
  function listButton(words) {
    const button = make("button", "perk-link", words);
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.title = "See what each model costs";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      openModelList(button, { plan: cardPlan(button) });
    });
    return button;
  }

  /** The plan of the card a link sits in, if it sits in one. */
  function cardPlan(node) {
    return node.closest("[data-plan]")?.getAttribute("data-plan") || "";
  }

  /**
   * One row of the cost table: the maker's mark, the name with any badge and
   * the maker under it, then a cell for each price and the usage figure.
   */
  function modelRow(model) {
    const { label, company } = houseWords(model);

    const row = make("tr", "model-row");
    const globallyHidden = GLOBAL_HIDDEN.has(model.id);
    if (globallyHidden || model.newSignupPaused) row.classList.add("is-paused");
    const nameCell = make("td");
    // The cell's own box stays a table cell; the mark and words line up inside it.
    const who = make("span", "model-cell-name");
    // A rename may credit a maker the site has no mark for (or retype the
    // name there by mistake): the name's own maker lends its mark instead,
    // so no row is ever left without one.
    const file = MARKS[company] ?? MARKS[model.company];
    if (file) {
      const mark = make("span", "model-mark");
      mark.style.setProperty("--logo", `url(${file})`);
      mark.setAttribute("aria-hidden", "true");
      who.appendChild(mark);
    } else {
      // No mark for this maker: a spacer keeps the names aligned.
      who.appendChild(make("span", "model-mark model-mark-none"));
    }
    const words = make("span", "model-words");
    const title = make("span", "model-title");
    title.appendChild(make("span", "model-name", label));
    // A price the picker shows cut wears the reason beside the name.
    const card = priceRowsFor(model);
    if (card && card.tag) {
      title.appendChild(
        make("span", card.launch ? "model-tag model-tag-offer" : "model-tag model-tag-cut", card.tag)
      );
    }
    if (globallyHidden) {
      title.appendChild(make("span", "model-paused", "Temporarily paused"));
    } else if (model.newSignupPaused) {
      title.appendChild(make("span", "model-paused", "New signups: temporarily unavailable"));
    } else if (model.maxOnly) {
      title.appendChild(make("span", "model-paused", "Max plans only"));
    } else if (model.topTierOnly) {
      // The names only the Max plans carry. Said here rather than left to the
      // reader, because this list is opened as "what you can get" - and on a
      // lower plan these are not part of the answer.
      title.appendChild(make("span", "model-paused", "Max plans only"));
    }
    words.appendChild(title);
    words.appendChild(make("span", "model-maker", company));
    who.appendChild(words);
    nameCell.appendChild(who);
    row.appendChild(nameCell);
    for (const cell of costCells(model)) row.appendChild(cell);
    return row;
  }

  /** "$0.0028", "$5.00": cents always shown, small prices to four places. */
  function dollars(value) {
    const [whole, part = ""] = String(Number(value.toFixed(4))).split(".");
    return `$${whole}.${part.padEnd(2, "0")}`;
  }

  /**
   * The card the picker shows for a name: a renamed row wears the card of the
   * name it now shows, and every other row its own (models.ts priceCard()).
   */
  function priceCardFor(model) {
    if (RENAMES.has(model.id)) {
      const label = houseWords(model).label.trim().toLowerCase();
      if (LABEL_PRICE_CARDS[label]) return LABEL_PRICE_CARDS[label];
    }
    return PRICE_CARDS[model.id];
  }

  /** Whether the picker shows this row at the standing half price. */
  function hasCut(model) {
    if (CUT_IDS.has(model.id)) return true;
    if (!RENAMES.has(model.id)) return false;
    return CUT_LABELS.has(houseWords(model).label.trim().toLowerCase());
  }

  /**
   * What a name's card states now beside the price it replaces: three figures
   * of USD per 1M tokens. The card is the dashboard's when it set one, else the
   * compiled card; "before" is always the list price the offer is measured
   * against (models.ts priceRows). The launch offer scales whatever card is in
   * force; the Everyday cut only applies to a card the dashboard never set,
   * which is what the picker does too.
   */
  function priceRowsFor(model, now = Date.now()) {
    const list = priceCardFor(model);
    const server = SERVER_CARDS.get(model.id);
    const card = server ?? list;
    if (!card) return null;
    const before = list ?? card;
    const launch = model.id === OFFER_MODEL && now < OFFER_ENDS_MS;
    const cut = !server && hasCut(model);
    if (!launch && !cut) return { before, after: card, tag: "", launch: false };
    return {
      before,
      after: card.map((figure) => figure * OFFER_CUT),
      tag: launch ? OFFER_TAG : CUT_TAG,
      launch,
    };
  }

  /** One price cell: the struck list price beside the price now while an offer runs. */
  function priceCell(before, after) {
    if (before === after) return make("td", "model-num", dollars(before));
    const cell = make("td", "model-num");
    const box = make("span", "model-price");
    box.appendChild(make("s", "model-price-before", dollars(before)));
    box.appendChild(make("b", "model-price-now", dollars(after)));
    cell.appendChild(box);
    return cell;
  }

  /**
   * The launch offer, stated once above the rows in the shape the picker's price
   * card uses: what the name costs now beside the card it replaces, and the day
   * it goes back to the full price. Null once the offer has ended.
   */
  function offerCard(now = Date.now()) {
    const model = HOUSE_MODELS.find((entry) => entry.id === OFFER_MODEL);
    const card = model ? priceRowsFor(model, now) : null;
    if (!card || !card.launch) return null;
    const box = make("div", "model-offer");
    const head = make("div", "model-offer-head");
    head.appendChild(make("span", "model-offer-kicker", "Price per 1M tokens"));
    head.appendChild(make("span", "model-tag model-tag-offer", OFFER_TAG));
    box.appendChild(head);
    box.appendChild(make("p", "model-offer-name", houseWords(model).label));
    const grid = make("div", "model-offer-grid");
    ["Input", "Output", "Cached"].forEach((stream, index) => {
      const row = make("div", "model-offer-row");
      row.appendChild(make("span", "model-offer-stream", stream));
      const figures = make("span", "model-offer-figures");
      figures.appendChild(make("s", "model-offer-before", dollars(card.before[index])));
      figures.appendChild(make("b", "model-offer-now", dollars(card.after[index])));
      row.appendChild(figures);
      grid.appendChild(row);
    });
    box.appendChild(grid);
    box.appendChild(make("p", "model-offer-note", "Until " + OFFER_ENDS + ", then the full price."));
    return box;
  }

  /**
   * A row's cost cells: what 1M tokens cost in, out and from cache, the context
   * window its maker publishes, then what a month of the plan is worth on the
   * name. Before the tiers land there is no plan, and the cell shows the usage
   * figure the app's picker shows instead (models.ts usageClaim; 3x when the
   * dashboard never changed it).
   */
  function costCells(model, plan) {
    const cells = [];
    // By id, so a dashboard rename never moves a price.
    const card = priceRowsFor(model);
    if (card) {
      for (let index = 0; index < 3; index += 1) {
        cells.push(priceCell(card.before[index], card.after[index]));
      }
    } else {
      const house = make("td", "model-num model-house", "House price");
      house.colSpan = 3;
      cells.push(house);
    }
    // The window its maker publishes: the database's row first, then the
    // compiled figure, then whatever the picker's own list carried.
    cells.push(
      make(
        "td",
        "model-num model-context",
        SERVER_CONTEXT.get(model.id) || CONTEXT_WINDOWS[model.id] || model.context || "—"
      )
    );
    return cells;
  }

  /** The column heads, in the order costCells fills them. */
  const COST_COLUMNS = ["Model", "Input", "Output", "Cache read", "Context"];

  /** The cost table, for the dialog and for a page's own section. */
  function costRows(models) {
    const table = make("table", "model-table");
    const headRow = make("tr");
    COST_COLUMNS.forEach((words, index) => {
      // The three price heads carry their unit on a second line, so no figure
      // below has to say "per 1M" again.
      const priced = index >= 1 && index <= 3;
      const cell = make("th", index ? (priced ? "model-num model-price-head" : "model-num") : null, words);
      cell.scope = "col";
      if (priced) cell.appendChild(make("span", "model-head-unit", "per 1M"));
      headRow.appendChild(cell);
    });
    table.appendChild(make("thead")).appendChild(headRow);
    const body = make("tbody");
    for (const model of models) body.appendChild(modelRow(model));
    table.appendChild(body);
    const wrap = make("div", "model-list-rows");
    wrap.appendChild(table);
    return wrap;
  }

  function hasSummarizedThinking(model) {
    const id = String(model && model.id ? model.id : "").trim();
    if (id === "claude-haiku-5-5-house") return false;
    const label = String(houseWords(model).label || "").trim();
    if (/\bfable\b/i.test(label)) return true;
    return !(/(?:^|-)flash(?:-|$)/i.test(id) || /\bflash\b/i.test(label));
  }

  /**
   * Callout reminding readers why summarized models condense their thinking
   * into readable steps, together with the exact list of those models.
   */
  function summarizedThinkingCard(models) {
    const listed = (models || []).filter(hasSummarizedThinking);
    if (!listed.length) return null;

    const card = make("aside", "model-digest-note");
    card.setAttribute("aria-label", "Models with summarized thinking");

    const head = make("div", "model-digest-head");
    head.appendChild(make("span", "model-offer-kicker", "Readable thinking"));
    head.appendChild(make("span", "model-digest-count", `${listed.length} models`));
    card.appendChild(head);

    card.appendChild(
      make(
        "p",
        "model-digest-text",
        "To keep each reasoning step clear, concise, and easy for everyone to read, the thinking shown for these models is summarized into readable steps (Haiku 5.5 and Flash models stream their thinking directly):"
      )
    );

    const list = make("ul", "model-digest-list");
    for (const model of listed) {
      const { label, company } = houseWords(model);
      const item = make("li", "model-digest-item");
      const file = MARKS[company] ?? MARKS[model.company];
      if (file) {
        const mark = make("span", "model-mark");
        mark.style.setProperty("--logo", `url(${file})`);
        mark.setAttribute("aria-hidden", "true");
        item.appendChild(mark);
      }
      item.appendChild(make("span", "model-digest-label", label));
      list.appendChild(item);
    }
    card.appendChild(list);
    return card;
  }

  /**
   * Standalone summarized-thinking callouts (such as the API keys tab), kept
   * in step whenever dashboard renames arrive.
   */
  function paintDigestNotes() {
    for (const host of document.querySelectorAll("[data-thought-digest-note]")) {
      const card = summarizedThinkingCard(HOUSE_MODELS);
      host.replaceChildren(...(card ? [card] : []));
    }
  }

  /**
   * The same list open on a page (about's and account's Models section), in
   * every [data-model-costs]. Repainted when the dashboard's renames and
   * figures land.
   */
  function paintCostLists() {
    for (const host of document.querySelectorAll("[data-model-costs]")) {
      const offer = offerCard();
      const digest = summarizedThinkingCard(HOUSE_MODELS);
      host.replaceChildren(
        ...(offer ? [offer] : []),
        make("p", "model-list-note", COST_NOTE),
        ...(digest ? [digest] : []),
        costRows(HOUSE_MODELS)
      );
    }
  }

  let openPanel = null;

  /** Close the model list, if it is up. */
  function closeModelList() {
    if (!openPanel) return;
    openPanel.scrim.remove();
    openPanel = null;
    document.removeEventListener("keydown", onPanelKey, true);
  }

  function onPanelKey(event) {
    if (event.key === "Escape") closeModelList();
  }

  /**
   * The panel behind the claim: the house models a plan carries at the
   * promised rate, each with its maker's mark. Built from the catalog rather
   * than the page, so it names the same models the app's picker does - and the
   * same words, once a rename lands.
   */
  function openModelList(from, options) {
    const settings = options || {};
    if (openPanel) {
      closeModelList();
      return;
    }
    // What the list carries: every house name a plan sells. `omitHidden`
    // drops a name the dashboard has hidden globally - the service notice
    // opens this list as "what you can get", so a name no client can pick has
    // no place in it. `overNotice` lifts the panel above the notice that
    // opened it, which sits higher than this scrim does.
    const shown = HOUSE_MODELS.filter(
      (model) => !(settings.omitHidden && GLOBAL_HIDDEN.has(model.id))
    );
    const scrim = make("div", "model-list-scrim");
    if (settings.overNotice) scrim.classList.add("is-over-notice");
    scrim.setAttribute("role", "dialog");
    scrim.setAttribute("aria-modal", "true");
    scrim.setAttribute("aria-label", "Models the plan carries");

    const panel = make("div", "model-list");
    const head = make("div", "model-list-head");
    head.appendChild(make("h3", "model-list-title", COST_LINE));
    const close = make("button", "model-list-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", closeModelList);
    head.appendChild(close);
    panel.appendChild(head);

    // The note states only what the rows below can show: a hidden name that
    // was left out cannot be explained as "marked", and a shelf with nothing
    // paused cannot be explained as "the marked models".
    const listsHidden = shown.some((model) => GLOBAL_HIDDEN.has(model.id));
    const listsPaused = shown.some((model) => model.newSignupPaused);
    const listsMaxOnly = shown.some((model) => model.maxOnly);
    const listsTopTier = shown.some((model) => model.topTierOnly);
    panel.appendChild(
      make(
        "p",
        "model-list-note",
        [
          COST_NOTE,
          listsHidden
            ? "Service update: models marked Temporarily paused are unavailable on every plan, for new and existing accounts, while we expand capacity. Your plan is unchanged, and they will return as soon as capacity allows."
            : "",
          listsPaused
            ? "New accounts temporarily start without the marked models; existing accounts keep their access."
            : "",
          listsMaxOnly
            ? "Models marked Max plans only come with Max 5x, 10x and 20x for new accounts; existing accounts keep their access."
            : "",
          listsTopTier
            ? "Max plans only: the marked names join the list on Max 5x, 10x and 20x."
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      )
    );

    const offer = offerCard();
    if (offer) panel.appendChild(offer);
    panel.appendChild(costRows(shown));
    const digest = summarizedThinkingCard(shown);
    if (digest) panel.appendChild(digest);

    panel.appendChild(
      make(
        "p",
        "model-list-foot",
        "Pick any of them in the app. House price: a name HORMACHUELOS prices itself."
      )
    );

    scrim.appendChild(panel);
    // A press anywhere outside the panel closes it, the way a dialog should.
    scrim.addEventListener("click", (event) => {
      if (event.target === scrim) closeModelList();
    });
    document.body.appendChild(scrim);
    openPanel = { scrim, from };
    document.addEventListener("keydown", onPanelKey, true);
    close.focus();
  }

  /**
   * "View models" on a plan card: only the names that plan can pick, in the
   * card's own groups (Everyday, Frontier, images). Anyone can open it, signed
   * in or not. Shares the model list's scrim, close button and Escape.
   */
  function openPlanModels(from, plan) {
    if (openPanel) closeModelList();
    const name = plan.label.replace(/\s*\(.*\)\s*$/, "");
    const scrim = make("div", "model-list-scrim");
    scrim.setAttribute("role", "dialog");
    scrim.setAttribute("aria-modal", "true");
    scrim.setAttribute("aria-label", "Models on " + name);
    const panel = make("div", "model-list plan-models");
    const head = make("div", "model-list-head");
    head.appendChild(make("h3", "model-list-title", "Models on " + name));
    const close = make("button", "model-list-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", closeModelList);
    head.appendChild(close);
    const sections = planModelSections(plan);
    const count = sections.reduce((sum, sec) => sum + sec.querySelectorAll(".pm-model").length, 0);
    const heading = make("div");
    heading.append(head.firstChild, make("p", "pm-sub", peso(plan.amount) + "/month · " + count + " models"));
    head.prepend(heading);
    const body = make("div", "pm-body");
    body.append(...sections);
    panel.append(head, body);
    scrim.appendChild(panel);
    scrim.addEventListener("click", (event) => {
      if (event.target === scrim) closeModelList();
    });
    document.body.appendChild(scrim);
    openPanel = { scrim, from };
    document.addEventListener("keydown", onPanelKey, true);
    close.focus();
  }

  /**
   * The popup's sections, in the card's own order (Everyday, Frontier,
   * Uncensored & Fast, Free time, Images): a header with what the group gets,
   * then an even grid of the names the plan can pick - a Max-only name is
   * left out below Max.
   */
  function planModelSections(plan) {
    const scale = plan.weekly_tokens / PLUS_WEEKLY_TOKENS;
    const tile = (label, mark, tag) => {
      const li = make("li", "pm-model");
      const icon = markIcon(mark);
      li.append(icon, make("span", "pm-name", label));
      if (tag) li.appendChild(make("span", "pm-tag", tag));
      return li;
    };
    const houseTile = (id, tag) => {
      const model = HOUSE_MODELS.find((entry) => entry.id === id);
      if (!model || GLOBAL_HIDDEN.has(id)) return null;
      if (model.topTierOnly && !TOP_TIER_PLANS.has(plan.id)) return null;
      const words = houseWords(model);
      return tile(words.label, MAKER_MARKS[words.company], tag);
    };
    const section = (title, note, figure, unit, tiles, foot) => {
      const rows = tiles.filter(Boolean);
      if (!rows.length) return null;
      const sec = make("section", "pm-sec");
      const head = make("div", "pm-head");
      const words = make("div", "pm-words");
      words.append(make("h4", "pm-title", title), make("p", "pm-note", note));
      const value = make("span", "pm-figure", figure);
      if (unit) value.appendChild(make("small", null, " " + unit));
      head.append(words, value);
      const grid = make("ul", "pm-grid");
      grid.append(...rows);
      sec.append(head, grid);
      if (foot) sec.appendChild(make("p", "pm-foot", foot));
      return sec;
    };

    const hours = freeHours(plan.id);
    const listed = (id) => AT_LIST_PRICE.ids.includes(id);
    const listPrice = groupPesos(AT_LIST_PRICE.plusUsd, scale);
    const own = [groupPesos(UNCENSORED.plusUsd, scale), groupPesos(FAST.plusUsd, scale)];
    const images = imageCount(plan);
    // Every other name the plan can pick (the open models among them), maker
    // by maker; the HORMACHUELOS names are the app's own Chat side, not models.
    const grouped = new Set([...EVERYDAY.ids, ...FRONTIER.ids, UNCENSORED.id, FAST.id, ...FREE_MODEL_IDS]);
    const more = [...HOUSE_MODELS, ...POPUP_ONLY_MODELS]
      .filter((model) => !grouped.has(model.id) && model.company !== "HORMACHUELOS")
      .filter((model) => !model.plans || model.plans.includes(plan.id))
      .map((model) => ({ model, words: houseWords(model) }))
      .sort((a, b) => a.words.company.localeCompare(b.words.company) || a.words.label.localeCompare(b.words.label, "en", { numeric: true }))
      .map(({ model }) => (POPUP_ONLY_MODELS.includes(model) ? popupTile(model) : houseTile(model.id)));
    function popupTile(model) {
      if (GLOBAL_HIDDEN.has(model.id)) return null;
      const words = houseWords(model);
      return tile(words.label, MAKER_MARKS[words.company], model.tag);
    }
    return [
      offerLive(plan.id)
        ? section("Everyday models", "No usage spent on any of them in the app and CLI until " + EVERYDAY_OFFER.until + ". API keys count as usual. May end early if capacity runs out", "Unlimited", "until " + EVERYDAY_OFFER.until,
          EVERYDAY.ids.map((id) => houseTile(id)))
        : section("Everyday models", "One shared amount for all of them", "Up to " + groupPesos(EVERYDAY.plusUsd, scale), "/mo",
          EVERYDAY.ids.map((id) => houseTile(id))),
      section("Frontier models", "Each model has its own amount", groupPesos(FRONTIER.plusUsd, scale), "/mo each",
        FRONTIER.ids.map((id) => houseTile(id, listed(id) ? listPrice + "/mo" : ""))),
      section("Uncensored & Fast", "DeepSeek's own two, an amount each",
        own[0] === own[1] ? own[0] : own.join(" / "), own[0] === own[1] ? "/mo each" : "/mo",
        [houseTile(UNCENSORED.id), houseTile(FAST.id)]),
      section("Free time daily", "Unlimited use for the hours below, every day", hours + (hours === 1 ? " hour" : " hours"), "",
        FREE_MODEL_IDS.map((id) => houseTile(id, listed(id) ? "then " + listPrice + "/mo" : "")),
        FREE_MODEL_IDS.some(listed)
          ? "After the free time, " + shownNames(FREE_MODEL_IDS.filter(listed)).join(" & ") + " runs at its official price: 1× up to 100K tokens, 5× above."
          : ""),
      section("More models", "Open and closed models from every maker, on the plan's usage", "", "", more),
      images ? section("Image generation", "Pictures made in chat", images.toLocaleString("en-PH"), "/mo",
        [tile(IMAGE_MODEL.label, IMAGE_MODEL.mark)]) : null,
    ].filter(Boolean);
  }

  /** The card's "View models" button. */
  function viewModelsButton(plan) {
    const button = make("button", "pc-view-models", "View models");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      openPlanModels(button, plan);
    });
    return button;
  }

  /**
   * What a month of a plan buys of each group of models, as the cards show it:
   * Plus's figure in US dollars, scaled by the plan's own tokens and shown in
   * pesos. The live meter (alias_usage) is set to give these figures for
   * typical work outside peak hours; usage-chart.js states the same ones.
   */
  const PLUS_WEEKLY_TOKENS = 840_000_000; // Plus ("pro") in plan_catalog
  const UNCENSORED = { id: "hormachuelos-uncensored", plusUsd: 80 };
  const FAST = { id: "deepseek-v4.1-flash-fast-house", plusUsd: 80 };
  const EVERYDAY = {
    plusUsd: 150,
    ids: [
      "kimi-k2.7-code-house", "qwen-3.7-plus-house", "minimax-m3-house", "gpt-6-luna", "glm-5.3-flash-house",
      "deepseek-v4.1-flash-house", "deepseek-v4-pro", "glm-5.4-house",
      "minimax-m4-house",
    ],
  };
  /**
   * The Everyday names spend nothing on Plus, Pro and every Max plan until the
   * end of 19 Dec 2026, Philippine time, or earlier if capacity runs out (owner,
   * 4 Dec; Plus from 5 Dec; house_aliases.unmetered_plans/until,
   * 20261203160000_everyday_unlimited_promo.sql, 20261205140000). offer.js reads the same end
   * through window.HORMA_OFFER; the timer below repaints the cards at the end.
   */
  const EVERYDAY_OFFER = {
    end: Date.parse("2026-12-20T00:00:00+08:00"),
    plans: new Set(["pro", "plus", "pro5x", "pro10x", "pro20x", "max20x"]),
    until: "19 Dec",
  };
  window.HORMA_OFFER = {
    end: EVERYDAY_OFFER.end,
    plans: [...EVERYDAY_OFFER.plans],
    until: EVERYDAY_OFFER.until,
  };
  // A page left open past the end repaints to the normal figures, with or
  // without the countdown bar (offer.js loads on the home and plans pages only).
  if (Date.now() < EVERYDAY_OFFER.end) setTimeout(() => paintPlans(), EVERYDAY_OFFER.end - Date.now() + 1000);
  /** Whether a plan's Everyday names are unlimited right now. */
  function offerLive(planId, now = Date.now()) {
    return EVERYDAY_OFFER.plans.has(planId) && now < EVERYDAY_OFFER.end;
  }
  const FRONTIER = {
    plusUsd: 80,
    ids: [
      "gpt-5.5", "claude-opus-4-7-house", "claude-opus-4-6-house", "grok-4.7", "grok-4.6",
      "gpt-5.6-sol", "claude-sonnet-4-6-house", "claude-opus-5-5-house", "claude-sonnet-5-5-house",
      "gemini-4-argon-house", "qwen-3.8-max-0902", "glm-5.3",
    ],
  };
  /**
   * Names metered at their makers' list price with no multiple: a month of
   * either buys the plan's own price (Plus: P560 at 62 per USD). Haiku 5.5
   * shares daily free time first, then meters at maker list price (1× <=100K,
   * 5× >100K).
   */
  const AT_LIST_PRICE = {
    plusUsd: 560 / 62,
    ids: ["claude-haiku-5-5-house", "claude-opus-5-5-house", "claude-sonnet-5-5-house"],
  };
  /** The plans that carry the top-tier names (gateway_top_tier_ok). */
  const TOP_TIER_PLANS = new Set(["roblox", "pro10x", "pro20x", "max20x"]);
  /** Pesos per US dollar, the rate the plan cards quote (usage.rs USD_TO_PHP). */
  const USD_TO_PHP = 62;
  /** Frontier rows shown before "View all". */
  const FRONTIER_SHOWN = 5;
  /** The plans' image model, named on the cards that carry image generation. */
  const IMAGE_MODEL = { label: "Nano Banana 2.1", mark: "google" };
  /** Images a month per plan: media/index.ts IMAGE_PLANS, for a tier the dashboard has not worded. */
  const IMAGE_PLANS = { lite: 15, pro: 80, pro5x: 200, pro10x: 400, pro20x: 800, max20x: 1600 };
  /**
   * Each maker's brand colour, the tile behind its white mark (popup and card
   * rows). xAI keeps the page's own ink: its brand is black and white.
   */
  const MARK_COLORS = {
    anthropic: "#D97757", openai: "#10A37F", deepseek: "#4D6BFE", moonshotai: "#1783FF",
    alibaba: "#615CED", minimax: "#E73562", zai: "#2D5BFF", google: "#4285F4",
    meta: "#0866FF", xiaomi: "#FF6900", stepfun: "#2B5AED", tencent: "#0052D9",
  };
  /** A maker's mark tile: the white logo on its brand colour. */
  function markIcon(mark) {
    const icon = make("span", "pc-mark");
    if (!mark) return icon;
    const img = make("img");
    img.src = "assets/providers/" + mark + ".svg";
    img.alt = "";
    icon.appendChild(img);
    if (MARK_COLORS[mark]) icon.style.background = MARK_COLORS[mark];
    return icon;
  }
  /** Each maker's mark in assets/providers. */
  const MAKER_MARKS = {
    Anthropic: "anthropic", OpenAI: "openai", DeepSeek: "deepseek", "Moonshot AI": "moonshotai",
    Alibaba: "alibaba", MiniMax: "minimax", "Zhipu AI": "zai", xAI: "xai", Google: "google",
    Meta: "meta", Xiaomi: "xiaomi", StepFun: "stepfun", Tencent: "tencent",
  };
  /**
   * Names the app's picker carries that HOUSE_MODELS (the cost list) does not,
   * shown only in a plan's "View models". `plans` limits a name to those tiers.
   */
  const POPUP_ONLY_MODELS = [
    { id: "gpt-6.1-sol-house", label: "GPT 6.1 Sol", company: "OpenAI" },
  ];

  /** "₱9,300": a plan's month of a group, from Plus's dollars. */
  function groupPesos(plusUsd, scale) {
    return peso(Math.round(plusUsd * scale * USD_TO_PHP));
  }

  /** One model row: the maker's mark, the name, and an optional tag on the right. */
  function modelLine(label, mark, tag, tagClass) {
    const row = make("li", "pc-model");
    const icon = markIcon(mark);
    // The tag flows after the name, so a long name wraps once instead of being
    // squeezed beside it.
    const name = make("span", "pc-model-name");
    name.appendChild(make("span", "pc-model-label", label));
    if (tag) name.append(" ", make("span", "pc-tag" + (tagClass ? " " + tagClass : ""), tag));
    row.append(icon, name);
    return row;
  }

  /** A house name's row, or null when the name is gone or hidden everywhere. */
  function houseLine(id, tag, tagClass) {
    const model = HOUSE_MODELS.find((entry) => entry.id === id);
    if (!model || GLOBAL_HIDDEN.has(id)) return null;
    const words = houseWords(model);
    return modelLine(words.label, MAKER_MARKS[words.company], tag, tagClass);
  }

  /** A box of model rows under a title and its figure. */
  function modelBox(className, title, figure, rows, extra) {
    const box = make("div", "pc-box " + className);
    const head = make("div", "pc-box-head");
    head.append(make("span", "pc-box-title", title), make("span", "pc-pill", figure));
    const list = make("ul", "pc-models");
    list.append(...rows.filter(Boolean));
    box.append(head, list);
    if (extra) box.appendChild(extra);
    return box;
  }

  /** "200 images a month" from a tier's "Image generation - 200 images a month". */
  function imageAllowance(features) {
    for (const feature of features || []) {
      const hit = /^image generation\s*[-–—:]\s*(.+)$/i.exec(feature);
      if (hit) return hit[1];
    }
    return "";
  }

  /** A tier's lines with EVERY_PLAN placed before its "All features" close. */
  function withEveryPlan(features) {
    const list = (features || []).filter((feature) => !EVERY_PLAN.includes(feature));
    const end = list.findIndex((feature) => /^(all|every) features?$/i.test(feature));
    list.splice(end < 0 ? list.length : end, 0, ...EVERY_PLAN);
    return list;
  }

  /** A tier line the model boxes already say, so the perk list skips it. */
  function saidByBoxes(feature) {
    return (
      feature === COST_LINE ||
      // The plan's size against Plus is off the cards (Nov 7, 2026).
      /^[\d.]+\s*[×x]\s*Plus usage$/i.test(feature) ||
      /free for [\d.]+ hours? a day/i.test(feature) ||
      /^image generation\b/i.test(feature) ||
      /\(uncensored\)/i.test(feature) ||
      /\buncensored\b/i.test(feature) ||
      /1017-fast/i.test(feature)
    );
  }

  /**
   * The Roblox plan's own headline: the name it starts on, and the offer it is
   * sold with. It replaces the plain "Starts on Claude Opus 5.5" line the
   * dashboard saves, and reads the name as the dashboard renames it today - a
   * renamed row would otherwise leave the old words on the card. Empty when the
   * name is gone or hidden everywhere, so the card never names what nobody can
   * pick.
   */
  function robloxOffer() {
    const model = HOUSE_MODELS.find((entry) => entry.id === "claude-opus-5-5-house");
    if (!model || GLOBAL_HIDDEN.has(model.id)) return "";
    return `Starts on ${houseWords(model).label} · ${CUT_TAG}`;
  }

  /** A tier's lines, with the Roblox plan's offer leading its own. */
  function planPerks(plan) {
    const list = withEveryPlan(plan.features);
    if (plan.id !== "roblox") return list;
    const offer = robloxOffer();
    const rest = list.filter((feature) => !/^starts on claude opus 5\.5/i.test(feature));
    return offer ? [offer, ...rest] : rest;
  }

  /**
   * The model boxes of one card, the way OpenDesign lays out its plans: the
   * month it buys at the top, then Everyday models (Uncensored first with its
   * own month, the free names unlimited, the rest up to the group's month),
   * Frontier models, and image generation where the tier has it.
   */
  function modelBoxes(plan) {
    const scale = plan.weekly_tokens / PLUS_WEEKLY_TOKENS;
    const everyday = groupPesos(EVERYDAY.plusUsd, scale);
    const nodes = [];

    const total = make("div", "pc-total");
    total.append(make("p", "pc-total-main", "Monthly usage, up to " + everyday));
    nodes.push(total);

    nodes.push(
      modelBox("is-everyday", "Everyday models", "Up to " + everyday + "/mo", [
        houseLine(UNCENSORED.id, groupPesos(UNCENSORED.plusUsd, scale) + "/mo", "is-own"),
        houseLine(FAST.id, groupPesos(FAST.plusUsd, scale) + "/mo", "is-own"),
        ...FREE_MODEL_IDS.map((id) => {
          const row = houseLine(id, "Unlimited", "is-free");
          if (row && AT_LIST_PRICE.ids.includes(id)) {
            const name = row.querySelector(".pc-model-name");
            name?.appendChild(
              make(
                "span",
                "pc-tag is-own",
                groupPesos(AT_LIST_PRICE.plusUsd, scale) + "/mo after · official price"
              )
            );
            name?.appendChild(make("span", "pc-tag is-own", "1× ≤100K · 5× >100K"));
          }
          return row;
        }),
        ...EVERYDAY.ids.filter((id) => !FREE_MODEL_IDS.includes(id)).map((id) => houseLine(id)),
      ])
    );

    const frontier = FRONTIER.ids
      .map((id) => {
        // A Max-only name stays on the lower cards, struck out, so they show what Max adds.
        if (!TOP_TIER_PLANS.has(plan.id) && HOUSE_MODELS.find((entry) => entry.id === id)?.topTierOnly) {
          const row = houseLine(id, "Max plans only", "is-off");
          row?.classList.add("is-off");
          return row;
        }
        return AT_LIST_PRICE.ids.includes(id)
          ? houseLine(id, groupPesos(AT_LIST_PRICE.plusUsd, scale) + "/mo · official price", "is-own")
          : houseLine(id);
      })
      .filter(Boolean);
    let more = null;
    if (frontier.length > FRONTIER_SHOWN) {
      more = make("details", "pc-more");
      const summary = make("summary", null, "View all " + frontier.length);
      const rest = make("ul", "pc-models");
      rest.append(...frontier.slice(FRONTIER_SHOWN));
      more.append(summary, rest);
    }
    nodes.push(
      modelBox("is-frontier", "Frontier models", groupPesos(FRONTIER.plusUsd, scale) + "/mo each", frontier.slice(0, FRONTIER_SHOWN), more)
    );

    const images =
      imageAllowance(plan.features) || (IMAGE_PLANS[plan.id] ? IMAGE_PLANS[plan.id] + " images a month" : "");
    if (images) {
      nodes.push(modelBox("is-image", "Image generation", images, [modelLine(IMAGE_MODEL.label, IMAGE_MODEL.mark)]));
    }
    return nodes;
  }

  // The Roblox card's title is the game's own chunky red wordmark, the second
  // O tipped the way the real logo does - the same drawing plans.js gives the
  // plans page. A fixed string, never tier data, so it is safe as markup.
  const ROBLOX_MARK =
    '<svg viewBox="0 0 272 84" role="img" aria-label="Roblox" focusable="false">' +
    '<g fill="#e2231a" stroke="#e2231a" stroke-width="2.5" stroke-linejoin="round"' +
    ' font-family="Inter, Segoe UI, Arial Black, sans-serif" font-weight="900"' +
    ' font-size="64" text-anchor="middle" style="letter-spacing:-3px">' +
    '<text x="24" y="67">R</text>' +
    '<text x="70" y="68" font-size="70" transform="rotate(-17 70 36)">O</text>' +
    '<text x="116" y="67">B</text>' +
    '<text x="158" y="67">L</text>' +
    '<text x="204" y="67">O</text>' +
    '<text x="250" y="67">X</text>' +
    "</g></svg>";

  /** One pricing card, in the markup the page's own cards have always had. */
  function planCard(plan) {
    const style = plan.style || "standard";
    const card = make(
      "div",
      "card" +
        (style === "featured" ? " featured" : "") +
        (style === "dark" ? " style-dark" : "") +
        (style === "green" ? " style-green" : "")
    );
    card.setAttribute("data-plan", plan.id);

    const tags = make("div", "card-tags");
    if (plan.badge) tags.appendChild(make("p", "tag", plan.badge));
    // The free month is no longer offered on the site: a tier's trial_tag is
    // kept for the dashboard, but no card carries it.
    if (tags.childElementCount) card.appendChild(tags);

    if (plan.id === "roblox") {
      const name = make("h2", "plan-wordmark");
      name.innerHTML = ROBLOX_MARK;
      card.appendChild(name);
    } else {
      card.appendChild(make("h2", null, plan.label));
    }
    // Token figures stay off the price cards; the about page shows them (Nov 17, 2026).
    if (plan.tagline && !/tokens/i.test(plan.tagline)) card.appendChild(make("p", "plan-tagline", plan.tagline));

    // With an old price, plan-cards.css puts it on its own line, struck, above
    // the new price in the accent.
    const amount = make("p", plan.compare_at ? "amount has-was" : "amount");
    if (plan.compare_at) amount.appendChild(make("span", "amount-was", peso(plan.compare_at)));
    amount.appendChild(make("span", "amount-value", peso(plan.amount)));
    amount.appendChild(make("span", "amount-note", "/month"));
    card.appendChild(amount);
    if (plan.compare_at) {
      const off = Math.round((1 - plan.amount / plan.compare_at) * 100);
      if (off > 0) card.appendChild(make("p", "amount-save", "Save " + off + "%"));
    }

    // Always the card's own name: a button text saved before a tier was renamed
    // read "Choose Pro" on the Plus card. "Lite (limited time)" reads "Choose Lite".
    const buy = make("a", "buy", "Choose " + plan.label.replace(/\s*\(.*\)\s*$/, ""));
    buy.href = "pay.html?plan=" + encodeURIComponent(plan.id);

    const perks = make("ul", "perks");
    // A tier without a token figure keeps the plain list; one with it gets the
    // model boxes, which say the free line, Uncensored and images themselves.
    if (!(plan.weekly_tokens > 0)) {
      perks.appendChild(perkLine(freeLine(plan.id)));
      // The free line above is the card's own; a saved tier that also lists it would print it twice.
      for (const feature of planPerks(plan)) {
        // The cost list is hidden from the cards (Nov 7, 2026).
        if (!/free for [\d.]+ hours? a day/i.test(feature) && feature !== COST_LINE) {
          perks.appendChild(perkLine(feature));
        }
      }
      card.append(perks, buy);
      return card;
    }

    card.classList.add("has-boxes");
    card.append(buy, ...modelBoxes(plan));
    for (const feature of planPerks(plan)) {
      if (!saidByBoxes(feature)) perks.appendChild(perkLine(feature));
    }
    if (perks.childElementCount) card.appendChild(perks);
    return card;
  }

  /** The switch text for a grouped tier: "Max 10x" reads "10x" on the switch. */
  function shortName(plan) {
    const words = plan.label.split(/\s+/);
    return words.length > 1 ? words[words.length - 1] : plan.label;
  }

  /**
   * Tiers that share a group share one card, the way ChatGPT shows Pro with a
   * 5x | 20x switch: the card is painted from the chosen tier - price, perks,
   * button and the link to pay - and the switch swaps it for another. Each
   * tier is still its own plan with its own id; only the card is shared.
   */
  function groupCard(variants) {
    const card = make("div");
    card.setAttribute("data-variants", variants.map((plan) => plan.id).join(" "));
    let chosen = 0;
    const paint = () => {
      const plan = variants[chosen];
      const inner = planCard(plan);
      // Keep fx.js's "is-in": a repaint that dropped it left the card faded out.
      const shown = card.classList.contains("is-in");
      card.className = inner.className + " card-group" + (shown ? " is-in" : "");
      card.setAttribute("data-plan", plan.id);
      card.setAttribute("data-plan-label", plan.label);

      const title = inner.querySelector("h2");
      title.textContent = plan.group;
      const head = make("div", "plan-head");
      const choices = make("div", "plan-switch");
      choices.setAttribute("role", "radiogroup");
      choices.setAttribute("aria-label", plan.group + " usage");
      variants.forEach((variant, index) => {
        const option = make("button", "plan-switch-opt" + (index === chosen ? " is-on" : ""), shortName(variant));
        option.type = "button";
        option.setAttribute("role", "radio");
        option.setAttribute("aria-checked", String(index === chosen));
        option.setAttribute("data-variant", variant.id);
        option.addEventListener("click", () => {
          if (index === chosen) return;
          chosen = index;
          paint();
          const again = card.querySelector('[data-variant="' + variant.id + '"]');
          if (again) again.focus();
          document.dispatchEvent(new CustomEvent("horma:plan-switch", { detail: { plan: variant.id } }));
        });
        choices.appendChild(option);
      });
      title.replaceWith(head);
      head.append(title, choices);
      card.replaceChildren(...inner.childNodes);
    };
    paint();
    return card;
  }

  /** The tiers as the page shows them: alone, or with the rest of their group, in the dashboard's order. */
  function planGroups(list) {
    const cards = [];
    const groups = new Map();
    for (const plan of list) {
      if (!plan.group) {
        cards.push([plan]);
        continue;
      }
      let members = groups.get(plan.group);
      if (!members) {
        members = [];
        groups.set(plan.group, members);
        cards.push(members);
      }
      members.push(plan);
    }
    return cards;
  }

  /** One card per ungrouped tier and per group. */
  function cardsFor(list) {
    return planGroups(list).map((members) => (members.length > 1 ? groupCard(members) : planCard(members[0])));
  }

  /** Plans whose accounts open the Roblox skills: skills.rs ROBLOX_PLANS. */
  const ROBLOX_SKILL_PLANS = new Set(["roblox", "pro5x", "pro10x", "pro20x", "max20x"]);
  /** Who each plan is for, on the table's head: the tiers' own taglines are token figures, which stay off it. */
  const PLAN_FOR = {
    lite: "To try it out, for a limited time",
    pro: "For building something every day",
    roblox: "For making Roblox games",
    pro5x: "For long days of serious work",
    pro10x: "For nonstop work, all day",
    pro20x: "For nonstop work, all day",
    max20x: "For nonstop work, all day",
  };
  /** The table's row icons, drawn once and used by id. A fixed string, never tier data. */
  const TABLE_ICONS =
    '<svg class="pt-sprite" aria-hidden="true" focusable="false"><defs>' +
    '<symbol id="pt-i-bolt" viewBox="0 0 24 24"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12z" fill="currentColor"/></symbol>' +
    '<symbol id="pt-i-spark" viewBox="0 0 24 24"><path d="M12 2.5l2.1 6.4 6.4 2.1-6.4 2.1L12 19.5l-2.1-6.4L3.5 11l6.4-2.1z" fill="currentColor"/><path d="M19 15.5l.9 2.6 2.6.9-2.6.9L19 22.5l-.9-2.6-2.6-.9 2.6-.9z" fill="currentColor" opacity=".6"/></symbol>' +
    '<symbol id="pt-i-flame" viewBox="0 0 24 24"><path d="M12 2.5c.6 3.2 4.5 5.4 4.5 10a4.5 4.5 0 0 1-9 0c0-2 .9-3.3 2-4.4.2 1.5.9 2.4 1.8 2.9-.3-3.3.1-6 .7-8.5z" fill="currentColor"/><path d="M12 21.5a6.5 6.5 0 0 1-6.5-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".5"/></symbol>' +
    '<symbol id="pt-i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>' +
    '<symbol id="pt-i-image" viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="10" r="1.8" fill="currentColor"/><path d="M5 18l5-5 3 3 2.5-2.5L20 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></symbol>' +
    '<symbol id="pt-i-gem" viewBox="0 0 24 24"><path d="M7 4h10l4 5.5L12 20.5 3 9.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M3 9.5h18M9.5 4 8 9.5l4 11 4-11L14.5 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></symbol>' +
    '<symbol id="pt-i-cube" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2.5" transform="rotate(15 12 12)" fill="currentColor"/><rect x="10" y="10" width="4" height="4" rx=".6" transform="rotate(15 12 12)" style="fill:var(--pt-tile)"/></symbol>' +
    '<symbol id="pt-i-cursor" viewBox="0 0 24 24"><path d="M5 3.5l14 6.8-6.1 1.9-2.3 6.3z" fill="currentColor"/><path d="M13 13l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>' +
    '<symbol id="pt-i-film" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 9.2v5.6l4.6-2.8z" fill="currentColor"/></symbol>' +
    '<symbol id="pt-i-clap" viewBox="0 0 24 24"><path d="M4 10h16v8.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 10l-.6-3.2a1.5 1.5 0 0 1 1.2-1.7L17.4 3a1.5 1.5 0 0 1 1.7 1.2l.5 2.7z" fill="currentColor"/></symbol>' +
    '<symbol id="pt-i-star" viewBox="0 0 16 16"><path d="M8 1.5l1.9 4.1 4.6.5-3.4 3.1 1 4.5L8 11.4l-4.1 2.3 1-4.5L1.5 6.1l4.6-.5z" fill="currentColor"/></symbol>' +
    "</defs></svg>";
  const TABLE_CHECK =
    '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M2.5 6.3l2.3 2.2 4.7-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  /** A row's icon from the sprite; `name` is one of TABLE_ICONS' own ids. */
  function tableIcon(name, className) {
    const tile = make("span", className || "pt-tile");
    tile.innerHTML = '<svg aria-hidden="true" focusable="false"><use href="#pt-i-' + name + '"/></svg>';
    return tile;
  }

  function tableYes() {
    const mark = make("span", "pt-yes");
    mark.innerHTML = TABLE_CHECK;
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "Included");
    return mark;
  }

  function tableNo() {
    const mark = make("span", "pt-no");
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "Not included");
    return mark;
  }

  /** A figure in a pill, its unit smaller: "Up to ₱9,300" "/mo". */
  function tablePill(className, figure, unit) {
    const pill = make("span", "pt-pill " + className, figure);
    pill.appendChild(make("small", null, unit));
    return pill;
  }

  /** How far this plan goes against the biggest figure in the table. */
  function tableMeter(value, top) {
    const bar = make("span", "pt-meter");
    bar.setAttribute("aria-hidden", "true");
    const fill = make("i");
    fill.style.width = Math.max(3, Math.min(100, (value / top) * 100)).toFixed(1) + "%";
    bar.appendChild(fill);
    return bar;
  }

  /** A plan's images a month: its own tier line, else media's IMAGE_PLANS; 0 for none. */
  function imageCount(plan) {
    const hit = /\d[\d,]*/.exec(imageAllowance(plan.features));
    return hit ? Number(hit[0].replace(/,/g, "")) : IMAGE_PLANS[plan.id] || 0;
  }

  /** The shown names of these house ids, in order, skipping any gone or hidden. */
  function shownNames(ids) {
    return ids.flatMap((id) => {
      const model = HOUSE_MODELS.find((entry) => entry.id === id);
      return model && !GLOBAL_HIDDEN.has(id) ? [houseWords(model).label] : [];
    });
  }

  /** "like GPT-5.5 and Claude Opus 4.7": two names for a group too long to list. */
  function likeNames(names) {
    return names.length ? "like " + names.slice(0, 2).join(" and ") : "";
  }

  /**
   * The table's rows, top to bottom. A band names the group under it; every
   * other row has its words on the left and one cell per plan. The meters
   * read against the biggest figure among the plans `shown` - a Max size
   * flipped to on the switch goes past it and simply fills its bar.
   */
  function tableRows(shown) {
    const scale = (plan) => plan.weekly_tokens / PLUS_WEEKLY_TOKENS;
    const top = {
      scale: Math.max(...shown.map(scale)),
      hours: Math.max(...shown.map((plan) => freeHours(plan.id))),
      images: Math.max(1, ...shown.map(imageCount)),
    };
    const everyday = shownNames(EVERYDAY.ids);
    const frontier = shownNames(FRONTIER.ids.filter((id) => !AT_LIST_PRICE.ids.includes(id)));
    const ownMonth = shownNames([UNCENSORED.id, FAST.id]);
    const newest = shownNames(AT_LIST_PRICE.ids.filter((id) => FRONTIER.ids.includes(id)));
    const hours = (count) => count + (count === 1 ? " hour" : " hours");

    const rows = [
      { band: "How much you get" },
      {
        icon: "bolt",
        title: "Everyday models",
        note: "one amount shared by " + everyday.length + " models, " + likeNames(everyday),
        cell: (plan) =>
          offerLive(plan.id)
            ? [tablePill("is-every", "Unlimited", "until " + EVERYDAY_OFFER.until), tableMeter(1, 1)]
            : [tablePill("is-every", "Up to " + groupPesos(EVERYDAY.plusUsd, scale(plan)), "/mo"), tableMeter(scale(plan), top.scale)],
      },
      {
        icon: "spark",
        title: "Frontier models",
        note: "an amount for each of " + frontier.length + " models, " + likeNames(frontier),
        cell: (plan) => [
          tablePill("is-each", groupPesos(FRONTIER.plusUsd, scale(plan)), "/mo each"),
          tableMeter(scale(plan), top.scale),
        ],
      },
    ];
    if (ownMonth.length) {
      rows.push({
        icon: "flame",
        title: "Uncensored and Fast",
        note: "DeepSeek's Uncensored and 1017-Fast, an amount each",
        cell: (plan) => {
          const own = [UNCENSORED, FAST].map((entry) => groupPesos(entry.plusUsd, scale(plan)));
          const pills = own[0] === own[1] ? [tablePill("is-each", own[0], "/mo each")] : own.map((figure) => tablePill("is-each", figure, "/mo"));
          return [...pills, tableMeter(scale(plan), top.scale)];
        },
      });
    }
    rows.push(
      {
        icon: "clock",
        title: "Free time every day",
        note: "on " + freeModelNames().join(" and ") + ", unlimited while it lasts",
        cell: (plan) => [make("span", "pt-num", hours(freeHours(plan.id))), tableMeter(freeHours(plan.id), top.hours)],
      },
      {
        icon: "image",
        title: "Images a month",
        note: IMAGE_MODEL.label,
        cell: (plan) => {
          const count = imageCount(plan);
          return count ? [make("span", "pt-num", count.toLocaleString("en-PH")), tableMeter(count, top.images)] : [tableNo()];
        },
      },
      { band: "Models and tools" }
    );
    if (newest.length) {
      rows.push({
        icon: "gem",
        title: newest.join(" and "),
        note: "the newest Claude models, at their official price",
        cell: (plan) =>
          TOP_TIER_PLANS.has(plan.id)
            ? [tableYes(), make("span", "pt-sub", groupPesos(AT_LIST_PRICE.plusUsd, scale(plan)) + "/mo each")]
            : [tableNo()],
      });
    }
    // The Roblox row waits for the Roblox plan itself: until it is on sale, no
    // other plan's column claims its skills either.
    if (plans.some((plan) => plan.id === "roblox")) {
      rows.push({
        icon: "cube",
        title: "Roblox skills",
        note: "build games with Roblox Studio",
        cell: (plan) => [ROBLOX_SKILL_PLANS.has(plan.id) ? tableYes() : tableNo()],
      });
    }
    rows.push(
      {
        icon: "cursor",
        title: "Computer use",
        note: "the AI works your screen for you",
        cell: (plan) => [(plan.features || []).some((line) => /computer use/i.test(line)) ? tableYes() : tableNo()],
      },
      {
        icon: "film",
        title: "Motion video",
        note: "animated videos made from code",
        cell: () => [tableYes()],
      },
      {
        icon: "clap",
        title: "Video generation",
        note: "videos from a text prompt",
        cell: () => {
          const soon = make("span", "pt-soon", "Coming soon");
          soon.prepend(make("i"));
          return [soon];
        },
      }
    );
    return rows;
  }

  /** A row's words for the left column: the icon, the title and its note. */
  function tableLabel(row) {
    const cell = make("div", "pt-cell pt-label");
    const words = make("div");
    words.append(make("b", null, row.title), make("span", "pt-note", row.note));
    cell.append(tableIcon(row.icon), words);
    return cell;
  }

  /** The left column: what the table compares, then each row's words. */
  function tableLabels(rows) {
    const col = make("div", "pt-col pt-labels");
    const head = make("div", "pt-cell pt-head");
    head.append(
      make("h3", "pt-title", "Compare plans"),
      make("p", "pt-head-note", "Amounts are each plan's monthly usage, in pesos. ")
    );
    head.lastChild.appendChild(listButton("See every model"));
    col.appendChild(head);
    for (const row of rows) {
      col.appendChild(row.band ? make("div", "pt-cell pt-band", row.band) : tableLabel(row));
    }
    return col;
  }

  /**
   * One plan's column: its head (name, price, button) and a cell per row.
   * Each value cell carries its row's title too, which a phone shows beside
   * the value and a wide screen keeps for screen readers.
   */
  function tableColumnCells(plan, rows) {
    const head = make("div", "pt-cell pt-head");
    const flag = make("span", "pt-flag" + (plan.badge ? "" : " is-ghost"));
    if (plan.badge) {
      flag.appendChild(tableIcon("star", "pt-flag-star"));
      flag.append(plan.badge);
    } else {
      flag.setAttribute("aria-hidden", "true");
    }
    const name = make("h3", "pt-name");
    if (plan.id === "roblox") {
      name.classList.add("is-mark");
      name.innerHTML = ROBLOX_MARK;
    } else {
      name.textContent = plan.label.replace(/\s*\(.*\)\s*$/, "");
    }
    const tagline = plan.tagline && !/tokens/i.test(plan.tagline) ? plan.tagline : PLAN_FOR[plan.id];
    head.append(flag, name);
    if (tagline) head.appendChild(make("p", "pt-for", tagline));

    const price = make("div", "pt-price");
    if (plan.compare_at) {
      const was = make("p", "pt-was-line");
      was.appendChild(make("s", "pt-was", peso(plan.compare_at)));
      const off = Math.round((1 - plan.amount / plan.compare_at) * 100);
      if (off > 0) was.appendChild(make("span", "pt-save", "Save " + off + "%"));
      price.appendChild(was);
    }
    const now = make("p", "pt-now");
    now.append(make("strong", null, peso(plan.amount)), make("small", null, "/month"));
    price.appendChild(now);
    // Always the plan's own name: "Lite (limited time)" reads "Choose Lite".
    const buy = make("a", "buy pt-btn", "Choose " + plan.label.replace(/\s*\(.*\)\s*$/, ""));
    buy.href = "pay.html?plan=" + encodeURIComponent(plan.id);
    head.append(price, buy);

    const cells = [head];
    for (const row of rows) {
      if (row.band) {
        cells.push(make("div", "pt-cell pt-band", row.band));
        continue;
      }
      const cell = make("div", "pt-cell pt-value");
      cell.append(make("span", "pt-k", row.title), ...row.cell(plan));
      cells.push(cell);
    }
    return cells;
  }

  function tableColumnClass(plan) {
    return (
      "pt-col" +
      (plan.style === "featured" ? " is-featured" : "") +
      (plan.id === "roblox" ? " is-roblox" : "")
    );
  }

  function tableColumn(plan, rows) {
    const col = make("div", tableColumnClass(plan));
    col.setAttribute("data-plan", plan.id);
    col.setAttribute("data-plan-label", plan.label.replace(/\s*\(.*\)\s*$/, ""));
    col.append(...tableColumnCells(plan, rows));
    return col;
  }

  /**
   * A group's column, with the same size switch its card has: the column is
   * painted from the chosen tier and the switch swaps it, keeping the hooks
   * index.html's account script reads (data-variants, data-variant).
   */
  function tableGroupColumn(variants, rows) {
    const col = make("div");
    col.setAttribute("data-variants", variants.map((plan) => plan.id).join(" "));
    let chosen = 0;
    const paint = () => {
      const plan = variants[chosen];
      col.className = tableColumnClass(plan);
      col.setAttribute("data-plan", plan.id);
      col.setAttribute("data-plan-label", plan.label);
      const cells = tableColumnCells(plan, rows);
      const choices = make("span", "plan-switch");
      choices.setAttribute("role", "radiogroup");
      choices.setAttribute("aria-label", plan.group + " usage");
      variants.forEach((variant, index) => {
        const option = make("button", "plan-switch-opt" + (index === chosen ? " is-on" : ""), shortName(variant));
        option.type = "button";
        option.setAttribute("role", "radio");
        option.setAttribute("aria-checked", String(index === chosen));
        option.setAttribute("data-variant", variant.id);
        option.addEventListener("click", (event) => {
          if (index === chosen) return;
          chosen = index;
          paint();
          if (event.isTrusted) col.querySelector('[data-variant="' + variant.id + '"]')?.focus();
          // Keep the card above on the same size.
          document.querySelector('.pc [data-variant="' + variant.id + '"]:not(.is-on)')?.click();
          document.dispatchEvent(new CustomEvent("horma:plan-switch", { detail: { plan: variant.id } }));
        });
        choices.appendChild(option);
      });
      const name = cells[0].querySelector(".pt-name");
      name.textContent = plan.group;
      // The switch takes the badge row the other columns leave empty, so every
      // plan's name and line under it stay level; a group with a badge keeps it.
      const flag = cells[0].querySelector(".pt-flag");
      if (flag.classList.contains("is-ghost")) flag.replaceWith(choices);
      else name.appendChild(choices);
      col.replaceChildren(...cells);
    };
    paint();
    return col;
  }

  /** A word for a plan's corner chip when it has no badge of its own. */
  const PLAN_TAG = { pro5x: "Heavy work" };

  /** What the cards' bars read against; planTable sets it before building them. */
  let cardTop = { scale: 1, hours: 1, images: 1 };

  /**
   * A card's measured rows - the same figures as the compare table's rows, so
   * card and table agree. Each has its label, the note under it, the value and
   * how full its bar is against the biggest plan shown.
   */
  function planMetrics(plan) {
    const scale = plan.weekly_tokens / PLUS_WEEKLY_TOKENS;
    const share = Math.min(1, scale / cardTop.scale);
    const everyday = shownNames(EVERYDAY.ids);
    const frontier = shownNames(FRONTIER.ids.filter((id) => !AT_LIST_PRICE.ids.includes(id)));
    const own = shownNames([UNCENSORED.id, FAST.id]);
    const hours = freeHours(plan.id);
    const images = imageCount(plan);
    const unlimited = offerLive(plan.id);
    const rows = [
      {
        label: "Everyday models",
        note: everyday.length + (unlimited ? " models, unlimited in the app and CLI until " + EVERYDAY_OFFER.until : " models, one shared amount"),
        value: unlimited ? "Unlimited" : "Up to " + groupPesos(EVERYDAY.plusUsd, scale),
        unit: unlimited ? "" : "/mo",
        fill: unlimited ? 1 : share,
        lead: true,
        offer: unlimited,
      },
      {
        label: "Frontier models",
        note: frontier.length + " models, an amount each",
        value: groupPesos(FRONTIER.plusUsd, scale),
        unit: "/mo each",
        fill: share,
      },
    ];
    if (own.length) {
      const first = groupPesos(UNCENSORED.plusUsd, scale);
      const second = groupPesos(FAST.plusUsd, scale);
      rows.push({
        label: "Uncensored & Fast",
        note: "DeepSeek Uncensored & 1017-Fast",
        value: first === second ? first : first + " / " + second,
        unit: first === second ? "/mo each" : "/mo",
        fill: share,
      });
    }
    rows.push({
      label: "Free time daily",
      note: freeModelNames().join(" & "),
      value: hours + (hours === 1 ? " hour" : " hours"),
      unit: "",
      fill: Math.min(1, hours / cardTop.hours),
    });
    rows.push({
      label: "Images / mo",
      note: IMAGE_MODEL.label,
      value: images ? images.toLocaleString("en-PH") : "—",
      unit: "",
      fill: Math.min(1, images / cardTop.images),
    });
    return rows;
  }

  /** The yes/no extras as chips: [words, is it a headline extra]. */
  function planChips(plan) {
    const chips = [];
    const newest = shownNames(AT_LIST_PRICE.ids.filter((id) => FRONTIER.ids.includes(id)));
    if (newest.length && TOP_TIER_PLANS.has(plan.id)) chips.push(["Newest Claude models", true]);
    if (plans.some((entry) => entry.id === "roblox") && ROBLOX_SKILL_PLANS.has(plan.id)) chips.push(["Roblox skills", true]);
    if ((plan.features || []).some((line) => /computer use/i.test(line))) chips.push(["Computer use", false]);
    chips.push(["Motion video", false]);
    return chips;
  }

  /** One measured row: label and value, the note, the bar. */
  function metricRow(row, className) {
    const box = make("div", className + (row.lead ? " is-lead" : "") + (row.offer ? " is-offer" : ""));
    const top = make("div", "pc-metric-top");
    const value = make("span", "pc-metric-value", row.value);
    if (row.unit) value.appendChild(make("small", null, " " + row.unit));
    top.append(make("span", "pc-metric-label", row.label), value);
    const bar = make("span", "pc-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = make("i");
    fill.style.setProperty("--fill", Math.max(3, row.fill * 100).toFixed(1) + "%");
    bar.appendChild(fill);
    box.append(top, make("p", "pc-metric-note", row.note), bar);
    return box;
  }

  function chipRow(plan) {
    const row = make("div", "pc-chips");
    for (const [words, hot] of planChips(plan)) {
      const chip = make("span", "pc-chip" + (hot ? " is-hot" : ""));
      chip.append(make("b", null, "✓"), words);
      row.appendChild(chip);
    }
    return row;
  }

  function priceBlock(plan) {
    const price = make("div", "pc-price");
    if (plan.compare_at) {
      const was = make("p", "pc-was-line");
      was.appendChild(make("s", null, peso(plan.compare_at)));
      const off = Math.round((1 - plan.amount / plan.compare_at) * 100);
      if (off > 0) was.appendChild(make("span", "pc-save", "Save " + off + "%"));
      price.appendChild(was);
    }
    const now = make("p", "pc-now");
    now.append(make("strong", null, peso(plan.amount)), make("small", null, "/month"));
    price.appendChild(now);
    return price;
  }

  /** One pricing card's insides, painted from a tier (a group card repaints it). */
  function pricingCardBody(plan, card) {
    const plain = plan.label.replace(/\s*\(.*\)\s*$/, "");
    const head = make("div", "pc-head");
    head.appendChild(make("h3", "pc-name", plan.group || plain));
    // The corner: a group's size switch, the plan's own badge, or a quiet tag
    // (the words in the label's brackets, like "limited time").
    const bracket = /\(([^)]+)\)\s*$/.exec(plan.label);
    const tag = PLAN_TAG[plan.id] || (bracket ? bracket[1].charAt(0).toUpperCase() + bracket[1].slice(1) : "");
    if (card.switcher) head.appendChild(card.switcher);
    else if (plan.badge) {
      const flag = make("span", "pc-flag");
      flag.appendChild(tableIcon("star", "pc-flag-star"));
      flag.append(plan.badge);
      head.appendChild(flag);
    } else if (tag) head.appendChild(make("span", "pc-tag", tag));

    const tagline = plan.tagline && !/tokens/i.test(plan.tagline) ? plan.tagline : PLAN_FOR[plan.id];
    const buy = make("a", "buy pc-btn", "Choose " + plain);
    buy.href = "pay.html?plan=" + encodeURIComponent(plan.id);

    const metrics = make("div", "pc-metrics");
    metrics.append(...planMetrics(plan).map((row) => metricRow(row, "pc-metric")));

    card.replaceChildren(head, make("p", "pc-for", tagline || ""), priceBlock(plan), buy, metrics, viewModelsButton(plan), chipRow(plan));
    // Every card on the promo carries the flag and the ring (offer.css).
    const flagged = offerLive(plan.id);
    card.classList.toggle("is-offer", flagged);
    if (flagged) card.prepend(make("p", "pc-offer-flag", "Unlimited Everyday until " + EVERYDAY_OFFER.until));
  }

  /**
   * The speciality tier (Roblox) as a wide banner under the cards: its name
   * and price, its figures as tiles, and its own button. It carries the same
   * hooks as a card (.pc, data-plan, .buy), so the picker and the account
   * script treat it as one.
   */
  function robloxBanner(plan) {
    const card = make("article", "pc pc-wide is-roblox");
    card.setAttribute("data-plan", plan.id);
    card.setAttribute("data-plan-label", plan.label.replace(/\s*\(.*\)\s*$/, ""));
    card._amount = plan.amount;

    const lead = make("div", "pc-wide-lead");
    lead.appendChild(make("span", "pc-tag is-red", "Speciality tier · Roblox games"));
    const title = make("div", "pc-wide-title");
    const name = make("h3", "pc-name is-mark");
    name.innerHTML = ROBLOX_MARK;
    title.append(name, priceBlock(plan));
    const tagline = plan.tagline && !/tokens/i.test(plan.tagline) ? plan.tagline : PLAN_FOR[plan.id];
    lead.append(title, make("p", "pc-for", (tagline || "") + ", with the Roblox skills and the newest Claude models."));

    const tiles = make("div", "pc-tiles");
    const scale = plan.weekly_tokens / PLUS_WEEKLY_TOKENS;
    const rows = planMetrics(plan).filter((row) => row.value !== "—");
    tiles.append(...rows.map((row) => metricRow(row, "pc-tile")));
    const extra = (label, value, note) => {
      const tile = make("div", "pc-tile is-yes");
      const top = make("div", "pc-metric-top");
      top.append(make("span", "pc-metric-label", label), make("span", "pc-metric-value", value));
      tile.append(top, make("p", "pc-metric-note", note));
      return tile;
    };
    const newest = shownNames(AT_LIST_PRICE.ids.filter((id) => FRONTIER.ids.includes(id)));
    if (newest.length && TOP_TIER_PLANS.has(plan.id)) {
      tiles.appendChild(extra("Newest Claude", "✓ " + groupPesos(AT_LIST_PRICE.plusUsd, scale) + " /mo each", newest.join(" & ")));
    }
    tiles.appendChild(extra("Included tools", "✓ Included", planChips(plan).map(([words]) => words).filter((words) => !/claude/i.test(words)).join(" · ")));

    const buy = make("a", "buy pc-btn", "Choose " + plan.label.replace(/\s*\(.*\)\s*$/, ""));
    buy.href = "pay.html?plan=" + encodeURIComponent(plan.id);
    const side = make("div", "pc-wide-side");
    side.append(buy, viewModelsButton(plan));

    card.append(lead, tiles, side);
    return card;
  }

  /** "Help me choose": each answer points at one plan. Only plans on sale are offered. */
  const PICKS = [
    ["lite", "Try it out"],
    ["pro", "Daily builder"],
    ["roblox", "Roblox dev"],
    ["pro5x", "Heavy work"],
    ["max20x", "Nonstop 24/7"], // the biggest Max size, 20x
  ];

  /**
   * The picker above the cards, one segmented control: "All plans", or an
   * answer that lights its plan and dims the rest.
   */
  function planPicker(wrap, list) {
    const offered = PICKS.filter(([id]) => list.some((plan) => plan.id === id));
    if (offered.length < 2) return null;
    const box = make("div", "pc-pick");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Help me choose a plan");
    const buttons = [];
    const choose = (id, button) => {
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      wrap.classList.toggle("has-pick", Boolean(id));
      for (const card of wrap.querySelectorAll(".pc")) {
        const ids = (card.getAttribute("data-variants") || card.getAttribute("data-plan")).split(" ");
        card.classList.toggle("is-pick", Boolean(id) && ids.includes(id));
      }
      if (!id) return;
      // A grouped card opens on the size the answer names.
      wrap.querySelector('.pc [data-variant="' + id + '"]:not(.is-on)')?.click();
      // Stacked cards (phones, tablets): bring the match into view.
      if (window.matchMedia("(max-width: 1179px)").matches) {
        wrap.querySelector(".pc.is-pick")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };
    for (const [id, words] of [["", "All plans"], ...offered]) {
      const button = make("button", "pc-pick-opt", words);
      button.type = "button";
      button.setAttribute("aria-pressed", String(!id));
      button.addEventListener("click", () => choose(id, button));
      buttons.push(button);
      box.appendChild(button);
    }
    return box;
  }

  /**
   * The cards above the compare table. A group (Max) gets one card with its
   * size switch; choosing a size also flips the table's column to match.
   */
  function pricingCard(variants) {
    const card = make("article", "pc");
    let chosen = 0;
    const paint = () => {
      const plan = variants[chosen];
      card.className =
        "pc" +
        (plan.style === "featured" ? " is-featured" : "") +
        (variants.length > 1 ? " is-group" : "") +
        (card.classList.contains("is-in") ? " is-in" : "") +
        (card.classList.contains("is-pick") ? " is-pick" : "");
      // The hooks index.html's account script reads, same as the table's columns.
      card.setAttribute("data-plan", plan.id);
      card.setAttribute("data-plan-label", variants.length > 1 ? plan.label : plan.label.replace(/\s*\(.*\)\s*$/, ""));
      if (variants.length > 1) card.setAttribute("data-variants", variants.map((entry) => entry.id).join(" "));
      card.switcher = null;
      if (variants.length > 1) {
        const choices = make("span", "plan-switch pc-switch");
        choices.setAttribute("role", "radiogroup");
        choices.setAttribute("aria-label", plan.group + " usage");
        variants.forEach((variant, index) => {
          const option = make("button", "plan-switch-opt" + (index === chosen ? " is-on" : ""), shortName(variant));
          option.type = "button";
          option.setAttribute("role", "radio");
          option.setAttribute("aria-checked", String(index === chosen));
          option.setAttribute("data-variant", variant.id);
          option.addEventListener("click", (event) => {
            if (index === chosen) return;
            chosen = index;
            paint();
            // Only a real press keeps focus; a sync from the table must not steal it.
            if (event.isTrusted) card.querySelector(".pc-switch .is-on")?.focus();
            // Keep the compare table on the same size.
            document.querySelector('.pt [data-variant="' + variant.id + '"]:not(.is-on)')?.click();
            document.dispatchEvent(new CustomEvent("horma:plan-switch", { detail: { plan: variant.id } }));
          });
          choices.appendChild(option);
        });
        card.switcher = choices;
      }
      pricingCardBody(plan, card);
      // A flipped size counts the price from the old figure to the new one.
      const before = card._amount;
      card._amount = plan.amount;
      if (before !== undefined && before !== plan.amount) rollPrice(card.querySelector(".pc-now strong"), before, plan.amount);
    };
    paint();
    return card;
  }

  /** Count a card's price from one figure to another (skipped for reduced motion). */
  function rollPrice(node, from, to) {
    if (!node || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = performance.now();
    const tick = (now) => {
      if (!node.isConnected) return;
      const k = Math.min(1, Math.max(0, (now - start) / 650));
      node.textContent = peso(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /**
   * The cards' motion: they rise in one after another the first time they are
   * seen (pricing.css, .is-in) while each price counts up, and a soft light
   * follows the pointer across them (--mx / --my).
   */
  function wakePricing(row) {
    // Once a frame at most, however fast the pointer moves.
    let pointer = null;
    row.addEventListener("pointermove", (event) => {
      const first = !pointer;
      pointer = event;
      if (!first) return;
      requestAnimationFrame(() => {
        for (const card of row.querySelectorAll(".pc")) {
          const box = card.getBoundingClientRect();
          card.style.setProperty("--mx", pointer.clientX - box.left + "px");
          card.style.setProperty("--my", pointer.clientY - box.top + "px");
        }
        pointer = null;
      });
    });
    // The turning border and the button sheen rest while the cards are off screen.
    if ("IntersectionObserver" in window) {
      new IntersectionObserver((entries) => {
        row.classList.toggle("is-away", !entries[entries.length - 1].isIntersecting);
      }).observe(row);
    }
    // Each card rises in the first time it is seen, and its price counts up.
    // Per card, not per row: stacked on a phone the row is far taller than
    // the screen, and the cards arrive one at a time.
    const cards = [...row.querySelectorAll(".pc")];
    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      for (const card of cards) card.classList.add("is-in");
      return;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          seen.unobserve(entry.target);
          entry.target.classList.add("is-in");
          rollPrice(entry.target.querySelector(".pc-now strong"), 0, entry.target._amount);
        }
      },
      { rootMargin: "0px 0px -8% 0px" }
    );
    for (const card of cards) seen.observe(card);
  }

  /**
   * The ways to pay, as logos under the cards - no words. The marks are the
   * brands' own files in assets/pay/ (GCash, Maya and QR Ph from Wikimedia
   * Commons, PayPal from simple-icons); "any bank app" is a plain bank icon.
   * Each sits on a white chip in both themes, as the logos are drawn for white.
   */
  function payRow() {
    const strip = make("div", "pay-strip");
    const words = make("p", "pay-words");
    words.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5.5c0 4.2 2.9 7.6 7 9.5 4.1-1.9 7-5.3 7-9.5V6z"/><path d="m9 12 2.2 2.2L15.2 10"/></svg>';
    words.append("Turns on when your QR Ph payment lands \u00b7 Cancel anytime");
    const row = make("div", "pay-row");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Ways to pay");
    const ways = [
      ["qrph", "QR Ph"],
      ["gcash", "GCash"],
      ["maya", "Maya"],
      ["bank", "Any bank app"],
      ["paypal", "PayPal"],
    ];
    for (const [id, name] of ways) {
      const chip = make("span", "pay-chip is-" + id);
      chip.title = name;
      if (id === "bank") {
        chip.setAttribute("role", "img");
        chip.setAttribute("aria-label", name);
        chip.innerHTML =
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9.5 12 4l9 5.5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20.5h18" /></svg>';
      } else {
        const logo = document.createElement("img");
        logo.src = "assets/pay/" + id + ".svg";
        logo.alt = name;
        logo.loading = "lazy";
        logo.decoding = "async";
        chip.appendChild(logo);
      }
      row.appendChild(chip);
    }
    strip.append(words, row);
    return strip;
  }

  /** The "Compare every detail" button and the table it opens. */
  function compareDrawer(table, foot) {
    const wrap = make("div", "pt-compare");
    const toggle = make("button", "pt-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.append(make("span", null, "Compare every model & limit"));
    toggle.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>');
    const drawer = make("div", "pt-drawer");
    drawer.id = "pt-drawer";
    drawer.hidden = true;
    toggle.setAttribute("aria-controls", drawer.id);
    drawer.append(table);
    if (foot) drawer.append(foot);
    toggle.addEventListener("click", () => {
      const open = drawer.hidden;
      drawer.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.firstChild.textContent = open ? "Hide the comparison" : "Compare every model & limit";
    });
    wrap.append(toggle, drawer);
    return wrap;
  }

  /** The home page's pricing table: plans side by side, rows lined up to compare. */
  function planTable(list) {
    const groups = planGroups(list);
    const shown = groups.map((members) => members[0]);
    const rows = tableRows(shown);
    const table = make("div", "pt");
    table.style.setProperty("--pt-plans", String(groups.length));
    table.style.setProperty("--pt-rows", String(rows.length + 1));
    table.append(
      tableLabels(rows),
      ...groups.map((members) => (members.length > 1 ? tableGroupColumn(members, rows) : tableColumn(members[0], rows)))
    );
    let foot = null;
    if (list.every((plan) => (plan.features || []).some((line) => /^(all|every) features?$/i.test(line)))) {
      foot = make("p", "pt-foot", "Every plan includes the full app: chat, computer use and motion video. A dash (—) means that model or skill isn't in that plan.");
    }
    // The cards lead, the speciality tier (Roblox) sits under them as a banner,
    // and the full table waits behind the compare button.
    const special = groups.find((members) => members.length === 1 && members[0].id === "roblox");
    const core = groups.filter((members) => members !== special);
    cardTop = {
      scale: Math.max(...shown.map((plan) => plan.weekly_tokens / PLUS_WEEKLY_TOKENS)),
      hours: Math.max(...shown.map((plan) => freeHours(plan.id))),
      images: Math.max(1, ...shown.map(imageCount)),
    };
    const wrap = make("div", "pc-wrap");
    // The icon sprite lives with the cards: the table may be closed (hidden).
    wrap.innerHTML = TABLE_ICONS;
    const row = make("div", "pc-row");
    row.style.setProperty("--pc-count", String(core.length));
    row.append(
      ...core.map((members, index) => {
        const card = pricingCard(members);
        card.style.setProperty("--i", String(index));
        return card;
      })
    );
    wrap.appendChild(row);
    if (special) {
      const banner = robloxBanner(special[0]);
      banner.style.setProperty("--i", String(core.length));
      wrap.appendChild(banner);
    }
    wakePricing(wrap);
    const picker = planPicker(wrap, list);
    return [...(picker ? [picker] : []), wrap, compareDrawer(table, foot), payRow()];
  }

  /** The pricing cards and the account page's picker, from the tiers. */
  function paintPlans() {
    if (!plans.length) return;
    for (const holder of document.querySelectorAll("[data-plan-table]")) {
      holder.className = "pt-host";
      holder.replaceChildren(...planTable(plans));
    }
    for (const holder of document.querySelectorAll("[data-plan-cards]")) {
      const cards = cardsFor(plans);
      holder.replaceChildren(...cards);
      holder.style.setProperty("--plan-count", String(cards.length));
    }
    for (const holder of document.querySelectorAll("[data-plan-options]")) {
      holder.replaceChildren(
        ...plans.map((plan) => {
          const row = make("div", "plan-option");
          row.setAttribute("data-plan", plan.id);
          const name = make("div", "plan-option-name", plan.label);
          name.appendChild(make("span", null, peso(plan.amount) + "/mo"));
          const choose = make("a", "plan-choose", "Choose");
          choose.href = "pay.html?plan=" + encodeURIComponent(plan.id);
          const current = make("span", "plan-current", "Current plan");
          current.hidden = true;
          row.append(name, choose, current);
          return row;
        })
      );
    }
  }

  /**
   * While the offer is closed the blocks offering it leave the page entirely,
   * rather than being hidden. index.html decides for itself whether to show the
   * button for a signed-in visitor, and removing the node means that decision
   * can never put it back - whichever of the two requests answers first.
   */
  function paintTrial() {
    if (window.HORMA_CONFIG.trial.enabled) return;
    for (const node of document.querySelectorAll("[data-trial]")) node.remove();
    for (const note of document.querySelectorAll("[data-trial-off]")) {
      note.hidden = false;
    }
  }

  /** The spellings of "off" that mean off; anything else leaves the offer up. */
  const OFF = ["0", "false", "no"];

  function isOff(value) {
    if (value === false) return true;
    return OFF.includes(String(value ?? "").trim().toLowerCase());
  }

  const text = (value, max) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";

  /** A token count off the tier list; anything unusable reads as 0. */
  const tokens = (value) => {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? Math.round(count) : 0;
  };

  /** The response is only believed where it makes sense as a price. */
  function adopt(config) {
    const list = config && Array.isArray(config.plans) ? config.plans : null;
    if (list && list.length) {
      plans.length = 0;
      for (const raw of list) {
        const amount = Number(raw && raw.amount);
        if (!raw || typeof raw.id !== "string" || !Number.isInteger(amount) || amount <= 0) continue;
        const compare = Number(raw.compare_at);
        plans.push({
          id: raw.id,
          label: text(raw.label, 40) || raw.id,
          amount,
          compare_at: Number.isInteger(compare) && compare > amount ? compare : null,
          tagline: text(raw.tagline, 160),
          badge: text(raw.badge, 30),
          style: text(raw.style, 20) || "standard",
          button: text(raw.button, 40),
          trial_tag: raw.trial_tag === true,
          group: text(raw.group, 30),
          qr_url: typeof raw.qr_url === "string" ? raw.qr_url : "",
          // The windows the account is capped by, straight from the tier list
          // (public_config computes them with the same functions the caps
          // use). plans.html paints them; a 0 means the database has not run
          // the windows migration yet, and the printed table stands.
          weekly_tokens: tokens(raw.weekly_tokens),
          five_hour_tokens: tokens(raw.five_hour_tokens),
          features: Array.isArray(raw.features)
            ? raw.features.map((feature) => text(feature, 120)).filter(Boolean).slice(0, 12)
            : [],
        });
      }
      for (const plan of plans) prices[plan.id] = plan.amount;
    }
    const next = config && config.prices;
    if (next && typeof next === "object") {
      for (const plan of Object.keys(next)) {
        const amount = Number(next[plan]);
        if (Number.isInteger(amount) && amount > 0) prices[plan] = amount;
      }
    }
    if (plans.length) prices.from = Math.min(...plans.map((plan) => plan.amount));
    RENAMES.clear();
    const aliases = config && Array.isArray(config.aliases) ? config.aliases : [];
    for (const raw of aliases) {
      const id = text(raw && raw.id, 60);
      const label = text(raw && raw.label, 60);
      if (!id || !label) continue;
      RENAMES.set(id, { label, company: text(raw && raw.company, 40) });
    }
    // Each changed usage multiple, shown in the model list.
    MULTIPLES.clear();
    const usage = config && Array.isArray(config.usage) ? config.usage : [];
    for (const raw of usage) {
      const id = text(raw && raw.id, 60);
      const multiple = Number(raw && raw.multiple);
      if (id && Number.isFinite(multiple) && multiple > 0) MULTIPLES.set(id, multiple);
    }
    // The shelf's cards and windows as the database states them. Only a
    // complete three-figure card is believed; anything else keeps the
    // compiled one.
    SERVER_CARDS.clear();
    SERVER_CONTEXT.clear();
    const shelf = config && Array.isArray(config.house_models) ? config.house_models : [];
    for (const raw of shelf) {
      const id = text(raw && raw.id, 60);
      if (!id) continue;
      const window = text(raw && raw.context, 12);
      if (window) SERVER_CONTEXT.set(id, window);
      const price = raw && raw.price;
      if (
        Array.isArray(price) &&
        price.length === 3 &&
        price.every((figure) => Number.isFinite(Number(figure)) && Number(figure) >= 0)
      ) {
        SERVER_CARDS.set(id, price.map(Number));
      }
    }
    // The global deny list, for the "Temporarily unavailable" state.
    GLOBAL_HIDDEN.clear();
    const hidden = config && Array.isArray(config.hidden) ? config.hidden : [];
    for (const raw of hidden) {
      const id = text(raw, 60);
      if (id) GLOBAL_HIDDEN.add(id);
    }
    // The marker list follows the renames, so a renamed name still wears its
    // marker and the shipped spelling stops matching once it is replaced.
    PERK_MARKS = perkMarks();
    // A missing answer leaves the trial offered: an unreachable settings call
    // must never be what closes the offer.
    if (config && isOff(config.trial_enabled)) {
      window.HORMA_CONFIG.trial.enabled = false;
    }
  }

  /**
   * The printed cards in index.html carry the claim already, with the word
   * that opens the list. The rebuild above replaces them from the tier list -
   * but when the request never lands the printed markup is all there is, so
   * those links are wired here as well. A printed link and a rebuilt one open
   * the same list.
   */
  function wirePrintedLinks() {
    for (const node of document.querySelectorAll("[data-model-list]")) {
      if (node.dataset.modelListWired) continue;
      node.dataset.modelListWired = "1";
      node.addEventListener("click", (event) => {
        event.preventDefault();
        openModelList(node, { plan: cardPlan(node) });
      });
    }
  }

  function apply(config) {
    adopt(config);
    paintPlans();
    paintCostLists();
    paintDigestNotes();
    wirePrintedLinks();
    paintPrices();
    paintTrial();
    document.dispatchEvent(
      new CustomEvent("horma:config", { detail: window.HORMA_CONFIG })
    );
    settle(window.HORMA_CONFIG);
  }

  async function load() {
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: {
          apikey: PUBLISHABLE_KEY,
          Authorization: "Bearer " + PUBLISHABLE_KEY,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      // A database that has not run the migration yet answers 404. That is not
      // an error here: the printed prices are already on the page.
      apply(res.ok ? await res.json() : null);
    } catch (err) {
      apply(null);
    }
  }

  // Test seam: the internals are exercised by a harness that runs this file
  // outside a browser. Nothing on a real page reads it.
  window.__HORMA_CONFIG_TEST__ = {
    perkLine,
    modelRow,
    perkMarks,
    adopt,
    hasSummarizedThinking,
    HOUSE_MODELS,
    RENAMES,
    GLOBAL_HIDDEN,
  };

  // The printed links are wired the moment this file runs, without waiting for
  // the tiers to land: a visitor on a slow connection can still open the list,
  // and a rebuilt card wires itself as it is built. The cost lists show the
  // shipped figures until the dashboard's land.
  wirePrintedLinks();
  paintCostLists();
  paintDigestNotes();

  void load();
})();
