use super::{
    effective_base_url, failure_message, is_account_exhausted, is_key_rejected, is_retryable_status,
    retry_after_seconds, ChatMessage, LlmResponse, ProviderConfig, ToolCall, Transient,
};
use super::think_tags::{ContentChunk, ContentKind, ThinkTagParser};
use anyhow::bail;

pub struct OpenAi {
    client: reqwest::Client,
    provider: String,
    base_url: String,
    api_key: String,
    model: String,
    reasoning_effort: String,
    session_id: Option<String>,
    /// The house name this run answers for, when it is one. It never reaches
    /// the wire; the pacer uses it to find the name's own pace.
    alias_id: Option<String>,
    /// The fast switch, for the one name sold with it.
    fast: bool,
    /// The Fusion switch, for the names sold with it. Sent as a header so
    /// the gateway prices the reply at the same discount the app books.
    fusion: bool,
}

impl OpenAi {
    pub fn from_config(config: &ProviderConfig) -> Self {
        let base_url = effective_base_url(&config.provider, config.base_url.as_deref());
        Self {
            client: super::http_client(),
            provider: config.provider.clone(),
            base_url,
            api_key: config.api_key.clone().unwrap_or_default(),
            model: config.model.clone(),
            reasoning_effort: config.reasoning_effort.clone(),
            session_id: super::session_id_for(config),
            alias_id: config.alias_id.clone(),
            fast: config.fast,
            fusion: config.fusion,
        }
    }
}

fn is_reasoning_model(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    m.starts_with("gpt-5")
        || m.contains("o1")
        || m.contains("o3")
        || m.contains("o4")
        || m.contains("deepseek-r")
        || m.contains("glm-5")
        || m.contains("reasoner")
}

fn supports_reasoning_effort(provider: &str, model: &str) -> bool {
    let provider = super::gateway_id(provider);
    if provider.eq_ignore_ascii_case("opencode") {
        return false;
    }
    provider.eq_ignore_ascii_case("hormachuelos")
        || provider.eq_ignore_ascii_case("commandcode")
        || provider.eq_ignore_ascii_case("ollama")
        || provider.eq_ignore_ascii_case("opencode-go")
        || is_reasoning_model(model)
}

/// The level a request carries. The stored level may be a house tier (Extra
/// High, Ultra); the wire only ever carries the provider's four - except that
/// the house gateway takes None as its own off switch (no budget line, exactly
/// as an API key caller gets it; llm-proxy `effortOff`), so None reaches it as
/// "none". Every other provider gets None as low.
fn request_effort(provider: &str, model: &str, stored: &str, alias_id: Option<&str>) -> &'static str {
    let picked = crate::config::normalize_reasoning_effort(stored);
    if provider.eq_ignore_ascii_case("hormachuelos") {
        if picked == "none" {
            return "none";
        }
        let takes_extra_high = super::anthropic::claude_xhigh(model)
            || alias_id.map(crate::config::alias_takes_extra_high).unwrap_or(false);
        if picked == "xhigh" && takes_extra_high {
            return "xhigh";
        }
        // Meta's Muse names take Minimal as a level of its own.
        let takes_minimal = crate::config::alias_takes_minimal(model)
            || alias_id.map(crate::config::alias_takes_minimal).unwrap_or(false);
        if picked == "minimal" && takes_minimal {
            return "minimal";
        }
    }
    if provider.eq_ignore_ascii_case("openai") {
        return openai_effort(model, stored);
    }
    crate::config::wire_reasoning_effort(stored)
}

