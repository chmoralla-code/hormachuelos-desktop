use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

pub const KEYRING_SERVICE: &str = "com.chmoralla.hormachuelos";

/// Steps the agent may take before it is asked to summarise and stop.
pub const DEFAULT_MAX_ITERATIONS: u32 = 500;
/// Hard ceiling for the setting.
pub const MAX_MAX_ITERATIONS: u32 = 1000;
/// Helpers working at once when a big job is split across them ("Helpers at
/// once" in Settings); zero turns the splitting off. Off until the swarm plan's
/// measurements (docs/superpowers/plans/2026-11-11-swarm.md, Task 6) say how
/// many are worth it; then the default moves to 4.
pub const DEFAULT_SWARM_WORKERS: u32 = 0;
/// The most the setting offers; only a user's own key may use it all.
pub const MAX_SWARM_WORKERS: u32 = 8;
/// The built-in default before the limit was raised; migrated once.
const LEGACY_DEFAULT_ITERATIONS: u32 = 25;
/// The default from version 1 to 3: 100 steps cut long builds and videos
/// off mid-task (about 15 minutes of work), so version 4 lifts it once.
const PREVIOUS_DEFAULT_ITERATIONS: u32 = 100;
/// Bumped whenever a stored setting needs a one-time migration.
const CURRENT_SETTINGS_VERSION: u32 = 5;

pub const DEFAULT_REASONING_EFFORT: &str = "max";

/// The app ships with a single provider; the composer picker and Settings both
/// read the matching list in the frontend.
pub const ONLY_PROVIDER: &str = "hormachuelos";

pub struct HouseAlias {
    /// The catalog id: what the picker sends, what a grant names, and what the
    /// usage ledger books the spent tokens under.
    pub id: &'static str,
    /// The name the client reads, and the one an identity question answers.
    pub label: &'static str,
    /// The company that publishes the model, as the site lists it among its
    /// providers. An identity question answers with it ("... from OpenAI"),
    /// so the picker name comes with a maker instead of a house claim.
    pub company: &'static str,
    /// The model id the provider is actually called with.
    pub request: &'static str,
    /// What the name costs against a plan window. Every row but the flagship
    /// is charged at the rates its maker publishes, which is what makes the
    /// name cost what the picker promises; the plan's own cut then turns those
    /// into the "3x usage" the cards carry (see `usage::rate_for` and
    /// `usage::PROMISED_MULTIPLE`). The flagship is priced by the house itself.
    pub deal: AliasDeal,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AliasPrice {
    pub input: f64,
    pub output: f64,
    pub cache: f64,
}

/// How a house name is charged against a plan window.
#[derive(Debug, Clone, Copy)]
pub enum AliasDeal {
    /// At the maker's own published rates, cut by the plan's own allowance
    /// (see `usage::PROMISED_MULTIPLE`) so the name carries the promised usage.
    Published(AliasPrice),
    Flat(f64),
}

/// A name charged at its maker's published rates.
const fn published(input: f64, output: f64, cache: f64) -> AliasDeal {
    AliasDeal::Published(AliasPrice {
        input,
        output,
        cache,
    })
}

/// A name the house prices itself: a flat multiple on every stream.
const fn flat(multiple: f64) -> AliasDeal {
    AliasDeal::Flat(multiple)
}

const HOUSE_REQUEST_MODEL: &str = "house/default";

const ASTRA_BURN: f64 = 3.0;

/// GPT-6 Sol's alias id: the second name that works, prices and looks like
/// GPT-6 Astra (see `src/components/models.ts` `isAstraFamily`).
pub const SOL_ALIAS: &str = "gpt-6-sol-house";

pub const SOL_61_ALIAS: &str = "gpt-6.1-sol-house";

pub const TERRA_61_ALIAS: &str = "gpt-6.1-terra-house";

/// What GPT 6.1 Sol charges: half the official card, stated flat.
///
/// OpenAI lists the real `gpt-6.1-sol` at $2.00 in, $10.00 out and $0.10
/// cached. Laid on the shelf as a maker-priced name, that card works out to
/// about 22 allowance units per typical token - more than twice the 10.0
/// ceiling every dear name is held inside (`usage::RATE_CEILING`), so it clamps
/// to 10.0. Halving the rates is not enough to escape that clamp: half the card
/// still lands at about 11.0, which clamps to the same 10.0 and would make the
/// discount invisible.
///
/// So the half-price card is stated here as the number it lands on: half of the
/// 10.0 a full-list name is charged once the ceiling holds it - 5.0. That is
/// what "50% of the official price" costs on this shelf, and it is the figure
/// the meter and the server's own rate table both read.
const SOL_61_BURN: f64 = 5.0;

pub const HORMACHUELOS_V2_ALIAS: &str = "hormachuelos-v2";

const HORMACHUELOS_V2_BURN: f64 = 5.0;

pub const HOUSE_ALIASES: &[HouseAlias] = &[
    HouseAlias {
        id: "gpt-6-astra",
        label: "GPT-6 Astra",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(ASTRA_BURN),
    },
    HouseAlias {
        id: SOL_ALIAS,
        label: "GPT-6 Sol",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(ASTRA_BURN),
    },
    HouseAlias {
        id: SOL_61_ALIAS,
        label: "GPT 6.1 Sol",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(SOL_61_BURN),
    },
    // OpenAI lists GPT-6.1 Terra at $1.00 in, $5.00 out and $0.05 cached.
    HouseAlias {
        id: TERRA_61_ALIAS,
        label: "GPT 6.1 Terra",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(1.00, 5.00, 0.05),
    },
    HouseAlias {
        id: "glm-5.3-flash",
        label: "GLM 5.3 Flash",
        company: "Zhipu AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.15, 0.50, 0.03),
    },
    // OpenAI lists GPT-6 Luna at $0.10 in, $0.50 out, $0.01 cached.
    HouseAlias {
        id: "gpt-6-luna",
        label: "GPT-6 Luna",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.10, 0.50, 0.01),
    },
    HouseAlias {
        id: "mimo-v2.6-flash",
        label: "MiMo V2.6 Flash",
        company: "Xiaomi",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.14, 0.28, 0.0028),
    },
    // xAI lists both Groks at $2.00 in, $6.00 out, $0.50 cached below a 200k
    // prompt. Its cached rate is the dearest on the shelf, so both land on the
    // cap; Grok 4.7 ships at Grok 4.6's price and speed.
    HouseAlias {
        id: "grok-4.6",
        label: "Grok 4.6",
        company: "xAI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(2.00, 6.00, 0.50),
    },
    HouseAlias {
        id: "grok-4.7",
        label: "Grok 4.7",
        company: "xAI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(2.00, 6.00, 0.50),
    },
    HouseAlias {
        id: "deepseek-v4-pro",
        label: "DeepSeek V4 Pro",
        company: "DeepSeek",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.66, 1.98, 0.022),
    },
    HouseAlias {
        id: "gpt-5.5",
        label: "GPT-5.5",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(5.00, 30.00, 0.50),
    },
    HouseAlias {
        id: "gpt-5.6-sol",
        label: "GPT-5.6 Sol",
        company: "OpenAI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(4.00, 20.00, 0.40),
    },
    HouseAlias {
        id: "claude-opus-5",
        label: "Claude Opus 5",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: published(5.00, 25.00, 0.50),
    },
    HouseAlias {
        id: "claude-opus-4-6-house",
        label: "Claude Opus 4.6",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: published(5.00, 25.00, 0.50),
    },
    HouseAlias {
        id: "claude-opus-4-7-house",
        label: "Claude Opus 4.7",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: published(5.00, 25.00, 0.50),
    },
    HouseAlias {
        id: "claude-sonnet-4-6-house",
        label: "Claude Sonnet 4.6",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: published(3.00, 15.00, 0.30),
    },
    // Real Claude Haiku 5.5: the gateway answers this name on Anthropic
    // itself, from the account's free daily time first (see `HAIKU_ALIAS`).
    // Its deal is Anthropic's Haiku 5.5 rates (the under-100K tier). It once
    // carried Haiku 4.5's $1/$5/$0.10, ten times the real price, which pinned
    // it at the rate ceiling and burned plans far faster than it should.
    HouseAlias {
        id: HAIKU_ALIAS,
        label: "Haiku 5.5",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.10, 0.50, 0.01),
    },
    HouseAlias {
        id: "gemini-3.8-flash-house",
        label: "Gemini 3.8 Flash",
        company: "Google",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.75, 3.75, 0.075),
    },
    HouseAlias {
        id: "qwen-3.8-flash-house",
        label: "Qwen 3.8 Flash",
        company: "Alibaba",
        request: HOUSE_REQUEST_MODEL,
        // Alibaba Model Studio, Singapore (international endpoint), USD per
        // 1M: input, output, implicit-cache read.
        deal: published(0.15, 0.47, 0.016),
    },
    HouseAlias {
        id: "step-5-preview-house",
        label: "Step 5 Preview",
        company: "StepFun",
        request: HOUSE_REQUEST_MODEL,
        // StepFun lists in RMB per 1M: 7 in, 20 out, 0.70 cached (raised from
        // 0.35 on Oct 14, 2026). Converted at 7.2 RMB to the dollar.
        deal: published(0.97, 2.78, 0.097),
    },
    HouseAlias {
        id: "gemini-4-argon-house",
        label: "Gemini 4 Argon",
        company: "Google",
        request: HOUSE_REQUEST_MODEL,
        deal: published(2.00, 10.00, 0.20),
    },
    // Gemini 4 Carbon: Google's other Gemini 4 name, on the same shelf row.
    //
    // Its card is Google's own introductory pricing for the name - $2.00 in /
    // $10.00 out / $0.10 cached per 1M - and the launch offer makes a token
    // spend half of what the shelf's 3x charges, until 15 November 2026.
    // That discount is not in this deal: it is the `alias_usage` multiple the
    // migration sets to 6x (twice the shipped 3x), and a scheduled job
    // puts the multiple back to 3x at the hour the picker's chip stops saying
    // so. A compiled deal could not expire without a release, so the card
    // states the list price and the multiple carries the offer (see
    // `20261111120000_gemini_4_carbon.sql`).
    HouseAlias {
        id: CARBON_ALIAS,
        label: "Gemini 4 Carbon",
        company: "Google",
        request: HOUSE_REQUEST_MODEL,
        deal: published(2.00, 10.00, 0.10),
    },
    HouseAlias {
        id: NEON_ALIAS,
        label: "Gemini 4 Neon",
        company: "Google",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(NEON_BURN),
    },
    HouseAlias {
        id: "claude-opus-5-5-house",
        label: "Claude Opus 5.5",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(43.56843),
    },
    HouseAlias {
        id: "claude-sonnet-5-5-house",
        label: "Claude Sonnet 5.5",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(34.801612),
    },
    HouseAlias {
        id: "mimo-v2.6-pro",
        label: "MiMo V2.6 Pro",
        company: "Xiaomi",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.435, 0.87, 0.0036),
    },
    HouseAlias {
        id: "glm-5.3",
        label: "GLM 5.3",
        company: "Zhipu AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(1.40, 4.40, 0.26),
    },
    HouseAlias {
        id: "glm-5.3-flash-house",
        label: "GLM-5.3 Flash",
        company: "Zhipu AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.15, 0.50, 0.03),
    },
    HouseAlias {
        id: "qwen-3.8-max-0902",
        label: "Qwen 3.8 Max 0902",
        company: "Alibaba",
        request: HOUSE_REQUEST_MODEL,
        deal: published(2.00, 6.00, 0.25),
    },
    HouseAlias {
        id: "muse-spark-1.3-house",
        label: "Muse Spark 1.3",
        company: "Meta",
        request: HOUSE_REQUEST_MODEL,
        deal: published(1.25, 4.25, 0.15),
    },
    HouseAlias {
        id: "minimax-m3-house",
        label: "MiniMax M3",
        company: "MiniMax",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.60, 2.40, 0.12),
    },
    HouseAlias {
        id: "kimi-k2.7-code-house",
        label: "Kimi K2.7 Code",
        company: "Moonshot AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.95, 4.00, 0.19),
    },
    HouseAlias {
        id: "qwen-3.7-plus-house",
        label: "Qwen3.7 Plus",
        company: "Alibaba",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.42, 1.69, 0.085),
    },
    HouseAlias {
        id: "kimi-k3-house",
        label: "Kimi K3",
        company: "Moonshot AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(3.00, 15.00, 0.30),
    },
    HouseAlias {
        id: "kimi-k3.1-house",
        label: "Kimi K3.1",
        company: "Moonshot AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(2.00, 10.00, 0.20),
    },
    HouseAlias {
        id: "muse-wonder",
        label: "Muse Wonder",
        company: "Meta",
        request: HOUSE_REQUEST_MODEL,
        deal: published(4.00, 20.00, 0.20),
    },
    HouseAlias {
        id: "muse-spark-open",
        label: "Muse Spark Open",
        company: "Meta",
        request: HOUSE_REQUEST_MODEL,
        deal: published(1.25, 4.25, 0.15),
    },
    HouseAlias {
        id: "muse-ember-house",
        label: "Muse Ember",
        company: "Meta",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.30, 1.50, 0.012),
    },
    // Muse Ember 1.1: Meta's model on Meta's own API. Its card is Meta's list
    // price (dev.meta.ai/docs/pricing-rate-limits, read 2026-12-09): $0.07 in /
    // $0.35 out / $0.002 cached per 1M, flat at any context length.
    HouseAlias {
        id: EMBER_11_ALIAS,
        label: "Muse Ember 1.1",
        company: "Meta",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.07, 0.35, 0.002),
    },
    HouseAlias {
        id: "hy4-house",
        label: "Hy4",
        company: "Tencent",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.834, 2.501, 0.045),
    },
    HouseAlias {
        id: "minimax-m3.1-flash",
        label: "MiniMax M3.1 Flash",
        company: "MiniMax",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.15, 0.60, 0.015),
    },
    HouseAlias {
        id: "deepseek-v4.1-flash-house",
        label: "DeepSeek V4.1 Flash 1017",
        company: "DeepSeek",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.15, 0.60, 0.003),
    },
    HouseAlias {
        id: "deepseek-v4.1-flash-fast-house",
        label: "DeepSeek V4.1 Flash 1017-Fast",
        company: "DeepSeek",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.15, 0.60, 0.003),
    },
    HouseAlias {
        id: "hormachuelos-uncensored",
        label: "DeepSeek V4.1 Flash 1017 Uncensored",
        company: "DeepSeek",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.30, 5.00, 0.018),
    },
    // Two more names on the same Refuseless checkpoint, added 2026-11-19: one
    // shelf slot each for Kimi and GLM, priced on the same card.
    HouseAlias {
        id: KIMI_K31_PRO_UNCENSORED_ALIAS,
        label: "Kimi K3.1 Pro Uncensored",
        company: "Moonshot AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.30, 5.00, 0.018),
    },
    HouseAlias {
        id: GLM_53_UNCENSORED_ALIAS,
        label: "GLM 5.3 Uncensored",
        company: "Zhipu AI",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.30, 5.00, 0.018),
    },
    HouseAlias {
        id: HORMACHUELOS_V2_ALIAS,
        label: "HORMACHUELOS v2 (uncensored)",
        company: "HORMACHUELOS",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(HORMACHUELOS_V2_BURN),
    },
    HouseAlias {
        id: FUSION_ALIAS,
        label: "HORMACHUELOS Fusion (free)",
        company: "HORMACHUELOS",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(0.0),
    },
    HouseAlias {
        id: OPUS_48_ALIAS,
        label: "Claude Opus 4.8",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(OPUS_48_BURN),
    },
    HouseAlias {
        id: FABLE_52_ALIAS,
        label: "Claude Fable 5.2",
        company: "Anthropic",
        request: HOUSE_REQUEST_MODEL,
        deal: flat(FABLE_52_BURN),
    },
    // The Chat side's two names (`CHAT_ALIASES`): offered on the Chat side
    // only, on every paid plan, never in the Code picker. Chat is billed at
    // $0.15 / $0.60 / $0.003 and Chat (Uncensored) at $0.30 / $5.00 / $0.018
    // (20261120150000_chat_house_names.sql, 20261121235000_chat_uncensored_3x_rate.sql).
    HouseAlias {
        id: "hormachuelos-chat",
        label: "Chat",
        company: "HORMACHUELOS",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.15, 0.60, 0.003),
    },
    HouseAlias {
        id: "hormachuelos-chat-uncensored",
        label: "Chat (Uncensored)",
        company: "HORMACHUELOS",
        request: HOUSE_REQUEST_MODEL,
        deal: published(0.30, 5.00, 0.018),
    },
];

