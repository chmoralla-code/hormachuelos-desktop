
use super::{
    failure_message, is_account_exhausted, is_key_rejected, is_retryable_status, retry_after_seconds, ChatMessage,
    LlmResponse, ProviderConfig, StreamSinks, TokenUsage, ToolCall, Transient,
};
use anyhow::bail;
use serde_json::{json, Value};

pub struct Responses {
    client: reqwest::Client,
    provider: String,
    api_key: String,
    model: String,
    base_url: String,
    reasoning_effort: String,
    session_id: Option<String>,
}

impl Responses {
    pub fn from_config(config: &ProviderConfig) -> Self {
        Self {
            client: super::http_client(),
            provider: config.provider.clone(),
            api_key: config.api_key.clone().unwrap_or_default(),
            model: config.model.clone(),
            base_url: super::effective_base_url(&config.provider, config.base_url.as_deref()),
            reasoning_effort: config.reasoning_effort.clone(),
            session_id: super::session_id_for(config),
        }
    }

    /// The conversation as Responses input items. The system prompt travels
    /// as `instructions` instead; tool calls and their results are items of
    /// their own, paired by `call_id`.
    fn wire_input(messages: &[ChatMessage]) -> Vec<Value> {
        let mut items = Vec::new();
        for message in messages {
            match message.role.as_str() {
                "system" => continue,
                "tool" => items.push(json!({
                    "type": "function_call_output",
                    "call_id": message.tool_call_id.clone().unwrap_or_default(),
                    "output": message.content,
                })),
                "assistant" => {
                    // The model's own encrypted thinking travels back with the
                    // turn it belongs to: without it the next call has no
                    // memory of how it got here, and continuity breaks.
                    for item in message
                        .provider_state
                        .as_ref()
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default()
                    {
                        items.push(item);
                    }
                    if !message.content.is_empty() {
                        items.push(json!({
                            "type": "message",
                            "role": "assistant",
                            "content": [{ "type": "output_text", "text": message.content }],
                        }));
                    }
                    for call in message
                        .tool_calls
                        .as_ref()
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default()
                    {
                        let function = call.get("function").cloned().unwrap_or(json!({}));
                        // The wire wants the arguments as a JSON string.
                        let arguments = match function.get("arguments") {
                            Some(Value::String(text)) => text.clone(),
                            Some(other) => other.to_string(),
                            None => "{}".into(),
                        };
                        items.push(json!({
                            "type": "function_call",
                            "call_id": call.get("id").and_then(Value::as_str).unwrap_or(""),
                            "name": function.get("name").and_then(Value::as_str).unwrap_or(""),
                            "arguments": arguments,
                        }));
                    }
                }
                role => {
                    let mut content = Vec::new();
                    if !message.content.is_empty() {
                        content.push(json!({ "type": "input_text", "text": message.content }));
                    }
                    for url in message.images.iter().flatten() {
                        content.push(json!({ "type": "input_image", "image_url": url }));
                    }
                    if content.is_empty() {
                        continue;
                    }
                    items.push(json!({ "type": "message", "role": role, "content": content }));
                }
            }
        }
        items
    }

    /// Chat-completions tool definitions, flattened to the Responses form.
    fn wire_tools(tools: &Value) -> Vec<Value> {
        tools
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|tool| {
                let function = tool.get("function")?;
                Some(json!({
                    "type": "function",
                    "name": function.get("name")?,
                    "description": function.get("description").cloned().unwrap_or(json!("")),
                    "parameters": function
                        .get("parameters")
                        .cloned()
                        .unwrap_or(json!({ "type": "object", "properties": {} })),
                }))
            })
            .collect()
    }
}

/// The reply's `output` items, read into the app's shape.
pub(crate) fn read_output(payload: &Value) -> LlmResponse {
    let mut result = LlmResponse::default();
    // The reasoning items, kept whole so the next turn can hand them back.
    let mut state: Vec<Value> = Vec::new();
    for item in payload
        .get("output")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        match item.get("type").and_then(Value::as_str) {
            Some("message") => {
                for part in item
                    .get("content")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
                {
                    if let Some(text) = part.get("text").and_then(Value::as_str) {
                        result.content.push_str(text);
                    }
                }
            }
            Some("reasoning") => {
                state.push(item.clone());
                let thought = thinking_text(&item);
                if !thought.is_empty() {
                    if !result.reasoning.is_empty() {
                        result.reasoning.push('\n');
                    }
                    result.reasoning.push_str(&thought);
                }
            }
            Some("function_call") => {
                let raw = item.get("arguments").and_then(Value::as_str).unwrap_or("{}");
                result.tool_calls.push(ToolCall {
                    id: item
                        .get("call_id")
                        .or_else(|| item.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    name: item.get("name").and_then(Value::as_str).unwrap_or("").into(),
                    arguments: serde_json::from_str(raw).unwrap_or_else(|_| json!({})),
                });
            }
            _ => {}
        }
    }
    if !state.is_empty() {
        result.provider_state = Some(Value::Array(state));
    }
    result.usage = usage(payload);
    let incomplete = payload.get("status").and_then(Value::as_str) == Some("incomplete");
    result.truncated = incomplete;
    result.finish_reason = if !result.tool_calls.is_empty() {
        "tool_calls".into()
    } else if incomplete {
        "length".into()
    } else {
        "stop".into()
    };
    result
}

