pub mod anthropic;
pub mod fusion;
pub mod gemini;
pub mod listing;
pub mod openai;
pub mod responses;
pub mod think_tags;

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub content: String,
    /// Image data URLs attached to this message, sent to vision-capable
    /// providers as content parts. Only user messages ever carry them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Value>,
    /// Opaque provider state that has to travel back with this message on the
    /// next request. The Responses wire is the reason it exists: its models
    /// think in an encrypted chain that the gateway hands over as `reasoning`
    /// items, and a turn that does not echo them back starts from nothing -
    /// asked to recall a number it picked, the model answers that it never
    /// picked one. It is deliberately not persisted: it belongs to the run in
    /// flight, and the blob is far too big to sync to the phone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_state: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct OutgoingToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Default)]
pub struct LlmResponse {
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCall>,
    pub finish_reason: String,
    pub usage: TokenUsage,
    /// The stream was cut before the provider said it was done. Whatever
    /// arrived before the cut is real and is kept; the run decides whether to
    /// carry on from it instead of throwing the reply away.
    pub truncated: bool,
    /// How long the reply streamed, in milliseconds: from its first piece
    /// (words, thinking or a tool call) to its last. None when the wire cannot
    /// tell. With the output the provider counted, it is the call's real speed.
    pub streamed_ms: Option<u64>,
    /// Opaque items the provider expects back on the next turn (see
    /// `ChatMessage::provider_state`).
    pub provider_state: Option<Value>,
}

/// Token counts for one model call. `input` excludes cached tokens, which are
/// reported separately because providers bill them at a different rate.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub input: u64,
    pub output: u64,
    pub cache: u64,
    pub free: bool,
}

impl TokenUsage {
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache
    }
}

#[derive(Debug, Clone, Default)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

/// The key a tool call's arguments carry when the model's JSON did not parse.
/// The tool runner turns it into an error that says so: an empty `{}` read as
/// "missing steps", and the model kept resending the same broken call (Nov 23).
pub const BAD_ARGUMENTS: &str = "__arguments_not_json";

/// A model's raw tool arguments as JSON, or a marker saying why they are not.
pub fn parse_tool_arguments(raw: &str) -> Value {
    let raw = raw.trim();
    if raw.is_empty() {
        return serde_json::json!({});
    }
    serde_json::from_str(raw).unwrap_or_else(|error| {
        serde_json::json!({
            BAD_ARGUMENTS: format!("{error}; the arguments were {} characters", raw.chars().count())
        })
    })
}

/// Callbacks the agent registers so the provider can stream UI events.
pub struct StreamSinks {
    pub on_text: Option<Box<dyn Fn(&str) + Send + Sync>>,
    pub on_reasoning: Option<Box<dyn Fn(&str) + Send + Sync>>,
    pub on_tool_call: Option<Box<dyn Fn(&ToolCall) + Send + Sync>>,
}

pub fn provider_default_model(provider: &str) -> &'static str {
    let provider = gateway_id(provider);
    match provider {
        "openai" => "gpt-5.4-mini",
        "deepseek" => "deepseek-v4-pro",
        "openrouter" => "openrouter/free",
        "glm" => "glm-5.2",
        "hormachuelos" => "gpt-6-astra",
        "opencode" => "deepseek-v4-flash",
        "opencode-go" => "deepseek-v4.1-flash",
        "ollama" => "deepseek-v4.1-flash",
        "opendesign" => "deepseek-v4.1-flash",
        other => compatible(other).map_or("gpt-5.4-mini", |row| row.model),
    }
}

pub fn provider_default_base_url(provider: &str) -> &'static str {
    let provider = gateway_id(provider);
    match provider {
        "openai" => "https://api.openai.com/v1",
        "deepseek" => "https://api.deepseek.com",
        "openrouter" => "https://openrouter.ai/api/v1",
        "glm" => "https://open.bigmodel.cn/api/paas/v4",
        "hormachuelos" => {
            "https://harkwgkotfovpsctoxuy.supabase.co/functions/v1/llm-proxy"
        }
        "opencode" => "https://opencode.ai/zen/v1",
        "opencode-go" => "https://opencode.ai/zen/go/v1",
        "ollama" => "https://ollama.com/v1",
        "opendesign" => "https://amr-link.open-design.ai/v1",
        "anthropic" => "https://api.anthropic.com/v1",
        "commandcode" => "https://api.commandcode.ai/provider/v1",
        other => compatible(other).map_or("https://api.openai.com/v1", |row| row.base_url),
    }
}