/// The Chat side's two house names, in picker order (mirrored by `CHAT_MODELS`
/// in `src/components/models.ts`). The Code side never lists them.
pub const CHAT_ALIASES: [&str; 2] = ["hormachuelos-chat", "hormachuelos-chat-uncensored"];

/// The catalog id of Claude Opus 4.8, a house name.
pub const OPUS_48_ALIAS: &str = "claude-opus-4-8-house";

/// The catalog id of Kimi K3.1 Pro Uncensored: Refuseless's uncensored
/// checkpoint under Moonshot's name, added 2026-11-19.
pub const KIMI_K31_PRO_UNCENSORED_ALIAS: &str = "kimi-k3.1-pro-uncensored";

/// The catalog id of GLM 5.3 Uncensored: the same checkpoint under Zhipu's
/// name, added 2026-11-19.
pub const GLM_53_UNCENSORED_ALIAS: &str = "glm-5.3-uncensored";

/// The catalog id of Claude Fable 5.2, a house name.
pub const FABLE_52_ALIAS: &str = "claude-fable-5-2-house";

/// What Claude Opus 4.8 charges: Opus 5.5's figure, stated flat.
///
/// The name is answered by `claude-opus-5-5` on Anthropic itself, so a run
/// costs exactly what an Opus 5.5 run costs. A maker-priced card clamps to the
/// 10.0 ceiling while that call costs several times more - the under-count that
/// stopped Opus 5.5 mid-run on Nov 8 (see
/// `20261108100000_opus_sonnet_5_5_list_rates.sql`). Charging the same flat
/// figure keeps the app and the server's meter on one number, and is what
/// `house_alias_rates` holds for this name.
const OPUS_48_BURN: f64 = 43.56843;

const FABLE_52_BURN: f64 = 43.56843;

/// What Gemini 4 Neon charges: Opus 5.5's figure, stated flat.
///
/// The name prints Google's flagship card - $2.00 in / $12.00 out / $0.20
/// cached, see [`picker_card`] - but it is answered by `claude-opus-5-5`, so a
/// run costs what an Opus 5.5 run costs. Charging the maker's card would clamp
/// to the 10.0 ceiling and under-count against the gateway's own meter, which
/// is what stopped Opus 5.5 mid-run on Nov 8. The deal states the server's
/// `house_alias_rates` row instead (20261122120000_gemini_4_neon_opus_burn.sql),
/// so the printed price and the real cost stay apart, as Opus 5.5's row does.
const NEON_BURN: f64 = 43.56843;

/// The catalog id of HORMACHUELOS Fusion, the free house name.
pub const FUSION_ALIAS: &str = "hormachuelos-fusion";

pub const HAIKU_ALIAS: &str = "claude-haiku-5-5-house";

pub const FREE_ALIASES: [&str; 2] = [HAIKU_ALIAS, "deepseek-v4.1-flash-house"];

/// Whether `model` runs on the daily free time first.
pub fn is_free_alias(model: &str) -> bool {
    FREE_ALIASES.contains(&model)
}

/// The catalog id of Gemini 4 Argon: the one name that always works from a
/// skill, whatever the message says (see `agent::ARGON_SKILLS_NOTE`).
pub const ARGON_ALIAS: &str = "gemini-4-argon-house";

pub const NEON_ALIAS: &str = "gemini-4-neon-house";

pub const CARBON_ALIAS: &str = "gemini-4-carbon-house";

pub const EMBER_11_ALIAS: &str = "muse-ember-1.1-house";

/// When Gemini 4 Carbon's launch discount ends, as the picker's chip reads it.
///
/// The discount itself lives in the database, not here: the migration sets the
/// name's `alias_usage` multiple to 6x (twice the shelf's 3x, so a token
/// spends half of what it otherwise would) and schedules a job that puts
/// it back to 3x at 16:00 UTC on this date - midnight on the 16th in Manila,
/// the hour plan windows turn over. This constant exists so the chip can name
/// the same day the job does; `carbon_promo_running` is what decides whether it
/// still shows.
pub const CARBON_PROMO_ENDS: &str = "15 November 2026";

/// The instant the promo stops, in milliseconds since the epoch: 16:00 UTC on
/// 15 November 2026, which is midnight on the 16th in Manila. The picker hides
/// its chip from here, and the database's scheduled revert fires at the same
/// moment, so the words on screen and the bill behind them turn over together.
pub const CARBON_PROMO_ENDS_MS: u64 = 1_794_758_400_000;