/// OpenAI's own levels for a stored effort. GPT-5.1 and later take `none`
/// (GPT-5 calls its lightest `minimal`); GPT-5.2 and later, and the Codex Max
/// models, add `xhigh`. Nothing past `xhigh` exists, so Max and Ultra land on
/// the model's top. The o-series stops at high.
pub(crate) fn openai_effort(model: &str, stored: &str) -> &'static str {
    let (major, minor) = gpt_version(model).unwrap_or((0, 0));
    let gpt5 = major >= 5;
    let has_none = major > 5 || (major == 5 && minor >= 1);
    let has_xhigh = major > 5 || (major == 5 && minor >= 2) || model.to_ascii_lowercase().contains("codex-max");
    match crate::config::normalize_reasoning_effort(stored) {
        "none" if has_none => "none",
        "none" if gpt5 => "minimal",
        "none" | "minimal" | "light" | "low" => "low",
        "medium" => "medium",
        "high" => "high",
        _ if has_xhigh => "xhigh",
        _ => "high",
    }
}

/// `gpt-5.4-mini` -> (5, 4), `gpt-6` -> (6, 0); None for anything not GPT.
fn gpt_version(model: &str) -> Option<(u32, u32)> {
    let lower = model.to_ascii_lowercase();
    let rest = lower.rsplit('/').next()?.strip_prefix("gpt-")?;
    let mut parts = rest.split(|c: char| !c.is_ascii_digit());
    let major = parts.next()?.parse().ok()?;
    // A dated snapshot (gpt-5-2025-08-07) is not a minor version.
    let minor = parts.next().and_then(|part| part.parse().ok()).filter(|minor| *minor < 100).unwrap_or(0);
    Some((major, minor))
}