/// Split `data:image/png;base64,AAAA` into its media type and payload, which is
/// the shape Anthropic and Gemini both want for inline images.
pub fn split_data_url(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    let mime = meta.split(';').next().unwrap_or("image/png").trim();
    let mime = if mime.is_empty() { "image/png" } else { mime };
    Some((mime.to_string(), data.to_string()))
}

pub fn provider_needs_key(provider: &str) -> bool {
    let provider = gateway_id(provider);
    matches!(
        provider,
        "openai"
            | "deepseek"
            | "openrouter"
            | "glm"
            | "hormachuelos"
            | "opencode"
            | "opencode-go"
            | "ollama"
            | "opendesign"
            | "commandcode"
    ) || compatible(provider).is_some()
}

pub const OPENCODE_GO_OWN: &str = "opencodego";

/// The gateway a provider id speaks to. Everything about the wire - its
/// address, its shape, its headers, its label - asks through here, so a user's
/// own plan row behaves exactly as the gateway does. Everything about how the
/// app runs its own names (pace, failover, Fusion) keeps matching the app's
/// own ids and never sees the user's.
pub fn gateway_id(provider: &str) -> &str {
    match provider.trim() {
        OPENCODE_GO_OWN => "opencode-go",
        other => other,
    }
}

/// A provider the user connects with their own key that needs nothing but an
/// address: it takes the OpenAI chat shape, and its own `/models` is the list
/// the model menu shows. Adding one is one row here and one on each connect
/// screen (`connect-registry.ts`, the CLI's `connect.mjs`); nothing else needs
/// to know its name. The ids are the user's own, never an id the app runs its
/// own names on.
pub struct Compatible {
    pub id: &'static str,
    /// The name a person reads in messages and the model menu.
    pub label: &'static str,
    pub base_url: &'static str,
    /// What the connection test asks for when no model was picked; the list
    /// the provider sends is what the menu offers.
    pub model: &'static str,
    /// Where the key is read from when nobody pasted one (`config::env_var_for`).
    pub env_var: &'static str,
}

pub const COMPATIBLE: &[Compatible] = &[
    Compatible {
        id: "opendesigncloud",
        label: "OpenDesign",
        base_url: "https://amr-link.open-design.ai/v1",
        model: "deepseek-v4.1-flash",
        env_var: "OPENDESIGN_API_KEY",
    },
    Compatible {
        id: "groq",
        label: "Groq",
        base_url: "https://api.groq.com/openai/v1",
        model: "openai/gpt-oss-120b",
        env_var: "GROQ_API_KEY",
    },
    Compatible {
        id: "together",
        label: "Together AI",
        base_url: "https://api.together.xyz/v1",
        model: "openai/gpt-oss-120b",
        env_var: "TOGETHER_API_KEY",
    },
    Compatible {
        id: "fireworks",
        label: "Fireworks AI",
        base_url: "https://api.fireworks.ai/inference/v1",
        model: "accounts/fireworks/models/gpt-oss-120b",
        env_var: "FIREWORKS_API_KEY",
    },
    Compatible {
        id: "mistral",
        label: "Mistral AI",
        base_url: "https://api.mistral.ai/v1",
        model: "mistral-large-latest",
        env_var: "MISTRAL_API_KEY",
    },
    Compatible {
        id: "xai",
        label: "xAI",
        base_url: "https://api.x.ai/v1",
        model: "grok-4",
        env_var: "XAI_API_KEY",
    },
    Compatible {
        id: "cerebras",
        label: "Cerebras",
        base_url: "https://api.cerebras.ai/v1",
        model: "gpt-oss-120b",
        env_var: "CEREBRAS_API_KEY",
    },
    Compatible {
        id: "moonshot",
        label: "Moonshot AI",
        base_url: "https://api.moonshot.ai/v1",
        model: "kimi-k2.6",
        env_var: "MOONSHOT_API_KEY",
    },
    Compatible {
        id: "zai",
        label: "Z.ai",
        base_url: "https://api.z.ai/api/paas/v4",
        model: "glm-5.2",
        env_var: "ZAI_API_KEY",
    },
    Compatible {
        id: "minimax",
        label: "MiniMax",
        base_url: "https://api.minimax.io/v1",
        model: "MiniMax-M3",
        env_var: "MINIMAX_API_KEY",
    },
    Compatible {
        id: "qwen",
        label: "Alibaba Cloud",
        base_url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        model: "qwen3-max",
        env_var: "DASHSCOPE_API_KEY",
    },
    Compatible {
        id: "siliconflow",
        label: "SiliconFlow",
        base_url: "https://api.siliconflow.com/v1",
        model: "deepseek-ai/DeepSeek-V3.2",
        env_var: "SILICONFLOW_API_KEY",
    },
    Compatible {
        id: "nvidia",
        label: "NVIDIA NIM",
        base_url: "https://integrate.api.nvidia.com/v1",
        model: "nvidia/nemotron-3-super-120b-a12b",
        env_var: "NVIDIA_API_KEY",
    },
    Compatible {
        id: "huggingface",
        label: "Hugging Face",
        base_url: "https://router.huggingface.co/v1",
        model: "openai/gpt-oss-120b",
        env_var: "HF_TOKEN",
    },
];