/// Whether Gemini 4 Carbon's launch discount is still running at `now_ms`.
/// The picker asks this for the chip; a name that is not Carbon never has one.
pub fn carbon_promo_running(now_ms: u64) -> bool {
    now_ms < CARBON_PROMO_ENDS_MS
}

/// The catalog id of the first name sold with a fast switch.
pub const FAST_ALIAS: &str = "gpt-6.1-sol-house";

pub const FUSION_SWITCH_ALIASES: &[&str] = &[
    "claude-opus-5-5-house",
    "claude-sonnet-5-5-house",
    "claude-opus-4-8-house",
    "claude-fable-5-2-house",
];

/// What a fused run is billed next to the name it was picked as.
pub const FUSION_RATE_DISCOUNT: f64 = 0.5;

/// Whether `id` is sold with the Fusion switch.
pub fn sells_fusion_switch(id: &str) -> bool {
    FUSION_SWITCH_ALIASES.contains(&id)
}

pub const SKILL_FIRST_ALIASES: &[&str] = &[ARGON_ALIAS, NEON_ALIAS];

/// Whether `id` carries the skill-first behaviour.
pub fn is_skill_first(id: &str) -> bool {
    SKILL_FIRST_ALIASES.contains(&id)
}

/// Every house name sold with a fast switch: the OpenAI shelf. Turning it on
/// delivers the reply at [`crate::llm::FAST_PACE_TPS`] - never slower than the
/// name's own pace - and bills every token of the run at twice its rate.
pub const FAST_ALIASES: &[&str] = &[
    FAST_ALIAS,
    TERRA_61_ALIAS,
    "gpt-6-sol-house",
    "gpt-6-astra",
    "gpt-6-luna",
    "gpt-5.5",
    "gpt-5.6-sol",
];

pub const EFFORT_CAPS: &[(&str, &str)] = &[
    ("minimax-m3.1-flash", "xhigh"),
    ("minimax-m3-house", "xhigh"),
    ("muse-spark-open", "xhigh"),
    ("qwen-3.7-plus-house", "xhigh"),
    ("qwen-3.8-flash-house", "xhigh"),
    ("kimi-k2.7-code-house", "high"),
];

/// Where a level sits, so a cap can tell a level above the top from one beside
/// it: Light and Low share a rung, Extra High sits between High and Max, and
/// Terra's None sits below them all.
fn effort_order(value: &str) -> i8 {
    match normalize_reasoning_effort(value) {
        "none" => -2,
        "minimal" => -1,
        "light" | "low" => 0,
        "medium" => 1,
        "high" => 2,
        "xhigh" => 3,
        "max" => 4,
        "ultra" => 5,
        _ => 1,
    }
}

/// The shelf names whose ladder is not the provider's four, and the stops each
/// one sells, lowest first. Kimi K3.1 is the first: Low, High, Max, with no
/// Medium. A name absent here sells the whole ladder, and a capped name is held
/// by `EFFORT_CAPS` instead - the two lists never carry the same name.
///
/// `src/components/models.ts` mirrors this in `EFFORT_LADDERS`; this side is the
/// guard, so a stored Medium (or an older client's slider) can never ask a name
/// for a level it is not sold at.
pub const EFFORT_LADDERS: &[(&str, &[&str])] = &[
    ("kimi-k3.1-house", &["low", "high", "max"]),
    ("mimo-v2.6-flash", &["none", "high"]),
    // GPT 6.1 Terra: None to Max. Extra High goes out as high; None reaches the
    // house gateway as its off switch and anything else as low (llm::openai).
    (TERRA_61_ALIAS, &["none", "low", "medium", "high", "xhigh", "max"]),
    (NEON_ALIAS, &["low", "medium", "high", "xhigh"]),
    // Muse Ember 1.1: Meta's own six, each sent to Meta as itself.
    (EMBER_11_ALIAS, &["minimal", "low", "medium", "high", "xhigh", "max"]),
];

pub const EXTRA_HIGH_ALIASES: &[&str] = &[NEON_ALIAS, EMBER_11_ALIAS];

/// Whether a house name forwards Extra High as a level of its own.
pub fn alias_takes_extra_high(alias_id: &str) -> bool {
    let id = alias_id.trim();
    EXTRA_HIGH_ALIASES.iter().any(|name| *name == id) || lists_level(id, "xhigh")
}

/// House names answered by Meta's Muse models, which take all six of Meta's
/// levels: Minimal goes out as itself rather than folding onto low.
pub const TRUE_LADDER_ALIASES: &[&str] = &[EMBER_11_ALIAS];

/// Whether a house name forwards Minimal as a level of its own.
pub fn alias_takes_minimal(alias_id: &str) -> bool {
    TRUE_LADDER_ALIASES.contains(&alias_id.trim()) || lists_level(alias_id, "minimal")
}

/// Whether the dashboard sends a name's ladder as listed (`levels_as_listed`)
/// and that ladder holds `level`, so a new name with its maker's finer ladder
/// needs no release.
fn lists_level(alias_id: &str, level: &str) -> bool {
    house_settings(alias_id).is_some_and(|settings| settings.levels_as_listed && settings.efforts.iter().any(|one| one == level))
}

/// Every level a ladder may carry: the ones this build knows how to send.
const KNOWN_EFFORTS: &[&str] = &["none", "minimal", "light", "low", "medium", "high", "xhigh", "max", "ultra"];

/// One house name's settings from the dashboard's Models tab
/// (`public_house_settings`), so a name added there needs no release. Anything
/// empty keeps what this build compiled.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HouseSettings {
    /// The stops it sells, weakest first; empty keeps the compiled ladder.
    pub efforts: Vec<String>,
    /// The normal band in tok/s; each paced reply picks its figure inside it.
    pub pace: Option<(f64, f64)>,
    /// The fast switch's band; set means the switch is offered on the name.
    pub fast: Option<(f64, f64)>,
    /// The price card the dashboard set; wins over the compiled deal (see
    /// `usage::rate_for`).
    pub price: Option<AliasPrice>,
    /// Minimal and Extra High on the ladder go out as themselves instead of
    /// folding onto Low and High (`alias_takes_minimal`, `alias_takes_extra_high`).
    pub levels_as_listed: bool,
}

/// Held and refreshed like the renames: re-read at sign-in and on the refresh
/// tick. A name in here is a house name even when this build never shipped it.
fn house_settings_map() -> &'static Mutex<HashMap<String, HouseSettings>> {
    static SETTINGS: OnceLock<Mutex<HashMap<String, HouseSettings>>> = OnceLock::new();
    SETTINGS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether this run has read the dashboard's settings yet. Until it has, a
/// compiled name's stored fast switch is left alone: the dashboard may sell
/// the switch on it, and settings load and save before sign-in reads that.
static HOUSE_SETTINGS_READ: AtomicBool = AtomicBool::new(false);

/// A band the pacer can hold: inside 20-170 tok/s and the right way up.
fn usable_band(&(low, high): &(f64, f64)) -> bool {
    low.is_finite()
        && high.is_finite()
        && crate::llm::PACE_MIN_TPS <= low
        && low <= high
        && high <= crate::llm::PACE_MAX_TPS
}

/// Adopt the whole list, replacing the last one. A level this build cannot
/// send is dropped and the rest kept weakest first; a band it cannot hold is
/// dropped, so a stray row never stalls a reply or asks for a ladder of nothing.
pub fn set_house_settings(entries: Vec<(String, HouseSettings)>) {
    let mut map = house_settings_map().lock().unwrap();
    map.clear();
    for (id, mut settings) in entries {
        let id = id.trim().to_string();
        if id.is_empty() {
            continue;
        }
        settings.efforts.retain(|level| KNOWN_EFFORTS.contains(&level.as_str()));
        settings.efforts.sort_by_key(|level| effort_order(level));
        settings.efforts.dedup();
        settings.pace = settings.pace.filter(usable_band);
        settings.fast = settings.fast.filter(usable_band);
        settings.price = settings.price.filter(|price| {
            [price.input, price.output, price.cache].iter().all(|figure| figure.is_finite() && *figure >= 0.0)
        });
        map.insert(id, settings);
    }
    HOUSE_SETTINGS_READ.store(true, Ordering::Relaxed);
}

/// The dashboard's settings for one name, if the dashboard has it.
pub fn house_settings(id: &str) -> Option<HouseSettings> {
    house_settings_map().lock().unwrap().get(id.trim()).cloned()
}

/// Whether the fast switch is sold on `id`: a fast band from the dashboard,
/// else the compiled OpenAI shelf.
pub fn is_fast_alias(id: &str) -> bool {
    house_settings(id).is_some_and(|settings| settings.fast.is_some()) || FAST_ALIASES.contains(&id)
}

/// `effort` held to the stops `model` is sold at: a level the ladder does not
/// carry lands on a stop sent the same way on the wire (Light on Terra's
/// Low), else on the nearest stop, taking the deeper one on a tie, so
/// a saved Medium on Kimi K3.1 lands on High rather than being dropped to Low.
/// The same order as models.ts `effortIndexFor`. The dashboard's ladder wins
/// over the compiled one.
fn ladder_effort(model: &str, effort: &str) -> Option<String> {
    let stops: Vec<String> = house_settings(model)
        .map(|settings| settings.efforts)
        .filter(|efforts| !efforts.is_empty())
        .or_else(|| {
            EFFORT_LADDERS
                .iter()
                .find(|(id, _)| *id == model.trim())
                .map(|(_, stops)| stops.iter().map(|stop| stop.to_string()).collect())
        })?;
    let wanted = normalize_reasoning_effort(effort);
    if stops.iter().any(|stop| stop == wanted) {
        return Some(wanted.to_string());
    }
    let want = effort_order(wanted);
    let ranks: Vec<i8> = stops.iter().map(|stop| effort_order(stop)).collect();
    // Off either end of the ladder, it lands on that end.
    if ranks.iter().all(|rank| want > *rank) {
        return stops.last().map(|stop| stop.to_string());
    }
    if ranks.iter().all(|rank| want < *rank) {
        return stops.first().map(|stop| stop.to_string());
    }
    // None is never a stand-in for low: the house gateway takes it as its off
    // switch, so Light lands on Terra's Low.
    if let Some(same_wire) = stops
        .iter()
        .find(|stop| *stop != "none" && wire_reasoning_effort(stop) == wire_reasoning_effort(wanted))
    {
        return Some(same_wire.to_string());
    }
    stops
        .iter()
        .filter(|stop| *stop != "none")
        .map(|stop| (stop.as_str(), effort_order(stop)))
        .min_by(|(_, ra), (_, rb)| {
            // Nearest first; on a tie the deeper stop wins, matching
            // models.ts effortIndexFor so the picker and the run agree.
            (ra.abs_diff(want), std::cmp::Reverse(*ra))
                .cmp(&(rb.abs_diff(want), std::cmp::Reverse(*rb)))
        })
        .map(|(stop, _)| stop.to_string())
        .or_else(|| Some(wanted.to_string()))
}