#[async_trait::async_trait]
impl super::LlmProvider for OpenAi {
    async fn chat(
        &self,
        messages: &[ChatMessage],
        tools: &serde_json::Value,
        sinks: super::StreamSinks,
    ) -> anyhow::Result<super::LlmResponse> {
        let url = format!("{}/chat/completions", self.base_url.trim_end_matches('/'));
        let effort = request_effort(&self.provider, &self.model, &self.reasoning_effort, self.alias_id.as_deref());
        let mut body = serde_json::json!({
            "model": self.model,
            "messages": openai_wire_messages(messages),
            "stream": true,
            // Ask for a final usage frame so token accounting is real data
            // rather than an estimate.
            "stream_options": { "include_usage": true },
        });
        if !tools.is_null() && tools.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
            body["tools"] = tools.clone();
        }
        // The gateway rejects unknown values with a 400 rather than ignoring
        // them, so only the four supported levels are ever forwarded - and
        // "none", "minimal" and "xhigh", which request_effort gives only the
        // providers and models that take them.
        if supports_reasoning_effort(&self.provider, &self.model)
            && matches!(effort, "low" | "medium" | "high" | "max" | "none" | "minimal" | "xhigh")
        {
            body["reasoning_effort"] = serde_json::Value::String(effort.to_string());
        }
        // Debug builds only: each request as sent, and the stream that answered
        // it beside it, so one step of a run can be replayed and checked alone.
        #[cfg(debug_assertions)]
        let dump_reply = std::env::var_os("HORMA_DUMP_REQUESTS").map(|dir| {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_millis())
                .unwrap_or(0);
            let dir = std::path::Path::new(&dir);
            let _ = std::fs::write(dir.join(format!("{stamp}.json")), body.to_string());
            dir.join(format!("{stamp}.sse"))
        });

        let label = super::provider_label(&self.provider);
        let targets: Vec<String> = match house_edge_gateway(&self.provider, &self.base_url) {
            Some(edge) => vec![format!("{edge}/chat/completions"), url.clone()],
            None => vec![url.clone()],
        };
        let mut sent = None;
        for (index, target) in targets.iter().enumerate() {
            let mut request = self.client.post(target).bearer_auth(&self.api_key);
            if let Some(session) = self.session_id.as_deref() {
                request = request.header(super::OPENCODE_SESSION_HEADER, session);
            }
            if self.provider == "hormachuelos" {
                if let Some(device) = super::device_fingerprint() {
                    request = request.header(super::DEVICE_HEADER, device);
                }
                request = request.header(super::FREE_START_HEADER, "manual");
                // Fusion is billed at a discount by the app; the gateway has to
                // know so its own meter (house_weight) books the same figure.
                if self.fusion {
                    request = request.header(super::FUSION_HEADER, "1");
                }
            }
            // A gateway that takes the request and never answers it would
            // otherwise hold the run forever: there is no stream yet for the
            // idle limit to watch.
            let Ok(attempt) =
                tokio::time::timeout(super::STREAM_IDLE_LIMIT, request.json(&body).send()).await
            else {
                if index + 1 < targets.len() {
                    continue;
                }
                return Err(anyhow::Error::new(Transient::new(
                    format!(
                        "{label} sent no answer for {} seconds",
                        super::STREAM_IDLE_LIMIT.as_secs()
                    ),
                    None,
                )));
            };
            let gateway_down = match &attempt {
                Err(error) => !error.is_builder() && !error.is_body(),
                // A Worker built before a house name existed answers 404 for
                // it, and the name must still work: a refusal of this one
                // request is "not this gateway's request", not a verdict.
                Ok(response) => edge_gateway_has_no_name(
                    response.status().as_u16(),
                    index + 1 < targets.len(),
                ),
            };
            if gateway_down && index + 1 < targets.len() {
                continue;
            }
            sent = Some(attempt);
            break;
        }
        let response = match sent.expect("at least one gateway to send to") {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                let status = response.status();
                let retry_after = retry_after_seconds(response.headers());
                let text = response.text().await.unwrap_or_default();
                let message = failure_message(label, status.as_u16(), &text);
                if is_key_rejected(status.as_u16(), &text) {
                    return Err(anyhow::Error::new(Transient::rejected(message)));
                }
                if is_account_exhausted(status.as_u16(), &text) {
                    return Err(anyhow::Error::new(Transient::exhausted(message, retry_after)));
                }
                if is_retryable_status(status.as_u16()) {
                    return Err(anyhow::Error::new(Transient::new(message, retry_after)));
                }
                bail!("{message}");
            }
            // A request that cannot even be built would fail identically on
            // every attempt, so only the errors that could heal are transient.
            Err(error) if error.is_builder() || error.is_body() => {
                return Err(anyhow::Error::new(error)
                    .context("provider request could not be sent"));
            }
            Err(error) => {
                return Err(anyhow::Error::new(Transient::new(
                    format!("{label} request failed: {error}"),
                    None,
                )));
            }
        };

        let mut stream = response.bytes_stream();
        let mut buffer = String::new();
        let mut result = LlmResponse::default();
        // Inline `<think>` spans are re-routed to the thinking channel so the
        // UI shows reasoning separately from the answer.
        let mut think_parser = ThinkTagParser::new();
        // How many leading tool calls have been handed to `on_tool_call`: a
        // call is finished once the stream moves on to a later one, so the
        // agent can start it while the model is still writing the rest.
        let mut announced: usize = 0;
        let mut slot_of: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        // The house gateway pings a quiet stream with an SSE comment every
        // 15 s, so the byte-level idle limit never fires there: a model that
        // stopped answering kept a run on "Going deeper" for 40 minutes on
        // pings alone. Silence is measured on real `data:` events instead.
        let mut last_event = std::time::Instant::now();
        // When the reply's first and last pieces arrived: what it streamed over.
        let mut streamed: Option<(std::time::Instant, std::time::Instant)> = None;
        // A house reply is held to a human reading pace here, at the point the
        // chunks arrive, so the wait is real backpressure on the stream rather
        // than a delay in the UI. See `super::pace_for`.
        let mut pacer = super::Pacer::new(super::pace_for(
            &self.provider,
            &self.model,
            self.alias_id.as_deref(),
            self.fast,
        ));
        while let Some(chunk) = super::next_chunk(&mut stream).await {
            let chunk = chunk.and_then(|chunk| {
                if last_event.elapsed() >= super::STREAM_IDLE_LIMIT {
                    Err(format!(
                        "{IDLE_SILENCE} for {} seconds",
                        super::STREAM_IDLE_LIMIT.as_secs()
                    ))
                } else {
                    Ok(chunk)
                }
            });
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(error) => {
                    // A stream that carried nothing the conversation would
                    // keep can simply be made again; failing the whole run
                    // would throw away everything the agent had already done.
                    if nothing_kept(&result) {
                        // Silence is not a dropped socket: the request never
                        // answered, so waiting the same idle limit again would
                        // park the chat for another ten minutes. It ends the
                        // run with words instead (see `Transient::silent`).
                        let silent = error.starts_with(IDLE_SILENCE);
                        let transient = if silent {
                            Transient::silent(format!("{label} stream stayed silent: {error}"))
                        } else {
                            Transient::new(format!("{label} stream dropped: {error}"), None)
                        };
                        return Err(anyhow::Error::new(transient));
                    }
                    // The model had already said something when the socket
                    // died. Keep it and let the run carry on from the cut.
                    return Ok(keep_partial(result, &mut think_parser, &sinks));
                }
            };
            #[cfg(debug_assertions)]
            if let Some(path) = &dump_reply {
                use std::io::Write;
                if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                    let _ = file.write_all(&chunk);
                }
            }
            buffer.push_str(&String::from_utf8_lossy(&chunk));
            while let Some(pos) = buffer.find('\n') {
                let line: String = buffer.drain(..=pos).collect();
                let line = line.trim();
                if !line.starts_with("data:") {
                    continue;
                }
                last_event = std::time::Instant::now();
                let payload = line.trim_start_matches("data:").trim();
                if payload == "[DONE]" {
                    return Ok(finish_stream(
                        &self.provider,
                        &mut think_parser,
                        &sinks,
                        result,
                        streamed,
                    ));
                }
                let event: serde_json::Value = match serde_json::from_str(payload) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                // Some gateways report a mid-stream failure as an error frame
                // instead of a failing status - the maximum stream duration,
                // most often. A cut before anything was said is worth another
                // go; a cut after the model had started talking keeps what
                // arrived so the run can carry on from it.
                if let Some(error) = event.get("error").filter(|value| !value.is_null()) {
                    let reason = truncate(&error.to_string(), 300);
                    if nothing_kept(&result) {
                        return Err(anyhow::Error::new(Transient::cut(format!(
                            "{label} stream cut before any output: {reason}"
                        ))));
                    }
                    return Ok(keep_partial(result, &mut think_parser, &sinks));
                }
                // Read usage before looking at choices: the trailing usage frame
                // has an empty `choices` array, and some gateways attach the
                // totals to the last delta instead.
                if let Some(usage) = event.get("usage").filter(|value| !value.is_null()) {
                    let parsed = usage_from(usage);
                    if parsed.total() > 0 {
                        result.usage = parsed;
                    }
                }
                let choices = event.get("choices").and_then(|c| c.as_array());
                let Some(choice) = choices.and_then(|c| c.first()) else {
                    continue;
                };
                if let Some(delta) = choice.get("delta") {
                    if carries_output(delta) {
                        let now = std::time::Instant::now();
                        streamed = Some((streamed.map_or(now, |(first, _)| first), now));
                    }
                    if let Some(text) = delta.get("content").and_then(|c| c.as_str()) {
                        for piece in think_parser.feed(text) {
                            // Wait before showing it, so the reply arrives at the
                            // pace rather than in a burst.
                            pacer.wait(piece.text.chars().count()).await;
                            emit_content(piece, &sinks, &mut result);
                        }
                    }
                    if let Some(reason) = delta.get("reasoning_content").and_then(|c| c.as_str()) {
                        pacer.wait(reason.chars().count()).await;
                        emit_reasoning(&sinks, &mut result, reason);
                    } else if let Some(reason) = delta.get("reasoning").and_then(|c| c.as_str()) {
                        pacer.wait(reason.chars().count()).await;
                        emit_reasoning(&sinks, &mut result, reason);
                    } else if let Some(reason) = structured_reasoning(delta) {
                        pacer.wait(reason.chars().count()).await;
                        emit_reasoning(&sinks, &mut result, reason);
                    }
                    // The house gateway's Muse steps carry their encrypted
                    // reasoning here; it goes back with this step's message
                    // (openai_wire_messages) so the next step continues the
                    // thought instead of planning the task again.
                    if let Some(items) = delta.get("reasoning_items").and_then(|v| v.as_array()) {
                        let state = result
                            .provider_state
                            .get_or_insert_with(|| serde_json::Value::Array(Vec::new()));
                        if let Some(list) = state.as_array_mut() {
                            list.extend(items.iter().cloned());
                        }
                    }
                    if let Some(calls) = delta.get("tool_calls").and_then(|c| c.as_array()) {
                        let mut latest: usize = 0;
                        for call in calls {
                            // Deltas address their call by `index`, and
                            // providers are free to interleave the deltas of
                            // parallel calls. Appending each delta to the last
                            // slot used to tack one call's arguments onto
                            // another and could even overwrite its id, which
                            // the gateway then rejects as a duplicate.
                            let incoming_id = call
                                .get("id")
                                .and_then(|v| v.as_str())
                                .filter(|id| !id.is_empty());
                            let idx = match call.get("index").and_then(|i| i.as_i64()) {
                                Some(index) => {
                                    let index = index.max(0) as usize;
                                    let slot = *slot_of.entry(index).or_insert(index);
                                    let taken = result
                                        .tool_calls
                                        .get(slot)
                                        .is_some_and(|held| !held.id.is_empty() && Some(held.id.as_str()) != incoming_id);
                                    if incoming_id.is_some() && taken {
                                        let fresh = result.tool_calls.len().max(slot + 1);
                                        slot_of.insert(index, fresh);
                                        fresh
                                    } else {
                                        slot
                                    }
                                }
                                None => {
                                    // No index: a delta that opens a new id
                                    // starts a fresh call, anything else
                                    // continues the last one.
                                    match (incoming_id, result.tool_calls.last()) {
                                        (Some(id), Some(last))
                                            if !last.id.is_empty() && last.id != id =>
                                        {
                                            result.tool_calls.len()
                                        }
                                        _ if result.tool_calls.is_empty() => 0,
                                        _ => result.tool_calls.len() - 1,
                                    }
                                }
                            };
                            if idx >= result.tool_calls.len() {
                                result.tool_calls.resize_with(idx + 1, ToolCall::default);
                            }
                            latest = latest.max(idx);
                            let slot = &mut result.tool_calls[idx];
                            if let Some(id) = call.get("id").and_then(|i| i.as_str()) {
                                if !id.is_empty() {
                                    slot.id = id.to_string();
                                }
                            }
                            if let Some(name) = call
                                .get("function")
                                .and_then(|f| f.get("name"))
                                .and_then(|n| n.as_str())
                            {
                                if !name.is_empty() {
                                    slot.name = name.to_string();
                                }
                            }
                            if let Some(args) = call
                                .get("function")
                                .and_then(|f| f.get("arguments"))
                                .and_then(|a| a.as_str())
                            {
                                if !args.is_empty() {
                                    let accumulated = slot
                                        .arguments
                                        .as_str()
                                        .unwrap_or_default()
                                        .to_string()
                                        + args;
                                    slot.arguments = serde_json::Value::String(accumulated);
                                }
                            }
                        }
                        announce_finished_calls(&result, latest, &mut announced, &sinks);
                    }
                }
                if let Some(reason) = choice.get("finish_reason").and_then(|f| f.as_str()) {
                    result.finish_reason = reason.to_string();
                }
            }
        }

        // The stream ended and nothing said the reply was finished: no finish
        // reason, no `[DONE]`, no error frame. The house gateway's function
        // was stopped at its time limit (Nov 12: 400 s into one Opus 5.5
        // thought), or the connection closed. That is a cut, not an empty
        // reply - read as one, the run blamed the model for pausing and made
        // the same call again. Words with no finish are judged on the house
        // gateway only: a provider of the user's own may never send one.
        let unfinished = result.finish_reason.is_empty();
        let house = self.provider == "hormachuelos";
        if unfinished && (!result.reasoning.is_empty() || (house && !nothing_kept(&result))) {
            return Ok(keep_partial(result, &mut think_parser, &sinks));
        }
        Ok(finish_stream(
            &self.provider,
            &mut think_parser,
            &sinks,
            result,
            streamed,
        ))
    }
}

