// A stand-in Pi (`pi --mode rpc`) for the Bridge tests (src/bridge/pi.rs).
//   node fake-pi.mjs <stdin-log> [pi args...]
// Its arguments go to the log as one "ARGS [...]" line, then every stdin line
// is appended. It answers get_state (the session file is the `--session`
// value when given, else a new one), set_model, set_thinking_level, the model
// and level lists, and abort. A prompt runs one turn: thinking, words, a bash
// tool call, more words, usage, then agent_settled. A prompt with
// "permission" asks an extension confirm before the tool runs and waits for
// the answer; one with "hang" waits until abort. Like Pi it reads stdin as
// LF-separated records, not with readline.
import { appendFileSync } from "node:fs";

const [log, ...args] = process.argv.slice(2);
appendFileSync(log, `ARGS ${JSON.stringify(args)}\n`);
const at = args.indexOf("--session");
const sessionFile = at >= 0 ? args[at + 1] : `/tmp/fake-pi/${Date.now()}-${process.pid}.jsonl`;
let model = { provider: "fake", id: "fake-model", name: "Fake Model", reasoning: true, contextWindow: 200000 };
let level = "medium";

const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const respond = (command, data) =>
  out({ id: command.id, type: "response", command: command.type, success: true, ...(data === undefined ? {} : { data }) });
const usage = (input, output) => ({ input, output, cacheRead: 10, cacheWrite: 0, totalTokens: input + output + 10 });
const assistant = (content, stopReason, used) => ({
  role: "assistant",
  content,
  provider: model.provider,
  model: model.id,
  usage: used,
  stopReason,
});
const update = (type, delta) => out({ type: "message_update", assistantMessageEvent: { type, contentIndex: 0, delta } });

// Resolved by the next extension_ui_response, or by abort.
let waiting = null;
const wait = () => new Promise((resolve) => (waiting = resolve));
const wake = (value) => {
  const resolve = waiting;
  waiting = null;
  resolve?.(value);
};

async function turn(command) {
  respond(command, { disposition: "started" });
  out({ type: "agent_start" });
  out({ type: "turn_start" });
  out({ type: "message_start", message: { role: "user", content: command.message } });
  out({ type: "message_end", message: { role: "user", content: command.message } });
  out({ type: "message_start", message: assistant([], "pending", usage(0, 0)) });
  if (command.message.includes("hang")) {
    update("text_delta", "Working");
    await wait();
    out({ type: "message_end", message: assistant([{ type: "text", text: "Working" }], "aborted", usage(50, 1)) });
    out({ type: "agent_end", messages: [] });
    out({ type: "agent_settled", aborted: true });
    return;
  }
  update("thinking_delta", "Let me look.");
  update("text_delta", "I will list the files.");
  const call = { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } };
  out({
    type: "message_end",
    message: assistant([{ type: "text", text: "I will list the files." }, call], "toolUse", usage(100, 20)),
  });
  let ok = true;
  if (command.message.includes("permission")) {
    out({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Allow bash?", message: "ls" });
    const answer = await wait();
    ok = answer?.confirmed === true;
  }
  out({ type: "tool_execution_start", toolCallId: "call-1", toolName: "bash", args: { command: "ls" } });
  out({
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "bash",
    result: { content: [{ type: "text", text: ok ? "notes.txt\nREADME.md" : "Blocked by the user" }] },
    isError: !ok,
  });
  out({ type: "message_start", message: assistant([], "pending", usage(0, 0)) });
  update("text_delta", "Done: two files.");
  out({ type: "message_end", message: assistant([{ type: "text", text: "Done: two files." }], "stop", usage(150, 30)) });
  out({ type: "turn_end" });
  out({ type: "agent_end", messages: [] });
  out({ type: "agent_settled", aborted: false });
}

function handle(line) {
  appendFileSync(log, line + "\n");
  let command;
  try {
    command = JSON.parse(line);
  } catch {
    return;
  }
  switch (command.type) {
    case "get_state":
      return respond(command, { model, thinkingLevel: level, sessionId: "fake-session", sessionFile, isStreaming: false });
    case "set_model":
      model = { ...model, provider: command.provider, id: command.modelId, contextWindow: 400000 };
      return respond(command, model);
    case "set_thinking_level":
      level = command.level;
      return respond(command);
    case "get_available_models":
      return respond(command, {
        models: [
          model,
          {
            provider: "other",
            id: "deep/model-2",
            name: "Deep Model 2",
            reasoning: true,
            contextWindow: 400000,
            thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", max: "max" },
          },
        ],
      });
    case "get_available_thinking_levels":
      return respond(command, { levels: ["low", "medium", "high"] });
    case "prompt":
      turn(command);
      return;
    case "abort":
      wake({ aborted: true });
      // Pi answers once it is idle: after the run settles.
      setTimeout(() => respond(command), 20);
      return;
    case "extension_ui_response":
      wake(command);
      return;
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
    const line = buffer.slice(0, end).replace(/\r$/, "");
    buffer = buffer.slice(end + 1);
    if (line) handle(line);
  }
});
process.stdin.on("end", () => process.exit(0));
