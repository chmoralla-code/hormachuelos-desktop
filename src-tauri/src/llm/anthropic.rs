use super::{
    failure_message, is_account_exhausted, is_key_rejected, is_retryable_status, retry_after_seconds, ChatMessage,
    LlmResponse, ProviderConfig, StreamSinks, ToolCall, Transient,
};
use anyhow::bail;
use serde_json::{json, Value};

pub struct Anthropic {
    client: reqwest::Client,
    provider: String,
    api_key: String,
    model: String,
    base_url: String,
    reasoning_effort: String,
    session_id: Option<String>,
}

impl Anthropic {
    pub fn from_config(config: &ProviderConfig) -> Self {
        let base_url = super::effective_base_url(&config.provider, config.base_url.as_deref());
        Self {
            client: super::http_client(),
            provider: config.provider.clone(),
            api_key: config.api_key.clone().unwrap_or_default(),
            model: config.model.clone(),
            base_url,
            reasoning_effort: config.reasoning_effort.clone(),
            session_id: super::session_id_for(config),
        }
    }

    fn provider_label(&self) -> &'static str {
        super::provider_label(&self.provider)
    }

    fn wire_messages(messages: &[ChatMessage]) -> Vec<Value> {
        let mut wire = Vec::new();
        for message in messages {
            match message.role.as_str() {
                "system" => continue,
                "tool" => {
                    wire.push(json!({
                        "role": "user",
                        "content": [{
                            "type": "tool_result",
                            "tool_use_id": message.tool_call_id,
                            "content": message.content,
                        }]
                    }));
                }
                "assistant" => {
                    // The step's own thinking goes back first and unchanged:
                    // with thinking on, Claude refuses a tool step whose
                    // assistant turn does not open with its signed thought.
                    let mut blocks: Vec<Value> = message
                        .provider_state
                        .as_ref()
                        .and_then(|state| state.get("anthropic"))
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    if !message.content.is_empty() {
                        blocks.push(json!({ "type": "text", "text": message.content }));
                    }
                    if let Some(calls) = &message.tool_calls {
                        if let Some(list) = calls.as_array() {
                            for call in list {
                                let id = call.get("id").and_then(Value::as_str).unwrap_or("");
                                let name = call
                                    .get("function")
                                    .and_then(|f| f.get("name"))
                                    .and_then(Value::as_str)
                                    .unwrap_or("");
                                let raw_args = call
                                    .get("function")
                                    .and_then(|f| f.get("arguments"))
                                    .cloned()
                                    .unwrap_or(json!({}));
                                let args = match raw_args {
                                    Value::String(s) => super::parse_tool_arguments(&s),
                                    other => other,
                                };
                                blocks.push(json!({
                                    "type": "tool_use",
                                    "id": id,
                                    "name": name,
                                    "input": args,
                                }));
                            }
                        }
                    }
                    wire.push(json!({ "role": "assistant", "content": blocks }));
                }
                role => {
                    match message.images.as_ref().filter(|list| !list.is_empty()) {
                        Some(images) => {
                            let mut blocks: Vec<Value> = Vec::new();
                            if !message.content.is_empty() {
                                blocks.push(json!({ "type": "text", "text": message.content }));
                            }
                            for url in images {
                                if let Some((mime, data)) = super::split_data_url(url) {
                                    blocks.push(json!({
                                        "type": "image",
                                        "source": { "type": "base64", "media_type": mime, "data": data },
                                    }));
                                }
                            }
                            wire.push(json!({ "role": role, "content": blocks }));
                        }
                        None => {
                            wire.push(json!({ "role": role, "content": message.content }));
                        }
                    }
                }
            }
        }
        wire
    }

    /// The conversation for a call that offers no tools (the step-limit
    /// summary). The Messages API refuses `tool_use` and `tool_result` blocks
    /// when no tools are defined, so each becomes a line of text instead.
    fn without_tool_blocks(wire: Vec<Value>) -> Vec<Value> {
        wire.into_iter()
            .map(|mut message| {
                if let Some(blocks) = message["content"].as_array_mut() {
                    for block in blocks.iter_mut() {
                        let text = match block["type"].as_str() {
                            Some("tool_use") => format!("[called {} with {}]", block["name"].as_str().unwrap_or("a tool"), block["input"]),
                            Some("tool_result") => format!("[tool result]\n{}", block["content"].as_str().unwrap_or_default()),
                            _ => continue,
                        };
                        *block = json!({ "type": "text", "text": text });
                    }
                }
                message
            })
            .collect()
    }
}

