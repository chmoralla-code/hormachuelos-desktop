use super::{
    failure_message, is_account_exhausted, is_key_rejected, is_retryable_status, ChatMessage, LlmResponse,
    ProviderConfig, StreamSinks, ToolCall, Transient,
};
use anyhow::bail;
use serde_json::{json, Value};

pub struct Gemini {
    client: reqwest::Client,
    api_key: String,
    model: String,
    reasoning_effort: String,
}

impl Gemini {
    pub fn from_config(config: &ProviderConfig) -> Self {
        Self {
            client: super::http_client(),
            api_key: config.api_key.clone().unwrap_or_default(),
            model: config.model.clone(),
            reasoning_effort: config.reasoning_effort.clone(),
        }
    }

    fn contents(messages: &[ChatMessage]) -> Vec<Value> {
        let mut contents: Vec<Value> = Vec::new();
        for message in messages {
            match message.role.as_str() {
                "system" => continue,
                "tool" => {
                    let part = json!({
                        "functionResponse": {
                            "name": message.tool_name,
                            "response": { "result": message.content },
                        }
                    });
                    // Calls made together are answered together: Gemini refuses
                    // a step whose responses are split over several turns.
                    let answers_so_far = contents.last_mut().filter(|last| {
                        last["role"] == "user" && last["parts"][0].get("functionResponse").is_some()
                    });
                    match answers_so_far.and_then(|last| last["parts"].as_array_mut()) {
                        Some(parts) => parts.push(part),
                        None => contents.push(json!({ "role": "user", "parts": [part] })),
                    }
                }
                "assistant" => {
                    // The model's own parts go back as it sent them: Gemini
                    // signs its function calls (`thoughtSignature`) and refuses
                    // the next step when a signed call comes back unsigned.
                    if let Some(parts) = message
                        .provider_state
                        .as_ref()
                        .and_then(|state| state.get("gemini"))
                        .filter(|parts| parts.as_array().is_some_and(|list| !list.is_empty()))
                    {
                        contents.push(json!({ "role": "model", "parts": parts }));
                        continue;
                    }
                    let mut parts = Vec::new();
                    if !message.content.is_empty() {
                        parts.push(json!({ "text": message.content }));
                    }
                    if let Some(calls) = &message.tool_calls {
                        if let Some(list) = calls.as_array() {
                            for call in list {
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
                                parts.push(json!({ "functionCall": { "name": name, "args": args } }));
                            }
                        }
                    }
                    contents.push(json!({ "role": "model", "parts": parts }));
                }
                role => {
                    match message.images.as_ref().filter(|list| !list.is_empty()) {
                        Some(images) => {
                            let mut parts: Vec<Value> = Vec::new();
                            if !message.content.is_empty() {
                                parts.push(json!({ "text": message.content }));
                            }
                            for url in images {
                                if let Some((mime, data)) = super::split_data_url(url) {
                                    parts.push(json!({
                                        "inlineData": { "mimeType": mime, "data": data },
                                    }));
                                }
                            }
                            contents.push(json!({ "role": role, "parts": parts }));
                        }
                        None => {
                            contents.push(
                                json!({ "role": role, "parts": [{ "text": message.content }] }),
                            );
                        }
                    }
                }
            }
        }
        contents
    }

    fn tool_declarations(tools: &Value) -> Vec<Value> {
        let declarations: Vec<Value> = tools
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|tool| {
                let function = tool.get("function")?;
                Some(json!({
                    "name": function.get("name")?,
                    "description": function.get("description").unwrap_or(&json!("")),
                    "parametersJsonSchema": function.get("parameters").unwrap_or(&json!({"type":"object"})),
                }))
            })
            .collect();
        vec![json!({ "functionDeclarations": declarations })]
    }
}