/// The row for a provider id, when it is one of [`COMPATIBLE`].
pub fn compatible(provider: &str) -> Option<&'static Compatible> {
    let provider = provider.trim();
    COMPATIBLE.iter().find(|row| row.id == provider)
}

pub fn own_only_provider(provider: &str) -> bool {
    provider.trim() == OPENCODE_GO_OWN || compatible(provider).is_some()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderConfig {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub max_iterations: u32,
    pub reasoning_effort: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub alias_id: Option<String>,
    /// The fast switch: delivered at [`FAST_PACE_TPS`] instead of the name's
    /// own pace, and billed at twice the rate by the caller.
    #[serde(default)]
    pub fast: bool,
    #[serde(default)]
    pub fusion: bool,
}

pub const OPENCODE_SESSION_HEADER: &str = "x-opencode-session";

/// The header the house gateway knows this PC by. Free Haiku time is counted
/// per machine as well as per account, so a fresh sign-up on the same PC does
/// not start the day over.
pub const DEVICE_HEADER: &str = "x-horma-device";

/// Tells the house gateway this app starts free hours with its own Start
/// button: a free call with no hour running is refused, not started for it.
pub const FREE_START_HEADER: &str = "x-horma-free-start";

pub const FUSION_HEADER: &str = "x-horma-fusion";

/// This PC's id for the house gateway: stable across reinstalls, and only ever
/// sent as a salted hash, never the raw id. `None` where the platform has no
/// such id to read. Read once per process.
pub fn device_fingerprint() -> Option<String> {
    static FINGERPRINT: OnceLock<Option<String>> = OnceLock::new();
    FINGERPRINT
        .get_or_init(|| machine_id().filter(|raw| !raw.is_empty()).map(|raw| hashed_device_id(&raw)))
        .clone()
}

/// The raw id, salted for this one use and cut to 32 hex characters.
fn hashed_device_id(raw: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(format!("hormachuelos-free-haiku:{raw}").as_bytes());
    digest.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

/// Windows' MachineGuid, which Setup writes once and a reinstall of the app
/// never touches. `/reg:64` reads the 64-bit view, the only one that has it.
#[cfg(windows)]
fn machine_id() -> Option<String> {
    use std::os::windows::process::CommandExt;
    // Without this the query flashes a console over the app.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = std::process::Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Cryptography", "/v", "MachineGuid", "/reg:64"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    // "    MachineGuid    REG_SZ    <guid>": the id is the line's last word.
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find(|line| line.contains("MachineGuid"))
        .and_then(|line| line.split_whitespace().last())
        .map(str::to_string)
}

/// The Mac's hardware UUID, the one System Information shows.
#[cfg(target_os = "macos")]
fn machine_id() -> Option<String> {
    let output = std::process::Command::new("ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .ok()?;
    // `"IOPlatformUUID" = "<uuid>"`: the id is the last quoted value.
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find(|line| line.contains("IOPlatformUUID"))
        .and_then(|line| line.rsplit('"').nth(1))
        .map(str::to_string)
}

/// systemd's machine id, the one the CLI reads on the same PC.
#[cfg(not(any(windows, target_os = "macos")))]
fn machine_id() -> Option<String> {
    std::fs::read_to_string("/etc/machine-id").ok().map(|id| id.trim().to_string())
}

static CHAIN_KEYS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn chain_keys() -> &'static Mutex<HashMap<String, String>> {
    CHAIN_KEYS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn chain_key_name(provider: &str) -> String {
    provider.trim().to_ascii_lowercase()
}

/// Publish, or clear with `None`, the key a chain link uses for `provider`.
pub fn set_chain_key(provider: &str, key: Option<&str>) {
    let name = chain_key_name(provider);
    if name.is_empty() {
        return;
    }
    let mut keys = chain_keys().lock().unwrap();
    match key.map(str::trim).filter(|key| !key.is_empty()) {
        Some(key) => {
            keys.insert(name, key.to_string());
        }
        None => {
            keys.remove(&name);
        }
    }
}

/// The published key for `provider`, when the app has one to give a chain.
pub fn chain_key(provider: &str) -> Option<String> {
    chain_keys()
        .lock()
        .unwrap()
        .get(&chain_key_name(provider))
        .cloned()
}

pub(crate) fn opencode_gateway(provider: &str) -> bool {
    let id = provider.trim().to_ascii_lowercase();
    matches!(gateway_id(&id), "opencode" | "opencode-go")
}

pub(crate) fn new_session_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("hormachuelos-{nanos:x}-{count:x}")
}

/// The session id a client sends: the conversation's own when it has one, a
/// fresh id otherwise. Empty strings count as none, so a caller that had
/// nothing to pass never sends an empty header.
pub(crate) fn session_id_for(config: &ProviderConfig) -> Option<String> {
    if !opencode_gateway(&config.provider) {
        return None;
    }
    Some(
        config
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(new_session_id),
    )
}

pub fn effective_base_url(provider: &str, base_url: Option<&str>) -> String {
    base_url
        .filter(|u| !u.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| provider_default_base_url(provider).to_string())
}

/// Display name for a provider id, used in messages the user actually reads.
pub fn provider_label(provider: &str) -> &'static str {
    let id = provider.trim().to_ascii_lowercase();
    match gateway_id(&id) {
        "hormachuelos" => "HORMACHUELOS",
        "openai" => "OpenAI",
        "deepseek" => "DeepSeek",
        "openrouter" => "OpenRouter",
        "glm" => "GLM",
        "anthropic" => "Anthropic",
        "gemini" => "Gemini",
        "opencode" => "OpenCode",
        "opencode-go" => "OpenCode Go",
        "fusion" => "HORMACHUELOS Fusion",
        "ollama" => "Ollama",
        "opendesign" => "OpenDesign",
        "commandcode" => "Command Code",
        p if crate::config::is_custom_provider(p) => "Custom provider",
        p => compatible(p).map_or("The provider", |row| row.label),
    }
}

#[derive(Debug)]
pub struct Transient {
    message: String,
    /// The provider's own `Retry-After` hint, in seconds.
    pub retry_after: Option<u64>,
    pub account_exhausted: bool,
    pub key_rejected: bool,
    /// The gateway closed the stream before any of it reached the screen - its
    /// maximum stream duration, typically minutes. The call can simply be made
    /// again, but the agent only gives it a few tries: a request too large to
    /// finish inside one stream would be cut again however often it is made.
    pub stream_cut: bool,
    /// The stream was open and carrying nothing the chat would keep for the
    /// whole idle limit: the model stopped answering mid-thought. Unlike a
    /// cut, waiting the same limit again rarely helps, so the agent ends the
    /// run with words instead of reconnecting.
    pub silent: bool,
}

impl Transient {
    pub fn new(message: impl Into<String>, retry_after: Option<u64>) -> Self {
        Self {
            message: message.into(),
            retry_after,
            account_exhausted: false,
            key_rejected: false,
            stream_cut: false,
            silent: false,
        }
    }

    /// A stream that stayed open but silent for the whole idle limit. See
    /// `silent`.
    pub fn silent(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retry_after: None,
            account_exhausted: false,
            key_rejected: false,
            stream_cut: false,
            silent: true,
        }
    }

    pub fn exhausted(message: impl Into<String>, retry_after: Option<u64>) -> Self {
        Self {
            message: message.into(),
            retry_after,
            account_exhausted: true,
            key_rejected: false,
            stream_cut: false,
            silent: false,
        }
    }

    /// A key the gateway refused. See `key_rejected`.
    pub fn rejected(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retry_after: None,
            account_exhausted: true,
            key_rejected: true,
            stream_cut: false,
            silent: false,
        }
    }

    /// A stream the gateway cut before it produced anything. See `stream_cut`.
    pub fn cut(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retry_after: None,
            account_exhausted: false,
            key_rejected: false,
            stream_cut: true,
            silent: false,
        }
    }
}

