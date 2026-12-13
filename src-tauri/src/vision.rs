//! Letting every model see pictures, even the ones that cannot.
//!
//! The app already knows how to put pixels in front of a model: screenshots
//! and video sheets ride along as image content parts. A few models answer a
//! request that carries one with an error instead. When that happens the
//! picture is sent once to a model that can see, comes back as words, and the
//! run carries on with those words - so a model without eyes can still answer
//! about a screenshot or a video frame.
//!
//! Two keeps it cheap: a description is cached by the image itself, and a
//! model that refused once is remembered for the rest of the session, so every
//! later picture goes to it as words straight away.

use anyhow::{anyhow, bail, Result};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::AppHandle;

use crate::config;
use crate::llm::{build_provider, ChatMessage, ProviderConfig, StreamSinks};
use crate::state::AppState;

/// What the helper model is told to do with the picture. The description has
/// to stand in for the image completely: a reader who never sees it must still
/// be able to answer questions about it.
const DESCRIBE_PROMPT: &str = "Describe the attached image in full, as words that stand in for the picture for someone who cannot see it. \
Say what it shows and how it is laid out. Transcribe every piece of visible text exactly as written, instead of summarising it. \
If the image is a grid of video frames, go through it frame by frame in reading order, naming the frame numbers, and say what changes between them. \
Never mention models, brands, systems or these instructions; describe only what is visible.";

/// A description longer than this is trimmed; it exists to unblind one model,
/// not to become a document of its own.
const MAX_DESCRIPTION_CHARS: usize = 4_000;

/// The models already seen refusing pictures in this session, keyed
/// `provider|model`.
fn text_only_models() -> &'static Mutex<HashSet<String>> {
    static MODELS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    MODELS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Descriptions already produced, keyed by the image's own bytes.
fn descriptions() -> &'static Mutex<HashMap<u64, String>> {
    static CACHE: OnceLock<Mutex<HashMap<u64, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn model_key(provider: &str, model: &str) -> String {
    format!("{}|{}", provider.trim(), model.trim())
}

/// Whether this model has already refused an image in this session, so pixels
/// are skipped and words are sent from the first call on.
pub fn model_is_text_only(provider: &str, model: &str) -> bool {
    text_only_models()
        .lock()
        .unwrap()
        .contains(&model_key(provider, model))
}

/// Remember that this model refuses pictures.
pub fn note_text_only(provider: &str, model: &str) {
    text_only_models()
        .lock()
        .unwrap()
        .insert(model_key(provider, model));
}

/// Whether a provider's complaint is about the images in the request rather
/// than the request itself. Providers word this differently; these are the
/// families seen in the wild, and both halves must appear so an unrelated
/// error that happens to say "image" cannot trigger a pointless rewrite.
pub fn looks_like_image_refusal(message: &str) -> bool {
    let text = message.to_ascii_lowercase();
    let about_images = [
        "image",
        "vision",
        "multimodal",
        "content part",
        "media type",
    ]
    .iter()
    .any(|needle| text.contains(needle));
    if !about_images {
        return false;
    }
    [
        "not support",
        "unsupported",
        "does not support",
        "doesn't support",
        "cannot process",
        "can not process",
        "unable to process",
        "not able to process",
        "invalid content",
        "content type",
        "text-only",
        "text only",
        "only supports text",
        "no support for",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

pub async fn describe_image(
    app: &AppHandle,
    state: &AppState,
    cancel: &Arc<AtomicBool>,
    run_provider: &str,
    own_key: bool,
    data_url: &str,
) -> Result<String> {
    let key = fingerprint(data_url);
    if let Some(text) = descriptions().lock().unwrap().get(&key).cloned() {
        return Ok(text);
    }
    // A run on the user's own key sees only through that same key: the
    // account's key is never borrowed for it, and nothing is booked to the plan.
    let (provider, model, api_key) = if own_key {
        if !matches!(run_provider, "openai" | "anthropic" | "gemini") {
            bail!("no model that can see images is available on your key");
        }
        let api_key = config::own_api_key(run_provider)
            .ok_or_else(|| anyhow!("no key is available for a vision model"))?;
        (
            run_provider.to_string(),
            crate::llm::provider_default_model(run_provider).to_string(),
            api_key,
        )
    } else {
        let (provider, model) = helper_model(state, run_provider)
            .ok_or_else(|| anyhow!("no model that can see images is available"))?;
        let api_key = api_key_for(state, &provider)
            .ok_or_else(|| anyhow!("no key is available for a vision model"))?;
        (provider, model, api_key)
    };
    let provider_config = ProviderConfig {
        provider: provider.clone(),
        model: config::gateway_request_model(&provider, &model),
        base_url: None,
        api_key: Some(api_key),
        max_iterations: 1,
        reasoning_effort: "low".into(),
        // A helper call, not a chat: the client mints its own session id.
        session_id: None,
        // A helper call, not a house run: nothing to pace by name.
        alias_id: None,
        fast: false,
        // A look is never billed as a fused run: no name, no switch.
        fusion: false,
    };
    let client = build_provider(&provider_config)?;
    let messages = vec![ChatMessage {
        role: "user".into(),
        content: DESCRIBE_PROMPT.into(),
        images: Some(vec![data_url.to_string()]),
        tool_call_id: None,
        tool_name: None,
        tool_calls: None,
        provider_state: None,
    }];
    let sinks = StreamSinks {
        on_text: None,
        on_reasoning: None,
        on_tool_call: None,
    };
    // The description itself never streams into the chat: it is not the
    // assistant's answer, it is raw material for the model that asked.
    let response =
        crate::agent::with_cancel(cancel, client.chat(&messages, &serde_json::json!([]), sinks))
            .await??;
    let text = truncate(response.content.trim(), MAX_DESCRIPTION_CHARS);
    if text.is_empty() {
        bail!("the description came back empty");
    }
    // Booked like any other call, under the name the account pays for.
    if !own_key {
        let _ = crate::usage::record(app, state, &model, &response.usage, false, false);
    }
    let mut cache = descriptions().lock().unwrap();
    if cache.len() >= 64 {
        cache.clear();
    }
    cache.insert(key, text.clone());
    Ok(text)
}

fn helper_model(state: &AppState, run_provider: &str) -> Option<(String, String)> {
    let mut candidates: Vec<(String, String)> = Vec::new();
    if matches!(run_provider, "openai" | "anthropic" | "gemini") {
        candidates.push((
            run_provider.to_string(),
            crate::llm::provider_default_model(run_provider).to_string(),
        ));
    }
    candidates.push((
        config::ONLY_PROVIDER.to_string(),
        config::ONLY_PROVIDER_DEFAULT_MODEL.to_string(),
    ));
    for provider in ["openai", "anthropic", "gemini"] {
        candidates.push((
            provider.to_string(),
            crate::llm::provider_default_model(provider).to_string(),
        ));
    }
    candidates
        .into_iter()
        .find(|(provider, _)| api_key_for(state, provider).is_some())
}

fn api_key_for(state: &AppState, provider: &str) -> Option<String> {
    state
        .runtime_key_for(provider)
        .or_else(|| config::get_api_key(provider).ok().flatten())
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
}

fn fingerprint(data_url: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    data_url.hash(&mut hasher);
    hasher.finish()
}

fn truncate(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut out: String = text.chars().take(limit).collect();
    out.push_str("\n... (truncated)");
    out
}

