// One OpenAI-compatible chat-completions stream. No SDK, no dependency:
// fetch + SSE. Everything the agent needs arrives through the callbacks, and
// the caller gets the settled text, reasoning, tool calls and usage back.

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

function endpoint(baseURL) {
  const base = String(baseURL || "").replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) return base;
  return `${base}/chat/completions`;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true }
    );
  });
}

function toolCallSlots(deltas) {
  const byIndex = new Map();
  for (const delta of deltas) {
    const index = Number.isInteger(delta.index) ? delta.index : byIndex.size;
    const current = byIndex.get(index) ?? { id: "", name: "", arguments: "" };
    if (delta.id) current.id = delta.id;
    if (delta.function?.name) current.name += delta.function.name;
    if (delta.function?.arguments) current.arguments += delta.function.arguments;
    byIndex.set(index, current);
  }
  return Array.from(byIndex.entries())
    .sort(([a], [b]) => a - b)
    .map(([index, value]) => ({
      index,
      id: value.id || `call_${index}`,
      type: "function",
      function: { name: value.name, arguments: value.arguments || "{}" }
    }));
}

const REASONING_KEYS = ["reasoning_content", "reasoning", "reasoning_text"];

function readReasoning(delta) {
  for (const key of REASONING_KEYS) {
    if (typeof delta?.[key] === "string" && delta[key]) return delta[key];
  }
  return "";
}

/**
 * @param {object} options
 * @param {string} options.baseURL
 * @param {string} options.apiKey
 * @param {string} options.model
 * @param {Array} options.messages
 * @param {Array} [options.tools]
 * @param {string} [options.effort]
 * @param {number} [options.temperature]
 * @param {number} [options.maxTokens]
 * @param {boolean} [options.streamUsage]
 * @param {AbortSignal} [options.signal]
 * @param {(text: string) => void} [options.onText]
 * @param {(text: string) => void} [options.onReasoning]
 */
export async function streamChat(options) {
  const {
    baseURL,
    apiKey,
    model,
    messages,
    tools,
    effort,
    temperature,
    maxTokens,
    streamUsage = true,
    signal,
    onText,
    onReasoning
  } = options;

  const body = {
    model,
    messages,
    stream: true,
    temperature
  };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }
  if (effort) body.reasoning_effort = effort;
  if (maxTokens) body.max_tokens = maxTokens;
  if (streamUsage) body.stream_options = { include_usage: true };

  let attempt = 0;
  for (;;) {
    attempt += 1;
    let response;
    try {
      response = await fetch(endpoint(baseURL), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (signal?.aborted) return { text: "", reasoning: "", toolCalls: [], aborted: true, usage: null };
      if (attempt < 3) {
        await sleep(400 * attempt, signal);
        continue;
      }
      throw error;
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      if (RETRY_STATUS.has(response.status) && attempt < 3) {
        await sleep(500 * attempt, signal);
        continue;
      }
      const hint =
        response.status === 401 || response.status === 403
          ? "\nThe endpoint rejected the key. Run `chuelo login` or set CHUELO_API_KEY."
          : "";
      throw new Error(`Provider answered ${response.status} ${response.statusText}${hint}\n${detail.slice(0, 1200)}`);
    }

    return await consume(response, { onText, onReasoning, signal });
  }
}

async function consume(response, { onText, onReasoning, signal }) {
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let reasoning = "";
  const toolDeltas = [];
  let usage = null;
  let finishReason = null;

  const handle = (payload) => {
    if (payload === "[DONE]") return true;
    let event;
    try {
      event = JSON.parse(payload);
    } catch {
      return false;
    }
    if (event.usage) usage = event.usage;
    const choice = event.choices?.[0];
    if (!choice) return false;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta ?? choice.message ?? {};
    const piece = typeof delta.content === "string" ? delta.content : "";
    if (piece) {
      text += piece;
      onText?.(piece);
    }
    const thought = readReasoning(delta);
    if (thought) {
      reasoning += thought;
      onReasoning?.(thought);
    }
    if (Array.isArray(delta.tool_calls)) toolDeltas.push(...delta.tool_calls);
    return false;
  };

  const stream = response.body;
  if (!stream) return { text, reasoning, toolCalls: [], usage, finishReason, aborted: false };

  try {
    for await (const chunk of stream) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        if (handle(payload)) {
          return { text, reasoning, toolCalls: toolCallSlots(toolDeltas), usage, finishReason, aborted: false };
        }
      }
    }
    // A final event may arrive without a trailing newline.
    const tail = buffer.trim();
    if (tail.startsWith("data:")) handle(tail.slice(5).trim());
  } catch (error) {
    if (signal?.aborted) return { text, reasoning, toolCalls: toolCallSlots(toolDeltas), usage, finishReason, aborted: true };
    throw error;
  }

  return { text, reasoning, toolCalls: toolCallSlots(toolDeltas), usage, finishReason, aborted: false };
}
