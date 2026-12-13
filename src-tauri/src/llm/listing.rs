//! The models a provider the user connected offers on the user's own key.
//!
//! Asking for the list is also the key's check: a refused key fails here, on
//! the connect screen, before any chat leans on it. Nothing here ever puts the
//! key into an error or a log line.

use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

/// One model row the picker can offer under a connected provider.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListedModel {
    pub id: String,
    pub label: String,
    /// The context window in tokens, when the provider says.
    pub context: Option<u64>,
}

/// A list this long is a catalog nobody scrolls; the newest rows come first.
const MAX_ROWS: usize = 300;

const LIST_TIMEOUT: Duration = Duration::from_secs(20);

pub async fn list_models(provider: &str, key: &str, base_url: Option<&str>) -> Result<Vec<ListedModel>> {
    let client = super::http_client();
    let label = super::provider_label(provider);
    let models = match provider {
        "anthropic" => {
            let payload = fetch(
                client.get("https://api.anthropic.com/v1/models?limit=1000")
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01"),
                label,
            )
            .await?;
            rows(&payload, "/data")
                .into_iter()
                // The Claude 3 family is retired and cannot think; nothing
                // the agent asks of a model would work there.
                .filter(|row| !row.get("id").and_then(Value::as_str).unwrap_or("").starts_with("claude-3"))
                .filter_map(|row| listed(&row, "id", &["display_name"], &["max_input_tokens"]))
                .collect()
        }
        "gemini" => {
            let payload = fetch(
                client
                    .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000")
                    .header("x-goog-api-key", key),
                label,
            )
            .await?;
            let mut models: Vec<ListedModel> = rows(&payload, "/models")
                .into_iter()
                .filter(|row| {
                    row.get("supportedGenerationMethods")
                        .and_then(Value::as_array)
                        .is_some_and(|methods| methods.iter().any(|method| method == "generateContent"))
                })
                .filter_map(|row| listed(&row, "name", &["displayName"], &["inputTokenLimit"]))
                .map(|mut model| {
                    model.id = model.id.trim_start_matches("models/").to_string();
                    model
                })
                .filter(|model| model.id.starts_with("gemini"))
                .collect();
            models.reverse();
            models
        }
        "openrouter" => {
            // The models list is public; the key's own endpoint is the check.
            fetch(client.get("https://openrouter.ai/api/v1/key").bearer_auth(key), label).await?;
            let payload = fetch(client.get("https://openrouter.ai/api/v1/models"), label).await?;
            rows(&payload, "/data")
                .into_iter()
                // The agent works through tools; a model without them cannot.
                .filter(|row| {
                    row.get("supported_parameters")
                        .and_then(Value::as_array)
                        .is_some_and(|params| params.iter().any(|param| param == "tools"))
                })
                .filter_map(|row| listed(&row, "id", &["name"], &["context_length"]))
                .collect()
        }
        "commandcode" => {
            fetch(
                client
                    .get("https://api.commandcode.ai/alpha/whoami")
                    .bearer_auth(key)
                    .header("x-command-code-version", "1.53.1")
                    .header("x-cli-environment", "production"),
                label,
            )
            .await?;
            // The key is good. A gateway with no list answers with none, and
            // the screen falls back to the names it already knows.
            let base = super::provider_default_base_url(provider);
            match fetch(client.get(format!("{base}/models")).bearer_auth(key), label).await {
                Ok(payload) => openai_rows(provider, &payload),
                Err(_) => Vec::new(),
            }
        }
        _ => {
            let custom = crate::config::is_custom_provider(provider);
            let base = match base_url {
                Some(base) if custom => base.trim().trim_end_matches('/').to_string(),
                None if custom => return Err(anyhow!("Set the provider's address first.")),
                _ => super::provider_default_base_url(provider).trim_end_matches('/').to_string(),
            };
            // A keyless server on this PC gets no Authorization header at all.
            let request = client.get(format!("{base}/models"));
            let request = if key.is_empty() { request } else { request.bearer_auth(key) };
            let payload = fetch(request, label).await?;
            openai_rows(provider, &payload)
        }
    };
    Ok(models.into_iter().take(MAX_ROWS).collect())
}

/// One GET, with the provider's refusal put in words a person reads.
async fn fetch(request: reqwest::RequestBuilder, label: &str) -> Result<Value> {
    let response = tokio::time::timeout(LIST_TIMEOUT, request.send())
        .await
        .map_err(|_| anyhow!("{label} did not answer."))?
        .map_err(|_| anyhow!("Could not reach {label}. Check the connection and try again."))?;
    let status = response.status().as_u16();
    if status == 401 || status == 403 {
        return Err(anyhow!("{label} refused this key."));
    }
    if status == 402 {
        return Err(anyhow!("{label} took the key, but the account has no credit left."));
    }
    if !(200..300).contains(&status) {
        return Err(anyhow!("{label} answered HTTP {status}."));
    }
    response
        .json::<Value>()
        .await
        .map_err(|_| anyhow!("{label} sent a list this app could not read."))
}

fn rows(payload: &Value, pointer: &str) -> Vec<Value> {
    payload.pointer(pointer).and_then(Value::as_array).cloned().unwrap_or_default()
}

/// A row's id, its readable name (the id when the provider gives none) and its
/// context window, from whichever field names the provider uses.
fn listed(row: &Value, id_field: &str, label_fields: &[&str], context_fields: &[&str]) -> Option<ListedModel> {
    let id = row.get(id_field)?.as_str()?.trim().to_string();
    if id.is_empty() {
        return None;
    }
    let label = label_fields
        .iter()
        .find_map(|field| row.get(*field).and_then(Value::as_str))
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| id.clone());
    let context = context_fields.iter().find_map(|field| row.get(*field).and_then(Value::as_u64));
    Some(ListedModel { id, label, context })
}

/// An OpenAI-shaped `/models` list, newest first, with the rows the agent
/// cannot chat with left out.
fn openai_rows(provider: &str, payload: &Value) -> Vec<ListedModel> {
    let mut list = rows(payload, "/data");
    list.sort_by_key(|row| std::cmp::Reverse(row.get("created").and_then(Value::as_u64).unwrap_or(0)));
    list.into_iter()
        .filter(|row| chat_capable(provider, row.get("id").and_then(Value::as_str).unwrap_or("")))
        .filter_map(|row| listed(&row, "id", &["name", "display_name"], &["context_length", "context_window"]))
        .collect()
}

fn chat_capable(provider: &str, id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    match super::gateway_id(provider) {
        "openai" => {
            let family = ["gpt-", "o1", "o3", "o4", "chatgpt-"].iter().any(|prefix| id.starts_with(prefix));
            let other = [
                "audio", "realtime", "tts", "transcribe", "image", "search", "embedding", "moderation",
                "instruct", "codex", "-pro", "deep-research", "computer-use",
            ]
            .iter()
            .any(|part| id.contains(part));
            family && !other
        }
        "opencode" | "opencode-go" => !id.starts_with("gemini"),
        _ => true,
    }
}