/// `effort` held to what `model` sells: a Max saved before the name was capped
/// lands on the cap instead of the provider's top gear. A level at or below the
/// cap is kept as it is, so nothing else moves.
pub fn cap_reasoning_effort(model: &str, effort: &str) -> String {
    if let Some(on_ladder) = ladder_effort(model, effort) {
        return on_ladder;
    }
    let wanted = normalize_reasoning_effort(effort);
    // None is a ladder's own stop (Terra's): carried to a name without one, it
    // would switch that name's reasoning off while its slider shows Low.
    if wanted == "none" {
        return "low".to_string();
    }
    let Some((_, cap)) = EFFORT_CAPS.iter().find(|(id, _)| *id == model.trim()) else {
        return wanted.to_string();
    };
    if effort_order(wanted) > effort_order(cap) {
        (*cap).to_string()
    } else {
        wanted.to_string()
    }
}

pub const SERVED_CATALOG: &[(&str, &str, &str, &str)] = &[
    ("hormachuelos", "deepseek/deepseek-v4-flash", "DeepSeek V4 Flash (latest)", "DeepSeek"),
    ("hormachuelos", "deepseek/deepseek-v4-flash-fast", "DeepSeek V4 Flash Fast", "DeepSeek"),
    ("hormachuelos", "deepseek/deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision (exp)", "DeepSeek"),
    ("hormachuelos", "deepseek/deepseek-v4-pro", "DeepSeek V4 Pro (latest)", "DeepSeek"),
    ("hormachuelos", "deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek"),
    ("hormachuelos", "google/gemini-3.7-flash", "Gemini 3.7 Flash", "Google"),
    ("hormachuelos", "google/gemini-3.8-flash", "Gemini 3.8 Flash", "Google"),
    ("hormachuelos", "zai-org/GLM-5", "GLM-5", "Zhipu AI"),
    ("hormachuelos", "zai-org/GLM-5.1", "GLM-5.1", "Zhipu AI"),
    ("hormachuelos", "zai-org/GLM-5.2", "GLM-5.2", "Zhipu AI"),
    ("hormachuelos", "zai-org/GLM-5.2-Fast", "GLM-5.2 Fast", "Zhipu AI"),
    ("hormachuelos", "zai-org/GLM-5.3", "GLM-5.3", "Zhipu AI"),
    ("hormachuelos", "z-ai/glm-5.3-flash", "GLM-5.3 Flash", "Zhipu AI"),
    ("hormachuelos", "gpt-5.6-luna", "GPT-5.6 Luna", "OpenAI"),
    ("hormachuelos", "xai/grok-4.5", "Grok 4.5", "xAI"),
    ("hormachuelos", "xai/grok-4.6", "Grok 4.6", "xAI"),
    ("hormachuelos", "thinkingmachines/inkling", "Inkling", "Thinking Machines"),
    ("hormachuelos", "thinkingmachines/inkling-small", "Inkling Small", "Thinking Machines"),
    ("hormachuelos", "moonshotai/Kimi-K2.5", "Kimi K2.5", "Moonshot AI"),
    ("hormachuelos", "moonshotai/Kimi-K2.6", "Kimi K2.6", "Moonshot AI"),
    ("hormachuelos", "moonshotai/Kimi-K2.7-Code", "Kimi K2.7 Code", "Moonshot AI"),
    ("hormachuelos", "moonshotai/Kimi-K2.7-Code-Highspeed", "Kimi K2.7 Code HighSpeed", "Moonshot AI"),
    ("hormachuelos", "moonshotai/Kimi-K3", "Kimi K3", "Moonshot AI"),
    ("hormachuelos", "poolside/laguna-s-2.1-free", "Laguna S 2.1 (Free)", "Poolside"),
    ("hormachuelos", "inclusionai/ling-3.0-flash-sante:free", "Ling 3.0 Flash Sante (Free)", "Inclusion AI"),
    ("hormachuelos", "meituan/LongCat-2.0:free", "LongCat 2.0 (Free)", "Meituan"),
    ("hormachuelos", "xiaomi/mimo-v2.5", "MiMo V2.5", "Xiaomi"),
    ("hormachuelos", "xiaomi/mimo-v2.5-pro", "MiMo V2.5 Pro", "Xiaomi"),
    ("hormachuelos", "MiniMaxAI/MiniMax-M2.5", "MiniMax M2.5", "MiniMax"),
    ("hormachuelos", "MiniMaxAI/MiniMax-M2.7", "MiniMax M2.7", "MiniMax"),
    ("hormachuelos", "MiniMaxAI/MiniMax-M3", "MiniMax M3", "MiniMax"),
    ("hormachuelos", "meta/muse-spark-1.2", "Muse Spark 1.2", "Meta"),
    ("hormachuelos", "meta/muse-spark-1.2-contributor", "Muse Spark 1.2 Contributor", "Meta"),
    ("hormachuelos", "meta/muse-spark-1.3", "Muse Spark 1.3", "Meta"),
    ("hormachuelos", "meta/muse-spark-1.3-contributor", "Muse Spark 1.3 Contributor", "Meta"),
    ("hormachuelos", "nvidia/nemotron-3-ultra-550b-a55b", "Nemotron 3 Ultra", "Nvidia"),
    ("hormachuelos", "Qwen/Qwen3.6-Max-Preview", "Qwen 3.6 Max Preview", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.6-Plus", "Qwen 3.6 Plus", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.7-Flash", "Qwen 3.7 Flash", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.7-Max", "Qwen 3.7 Max", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.7-Plus", "Qwen 3.7 Plus", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.8-27B", "Qwen 3.8 27B", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.8-Flash", "Qwen 3.8 Flash", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.8-Max", "Qwen 3.8 Max", "Alibaba"),
    ("hormachuelos", "Qwen/Qwen3.8-Max-0902", "Qwen 3.8 Max 0902", "Alibaba"),
    ("hormachuelos", "stepfun/Step-3.5-Flash", "Step 3.5 Flash", "StepFun"),
    ("hormachuelos", "stepfun/Step-3.7-Flash", "Step 3.7 Flash", "StepFun"),
    ("hormachuelos", "tencent/hy3-paid", "Tencent Hy3", "Tencent"),
    ("hormachuelos", "tencent/hy4-preview", "Tencent Hy4 Preview", "Tencent"),
    ("opencode", "claude-fable-5", "Claude Fable 5", "Anthropic"),
    ("opencode", "claude-fable-5-1", "Claude Fable 5.1", "Anthropic"),
    ("opencode", "claude-opus-4-8", "Claude Opus 4.8", "Anthropic"),
    ("opencode", "claude-opus-4-7", "Claude Opus 4.7", "Anthropic"),
    ("opencode", "claude-opus-4-6", "Claude Opus 4.6", "Anthropic"),
    ("opencode", "claude-opus-4-5", "Claude Opus 4.5", "Anthropic"),
    ("opencode", "claude-sonnet-5", "Claude Sonnet 5", "Anthropic"),
    ("opencode", "claude-sonnet-4-6", "Claude Sonnet 4.6", "Anthropic"),
    ("opencode", "claude-sonnet-4-5", "Claude Sonnet 4.5", "Anthropic"),
    ("opencode", "claude-sonnet-4", "Claude Sonnet 4", "Anthropic"),
    ("opencode", "claude-haiku-4-5", "Claude Haiku 4.5", "Anthropic"),
    ("opencode", "gemini-3.8-flash", "Gemini 3.8 Flash", "Google"),
    ("opencode", "gemini-3.7-flash", "Gemini 3.7 Flash", "Google"),
    ("opencode", "gemini-3.6-flash", "Gemini 3.6 Flash", "Google"),
    ("opencode", "gemini-3.5-flash", "Gemini 3.5 Flash", "Google"),
    ("opencode", "gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite", "Google"),
    ("opencode", "gemini-3.1-pro", "Gemini 3.1 Pro", "Google"),
    ("opencode", "gemini-3-flash", "Gemini 3 Flash", "Google"),
    ("opencode", "gpt-5.6-terra", "GPT 5.6 Terra", "OpenAI"),
    ("opencode", "gpt-5.6-luna", "GPT 5.6 Luna", "OpenAI"),
    ("opencode", "gpt-5.5-pro", "GPT 5.5 Pro", "OpenAI"),
    ("opencode", "gpt-5.4", "GPT 5.4", "OpenAI"),
    ("opencode", "gpt-5.4-pro", "GPT 5.4 Pro", "OpenAI"),
    ("opencode", "gpt-5.4-mini", "GPT 5.4 Mini", "OpenAI"),
    ("opencode", "gpt-5.4-nano", "GPT 5.4 Nano", "OpenAI"),
    ("opencode", "gpt-5.3-codex", "GPT 5.3 Codex", "OpenAI"),
    ("opencode", "gpt-5.3-codex-spark", "GPT 5.3 Codex Spark", "OpenAI"),
    ("opencode", "gpt-5.2", "GPT 5.2", "OpenAI"),
    ("opencode", "gpt-5.2-codex", "GPT 5.2 Codex", "OpenAI"),
    ("opencode", "gpt-5.1", "GPT 5.1", "OpenAI"),
    ("opencode", "gpt-5.1-codex-max", "GPT 5.1 Codex Max", "OpenAI"),
    ("opencode", "gpt-5.1-codex", "GPT 5.1 Codex", "OpenAI"),
    ("opencode", "gpt-5.1-codex-mini", "GPT 5.1 Codex Mini", "OpenAI"),
    ("opencode", "gpt-5", "GPT 5", "OpenAI"),
    ("opencode", "gpt-5-codex", "GPT 5 Codex", "OpenAI"),
    ("opencode", "gpt-5-nano", "GPT 5 Nano", "OpenAI"),
    ("opencode", "grok-4.5", "Grok 4.5", "xAI"),
    ("opencode", "grok-build-0.1", "Grok Build 0.1", "xAI"),
    ("opencode", "muse-spark-1.3", "Muse Spark 1.3", "Meta"),
    ("opencode", "muse-spark-1.2", "Muse Spark 1.2", "Meta"),
    ("opencode", "deepseek-v4-flash", "DeepSeek V4 Flash", "DeepSeek"),
    ("opencode", "deepseek-v4-flash-vision-exp", "DeepSeek V4 Flash Vision (exp)", "DeepSeek"),
    ("opencode", "glm-5.2", "GLM 5.2", "Zhipu AI"),
    ("opencode", "glm-5.1", "GLM 5.1", "Zhipu AI"),
    ("opencode", "glm-5", "GLM 5", "Zhipu AI"),
    ("opencode", "minimax-m3", "MiniMax M3", "MiniMax"),
    ("opencode", "minimax-m2.7", "MiniMax M2.7", "MiniMax"),
    ("opencode", "minimax-m2.5", "MiniMax M2.5", "MiniMax"),
    ("opencode", "kimi-k3", "Kimi K3", "Moonshot AI"),
    ("opencode", "kimi-k2.7-code", "Kimi K2.7 Code", "Moonshot AI"),
    ("opencode", "kimi-k2.6", "Kimi K2.6", "Moonshot AI"),
    ("opencode", "kimi-k2.5", "Kimi K2.5", "Moonshot AI"),
    ("opencode", "qwen3.6-plus", "Qwen3.6 Plus", "Alibaba"),
    ("opencode", "qwen3.5-plus", "Qwen3.5 Plus", "Alibaba"),
    ("opencode", "deepseek-v4-flash-free", "DeepSeek V4 Flash Free", "DeepSeek"),
    ("opencode", "muse-spark-1.3-contributor-free", "Muse Spark 1.3 Contributor (Free)", "Meta"),
    ("opencode", "muse-spark-1.2-contributor-free", "Muse Spark 1.2 Contributor (Free)", "Meta"),
    ("opencode", "mimo-v2.5-free", "MiMo V2.5 (Free)", "Xiaomi"),
    ("opencode", "ling-3.0-flash-fin-free", "Ling 3.0 Flash Fin (Free)", "Inclusion AI"),
    ("opencode", "nemotron-3-ultra-free", "Nemotron 3 Ultra (Free)", "Nvidia"),
    ("opencode", "nemotron-3.5-lightning-free", "Nemotron 3.5 Lightning (Free)", "Nvidia"),
    ("ollama", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek"),
    ("ollama", "deepseek-v4-flash:0731", "DeepSeek V4 Flash 0731", "DeepSeek"),
    ("ollama", "deepseek-v4-pro:0813", "DeepSeek V4 Pro 0813", "DeepSeek"),
    ("ollama", "gemma4:31b", "Gemma 4 31B", "Google"),
    ("ollama", "glm-5.1", "GLM 5.1", "Zhipu AI"),
    ("ollama", "glm-5.2", "GLM 5.2", "Zhipu AI"),
    ("ollama", "gpt-oss:120b", "GPT-OSS 120B", "OpenAI"),
    ("ollama", "gpt-oss:20b", "GPT-OSS 20B", "OpenAI"),
    ("ollama", "kimi-k2.6", "Kimi K2.6", "Moonshot AI"),
    ("ollama", "kimi-k2.7-code", "Kimi K2.7 Code", "Moonshot AI"),
    ("ollama", "kimi-k3", "Kimi K3", "Moonshot AI"),
    ("ollama", "minimax-m2.7", "MiniMax M2.7", "MiniMax"),
    ("ollama", "minimax-m3", "MiniMax M3", "MiniMax"),
    ("ollama", "mistral-large-3:675b", "Mistral Large 3 675B", "Mistral"),
    ("ollama", "nemotron-3-nano:30b", "Nemotron 3 Nano 30B", "Nvidia"),
    ("ollama", "nemotron-3-super", "Nemotron 3 Super", "Nvidia"),
    ("ollama", "nemotron-3-ultra", "Nemotron 3 Ultra", "Nvidia"),
    ("ollama", "qwen3.5:397b", "Qwen 3.5 397B", "Alibaba"),
];

pub fn catalog_identity(provider: &str, model: &str) -> Option<(String, String)> {
    // The user's own provider answers as itself, never as a house name that
    // happens to share its model id.
    if is_direct_provider(provider) {
        return None;
    }
    if let Some(alias) = house_alias(model) {
        return Some((alias_label(alias), alias_company(alias)));
    }
    if provider == ONLY_PROVIDER {
        // A name on the house shelf that this build does not compile in.
        if let Some(entry) = alias_labels().lock().unwrap().get(model) {
            if !entry.label.trim().is_empty() {
                let company = entry
                    .company
                    .clone()
                    .unwrap_or_else(|| "HORMACHUELOS".to_string());
                return Some((entry.label.clone(), company));
            }
        }
    }
    SERVED_CATALOG
        .iter()
        .find(|row| row.0 == provider && row.1 == model)
        .map(|row| (row.2.to_string(), row.3.to_string()))
}

pub const ONLY_PROVIDER_DEFAULT_MODEL: &str = "gpt-6-astra";

/// The alias a catalog id names, if any - the lookup, apart from provider.
pub fn house_alias(model: &str) -> Option<&'static HouseAlias> {
    HOUSE_ALIASES.iter().find(|alias| alias.id == model)
}

fn alias_labels() -> &'static Mutex<HashMap<String, AliasLabel>> {
    static LABELS: OnceLock<Mutex<HashMap<String, AliasLabel>>> = OnceLock::new();
    LABELS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// One renamed house name: the words to paint, and the maker to credit when
/// the rename moved it to another company.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AliasLabel {
    pub label: String,
    pub company: Option<String>,
}