fn finish_stream(
    provider: &str,
    think_parser: &mut ThinkTagParser,
    sinks: &super::StreamSinks,
    mut result: LlmResponse,
    streamed: Option<(std::time::Instant, std::time::Instant)>,
) -> LlmResponse {
    flush_think(think_parser, sinks, &mut result);
    normalize_tool_arguments(&mut result);
    normalize_tool_ids(&mut result);
    keep_deepseek_reasoning(provider, &mut result);
    if super::is_length_cut(&result.finish_reason) {
        result.truncated = true;
    }
    result.streamed_ms = streamed_ms(streamed);
    result
}

/// How long a reply streamed, in milliseconds: from its first piece to its last.
fn streamed_ms(span: Option<(std::time::Instant, std::time::Instant)>) -> Option<u64> {
    span.map(|(first, last)| last.duration_since(first).as_millis() as u64)
}

/// Whether a stream delta carries the reply itself - words, thinking or a tool
/// call - rather than only a role or a finish marker.
fn carries_output(delta: &serde_json::Value) -> bool {
    let text = |key: &str| delta.get(key).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
    text("content")
        || text("reasoning_content")
        || text("reasoning")
        || structured_reasoning(delta).is_some_and(|s| !s.is_empty())
        || delta.get("tool_calls").and_then(|c| c.as_array()).is_some_and(|c| !c.is_empty())
}