#[async_trait::async_trait]
impl super::LlmProvider for Anthropic {
    async fn chat(
        &self,
        messages: &[ChatMessage],
        tools: &Value,
        sinks: StreamSinks,
    ) -> anyhow::Result<LlmResponse> {
        let system = messages
            .iter()
            .find(|m| m.role == "system")
            .map(|m| m.content.clone())
            .unwrap_or_default();
        let anthropic_tools: Vec<Value> = tools
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|tool| {
                let function = tool.get("function")?;
                Some(json!({
                    "name": function.get("name")?,
                    "description": function.get("description").unwrap_or(&json!("")),
                    "input_schema": function.get("parameters").unwrap_or(&json!({"type":"object"})),
                }))
            })
            .collect();

        let wire = Self::wire_messages(messages);
        let wire = if anthropic_tools.is_empty() { Self::without_tool_blocks(wire) } else { wire };
        let mut body = json!({
            "model": self.model,
            "max_tokens": 16_000,
            "system": system,
            "messages": wire,
        });
        if !anthropic_tools.is_empty() {
            body["tools"] = Value::Array(anthropic_tools);
        }
        // The stored level may be a house tier (Extra High, Ultra); the wire
        // only ever carries the provider's four.
        let effort = crate::config::wire_reasoning_effort(&self.reasoning_effort);
        if matches!(effort, "low" | "medium" | "high" | "max") {
            if self.base_url.contains("commandcode") {
                // The gateway normalises the same four levels as its
                // OpenAI-compatible endpoint.
                body["reasoning_effort"] = Value::String(effort.to_string());
            } else if self.provider == "anthropic" && adaptive_thinking(&self.model) {
                // Claude 4.6 and later decide their own thinking and take the
                // level as effort; a fixed budget is refused from 4.7 on.
                let mut thinking = json!({ "type": "adaptive" });
                if summarized_thinking(&self.model) {
                    // Newer models hide the thought unless asked for a summary.
                    thinking["display"] = json!("summarized");
                }
                body["thinking"] = thinking;
                // Extra High is Anthropic's own level from Opus 4.7 on; older
                // adaptive models keep it folded onto high.
                let picked = crate::config::normalize_reasoning_effort(&self.reasoning_effort);
                let effort = if picked == "xhigh" && claude_xhigh(&self.model) { "xhigh" } else { effort };
                body["output_config"] = json!({ "effort": effort });
                body["max_tokens"] = json!(32_000);
            } else {
                // Native Anthropic wants an explicit thinking budget, and
                // max_tokens must leave room for the answer beside it.
                let budget: u64 = match effort {
                    "low" => 2_000,
                    "high" => 16_000,
                    "max" => 32_000,
                    _ => 8_000,
                };
                body["thinking"] = json!({ "type": "enabled", "budget_tokens": budget });
                body["max_tokens"] = json!(budget + 16_000);
            }
        }
        let url = format!("{}/messages", self.base_url.trim_end_matches('/'));
        let label = self.provider_label();
        let mut request = self
            .client
            .post(&url)
            .header("x-api-key", &self.api_key)
            .header("anthropic-version", "2023-06-01");
        if let Some(session) = self.session_id.as_deref() {
            request = request.header(super::OPENCODE_SESSION_HEADER, session);
        }
        let response = match request.json(&body).send().await {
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
        let payload: Value = match response.json().await {
            Ok(payload) => payload,
            // The reply had not been read yet, so nothing reached the screen
            // and the call can simply be made again.
            Err(error) => {
                return Err(anyhow::Error::new(Transient::new(
                    format!("{label} reply was cut off: {error}"),
                    None,
                )));
            }
        };
        let mut result = LlmResponse::default();
        let mut thoughts: Vec<Value> = Vec::new();
        for block in payload
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            match block.get("type").and_then(Value::as_str) {
                Some("text") => {
                    let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                    result.content.push_str(text);
                    if let Some(sink) = &sinks.on_text {
                        sink(text);
                    }
                }
                Some("thinking") => {
                    let text = block.get("thinking").and_then(Value::as_str).unwrap_or("");
                    result.reasoning.push_str(text);
                    if let Some(sink) = &sinks.on_reasoning {
                        sink(text);
                    }
                    thoughts.push(block.clone());
                }
                Some("redacted_thinking") => thoughts.push(block.clone()),
                Some("tool_use") => {
                    result.tool_calls.push(ToolCall {
                        id: block.get("id").and_then(Value::as_str).unwrap_or("").into(),
                        name: block.get("name").and_then(Value::as_str).unwrap_or("").into(),
                        arguments: block
                            .get("input")
                            .cloned()
                            .unwrap_or_else(|| json!({})),
                    });
                    if let Some(sink) = &sinks.on_tool_call {
                        sink(result.tool_calls.last().unwrap());
                    }
                }
                _ => {}
            }
        }
        // What the call spent. Without it every Claude call was booked as zero:
        // nothing reached the ledger, the account or the caps.
        if !thoughts.is_empty() {
            result.provider_state = Some(json!({ "anthropic": thoughts }));
        }
        result.usage = claude_usage(&payload);
        result.finish_reason = payload
            .get("stop_reason")
            .and_then(Value::as_str)
            .unwrap_or("end_turn")
            .to_string();
        if super::is_length_cut(&result.finish_reason) {
            result.truncated = true;
        }
        Ok(result)
    }
}