/// Responses `usage`: `input_tokens` includes the cached part, which is told
/// apart under `input_tokens_details`.
fn usage(payload: &Value) -> TokenUsage {
    let Some(usage) = payload.get("usage").filter(|value| !value.is_null()) else {
        return TokenUsage::default();
    };
    let count = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
    let cached = usage
        .get("input_tokens_details")
        .and_then(|details| details.get("cached_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    TokenUsage {
        input: count("input_tokens").saturating_sub(cached),
        output: count("output_tokens"),
        cache: cached,
        free: false,
    }
}

#[async_trait::async_trait]
impl super::LlmProvider for Responses {
    async fn chat(
        &self,
        messages: &[ChatMessage],
        tools: &Value,
        sinks: StreamSinks,
    ) -> anyhow::Result<LlmResponse> {
        let body = self.wire_body(messages, tools);
        let label = super::provider_label(&self.provider);
        // Streaming first: the gateway hands over the answer's words and its
        // tool arguments as they are written, so a long step reads live instead
        // of arriving in one lump at the end. It reports no reasoning deltas -
        // that side is the caller's ReasoningStart, emitted before this call -
        // but the narration and the calls still land while they happen.
        match self.stream(&body, &sinks, label).await {
            Ok(Some(result)) => return Ok(result),
            Ok(None) => {}
            Err(error) => return Err(error),
        }
        // A gateway that will not stream this route, or one that dropped the
        // stream before a single event, gets the same request made whole.
        self.whole(&body, &sinks, label).await
    }
}

impl Responses {
    /// The request both paths send.
    fn wire_body(&self, messages: &[ChatMessage], tools: &Value) -> Value {
        let instructions = messages
            .iter()
            .filter(|message| message.role == "system")
            .map(|message| message.content.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        let mut body = json!({
            "model": self.model,
            "input": Self::wire_input(messages),
            "store": false,
            "max_output_tokens": 32_000,
        });
        if !instructions.is_empty() {
            body["instructions"] = Value::String(instructions);
        }
        let wire_tools = Self::wire_tools(tools);
        if !wire_tools.is_empty() {
            body["tools"] = Value::Array(wire_tools);
        }
        // The stored level may be a house tier; the Responses wire takes
        // three, and asks for a readable summary of the thinking.
        // GPT takes OpenAI's own levels (none, xhigh where the model has them).
        let effort = if self.model.trim().to_ascii_lowercase().starts_with("gpt") {
            Some(super::openai::openai_effort(&self.model, &self.reasoning_effort))
        } else {
            match crate::config::wire_reasoning_effort(&self.reasoning_effort) {
                "low" => Some("low"),
                "medium" => Some("medium"),
                "high" | "max" => Some("high"),
                _ => None,
            }
        };
        if let Some(effort) = effort {
            body["reasoning"] = json!({ "effort": effort, "summary": "auto" });
        }
        body
    }

    /// The POST, with the bearer token and the gateway's session header.
    fn request(&self, body: &Value) -> reqwest::RequestBuilder {
        let url = format!("{}/responses", self.base_url.trim_end_matches('/'));
        let mut request = self.client.post(&url).bearer_auth(&self.api_key);
        if let Some(session) = self.session_id.as_deref() {
            request = request.header(super::OPENCODE_SESSION_HEADER, session);
        }
        request.json(body)
    }

    /// Map a failing response onto the run's transient-vs-fatal vocabulary.
    fn failure(
        &self,
        status: reqwest::StatusCode,
        text: &str,
        label: &str,
        retry_after: Option<u64>,
    ) -> anyhow::Error {
        let message = failure_message(label, status.as_u16(), text);
        if is_key_rejected(status.as_u16(), text) {
            return anyhow::Error::new(Transient::rejected(message));
        }
        if is_account_exhausted(status.as_u16(), text) {
            return anyhow::Error::new(Transient::exhausted(message, retry_after));
        }
        if is_retryable_status(status.as_u16()) {
            return anyhow::Error::new(Transient::new(message, retry_after));
        }
        anyhow::anyhow!("{message}")
    }

    /// The streamed call. `Ok(None)` means this gateway will not stream the
    /// route, so the caller makes the same call whole instead.
    async fn stream(
        &self,
        body: &Value,
        sinks: &StreamSinks,
        label: &str,
    ) -> anyhow::Result<Option<LlmResponse>> {
        let mut stream_body = body.clone();
        stream_body["stream"] = Value::Bool(true);

        let response = match self.request(&stream_body).send().await {
            Ok(response) => response,
            Err(error) if error.is_builder() || error.is_body() => {
                return Err(anyhow::Error::new(error).context("provider request could not be sent"));
            }
            Err(error) => {
                return Err(anyhow::Error::new(Transient::new(
                    format!("{label} request failed: {error}"),
                    None,
                )));
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let retry_after = retry_after_seconds(response.headers());
            let text = response.text().await.unwrap_or_default();
            // A route that does not stream says so four ways (or names the
            // parameter); anything else is a real failure of this call.
            let unsupported = matches!(status.as_u16(), 404 | 405 | 415)
                || (status.as_u16() == 400 && text.to_ascii_lowercase().contains("stream"));
            if unsupported
                && !is_key_rejected(status.as_u16(), &text)
                && !is_account_exhausted(status.as_u16(), &text)
            {
                return Ok(None);
            }
            return Err(self.failure(status, &text, label, retry_after));
        }

        let mut stream = response.bytes_stream();
        let mut buffer = String::new();
        // What has arrived so far, kept in case the stream is cut mid-answer.
        let mut partial = LlmResponse::default();
        // The finished payload the gateway sends last: authoritative, and what
        // the conversation keeps.
        let mut finished: Option<LlmResponse> = None;

        while let Some(chunk) = super::next_chunk(&mut stream).await {
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(error) => {
                    // Nothing worth keeping: let the whole call have a go.
                    if finished.is_none() && partial.content.is_empty() && partial.tool_calls.is_empty() {
                        return Ok(None);
                    }
                    return Err(anyhow::Error::new(Transient::new(
                        format!("{label} stream dropped: {error}"),
                        None,
                    )));
                }
            };
            buffer.push_str(&String::from_utf8_lossy(&chunk));
            while let Some(position) = buffer.find('\n') {
                let line: String = buffer.drain(..=position).collect();
                let line = line.trim();
                let Some(payload) = line.strip_prefix("data:") else {
                    continue;
                };
                let payload = payload.trim();
                if payload.is_empty() || payload == "[DONE]" {
                    continue;
                }
                let Ok(event) = serde_json::from_str::<Value>(payload) else {
                    continue;
                };
                if let Some(outcome) = apply_event(&event, &mut partial, sinks, label) {
                    finished = Some(outcome?);
                }
            }
        }

        // The completed payload is the one the conversation keeps: it carries
        // the final text, every call and the token counts. Anything the stream
        // itself produced only fed the screen.
        if finished.is_none()
            && (!partial.content.is_empty()
                || !partial.reasoning.is_empty()
                || !partial.tool_calls.is_empty())
        {
            partial.truncated = true;
        }
        Ok(Some(finished.unwrap_or(partial)))
    }

    /// The same call made whole, for gateways that will not stream it.
    async fn whole(&self, body: &Value, sinks: &StreamSinks, label: &str) -> anyhow::Result<LlmResponse> {
        let response = match self.request(body).send().await {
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
            Err(error) if error.is_builder() || error.is_body() => {
                return Err(anyhow::Error::new(error).context("provider request could not be sent"));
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
            Err(error) => {
                return Err(anyhow::Error::new(Transient::new(
                    format!("{label} reply was cut off: {error}"),
                    None,
                )));
            }
        };
        // A reply the gateway itself marked failed is an error, not an answer.
        if payload.get("status").and_then(Value::as_str) == Some("failed") {
            let detail = payload
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("the model could not answer");
            return Err(anyhow::Error::new(Transient::new(
                format!("{label} could not answer: {detail}"),
                None,
            )));
        }

        let result = read_output(&payload);
        // The streamed path feeds these as they arrive; this one has everything
        // at once, so the transcript gets it in one go.
        if !result.reasoning.is_empty() {
            if let Some(sink) = &sinks.on_reasoning {
                sink(&result.reasoning);
            }
        }
        if !result.content.is_empty() {
            if let Some(sink) = &sinks.on_text {
                sink(&result.content);
            }
        }
        if let Some(sink) = &sinks.on_tool_call {
            for call in &result.tool_calls {
                sink(call);
            }
        }
        Ok(result)
    }
}

/// Fold one streamed event into what the call has so far, feeding the screen as
/// it goes. `Some` is the end of the call - the finished reply, or the reason
/// it failed.
fn apply_event(
    event: &Value,
    partial: &mut LlmResponse,
    sinks: &StreamSinks,
    label: &str,
) -> Option<anyhow::Result<LlmResponse>> {
    match event.get("type").and_then(Value::as_str).unwrap_or("") {
        "response.output_text.delta" => {
            if let Some(text) = event.get("delta").and_then(Value::as_str) {
                if !text.is_empty() {
                    partial.content.push_str(text);
                    if let Some(sink) = &sinks.on_text {
                        sink(text);
                    }
                }
            }
            None
        }
        // The gateway sends the thinking whole today, but a gateway that
        // streams it is already wired to the same channel.
        "response.reasoning_summary_text.delta" => {
            if let Some(text) = event.get("delta").and_then(Value::as_str) {
                if !text.is_empty() {
                    partial.reasoning.push_str(text);
                    if let Some(sink) = &sinks.on_reasoning {
                        sink(text);
                    }
                }
            }
            None
        }
        // A call is complete here, arguments and all, so the agent can start
        // running it while the model is still writing the rest.
        "response.output_item.done" => {
            if let Some(item) = event.get("item") {
                match item.get("type").and_then(Value::as_str) {
                    Some("function_call") => {
                        let call = tool_call_from_item(item);
                        partial.tool_calls.push(call.clone());
                        if let Some(sink) = &sinks.on_tool_call {
                            sink(&call);
                        }
                    }
                    // The gateway reports thinking as one finished item rather
                    // than deltas. Hand it over the moment that phase closes,
                    // so the wait is explained while the answer is still being
                    // written instead of only when the whole call ends.
                    Some("reasoning") => {
                        let thought = thinking_text(item);
                        // The gateway can stream the summary as deltas *and*
                        // then send the finished item: the words are already
                        // on screen, and handing them over again printed every
                        // thought twice.
                        let already_streamed = !thought.is_empty()
                            && partial.reasoning.replace(char::is_whitespace, "").contains(
                                &thought.replace(char::is_whitespace, ""),
                            );
                        if !thought.is_empty() && !already_streamed {
                            if !partial.reasoning.is_empty() {
                                partial.reasoning.push('\n');
                            }
                            partial.reasoning.push_str(&thought);
                            if let Some(sink) = &sinks.on_reasoning {
                                sink(&thought);
                            }
                        }
                    }
                    _ => {}
                }
            }
            None
        }
        "response.completed" | "response.incomplete" => {
            let payload = event.get("response")?;
            let mut reply = read_output(payload);
            if event.get("type").and_then(Value::as_str) == Some("response.incomplete") {
                reply.truncated = true;
                if reply.tool_calls.is_empty() {
                    reply.finish_reason = "length".into();
                }
            }
            Some(Ok(reply))
        }
        "response.failed" => {
            let detail = event
                .get("response")
                .and_then(|response| response.get("error"))
                .and_then(|error| error.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("the model could not answer");
            Some(Err(anyhow::Error::new(Transient::new(
                format!("{label} could not answer: {detail}"),
                None,
            ))))
        }
        _ => None,
    }
}

/// A Responses `function_call` item as the app's own call shape.
fn tool_call_from_item(item: &Value) -> ToolCall {
    let raw = item.get("arguments").and_then(Value::as_str).unwrap_or("{}");
    ToolCall {
        id: item
            .get("call_id")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
        name: item.get("name").and_then(Value::as_str).unwrap_or("").into(),
        arguments: serde_json::from_str(raw).unwrap_or_else(|_| json!({})),
    }
}

/// What a finished reasoning item says: its readable summary parts, and any
/// plain content parts, in the order the gateway sent them.
fn thinking_text(item: &Value) -> String {
    let mut text = String::new();
    for part in item
        .get("summary")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .chain(item.get("content").and_then(Value::as_array).into_iter().flatten())
    {
        if let Some(piece) = part.get("text").and_then(Value::as_str) {
            // A gateway that fills both the summary and the content with the
            // same words would otherwise show the thought twice.
            if piece.trim().is_empty() || text.contains(piece.trim()) {
                continue;
            }
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(piece);
        }
    }
    text
}