fn emit_content(chunk: ContentChunk, sinks: &super::StreamSinks, result: &mut LlmResponse) {
    match chunk.kind {
        ContentKind::Text => {
            result.content.push_str(&chunk.text);
            if let Some(sink) = &sinks.on_text {
                sink(&chunk.text);
            }
        }
        ContentKind::Thinking => emit_reasoning(sinks, result, &chunk.text),
    }
}

fn flush_think(parser: &mut ThinkTagParser, sinks: &super::StreamSinks, result: &mut LlmResponse) {
    if let Some(chunk) = parser.flush() {
        emit_content(chunk, sinks, result);
    }
}

/// The front of the idle error, so the handler can tell a silent stream from
/// a dropped one (see `Transient::silent`).
const IDLE_SILENCE: &str = "only keep-alive pings";

/// Does the stream still hold nothing the conversation would keep?
///
/// Reasoning never enters the history, so a call cut during thinking is as
/// good as untouched: it can simply be made again.
fn nothing_kept(result: &LlmResponse) -> bool {
    result.content.is_empty() && result.tool_calls.is_empty()
}

/// Keep the part of a reply that arrived before the stream was cut.
///
/// Whatever the model already produced is real, so the held thinking text is
/// flushed and the parsed state returned flagged `truncated`; the agent loop
/// keeps it and asks the model to carry straight on. Only a stream that
/// produced nothing the history would keep is worth retrying instead - see
/// `Transient::cut`.
fn keep_partial(
    mut result: LlmResponse,
    parser: &mut ThinkTagParser,
    sinks: &super::StreamSinks,
) -> LlmResponse {
    flush_think(parser, sinks, &mut result);
    normalize_tool_arguments(&mut result);
    normalize_tool_ids(&mut result);
    result.truncated = true;
    result
}