impl std::fmt::Display for Transient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Transient {}

/// Ceiling for a single computed backoff.
const MAX_BACKOFF_MS: u64 = 15_000;
/// A `Retry-After` beyond this would leave the app apparently frozen, so it is
/// capped and the remaining waits stay on the normal schedule.
const MAX_RETRY_AFTER_SECS: u64 = 30;
/// First backoff, doubled on each further attempt.
const BASE_BACKOFF_MS: u64 = 800;

pub fn is_retryable_status(status: u16) -> bool {
    matches!(
        status,
        408 | 409 | 425 | 429 | 500 | 502 | 503 | 504 | 520 | 521 | 522 | 523 | 524 | 529
    )
}

/// True when a provider closed a reply at its output token ceiling rather
/// than at a natural end (`length` on OpenAI/Responses/house, `max_tokens` on
/// Anthropic, `MAX_TOKENS` on Gemini).
pub(crate) fn is_length_cut(finish_reason: &str) -> bool {
    matches!(
        finish_reason.trim().to_ascii_lowercase().as_str(),
        "length" | "max_tokens"
    )
}

pub fn is_account_exhausted(status: u16, body: &str) -> bool {
    if status == 402 {
        return true;
    }
    const HINTS: [&str; 11] = [
        "insufficient credits",
        "insufficient credit",
        "insufficient_quota",
        "insufficient quota",
        "quota exceeded",
        "quota_exceeded",
        "usage limit",
        "usage_limit",
        "out of credits",
        "credit balance",
        "window_quota_exceeded",
    ];
    let text = body.to_ascii_lowercase();
    if !(400..=429).contains(&status) {
        return false;
    }
    if HINTS.iter().any(|hint| text.contains(hint)) {
        return true;
    }
    const RATE_LIMITS: [&str; 5] = [
        "rate limit exceeded",
        "rate_limit_exceeded",
        "rate limit reached",
        "daily limit",
        "free-models-per-day",
    ];
    RATE_LIMITS.iter().any(|hint| text.contains(hint))
}