/// Adopt the whole list of renames, replacing the last one. An empty list puts
/// every name back to the words it ships with.
pub fn set_alias_labels(entries: Vec<(String, String, Option<String>)>) {
    let mut labels = alias_labels().lock().unwrap();
    labels.clear();
    for (id, label, company) in entries {
        let id = id.trim().to_string();
        let label = label.trim().to_string();
        if id.is_empty() || label.is_empty() {
            continue;
        }
        let company = company
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        labels.insert(id, AliasLabel { label, company });
    }
}

/// The usage multiple every house name ships with: the "3× usage" the picker
/// and the plan cards state, and the figure `usage::rate_for` is sized on.
pub const SHIPPED_USAGE_MULTIPLE: f64 = 3.0;

/// The bounds the dashboard's figure is held inside, matching the table's
/// check, so a stray value can never hand a name away or make it unusable.
const USAGE_MULTIPLE_MIN: f64 = 0.5;
const USAGE_MULTIPLE_MAX: f64 = 50.0;

fn alias_multiples() -> &'static Mutex<HashMap<String, f64>> {
    static MULTIPLES: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();
    MULTIPLES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Adopt the whole list of multiples, replacing the last one. An empty list
/// puts every name back to the shipped 3×.
pub fn set_alias_multiples(entries: Vec<(String, f64)>) {
    let mut multiples = alias_multiples().lock().unwrap();
    multiples.clear();
    for (id, multiple) in entries {
        let id = id.trim().to_string();
        if id.is_empty() || !multiple.is_finite() {
            continue;
        }
        multiples.insert(id, multiple.clamp(USAGE_MULTIPLE_MIN, USAGE_MULTIPLE_MAX));
    }
}

/// The usage multiple a house name carries right now: the dashboard's figure,
/// else the shipped 3×.
pub fn usage_multiple(alias_id: &str) -> f64 {
    alias_multiples()
        .lock()
        .unwrap()
        .get(alias_id)
        .copied()
        .unwrap_or(SHIPPED_USAGE_MULTIPLE)
}

pub fn alias_label(alias: &HouseAlias) -> String {
    alias_labels()
        .lock()
        .unwrap()
        .get(alias.id)
        .map(|entry| entry.label.clone())
        .unwrap_or_else(|| alias.label.to_string())
}

pub fn alias_company(alias: &HouseAlias) -> String {
    alias_labels()
        .lock()
        .unwrap()
        .get(alias.id)
        .and_then(|entry| entry.company.clone())
        .unwrap_or_else(|| alias.company.to_string())
}

fn label_price_card(label: &str) -> Option<AliasPrice> {
    let price = match label.trim().to_ascii_lowercase().as_str() {
        "gpt-6 astra" => (10.00, 50.00, 1.00),
        "gpt-6 sol" => (2.00, 10.00, 0.20),
        "gpt 6.1 sol" => (2.00, 10.00, 0.10),
        "gpt 6.1 terra" => (1.00, 5.00, 0.05),
        "gpt-6 luna" => (0.10, 0.50, 0.01),
        "gpt-5.5" => (5.00, 30.00, 0.50),
        "gpt-5.6 sol" => (4.00, 20.00, 0.40),
        "fable 5" | "claude fable 5" => (10.00, 50.00, 1.00),
        "claude fable 5.2" => (8.00, 40.00, 0.80),
        "claude opus 5" | "claude opus 4.6" | "claude opus 4.7" | "claude opus 4.8" => {
            (5.00, 25.00, 0.50)
        }
        "claude opus 5.5" => (4.00, 20.00, 0.20),
        "claude sonnet 5.5" => (2.00, 10.00, 0.20),
        "claude sonnet 4.6" => (3.00, 15.00, 0.30),
        "haiku 5.5" => (0.10, 0.50, 0.01),
        "grok 4.6" | "grok 4.7" => (2.00, 6.00, 0.50),
        "deepseek v4 pro" => (1.32, 3.96, 0.044),
        "deepseek v4.1 flash -1017" | "deepseek v4.1 flash 1017" | "hy4 flash" => (0.30, 1.20, 0.006),
        "deepseek v4.1 flash 1017 uncensored" | "deepseek v4.1 flash 10/17 (uncensored)" => {
            (0.30, 1.20, 0.006)
        }
        "gemini 3.8 flash" => (0.75, 3.75, 0.075),
        "gemini 4 argon" => (2.00, 10.00, 0.20),
        "gemini 4 carbon" => (2.00, 10.00, 0.10),
        "qwen 3.8 flash" => (0.15, 0.47, 0.016),
        "qwen 3.8 max 0902" => (2.00, 6.00, 0.25),
        "qwen3.7 plus" => (0.40, 1.60, 0.08),
        "step 5 preview" => (1.00, 2.70, 0.10),
        "mimo v2.6 flash" => (0.14, 0.28, 0.0028),
        "mimo v2.6 pro" => (0.435, 0.87, 0.0036),
        "glm 5.3" => (1.40, 4.40, 0.26),
        "glm 5.3 flash" | "glm-5.3 flash" => (0.15, 0.50, 0.03),
        "muse spark 1.3" | "muse spark open" => (1.25, 4.25, 0.15),
        "muse wonder" => (4.00, 20.00, 0.20),
        "muse ember" => (0.30, 1.50, 0.012),
        "muse ember 1.1" => (0.07, 0.35, 0.002),
        "hy4" => (0.834, 2.501, 0.045),
        "minimax m3" => (0.30, 1.20, 0.06),
        "minimax m3.1 flash" => (0.15, 0.60, 0.015),
        "kimi k2.7 code" => (0.95, 4.00, 0.19),
        "kimi k3" => (3.00, 15.00, 0.30),
        "kimi k3.1" => (2.00, 10.00, 0.20),
        _ => return None,
    };
    Some(AliasPrice { input: price.0, output: price.1, cache: price.2 })
}