/// Some gateways stream reasoning only as structured `reasoning_details`
/// blocks. Fall back to their plaintext field when no `reasoning` text exists.
fn structured_reasoning(delta: &serde_json::Value) -> Option<&str> {
    delta
        .get("reasoning_details")
        .and_then(|details| details.as_array())
        .and_then(|items| {
            items
                .iter()
                .find_map(|item| item.get("text").and_then(|text| text.as_str()))
        })
}

/// Map a provider `usage` object onto our token model.
///
/// OpenAI-style payloads fold cached tokens into `prompt_tokens`, while
/// Anthropic-style payloads report cache read/write as extra fields, so both
/// shapes are handled and `input` is left as fresh (uncached) prompt tokens.
pub(crate) fn usage_from(value: &serde_json::Value) -> super::TokenUsage {
    let count = |key: &str| value.get(key).and_then(|v| v.as_u64()).unwrap_or(0);
    let prompt = count("prompt_tokens").max(count("input_tokens"));
    let output = count("completion_tokens").max(count("output_tokens"));
    let cached = value
        .get("prompt_tokens_details")
        .and_then(|details| details.get("cached_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
        .max(count("prompt_cache_hit_tokens"));
    let cache_extra = count("cache_read_input_tokens") + count("cache_creation_input_tokens");
    super::TokenUsage {
        input: prompt.saturating_sub(cached),
        output,
        cache: cached + cache_extra,
        // The house gateway's mark on a reply paid from free Haiku time.
        free: value.get("horma_free").and_then(|v| v.as_bool()).unwrap_or(false),
    }
}

/// Hand every call before `latest` to `on_tool_call`, in order, once each.
///
/// A streamed call is finished when a later one has started. Only a leading run
/// is announced: the first call whose arguments do not parse yet stops the
/// walk, so a listener never sees call 3 before call 2. The last call is never
/// announced here - the reply ends right after it anyway.
fn announce_finished_calls(
    result: &LlmResponse,
    latest: usize,
    announced: &mut usize,
    sinks: &super::StreamSinks,
) {
    let Some(sink) = &sinks.on_tool_call else {
        return;
    };
    while *announced < latest && *announced < result.tool_calls.len() {
        let call = &result.tool_calls[*announced];
        if call.name.is_empty() {
            return;
        }
        let raw = call.arguments.as_str().unwrap_or("{}").trim();
        let arguments = if raw.is_empty() {
            serde_json::json!({})
        } else {
            match serde_json::from_str(raw) {
                Ok(value) => value,
                Err(_) => return,
            }
        };
        sink(&ToolCall {
            id: call.id.clone(),
            name: call.name.clone(),
            arguments,
        });
        *announced += 1;
    }
}

fn normalize_tool_arguments(result: &mut LlmResponse) {
    // A call whose name never arrived cannot run, and kept in the history it
    // makes the provider refuse every later request in the chat (Nov 6).
    result.tool_calls.retain(|call| !call.name.trim().is_empty());
    for call in &mut result.tool_calls {
            call.arguments = super::parse_tool_arguments(call.arguments.as_str().unwrap_or("{}"));
    }
}

/// Guarantee every tool call carries a unique, non-empty id.
///
/// A gateway that drops or repeats streamed ids would otherwise send a batch
/// the platform rejects before the model ever sees it. Rewriting ids here keeps
/// the assistant turn and its tool results consistent, because both are built
/// from this same response.
fn normalize_tool_ids(result: &mut LlmResponse) {
    let mut seen = std::collections::HashSet::new();
    for index in 0..result.tool_calls.len() {
        let id = result.tool_calls[index].id.clone();
        if !id.is_empty() && seen.insert(id) {
            continue;
        }
        let mut candidate = format!("call_hm_{}", index + 1);
        while !seen.insert(candidate.clone()) {
            candidate.push('x');
        }
        result.tool_calls[index].id = candidate;
    }
}

fn emit_reasoning(sinks: &super::StreamSinks, result: &mut LlmResponse, text: &str) {
    if text.is_empty() {
        return;
    }
    result.reasoning.push_str(text);
    // Thinking that comes after the answer has begun (a lone "." from Chat
    // (Uncensored), Nov 20) would open a second thought mid-answer and cut the
    // reply in two on screen: it is kept for the next step, not shown.
    if !result.content.is_empty() {
        return;
    }
    if let Some(sink) = &sinks.on_reasoning {
        sink(text);
    }
}

fn truncate(text: &str, cap: usize) -> String {
    text.chars().take(cap).collect()
}

/// The house gateway on Cloudflare Workers (gateway-worker/ in the repo).
const HOUSE_EDGE_GATEWAY: &str = "https://hormachuelos-gateway.chmoralla.workers.dev/functions/v1/llm-proxy";

/// Where a house request goes first: the Cloudflare gateway, but only for the
/// house provider on its standard address (a custom gateway URL is left alone).
fn house_edge_gateway(provider: &str, base_url: &str) -> Option<&'static str> {
    let standard = super::provider_default_base_url("hormachuelos");
    (provider == "hormachuelos" && base_url.trim_end_matches('/') == standard.trim_end_matches('/'))
        .then_some(HOUSE_EDGE_GATEWAY)
}

fn edge_gateway_failed(status: u16) -> bool {
    matches!(status, 500 | 502 | 503 | 504 | 520..=530)
}

/// The Worker answers 404 for a house name it was built before (its alias list
/// is compiled in), and 401/403 when its own copy of the plan check is older
/// than the name's grant. Neither is a verdict on the request: both mean "this
/// gateway does not know the name", so the same request goes to the Supabase
/// gateway, which is deployed with the app's new names. `has_other_gateway` is
/// false when there is nowhere left to go - then the answer stands.
fn edge_gateway_has_no_name(status: u16, has_other_gateway: bool) -> bool {
    edge_gateway_failed(status)
        || (has_other_gateway && matches!(status, 404 | 401 | 403))
}


fn keep_deepseek_reasoning(provider: &str, result: &mut super::LlmResponse) {
    if provider == "deepseek"
        && !result.tool_calls.is_empty()
        && !result.reasoning.is_empty()
        && result.provider_state.is_none()
    {
        result.provider_state = Some(serde_json::json!({ "reasoning_content": result.reasoning }));
    }
}

fn openai_wire_messages(messages: &[ChatMessage]) -> Vec<serde_json::Value> {
    let mut wire = Vec::new();
    for message in messages {
        match message.role.as_str() {
            "tool" => {
                wire.push(serde_json::json!({
                    "role": "tool",
                    "tool_call_id": message.tool_call_id,
                    "content": message.content,
                }));
            }
            "assistant" if message.tool_calls.is_some() => {
                let mut obj = serde_json::json!({
                    "role": "assistant",
                    "content": if message.content.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(message.content.clone()) },
                    "tool_calls": message.tool_calls.clone().unwrap_or(serde_json::Value::Null),
                });
                obj.as_object_mut()
                    .unwrap()
                    .entry("content".to_string())
                    .or_insert(serde_json::Value::Null);
                // A step's encrypted reasoning, as the gateway handed it over.
                if let Some(items) = message
                    .provider_state
                    .as_ref()
                    .filter(|state| state.as_array().is_some_and(|list| !list.is_empty()))
                {
                    obj["reasoning_items"] = items.clone();
                }
                if let Some(thought) = message
                    .provider_state
                    .as_ref()
                    .and_then(|state| state.get("reasoning_content"))
                {
                    obj["reasoning_content"] = thought.clone();
                }
                wire.push(obj);
            }
            role => {
                // Messages with images go out in the multimodal array form;
                // everything else keeps the plain string shape.
                match message.images.as_ref().filter(|list| !list.is_empty()) {
                    Some(images) => {
                        let mut parts: Vec<serde_json::Value> = Vec::new();
                        if !message.content.is_empty() {
                            parts.push(serde_json::json!({
                                "type": "text",
                                "text": message.content,
                            }));
                        }
                        for url in images {
                            parts.push(serde_json::json!({
                                "type": "image_url",
                                "image_url": { "url": url },
                            }));
                        }
                        wire.push(serde_json::json!({ "role": role, "content": parts }));
                    }
                    None => {
                        wire.push(serde_json::json!({ "role": role, "content": message.content }));
                    }
                }
            }
        }
    }
    wire
}