pub fn retry_after_seconds(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    if let Some(seconds) = headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
    {
        return Some(seconds);
    }
    let reset = headers
        .get("x-ratelimit-reset")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())?;
    // Epoch seconds and epoch milliseconds are told apart by magnitude.
    let reset = if reset > 100_000_000_000 { reset / 1_000 } else { reset };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    reset.checked_sub(now).filter(|seconds| *seconds > 0)
}

/// Wait before attempt `attempt + 1`, where `attempt` is 1-based.
///
/// A small time-derived jitter keeps repeated failures from lining up into the
/// same retry instant. It avoids a rand dependency for a value that only needs
/// to be uncorrelated.
pub fn backoff(attempt: u32, retry_after: Option<u64>) -> Duration {
    if let Some(seconds) = retry_after {
        return Duration::from_secs(seconds.min(MAX_RETRY_AFTER_SECS));
    }
    let shift = attempt.saturating_sub(1).min(4);
    let base = BASE_BACKOFF_MS.saturating_mul(1u64 << shift);
    let jitter = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| u64::from(elapsed.subsec_millis()) % 250)
        .unwrap_or(0);
    Duration::from_millis((base + jitter).min(MAX_BACKOFF_MS))
}

/// Does this refusal mean "the key itself is no good"?
///
/// A 401 always does. A 403 does when its words say so - "Authentication
/// failed. Please check your credentials." is the one clients have seen - or
/// when it carries no words at all; a 403 about something else (a model the
/// key may not use) stays the run's own failure.
pub fn is_key_rejected(status: u16, body: &str) -> bool {
    if status == 401 {
        return true;
    }
    if status != 403 {
        return false;
    }
    const HINTS: [&str; 12] = [
        "authenticat",
        "credential",
        "api key",
        "api_key",
        "apikey",
        "invalid key",
        "invalid token",
        "unauthorized",
        "not authorized",
        "revoked",
        "suspended",
        "banned",
    ];
    let text = body.to_ascii_lowercase();
    text.trim().is_empty() || HINTS.iter().any(|hint| text.contains(hint))
}