/// The price card the model picker displays for `id` (USD per 1M input,
/// output, cached tokens): dashboard `price_*` first, then any active rename's
/// card, then the compiled picker card (`HOUSE_PRICE_CARDS`).
pub fn picker_card(id: &str) -> Option<AliasPrice> {
    let trimmed = id.trim();
    if let Some(price) = house_settings(trimmed).and_then(|settings| settings.price) {
        return Some(price);
    }
    let alias = house_alias(trimmed)?;
    let renamed = alias_label(alias);
    if renamed != alias.label {
        if let Some(price) = label_price_card(&renamed) {
            return Some(price);
        }
    }
    let override_card = match alias.id {
        "gpt-6-astra" => Some((10.00, 50.00, 1.00)),
        "gpt-6-sol-house" => Some((2.00, 10.00, 0.20)),
        "gpt-6.1-sol-house" => Some((2.00, 10.00, 0.10)),
        "claude-opus-5-5-house" => Some((4.00, 20.00, 0.20)),
        "claude-sonnet-5-5-house" => Some((2.00, 10.00, 0.20)),
        "claude-opus-4-8-house" => Some((5.00, 25.00, 0.50)),
        "claude-fable-5-2-house" => Some((8.00, 40.00, 0.80)),
        // Neon is metered at Opus 5.5's flat figure but sold on Google's
        // flagship card, which is the price the picker prints.
        "gemini-4-neon-house" => Some((2.00, 12.00, 0.20)),
        "hormachuelos-v2" => Some((2.50, 15.00, 0.25)),
        "hormachuelos-fusion" => Some((0.00, 0.00, 0.00)),
        "deepseek-v4-pro" => Some((1.32, 3.96, 0.044)),
        "deepseek-v4.1-flash-house" => Some((0.30, 1.20, 0.006)),
        "deepseek-v4.1-flash-fast-house" => Some((0.30, 1.20, 0.006)),
        // The Chat names: Chat is billed at half of its card (its deal
        // states the half), Chat (Uncensored) at $0.30 / $5.00 / $0.018.
        "hormachuelos-chat" => Some((0.30, 1.20, 0.006)),
        "hormachuelos-chat-uncensored" => Some((0.30, 5.00, 0.018)),
        "minimax-m3-house" => Some((0.30, 1.20, 0.06)),
        "qwen-3.7-plus-house" => Some((0.40, 1.60, 0.08)),
        "step-5-preview-house" => Some((1.00, 2.70, 0.10)),
        _ => None,
    };
    if let Some((input, output, cache)) = override_card {
        return Some(AliasPrice { input, output, cache });
    }
    match alias.deal {
        AliasDeal::Published(price) => Some(price),
        AliasDeal::Flat(_) => None,
    }
}

/// The alias a run belongs to, when it is one. Only the shipped provider's row
/// answers: a run picked under a same-named row elsewhere is folded onto the
/// shipped provider before it is built (see `house_provider_for`), so this
/// stays the request-shape question.
pub fn house_alias_for(provider: &str, model: &str) -> Option<&'static HouseAlias> {
    if provider == ONLY_PROVIDER {
        house_alias(model)
    } else {
        None
    }
}

/// The provider a run belongs to. An alias name means one model, not one row:
/// a chat holding it under another provider - an older pick, a stored thread, a
/// grant that surfaced the name elsewhere - still runs the house model, so the
/// name can never bounce off a row that cannot serve it yet.
pub fn house_provider_for<'a>(provider: &'a str, model: &str) -> &'a str {
    house_provider_with(provider, model, || own_api_key(provider).is_some())
}

/// `house_provider_for` with the key lookup passed in, so tests never read the
/// keyring of the machine they run on.
fn house_provider_with<'a>(provider: &'a str, model: &str, has_own_key: impl FnOnce() -> bool) -> &'a str {
    if provider == ONLY_PROVIDER || house_alias(model).is_none() {
        return provider;
    }
    if is_custom_provider(provider) || has_own_key() {
        return provider;
    }
    if is_direct_provider(provider) && provider != "commandcode" {
        return provider;
    }
    ONLY_PROVIDER
}

pub fn request_model<'a>(provider: &str, model: &'a str) -> &'a str {
    match house_alias_for(provider, model) {
        Some(alias) => alias.request,
        None => model,
    }
}

pub fn gateway_request_model(provider: &str, model: &str) -> String {
    if provider == ONLY_PROVIDER {
        if let Some(alias) = house_alias(model) {
            return alias.id.to_string();
        }
    }
    request_model(provider, model).to_string()
}

/// Keep the step budget inside the supported range.
pub fn clamp_iterations(value: u32) -> u32 {
    value.clamp(1, MAX_MAX_ITERATIONS)
}