#[async_trait::async_trait]
impl super::LlmProvider for Gemini {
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
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            self.model
        );
        let mut body = json!({
            "systemInstruction": { "parts": [{ "text": system }] },
            "contents": Self::contents(messages),
            "tools": Self::tool_declarations(tools),
        });
        if let Some(thinking) = thinking_config(&self.model, &self.reasoning_effort) {
            body["generationConfig"] = json!({ "thinkingConfig": thinking });
        }
        // Nothing has reached the screen before the reply is parsed, so every
        // failure here can be waited out by the agent's reconnect loop: a busy
        // model or a dropped connection is reported as `Transient`, while a
        // rejected request ends the run with the provider's own words.
        let response = match self
            .client
            .post(&url)
            // In a header, not the query string, so the key stays out of URLs.
            .header("x-goog-api-key", &self.api_key)
            .json(&body)
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) if error.is_builder() || error.is_body() => {
                return Err(anyhow::Error::new(error)
                    .context("provider request could not be sent"));
            }
            Err(error) => {
                return Err(anyhow::Error::new(Transient::new(
                    format!("Gemini request failed: {error}"),
                    None,
                )));
            }
        };
        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            let message = failure_message("Gemini", status.as_u16(), &text);
            if is_key_rejected(status.as_u16(), &text) {
                return Err(anyhow::Error::new(Transient::rejected(message)));
            }
            if is_account_exhausted(status.as_u16(), &text) {
                return Err(anyhow::Error::new(Transient::exhausted(message, None)));
            }
            if is_retryable_status(status.as_u16()) {
                return Err(anyhow::Error::new(Transient::new(message, None)));
            }
            bail!("{message}");
        }
        let payload: Value = match response.json().await {
            Ok(payload) => payload,
            Err(error) => {
                return Err(anyhow::Error::new(Transient::new(
                    format!("Gemini reply was cut off: {error}"),
                    None,
                )));
            }
        };
        let mut result = LlmResponse::default();
        let parts = payload
            .pointer("/candidates/0/content/parts")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if parts.iter().any(|part| part.get("functionCall").is_some()) {
            result.provider_state = Some(json!({ "gemini": parts.clone() }));
        }
        for part in parts {
            if let Some(text) = part.get("text").and_then(Value::as_str) {
                result.content.push_str(text);
                if let Some(sink) = &sinks.on_text {
                    sink(text);
                }
            }
            if let Some(call) = part.get("functionCall") {
                let name = call.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                let args = call.get("args").cloned().unwrap_or_else(|| json!({}));
                result.tool_calls.push(ToolCall {
                    // One id per call: two calls of one tool in a step must
                    // not share the id their results are paired by.
                    id: format!("gemini_{}_{name}", result.tool_calls.len()),
                    name,
                    arguments: args,
                });
                if let Some(sink) = &sinks.on_tool_call {
                    sink(result.tool_calls.last().unwrap());
                }
            }
        }
        result.usage = gemini_usage(&payload);
        result.finish_reason = payload
            .pointer("/candidates/0/finishReason")
            .and_then(Value::as_str)
            .unwrap_or("STOP")
            .to_string();
        if super::is_length_cut(&result.finish_reason) {
            result.truncated = true;
        }
        Ok(result)
    }
}

fn thinking_config(model: &str, stored: &str) -> Option<Value> {
    let lower = model.to_ascii_lowercase();
    let rest = lower.rsplit('/').next()?.strip_prefix("gemini-")?;
    let mut parts = rest.split(|c: char| !c.is_ascii_digit());
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next().and_then(|part| part.parse().ok()).unwrap_or(0);
    let flash = lower.contains("flash");
    let picked = crate::config::normalize_reasoning_effort(stored);
    if major >= 3 {
        let level = match picked {
            "none" if flash => "minimal",
            "none" | "minimal" | "light" | "low" => "low",
            "medium" if flash => "medium",
            _ => "high",
        };
        return Some(json!({ "thinkingLevel": level }));
    }
    if major == 2 && minor >= 5 {
        let budget: i64 = match picked {
            "none" if flash => 0,
            "none" => 128,
            "minimal" | "light" | "low" => 1_024,
            "medium" => 8_192,
            "high" | "xhigh" => 16_384,
            _ if flash => 24_576,
            _ => 32_768,
        };
        return Some(json!({ "thinkingBudget": budget }));
    }
    None
}

/// Gemini's `usageMetadata`: the prompt count includes the cached part, and
/// thinking tokens are billed as output alongside the visible answer.
fn gemini_usage(payload: &Value) -> super::TokenUsage {
    let Some(meta) = payload.get("usageMetadata") else {
        return super::TokenUsage::default();
    };
    let count = |key: &str| meta.get(key).and_then(Value::as_u64).unwrap_or(0);
    let cached = count("cachedContentTokenCount");
    super::TokenUsage {
        input: count("promptTokenCount").saturating_sub(cached),
        output: count("candidatesTokenCount") + count("thoughtsTokenCount"),
        cache: cached,
        free: false,
    }
}