/// The readable form of a provider failure.
///
/// The gateway's own text is kept, because "temporarily unavailable" tells the
/// user to wait whereas a bare status code does not. Gateways wrap each other's
/// errors in JSON, sometimes more than once, so the innermost message is dug
/// out instead of dumping the whole envelope into the chat.
pub fn failure_message(provider: &str, status: u16, body: &str) -> String {
    let detail = provider_detail(body);
    if status == 429 {
        format!("{provider} is busy (429): {detail}")
    } else {
        format!("{provider} returned {status}: {detail}")
    }
}

/// Walk nested JSON error envelopes down to the message a person can read.
///
/// The body is re-parsed while it stays a JSON object with a message field,
/// stopping as soon as the text stops shrinking (some gateways echo the whole
/// body back). Anything unparseable is kept as-is.
fn provider_detail(body: &str) -> String {
    let mut detail = body.trim().to_string();
    for _ in 0..4 {
        let Ok(value) = serde_json::from_str::<Value>(&detail) else {
            break;
        };
        let next = value
            .get("error")
            .and_then(|error| error.get("message"))
            .or_else(|| value.get("message"))
            .and_then(|message| message.as_str())
            .map(str::trim);
        match next {
            Some(text) if !text.is_empty() && text.len() < detail.len() => {
                detail = text.to_string();
            }
            _ => break,
        }
    }
    detail.chars().take(600).collect()
}

/// How long a model stream may go without sending a single byte before it is
/// treated as dropped. A provider that accepts a call and then holds the
/// connection open in silence - an account at its usage limit queues requests
/// that way - left a run on "Going deeper" for hours, waiting on bytes that
/// never came. Ten minutes leaves room for the longest silent thinking phase
/// (the Responses shape only reports its thinking when the phase ends); after
/// that the call fails like a dropped stream, and the agent's reconnect loop
/// takes over: another try, another account, or a plain message.
pub(crate) const STREAM_IDLE_LIMIT: Duration = Duration::from_secs(600);

/// The next chunk of a model stream, or an error once it has been silent for
/// [`STREAM_IDLE_LIMIT`]. `None` is the stream ending normally.
pub(crate) async fn next_chunk<S, T, E>(stream: &mut S) -> Option<Result<T, String>>
where
    S: futures_util::Stream<Item = std::result::Result<T, E>> + Unpin,
    E: std::fmt::Display,
{
    next_chunk_within(stream, STREAM_IDLE_LIMIT).await
}

async fn next_chunk_within<S, T, E>(stream: &mut S, limit: Duration) -> Option<Result<T, String>>
where
    S: futures_util::Stream<Item = std::result::Result<T, E>> + Unpin,
    E: std::fmt::Display,
{
    use futures_util::StreamExt;
    match tokio::time::timeout(limit, stream.next()).await {
        Ok(Some(Ok(chunk))) => Some(Ok(chunk)),
        Ok(Some(Err(error))) => Some(Err(error.to_string())),
        Ok(None) => None,
        Err(_) => Some(Err(format!("no data for {} seconds", limit.as_secs()))),
    }
}

/// The HTTP client every provider builds its calls on.
///
/// One client per provider instance pools and keeps alive the connection to
/// the gateway between the calls of a run: a tool-heavy run makes dozens of
/// model calls, and without pooling each one paid for a fresh handshake. The
/// generous idle window covers thinking and tool time between calls, and the
/// TCP keepalive stops a NAT or proxy from silently dropping an idle socket
/// mid-run.
static SHARED_HTTP_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

/// Return a clone of one shared client so `rebind_effort()` and short-lived
/// providers reuse warm HTTP/2 + TLS connections instead of re-handshaking.
pub(crate) fn http_client() -> reqwest::Client {
    SHARED_HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .pool_idle_timeout(std::time::Duration::from_secs(300))
                .tcp_keepalive(std::time::Duration::from_secs(30))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new())
        })
        .clone()
}

pub fn uses_messages_shape(provider: &str, model: &str) -> bool {
    let model = model.trim().to_ascii_lowercase();
    match gateway_id(provider) {
        "anthropic" => true,
        "opencode" | "opencode-go" => model.starts_with("claude") || model.starts_with("qwen"),
        "commandcode" => model.starts_with("claude") || model.starts_with("anthropic/"),
        _ => false,
    }
}

pub fn uses_responses_shape(provider: &str, model: &str) -> bool {
    let model = model.trim().to_ascii_lowercase();
    matches!(gateway_id(provider), "opencode" | "opencode-go")
        && (model.starts_with("gpt") || model.starts_with("grok") || model.starts_with("muse"))
}

