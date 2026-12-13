// A stand-in ACP agent for the Bridge tests (src/bridge/acp.rs).
//   node fake-acp.mjs <stdin-log> [agent args...]
// Speaks JSON-RPC 2.0, one object per line. Its arguments go to the log as
// one "ARGS [...]" line, then every stdin line is appended. It opens sessions
// "fake-session-<n>" with models m1/m2, modes default/plan/yolo and an effort
// option; with FAKE_ACP_AUTH set, session/new answers "Authentication
// required". session/load replays old history first. A prompt with "hang"
// waits for session/cancel; one with "permission" asks first and says which
// option it got; any other prompt streams thinking, text, a tool call, a plan
// and usage, asks the client to read a file (which it refuses) and ends.
import { appendFileSync } from "node:fs";
import readline from "node:readline";

const [log] = process.argv.slice(2);
appendFileSync(log, `ARGS ${JSON.stringify(process.argv.slice(3))}\n`);
const out = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = (sessionId, body) => out({ method: "session/update", params: { sessionId, update: body } });
const text = (words) => ({ type: "text", text: words });

const waiting = new Map();
let nextId = 100;
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    out({ id, method, params });
  });

let sessions = 0;
let cancel = null;
const effort = (value) => ({
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: value,
  options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "default", name: "Default" }],
});
const session = () => ({
  models: {
    currentModelId: "m1",
    availableModels: [
      { modelId: "m1", name: "Model One", description: "Fake" },
      { modelId: "m2", name: "Model Two" },
    ],
  },
  modes: {
    currentModeId: "default",
    availableModes: [
      { id: "default", name: "Default" },
      { id: "plan", name: "Plan" },
      { id: "yolo", name: "YOLO" },
    ],
  },
  configOptions: [effort("default")],
});

async function prompt(id, params) {
  const sid = params.sessionId;
  const words = params.prompt.map((part) => part.text).join("");
  if (words.includes("hang")) {
    update(sid, { sessionUpdate: "agent_message_chunk", content: text("Working") });
    await new Promise((resume) => {
      cancel = resume;
      setTimeout(resume, 30000);
    });
    cancel = null;
    return out({ id, result: { stopReason: "cancelled" } });
  }
  if (words.includes("permission")) {
    const answer = await ask("session/request_permission", {
      sessionId: sid,
      toolCall: { toolCallId: "w1", title: "Write notes.txt", kind: "edit", rawInput: { path: "notes.txt" } },
      options: [
        { optionId: "yes-once", name: "Allow", kind: "allow_once" },
        { optionId: "yes-always", name: "Always allow", kind: "allow_always" },
        { optionId: "no-once", name: "Reject", kind: "reject_once" },
      ],
    });
    const picked = answer.result?.outcome?.optionId ?? "cancelled";
    update(sid, { sessionUpdate: "agent_message_chunk", content: text(picked.startsWith("yes") ? "allowed" : "denied") });
    return out({ id, result: { stopReason: "end_turn" } });
  }
  update(sid, { sessionUpdate: "agent_thought_chunk", content: text("Thinking it over") });
  update(sid, { sessionUpdate: "agent_message_chunk", content: text("Hello ") });
  update(sid, {
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "Read notes.txt",
    kind: "read",
    status: "pending",
    rawInput: { path: "notes.txt" },
  });
  update(sid, {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
    content: [{ type: "content", content: text("file body") }],
  });
  update(sid, {
    sessionUpdate: "plan",
    entries: [
      { content: "Read the notes", priority: "high", status: "completed" },
      { content: "Answer", priority: "high", status: "in_progress" },
    ],
  });
  update(sid, { sessionUpdate: "usage_update", used: 1234, size: 200000 });
  await ask("fs/read_text_file", { sessionId: sid, path: "notes.txt" });
  update(sid, { sessionUpdate: "agent_message_chunk", content: text("done.") });
  out({ id, result: { stopReason: "end_turn", usage: { inputTokens: 1000, cachedReadTokens: 200, outputTokens: 50 } } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  appendFileSync(log, line + "\n");
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message;
  if (method === undefined) {
    const resolve = waiting.get(id);
    waiting.delete(id);
    resolve?.(message);
    return;
  }
  switch (method) {
    case "initialize":
      return out({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
          authMethods: [{ id: "fake-login", name: "Log in", description: "Run `fake login` in the terminal" }],
          agentInfo: { name: "fake", version: "9.9.9" },
        },
      });
    case "session/new":
      if (process.env.FAKE_ACP_AUTH) return out({ id, error: { code: -32000, message: "Authentication required" } });
      return out({ id, result: { sessionId: `fake-session-${++sessions}`, ...session() } });
    case "session/load":
      update(params.sessionId, { sessionUpdate: "user_message_chunk", content: text("old question") });
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: text("OLD HISTORY") });
      return out({ id, result: session() });
    case "session/set_model":
    case "session/set_mode":
    case "session/close":
      return out({ id, result: {} });
    case "session/set_config_option":
      return out({ id, result: { configOptions: [effort(params.value)] } });
    case "session/prompt":
      prompt(id, params);
      return;
    case "session/cancel":
      cancel?.();
      return;
    default:
      if (id !== undefined) out({ id, error: { code: -32601, message: "Method not found" } });
  }
});
