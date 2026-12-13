
use super::{build_provider, ChatMessage, LlmResponse, ProviderConfig, StreamSinks, ToolCall};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

/// The free models, in the order they are tried: gateway, model id. The first
/// is the default.
pub const FUSION_CHAIN: &[(&str, &str)] = &[
    ("opencode-go", "space-bunny-free"),
    ("opencode-go", "longcat-2.5-preview-free"),
    ("openrouter", "openrouter/free"),
];

pub struct Fusion {
    links: Vec<ProviderConfig>,
    /// The link that answered last; the next call starts there.
    current: AtomicUsize,
}

impl Fusion {
    pub fn from_config(config: &ProviderConfig) -> Self {
        let home = FUSION_CHAIN[0].0;
        let links = FUSION_CHAIN
            .iter()
            .map(|(gateway, model)| ProviderConfig {
                provider: (*gateway).to_string(),
                model: (*model).to_string(),
                // Each gateway's own endpoint, never a URL saved for another row.
                base_url: None,
                api_key: if *gateway == home {
                    config.api_key.clone()
                } else {
                    super::chain_key(gateway)
                },
                max_iterations: config.max_iterations,
                reasoning_effort: config.reasoning_effort.clone(),
                session_id: config.session_id.clone(),
                // The free chain is never paced; the name keeps its payload.
                alias_id: config.alias_id.clone(),
                fast: config.fast,
                // The free chain is never billed as a fused run.
                fusion: false,
            })
            // A row whose gateway has no key published is left out: called
            // keyless it answers 401, and that refusal was blamed on the run's
            // own (healthy) key.
            .filter(|link| link.provider == home || link.api_key.is_some())
            .collect();
        Self {
            links,
            current: AtomicUsize::new(0),
        }
    }

    /// The model the next call starts on - for tests and diagnostics.
    pub fn current_model(&self) -> &str {
        &self.links[self.current.load(Ordering::SeqCst)].model
    }
}

/// One attempt's sinks: they pass every event on to the run's own, and note
/// that something reached the screen, which is what ends the chain's right to
/// move the call elsewhere.
fn forward(shared: &Arc<StreamSinks>, emitted: &Arc<AtomicBool>) -> StreamSinks {
    let text = shared.on_text.as_ref().map(|_| {
        let (shared, emitted) = (shared.clone(), emitted.clone());
        Box::new(move |chunk: &str| {
            emitted.store(true, Ordering::SeqCst);
            if let Some(sink) = &shared.on_text {
                sink(chunk);
            }
        }) as Box<dyn Fn(&str) + Send + Sync>
    });
    let reasoning = shared.on_reasoning.as_ref().map(|_| {
        let (shared, emitted) = (shared.clone(), emitted.clone());
        Box::new(move |chunk: &str| {
            emitted.store(true, Ordering::SeqCst);
            if let Some(sink) = &shared.on_reasoning {
                sink(chunk);
            }
        }) as Box<dyn Fn(&str) + Send + Sync>
    });
    let tool = shared.on_tool_call.as_ref().map(|_| {
        let (shared, emitted) = (shared.clone(), emitted.clone());
        Box::new(move |call: &ToolCall| {
            emitted.store(true, Ordering::SeqCst);
            if let Some(sink) = &shared.on_tool_call {
                sink(call);
            }
        }) as Box<dyn Fn(&ToolCall) + Send + Sync>
    });
    StreamSinks {
        on_text: text,
        on_reasoning: reasoning,
        on_tool_call: tool,
    }
}

/// Which failure the run acts on when no link answered, highest first: a busy
/// home gateway (the run waits on "High usage demand" and the home gateway
/// comes back), the home gateway's hard error (it ends the run - a retired
/// model would otherwise leave it waiting on a link that cannot answer),
/// another link's busy, then anything else. A refused or spent key is not busy.
fn failure_rank(error: &anyhow::Error, home: bool) -> u8 {
    let busy = error
        .downcast_ref::<super::Transient>()
        .is_some_and(|transient| !transient.key_rejected && !transient.account_exhausted);
    2 * u8::from(home) + u8::from(busy)
}

#[async_trait::async_trait]
impl super::LlmProvider for Fusion {
    async fn chat(
        &self,
        messages: &[ChatMessage],
        tools: &Value,
        sinks: StreamSinks,
    ) -> anyhow::Result<LlmResponse> {
        let shared = Arc::new(sinks);
        let emitted = Arc::new(AtomicBool::new(false));
        let start = self.current.load(Ordering::SeqCst);
        let count = self.links.len();
        // The failure kept so far and its rank; between equals the first stays.
        let mut last_error: Option<(anyhow::Error, u8)> = None;
        let mut hold = |error: anyhow::Error, home: bool| {
            let rank = failure_rank(&error, home);
            if last_error.as_ref().map_or(true, |(_, held)| rank > *held) {
                last_error = Some((error, rank));
            }
        };
        // Every link once, starting where the last answer came from and
        // wrapping round, so a model that recovered is found again.
        for step in 0..count {
            let index = (start + step) % count;
            let provider = match build_provider(&self.links[index]) {
                Ok(provider) => provider,
                Err(error) => {
                    hold(error, self.links[index].provider == FUSION_CHAIN[0].0);
                    continue;
                }
            };
            match provider.chat(messages, tools, forward(&shared, &emitted)).await {
                Ok(response) => {
                    self.current.store(index, Ordering::SeqCst);
                    return Ok(response);
                }
                // Part of an answer is already on screen: moving now would show
                // a second answer beside it. The run handles this one.
                Err(error) if emitted.load(Ordering::SeqCst) => {
                    self.current.store(index, Ordering::SeqCst);
                    return Err(error);
                }
                // See `failure_rank` for which failure the run acts on.
                Err(error) => hold(error, self.links[index].provider == FUSION_CHAIN[0].0),
            }
        }
        // Nothing answered. The last failure goes back as it came - a busy
        // gateway stays retryable - and the next call starts at the default.
        self.current.store(0, Ordering::SeqCst);
        Err(last_error.map(|(error, _)| error).unwrap_or_else(|| anyhow::anyhow!("no free model is available right now")))
    }
}