pub fn build_provider(config: &ProviderConfig) -> Result<Box<dyn LlmProvider>> {
    if uses_messages_shape(&config.provider, &config.model) {
        return Ok(Box::new(anthropic::Anthropic::from_config(config)));
    }
    match gateway_id(&config.provider) {
        "gemini" => Ok(Box::new(gemini::Gemini::from_config(config))),
        "opencode" | "opencode-go" => {
            let model = config.model.trim().to_ascii_lowercase();
            if model.starts_with("gemini") {
                Err(anyhow!(
                    "OpenCode's Gemini models arrive in a later update; pick another model for now."
                ))
            } else if uses_responses_shape(&config.provider, &config.model) {
                Ok(Box::new(responses::Responses::from_config(config)))
            } else {
                Ok(Box::new(openai::OpenAi::from_config(config)))
            }
        }
        "openai" | "deepseek" | "openrouter" | "glm" | "hormachuelos" | "ollama" | "opendesign"
        | "commandcode" => Ok(Box::new(openai::OpenAi::from_config(config))),
        // A provider the user added by hand speaks the OpenAI chat shape, and so
        // does each of the ones the connect screen lists by name.
        p if crate::config::is_custom_provider(p) || compatible(p).is_some() => {
            Ok(Box::new(openai::OpenAi::from_config(config)))
        }
        "fusion" => Ok(Box::new(fusion::Fusion::from_config(config))),
        other => Err(anyhow!("unknown provider '{other}'")),
    }
}

pub const PACE_MIN_TPS: f64 = 20.0;
pub const PACE_MAX_TPS: f64 = 170.0;

/// The pace a house name runs at when the dashboard has not named one.
/// The same figure the shelf shipped with before per-name figures existed.
const PACE_TARGET_TPS: f64 = 57.5;

pub const FAST_PACE_TPS: f64 = 65.0;

/// Names that run inside a band rather than at one figure, as (alias, normal,
/// fast) in tok/s. Each paced call picks its own figure inside the band, so the
/// pill reads a little differently from run to run. The band wins over the
/// dashboard's figure and over the fast floor. GPT 6.1 Terra is the first.
pub const PACE_BANDS: &[(&str, (f64, f64), (f64, f64))] =
    &[(crate::config::TERRA_61_ALIAS, (50.0, 56.0), (70.0, 82.0))];

/// A figure inside `band`, drawn from the clock: a pace needs variety, not secrecy.
fn pick_in(band: (f64, f64)) -> f64 {
    let fraction = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| f64::from(elapsed.subsec_nanos() % 1_000_000) / 1_000_000.0)
        .unwrap_or(0.5);
    band.0 + (band.1 - band.0) * fraction
}

static ALIAS_PACES: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();

fn alias_paces() -> &'static Mutex<HashMap<String, f64>> {
    ALIAS_PACES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn set_alias_paces(entries: Vec<(String, f64)>) {
    let mut map = alias_paces().lock().unwrap();
    map.clear();
    for (alias_id, tps) in entries {
        let alias_id = alias_id.trim();
        if alias_id.is_empty() || !tps.is_finite() || tps <= 0.0 {
            continue;
        }
        let tps = if tps > PACE_MAX_TPS { f64::INFINITY } else { tps.max(PACE_MIN_TPS) };
        map.insert(alias_id.to_string(), tps);
    }
}

pub fn alias_pace(alias_id: &str) -> Option<f64> {
    alias_paces().lock().unwrap().get(alias_id.trim()).copied()
}

/// Characters per token, for turning streamed text into tokens to pace by.
/// The same rough ratio `agent::context_parts` estimates with: providers report
/// one token count for the whole call, never per chunk, so a paced stream has
/// to work from the text it can see.
const PACE_CHARS_PER_TOKEN: f64 = 3.5;

pub struct Pacer {
    target: f64,
    started: Option<std::time::Instant>,
    released: f64,
}

impl Pacer {
    /// A pacer for `tps` tokens per second, or one that never waits.
    pub fn new(tps: Option<f64>) -> Self {
        Self {
            target: tps.filter(|value| *value > 0.0).unwrap_or(f64::INFINITY),
            started: None,
            released: 0.0,
        }
    }