/// Keep "Helpers at once" inside what the app offers: Off (zero), or 2 to 8.
pub fn clamp_swarm_workers(value: u32) -> u32 {
    if value == 0 {
        0
    } else {
        value.clamp(2, MAX_SWARM_WORKERS)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub max_iterations: u32,
    /// Helpers that work at once when a big job is split across them; zero is
    /// Off. See `clamp_swarm_workers`.
    pub swarm_workers: u32,
    /// "Helpers at once" set to Automatic: every split is a crew plan and as
    /// many work at once as it has pieces, up to the model's most. Saved
    /// beside `swarm_workers`, which it holds at `MAX_SWARM_WORKERS` so an
    /// older app reading this file still finds a number it offers.
    pub swarm_auto: bool,
    pub theme: String,
    pub recent_projects: Vec<String>,
    /// The old Settings switch (`workspace` / `full`). The approval level
    /// replaced it; it is only read once, to pick the level an existing
    /// install starts on.
    pub permission: String,
    /// How much the agent may do before it stops to ask: `ask` (Ask for
    /// approval), `auto` (Approve for me - only risky steps ask) or `full`
    /// (Full access - nothing asks). A file written before the field existed
    /// reads as empty, and `normalize_settings` derives it from `permission`.
    #[serde(default)]
    pub approval: String,
    /// Names the user gave projects, by folder path. The folder on disk keeps
    /// its own name; this is what the app shows.
    pub project_names: std::collections::BTreeMap<String, String>,
    /// Projects pinned to the top of the recents list, by folder path.
    pub pinned_projects: Vec<String>,
    /// Where New project creates folders. `None` uses Documents\Hormachuelos.
    pub projects_dir: Option<String>,
    /// Base folder used for tool paths when no project is open. `None` uses the
    /// platform default (see `default_workspace_dir`).
    pub workspace_dir: Option<String>,
    /// Last project that was open, re-opened on the next launch.
    pub last_project: Option<String>,
    /// Schema version, used to run one-time migrations exactly once.
    pub settings_version: u32,
    /// Demo subscription tier that scales the usage limits.
    pub plan: String,
    /// Composer mode: `none`, `plan`, `ask`, or `build`. `none` is the default
    /// and leaves the agent behaving exactly as it did before modes existed.
    pub agent_mode: String,
    /// How much reasoning the model is allowed to spend: `low`, `medium`,
    /// `high`, or `max`. Sent to the provider on every run.
    pub reasoning_effort: String,
    /// The GPT 6.1 Sol fast switch: the reply streams at the fast pace and
    /// every token of the run is billed at twice the name's rate. Only ever
    /// effective while one of those names is the selected model (see
    /// `FAST_ALIASES`).
    #[serde(default)]
    pub fast_mode: bool,
    #[serde(default)]
    pub fusion: bool,
    /// Closing the window hides the app to the tray instead of quitting, so a
    /// paired phone keeps a running machine to reach. On by default.
    pub keep_running_in_tray: bool,
    /// Full-potential computer use: the agent may drive the whole PC, not just
    /// the software's preview window. Only ever effective while the app runs
    /// with administrator rights, which the one-time unlock arranges.
    pub full_control: bool,
    /// Whether the one-time "full potential" card has been shown. It appears
    /// exactly once: a "No" is remembered as an answer, and Settings is where
    /// it can be turned on later.
    pub control_prompted: bool,
    /// The AI may use the Device tab's phones (device_* tools, also for Bridge
    /// agents). On by default since version 5: with it off, an AI asked to run
    /// an app started the emulator by command, in a window outside the app.
    pub device_ai: bool,
    /// How long a question from the AI waits for an answer before the card
    /// picks the recommended options by itself, in minutes. 0 waits for as long
    /// as it takes - the default, so nothing is ever decided behind the user's
    /// back unless they chose it.
    pub ask_wait_minutes: u32,
    /// Whether the composer offers a guess at the next message after each
    /// finished reply. On by default; the guess is only text to accept.
    pub prompt_suggestions: bool,
    /// Whether replies may carry Mermaid diagrams, drawn as pictures. On by
    /// default; off takes the drawing guide out of the prompt and the chat
    /// prints any diagram text as a plain code block.
    pub diagrams: bool,
    /// How long answers and `done` summaries are: `short` (the default, the
    /// app's own layout), `medium` or `long`. Settings → General → Answer length.
    pub reply_length: String,
}

/// Drop the Windows verbatim prefix so one folder maps to one project path.
fn clean_project_path(value: &str) -> String {
    value.strip_prefix(r"\\?\").unwrap_or(value).trim().to_string()
}

/// The model the Roblox plan starts on: Claude Opus 5.5 (founders, 16 Nov
/// 2026, so "the same Opus 5.5" holds). The user may pick another afterwards.
pub const ROBLOX_DEFAULT_MODEL: &str = "claude-opus-5-5-house";

/// Put the account on `plan`. Moving onto the Roblox plan starts new chats on
/// [`ROBLOX_DEFAULT_MODEL`]; staying on it (every sign-in sets the plan again)
/// keeps whatever the user picked since. A default on the user's own key is
/// theirs and is not touched.
pub fn enter_plan(mut settings: Settings, plan: &str) -> Settings {
    let plan = crate::usage::normalize_plan(plan);
    if plan == "roblox" && settings.plan != "roblox" && settings.provider == ONLY_PROVIDER {
        settings.model = ROBLOX_DEFAULT_MODEL.to_string();
    }
    settings.plan = plan.to_string();
    settings
}

pub fn normalize_settings(settings: Settings) -> Settings {
    let settings = normalize_settings_with(settings, |provider| own_api_key(provider).is_some());
    // The account's plan opens or closes the built-in Roblox skills.
    crate::skills::set_plan(&settings.plan);
    settings
}

/// `normalize_settings` with the key lookup passed in, so tests never read the
/// keyring or environment of the machine they run on.
fn normalize_settings_with(mut settings: Settings, has_own_key: impl Fn(&str) -> bool) -> Settings {
    if settings.settings_version < CURRENT_SETTINGS_VERSION {
        // 25 was the old hard-coded default. Anyone still on it never chose it,
        // and 25 steps routinely cut long tasks short, so lift it once.
        // 100, the default after it, is lifted the same way for the same reason.
        let on_previous_default =
            settings.settings_version < 4 && settings.max_iterations == PREVIOUS_DEFAULT_ITERATIONS;
        if settings.max_iterations == LEGACY_DEFAULT_ITERATIONS || on_previous_default {
            settings.max_iterations = DEFAULT_MAX_ITERATIONS;
        }
        // Version 3 made Full PC the shipped default. An install that still
        // stored the old sandbox default never chose it, so it is lifted here;
        // a Workspace choice made on this version or later is respected.
        if settings.settings_version < 3 {
            settings.permission = "full".into();
        }
        // Version 5 made "Let the AI use devices" the default. Off was the old
        // default nobody had to choose, so it is turned on once; turning it
        // off from here on stays off.
        if settings.settings_version < 5 {
            settings.device_ai = true;
        }
        settings.settings_version = CURRENT_SETTINGS_VERSION;
    }
    // The approval level replaced the Workspace / Full switch. A file from
    // before it keeps what it had: Full stays Full access, Workspace becomes
    // Ask for approval. A new install starts on Approve for me.
    if settings.approval.trim().is_empty() {
        settings.approval = if normalize_permission(&settings.permission) == "full" {
            "full".into()
        } else {
            "ask".into()
        };
    }
    settings.approval = normalize_approval(&settings.approval).to_string();
    settings.max_iterations = clamp_iterations(settings.max_iterations);
    settings.swarm_workers = if settings.swarm_auto {
        MAX_SWARM_WORKERS
    } else {
        clamp_swarm_workers(settings.swarm_workers)
    };
    // The app sells exactly one provider; the only others a default may name
    // are the ones the user connects with their own key. Anything else would
    // leave the composer picker showing a model it cannot offer, so normalise
    // it here (this also covers a hand-edited settings file).
    if is_direct_provider(&settings.provider)
        || (settings.provider != ONLY_PROVIDER && has_own_key(&settings.provider))
    {
        // The user's own provider is reached at its own address (a custom
        // provider keeps its address in its own entry, not here).
        settings.base_url = None;
    } else if settings.provider != ONLY_PROVIDER {
        settings.provider = ONLY_PROVIDER.to_string();
        settings.model = ONLY_PROVIDER_DEFAULT_MODEL.to_string();
        settings.base_url = None;
    }
    settings.permission = normalize_permission(&settings.permission).to_string();
    settings.plan = crate::usage::normalize_plan(&settings.plan).to_string();
    settings.agent_mode = normalize_agent_mode(&settings.agent_mode).to_string();
    settings.reasoning_effort =
        normalize_reasoning_effort(&settings.reasoning_effort).to_string();
    // Fast mode is sold on the OpenAI shelf; a stored switch must never
    // follow a name outside it. A name only the dashboard knows keeps its
    // flag, and so does every name before the dashboard is read: settings
    // load before sign-in reads it, and the run checks the switch again
    // (agent::execute_run).
    if HOUSE_SETTINGS_READ.load(Ordering::Relaxed)
        && !is_fast_alias(&settings.model)
        && house_alias(&settings.model).is_some()
    {
        settings.fast_mode = false;
    }
    // Fusion is not cleared on a model change: it acts only on the names
    // that sell it (the run and the gateway both check), and clearing it here
    // turned it off for another chat still on one of them (Nov 8).
    settings.workspace_dir = settings
        .workspace_dir
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    settings.last_project = settings
        .last_project
        .map(|value| clean_project_path(&value))
        .filter(|value| !value.is_empty());
    // Older builds stored canonical paths with a `\\?\` prefix, which showed up
    // as a duplicate recent project next to the cleaned form.
    settings.recent_projects = settings
        .recent_projects
        .iter()
        .map(|path| clean_project_path(path))
        .filter(|path| !path.is_empty())
        .collect();
    let mut seen = std::collections::HashSet::new();
    settings.recent_projects.retain(|path| seen.insert(path.clone()));
    settings.pinned_projects = settings
        .pinned_projects
        .iter()
        .map(|path| clean_project_path(path))
        .filter(|path| !path.is_empty())
        .collect();
    let mut seen_pins = std::collections::HashSet::new();
    settings.pinned_projects.retain(|path| seen_pins.insert(path.clone()));
    settings.project_names = std::mem::take(&mut settings.project_names)
        .into_iter()
        .map(|(path, name)| (clean_project_path(&path), name.trim().to_string()))
        .filter(|(path, name)| !path.is_empty() && !name.is_empty())
        .collect();
    settings.projects_dir = settings
        .projects_dir
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    settings
}

/// The three approval levels. Anything unrecognised asks, the safe side.
pub fn normalize_approval(value: &str) -> &'static str {
    match value.trim().to_ascii_lowercase().as_str() {
        "full" | "full-access" | "yolo" => "full",
        "auto" | "approve-for-me" => "auto",
        _ => "ask",
    }
}

/// The three answer lengths. Anything unrecognised is short, the app's own layout.
pub fn normalize_reply_length(value: &str) -> &'static str {
    match value.trim().to_ascii_lowercase().as_str() {
        "medium" => "medium",
        "long" => "long",
        _ => "short",
    }
}

/// The composer modes. Anything unrecognised means "no mode", which is the
/// default: the agent then runs exactly as it did before modes existed.
pub fn normalize_agent_mode(value: &str) -> &'static str {
    match value.trim().to_ascii_lowercase().as_str() {
        "plan" => "plan",
        "ask" => "ask",
        "build" => "build",
        "ultra" => "ultra",
        "fast" => "fast",
        "agentic" => "agentic",
        "motion" => "motion",
        _ => "none",
    }
}

/// The reasoning-effort levels the composer can store.
///
/// GPT-6 Astra's ladder carries two extra names (Extra High, Ultra) beside the
/// provider's four, and the stored value has to survive every round-trip
/// through settings, so only what cannot be kept is folded: the older aliases
/// and anything hand-edited. `wire_reasoning_effort` narrows the ladder to the
/// four the provider accepts right before a request is built.
pub fn normalize_reasoning_effort(value: &str) -> &'static str {
    match value.trim().to_ascii_lowercase().as_str() {
        "none" => "none",
        "minimal" => "minimal",
        "light" => "light",
        "low" | "fast" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" => "xhigh",
        "max" => "max",
        "ultra" => "ultra",
        _ => DEFAULT_REASONING_EFFORT,
    }
}

/// The provider's own level for a stored effort: the only shape a request may
/// carry, because the provider hard-400s on anything outside its four. The
/// house model's Extra High folds onto high and Ultra onto max, so the slider
/// can name six tiers while the wire still sees one of the four.
pub fn wire_reasoning_effort(value: &str) -> &'static str {
    match normalize_reasoning_effort(value) {
        "none" | "minimal" | "light" => "low",
        "xhigh" => "high",
        "ultra" => "max",
        other => other,
    }
}

/// Only two permission levels exist. Full PC is the shipped default, so an
/// unrecognised value falls back to it rather than to the sandbox; the explicit
/// `workspace` value is the only thing that selects the confined mode.
pub fn normalize_permission(value: &str) -> &'static str {
    match value.trim().to_ascii_lowercase().as_str() {
        "workspace" | "sandbox" | "project" => "workspace",
        _ => "full",
    }
}

/// Folder tools fall back to when no project is open.
pub fn default_workspace_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join("Documents").join("HORMACHUELOS")
}

/// Where New project creates folders unless the user picked another place.
pub fn default_projects_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join("Documents").join("Hormachuelos")
}

impl Settings {
    /// Whether tool paths may leave the project folder. Always true since the
    /// approval levels replaced the sandbox: a step outside the project is
    /// asked about (Ask for approval, and writes under Approve for me) by the
    /// approval gate instead of being refused outright.
    pub fn unrestricted(&self) -> bool {
        true
    }

    /// The approval level, normalised.
    pub fn approval_level(&self) -> &'static str {
        normalize_approval(&self.approval)
    }

    /// The answer length, normalised.
    pub fn reply_length(&self) -> &'static str {
        normalize_reply_length(&self.reply_length)
    }

    /// The folder New project creates projects in.
    pub fn projects_base(&self) -> PathBuf {
        self.projects_dir
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(default_projects_dir)
    }

    /// The name the app shows for a project: the user's, else the folder's.
    pub fn project_label(&self, path: &str) -> String {
        if let Some(name) = self.project_names.get(&clean_project_path(path)) {
            return name.clone();
        }
        std::path::Path::new(path)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string())
    }

    /// Base directory for tool paths: the configured one, else the default.
    pub fn base_dir(&self) -> PathBuf {
        self.workspace_dir
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(default_workspace_dir)
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            provider: ONLY_PROVIDER.into(),
            model: ONLY_PROVIDER_DEFAULT_MODEL.into(),
            base_url: None,
            max_iterations: DEFAULT_MAX_ITERATIONS,
            swarm_workers: DEFAULT_SWARM_WORKERS,
            swarm_auto: false,
            theme: "light".into(),
            recent_projects: Vec::new(),
            permission: "full".into(),
            approval: "auto".into(),
            project_names: Default::default(),
            pinned_projects: Vec::new(),
            projects_dir: None,
            workspace_dir: None,
            last_project: None,
            // Zero means "never migrated"; a stored file without this field
            // therefore picks up the migrations above exactly once.
            settings_version: 0,
            plan: "pro".into(),
            agent_mode: "none".into(),
            reasoning_effort: DEFAULT_REASONING_EFFORT.into(),
            fast_mode: false,
            fusion: false,
            keep_running_in_tray: true,
            full_control: false,
            control_prompted: false,
            device_ai: true,
            ask_wait_minutes: 0,
            prompt_suggestions: true,
            diagrams: true,
            reply_length: "short".into(),
        }
    }
}