/// The generation and point release in a Claude id: "claude-opus-4-6" is
/// (4, 6), "claude-sonnet-5" is (5, 0). A dated id's date is not a release.
fn claude_version(model: &str) -> Option<(u32, u32)> {
    let model = model.to_ascii_lowercase();
    let rest = ["opus-", "sonnet-", "haiku-"]
        .iter()
        .find_map(|family| model.split_once(family).map(|(_, rest)| rest.to_string()))?;
    let mut parts = rest.split(|c: char| !c.is_ascii_digit());
    let major: u32 = parts.next()?.parse().ok()?;
    let minor = parts
        .next()
        .and_then(|part| part.parse::<u32>().ok())
        .filter(|minor| *minor < 100)
        .unwrap_or(0);
    Some((major, minor))
}

/// Claude 4.6 and every later model think adaptively; Fable and Mythos always.
fn adaptive_thinking(model: &str) -> bool {
    let lower = model.to_ascii_lowercase();
    lower.contains("fable")
        || lower.contains("mythos")
        || claude_version(model).is_some_and(|(major, minor)| major >= 5 || (major == 4 && minor >= 6))
}

/// From 4.7 on the thought is omitted unless a summary is asked for.
fn summarized_thinking(model: &str) -> bool {
    let lower = model.to_ascii_lowercase();
    lower.contains("fable")
        || lower.contains("mythos")
        || claude_version(model).is_some_and(|(major, minor)| major >= 5 || (major == 4 && minor >= 7))
}

/// The Claude models that take the `xhigh` effort: Fable and Mythos, Opus from
/// 4.7, and every 5.x Sonnet and Haiku. Opus 4.6 and Sonnet 4.6 stop at their
/// four. Also read for the house Claude names (`claude-opus-5-5-house`).
pub(crate) fn claude_xhigh(model: &str) -> bool {
    let lower = model.to_ascii_lowercase();
    if lower.contains("fable") || lower.contains("mythos") {
        return true;
    }
    match claude_version(model) {
        Some((major, _)) if major >= 5 => true,
        Some((4, minor)) => lower.contains("opus-") && minor >= 7,
        _ => false,
    }
}

/// The Messages API's `usage` block: `input_tokens` is already the fresh part,
/// and cache reads and writes come as their own fields - the shape the shared
/// parser already understands.
fn claude_usage(payload: &Value) -> super::TokenUsage {
    payload
        .get("usage")
        .filter(|usage| !usage.is_null())
        .map(super::openai::usage_from)
        .unwrap_or_default()
}