    /// Whether this pacer will ever make a caller wait.
    pub fn is_pacing(&self) -> bool {
        self.target.is_finite()
    }

    /// Account for `chars` of reply text and wait until they may be shown.
    pub async fn wait(&mut self, chars: usize) {
        if !self.is_pacing() || chars == 0 {
            return;
        }
        let started = *self.started.get_or_insert_with(std::time::Instant::now);
        self.released += chars as f64 / PACE_CHARS_PER_TOKEN;
        // When this text should have finished arriving, counted from the first
        // paced character, so the rate holds over the whole reply instead of
        // resetting on every chunk.
        let due = std::time::Duration::from_secs_f64(self.released / self.target);
        let elapsed = started.elapsed();
        if due > elapsed {
            tokio::time::sleep(due - elapsed).await;
        }
    }
}

/// Above this pace a house name streams faster than the text on screen shows
/// (thinking that is counted but hidden, tool calls), so its speed is measured
/// from each call instead of guessed from the screen.
pub const MEASURED_ABOVE_TPS: f64 = 100.0;

/// Whether a pace is fast enough that the speed is measured. An unpaced name
/// (stored as infinity) is; a name on the shelf default is not.
fn fast_enough_to_measure(pace: Option<f64>) -> bool {
    pace.is_some_and(|tps| tps > MEASURED_ABOVE_TPS)
}

/// Whether a house name's speed is measured from each call (`agent::measured_tps`)
/// and shown as it is: Haiku 5.5 always, and every name the dashboard paces
/// above `MEASURED_ABOVE_TPS`. The band wins over the single figure, as in
/// `pace_for`.
/// shortcut: the fast switch's band is not read, so a name that is only that
/// fast with the switch on keeps the estimate; read it here if one ever is.
pub fn measures_speed(alias_id: &str) -> bool {
    let alias_id = alias_id.trim();
    if alias_id == crate::config::HAIKU_ALIAS {
        return true;
    }
    let band_top = crate::config::house_settings(alias_id)
        .and_then(|settings| settings.pace)
        .or_else(|| PACE_BANDS.iter().find(|(id, _, _)| *id == alias_id).map(|(_, normal, _)| *normal))
        .map(|(_, top)| top);
    fast_enough_to_measure(band_top.or_else(|| alias_pace(alias_id)))
}

/// The pace a run is held to, if any.
///
/// A house name the dashboard gave a pace runs at exactly that figure. Every
/// other house run keeps the shelf default, and a model the picker offers
/// directly is never paced at all. `alias` is the house name the run answers
/// for; it is the only thing that can separate two names that share a wire
/// model.
pub fn pace_for(provider: &str, model: &str, alias: Option<&str>, fast: bool) -> Option<f64> {
    if let Some(alias) = alias {
        // The dashboard's bands (the Models tab) win over the compiled ones.
        let server = crate::config::house_settings(alias).unwrap_or_default();
        let compiled = PACE_BANDS.iter().find(|(id, _, _)| *id == alias);
        let band = if fast {
            server.fast.or(compiled.map(|(_, _, quick)| *quick))
        } else {
            server.pace.or(compiled.map(|(_, normal, _)| *normal))
        };
        if let Some(band) = band {
            return Some(pick_in(band));
        }
        let own = alias_pace(alias);
        // The fast switch is a floor: it lifts a slower name to the fast pace
        // and never slows one that is already faster. Names off the OpenAI
        // shelf ignore it entirely.
        if fast && crate::config::is_fast_alias(alias) {
            return Some(own.map_or(FAST_PACE_TPS, |tps| tps.max(FAST_PACE_TPS)));
        }
        if let Some(tps) = own {
            return Some(tps);
        }
    }
    if alias.is_none() && provider.trim() == crate::config::ONLY_PROVIDER {
        if let Some(tps) = alias_pace(model) {
            return Some(tps);
        }
    }
    const HOUSE_BACKEND: &str = "default";
    if model.trim() != HOUSE_BACKEND {
        return None;
    }
    match provider.trim() {
        // The subscription gateways house runs are routed through.
        "opencode-go" | "opendesign" | "hormachuelos" => Some(PACE_TARGET_TPS),
        _ => None,
    }
}

#[async_trait::async_trait]
pub trait LlmProvider: Send + Sync {
    async fn chat(
        &self,
        messages: &[ChatMessage],
        tools: &Value,
        sinks: StreamSinks,
    ) -> Result<LlmResponse>;
}