pub fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    let dir = Manager::path(app).app_data_dir().context("no app data dir")?;
    fs::create_dir_all(&dir)?;
    Ok(dir.join("settings.json"))
}

pub fn load_settings(app: &tauri::AppHandle) -> Result<Settings> {
    let path = settings_path(app)?;
    if path.exists() {
        let text = fs::read_to_string(&path)?;
        let settings: Settings = serde_json::from_str(&text).unwrap_or_default();
        let normalized = normalize_settings(settings);
        // Write the migrated form back so one-time fixes (raised step budget,
        // cleaned project paths) survive the next launch.
        save_settings(app, &normalized)?;
        Ok(normalized)
    } else {
        // Normalise the fresh default too, so the first save already carries the
        // current version and the one-time migrations can never re-run against a
        // choice made in the first session.
        Ok(normalize_settings(Settings::default()))
    }
}

pub fn save_settings(app: &tauri::AppHandle, settings: &Settings) -> Result<()> {
    let path = settings_path(app)?;
    write_atomic(&path, &serde_json::to_vec_pretty(settings)?)?;
    crate::device::set_ai_allowed(settings.device_ai);
    Ok(())
}

/// Write a file through a temporary neighbour and rename it into place.
///
/// A crash or a power cut mid-write must never leave a half-written file
/// behind: the old content stays until the new content is complete, and the
/// rename replaces atomically. Every file the app persists goes through here.
pub fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<()> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    // Unique per call, not only per process: two threads saving the same file
    // at once must never write into, or rename away, each other's temp file.
    static NEXT_TEMP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let unique = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_file_name(format!("{name}.{}.{unique}.tmp", std::process::id()));
    fs::write(&temp, bytes)?;
    if let Err(error) = fs::rename(&temp, path) {
        // Each call has its own name now, so a failed one would otherwise
        // leave a new stray file behind every time.
        let _ = fs::remove_file(&temp);
        return Err(error.into());
    }
    Ok(())
}

fn keyring_user(provider: &str) -> String {
    format!("{KEYRING_SERVICE}.{provider}")
}

pub fn save_api_key(provider: &str, key: &str) -> Result<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_user(provider))
        .context("keyring entry")?;
    entry.set_password(key)?;
    Ok(())
}

pub fn api_key_status(provider: &str) -> Result<bool> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_user(provider))
        .context("keyring entry")?;
    Ok(entry.get_password().is_ok())
}

pub fn get_api_key(provider: &str) -> Result<Option<String>> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_user(provider))
        .context("keyring entry")?;
    Ok(entry.get_password().ok())
}

pub fn clear_api_key(provider: &str) -> Result<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_user(provider))
        .context("keyring entry")?;
    let _ = entry.delete_credential();
    Ok(())
}

/// The variable one provider's key is read from when nobody pasted one.
///
/// This is the `env` method of the app's connect registry
/// (`src/components/connect-registry.ts`): the connect screen only lists a
/// variable here that this function also reads, so a provider shown as
/// "already set" really is the one a run would pick up. The ids are the same
/// provider ids the engine routes on, never a house alias.
pub fn env_var_for(provider: &str) -> Option<&'static str> {
    match provider.trim() {
        "hormachuelos" => Some("HORMACHUELOS_API_KEY"),
        "anthropic" => Some("ANTHROPIC_API_KEY"),
        "openai" => Some("OPENAI_API_KEY"),
        "commandcode" => Some("COMMAND_CODE_API_KEY"),
        "gemini" => Some("GEMINI_API_KEY"),
        "openrouter" => Some("OPENROUTER_API_KEY"),
        "deepseek" => Some("DEEPSEEK_API_KEY"),
        "ollama" => Some("OLLAMA_API_KEY"),
        "opencode" => Some("OPENCODE_API_KEY"),
        crate::llm::OPENCODE_GO_OWN => Some("OPENCODE_GO_API_KEY"),
        other => crate::llm::compatible(other).map(|row| row.env_var),
    }
}

pub const DIRECT_PROVIDERS: &[&str] = &[
    "anthropic",
    "openai",
    "gemini",
    "deepseek",
    "openrouter",
    "commandcode",
];

/// A provider the shelf never sells under, the user's own custom ones and the
/// connect screen's named ones (`llm::own_only_provider`) included.
pub fn is_direct_provider(provider: &str) -> bool {
    DIRECT_PROVIDERS.contains(&provider.trim())
        || is_custom_provider(provider)
        || crate::llm::own_only_provider(provider)
}

/// The key the user connected for `provider`: one pasted on the connect screen
/// first, else one in the environment. Never a key the account handed out. A
/// custom provider needs none (a server on this PC often takes no key), so a
/// registered one answers with an empty key rather than nothing.
pub fn own_api_key(provider: &str) -> Option<String> {
    get_api_key(provider)
        .ok()
        .flatten()
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
        .or_else(|| env_api_key(provider))
        .or_else(|| custom_provider(provider).map(|_| String::new()))
}

// ── custom providers ───────────────────────────────────────────────────────

/// A provider the user added by hand: any OpenAI-compatible endpoint, under a
/// name they chose. The list lives in a file in the app's data folder (none of
/// it is secret); the key, when there is one, sits in the keyring under `id`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CustomProvider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    /// Model ids typed by hand, for an endpoint that does not list its own.
    #[serde(default)]
    pub models: Vec<String>,
}

const CUSTOM_PREFIX: &str = "custom-";
const CUSTOM_NAME_LIMIT: usize = 40;
const CUSTOM_MODEL_LIMIT: usize = 200;

/// Every custom provider id starts the same way, so no registry read is needed
/// to know one is the user's.
pub fn is_custom_provider(provider: &str) -> bool {
    provider.trim().starts_with(CUSTOM_PREFIX)
}

fn custom_providers_path() -> PathBuf {
    crate::control::data_dir().join("custom-providers.json")
}

/// The custom providers, in the order they were added. A missing or unreadable
/// file reads as none.
pub fn custom_providers() -> Vec<CustomProvider> {
    fs::read_to_string(custom_providers_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn custom_provider(id: &str) -> Option<CustomProvider> {
    let id = id.trim();
    if !is_custom_provider(id) {
        return None;
    }
    custom_providers().into_iter().find(|provider| provider.id == id)
}

/// The address a custom provider is reached at, without a trailing slash.
pub fn custom_base_url(id: &str) -> Option<String> {
    custom_provider(id).map(|provider| provider.base_url.trim_end_matches('/').to_string())
}

/// Checks and tidies one entry: a name, an http(s) address, distinct model ids.
fn clean_custom_provider(mut provider: CustomProvider) -> Result<CustomProvider> {
    provider.name = provider.name.trim().chars().take(CUSTOM_NAME_LIMIT).collect();
    if provider.name.is_empty() {
        anyhow::bail!("Give the provider a name.");
    }
    provider.base_url = provider.base_url.trim().trim_end_matches('/').to_string();
    let lower = provider.base_url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) || provider.base_url.len() < 10 {
        anyhow::bail!("The address must start with http:// or https://");
    }
    let mut models: Vec<String> = Vec::new();
    for model in provider.models.iter().map(|model| model.trim()) {
        if !model.is_empty() && !models.iter().any(|seen| seen == model) {
            models.push(model.to_string());
        }
    }
    models.truncate(CUSTOM_MODEL_LIMIT);
    provider.models = models;
    Ok(provider)
}

/// The id a new custom provider gets: `custom-` and its name in lower-case
/// words, with a number after it when that id is taken.
fn custom_id_for(name: &str, taken: &[CustomProvider]) -> String {
    let mut slug = String::new();
    for ch in name.to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    let base = format!("{CUSTOM_PREFIX}{}", if slug.is_empty() { "provider" } else { slug });
    let mut id = base.clone();
    let mut n = 2;
    while taken.iter().any(|provider| provider.id == id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// Adds a custom provider, or replaces the one with the same id. A new one
/// (empty id) is given an id from its name. Returns the entry as saved.
pub fn save_custom_provider(provider: CustomProvider) -> Result<CustomProvider> {
    let mut provider = clean_custom_provider(provider)?;
    let mut all = custom_providers();
    if provider.id.trim().is_empty() {
        provider.id = custom_id_for(&provider.name, &all);
    } else if !is_custom_provider(&provider.id) {
        anyhow::bail!("{} is not a custom provider.", provider.id);
    }
    match all.iter_mut().find(|entry| entry.id == provider.id) {
        Some(entry) => *entry = provider.clone(),
        None => all.push(provider.clone()),
    }
    write_custom_providers(&all)?;
    Ok(provider)
}

/// Forgets a custom provider and the key saved for it.
pub fn remove_custom_provider(id: &str) -> Result<()> {
    let id = id.trim();
    let mut all = custom_providers();
    all.retain(|provider| provider.id != id);
    write_custom_providers(&all)?;
    if is_custom_provider(id) {
        clear_api_key(id)?;
    }
    Ok(())
}

/// Written through a neighbour file, so a crash never leaves half a list.
fn write_custom_providers(all: &[CustomProvider]) -> Result<()> {
    let path = custom_providers_path();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).context("create the data folder")?;
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serde_json::to_string_pretty(all)?).context("write custom providers")?;
    fs::rename(&temp, &path).context("save custom providers")?;
    Ok(())
}

/// A key sitting in this process's environment, for a provider that offers an
/// `env` method. `None` when the variable is unset or blank.
pub fn env_api_key(provider: &str) -> Option<String> {
    let name = env_var_for(provider)?;
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Where a provider's credential came from, as the connect screen reports it.
///
/// `stored` is a key in the OS keyring, `environment` one this process already
/// carries, and `runtime` the session key the account handed out for the run.
/// A provider is `ready` when any of them answers.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyState {
    pub provider: String,
    pub stored: bool,
    pub environment: bool,
    pub runtime: bool,
    pub ready: bool,
    pub env_var: Option<String>,
}

