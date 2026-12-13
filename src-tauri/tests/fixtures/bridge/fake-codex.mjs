// A stand-in for `codex app-server` in the Bridge tests (src/bridge/codex.rs).
//   node fake-codex.mjs <stdin-log> <mode> [agent args...]
// Speaks newline-delimited JSON-RPC like the real one and stays up between
// turns. Its arguments go to the log as one "ARGS [...]" line, then every
// stdin line is appended. Modes: "-" (plain turns), "hang" (the first turn
// waits for turn/interrupt), "perm" (each turn asks before its command),
// "signed-out" (no account). Resuming "thread-gone" fails; any other resume
// first replays a line of old history, as a loaded thread might.
import { appendFileSync } from "node:fs";
import readline from "node:readline";

const [log, mode] = process.argv.slice(2);
appendFileSync(log, `ARGS ${JSON.stringify(process.argv.slice(4))}\n`);
const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const answer = (id, result) => out({ id, result });
const notify = (method, params) => out({ method, params });

const effort = (reasoningEffort) => ({ reasoningEffort, description: "" });
const models = [
  { id: "gpt-other", model: "gpt-other", displayName: "GPT Other", description: "Second", hidden: false,
    supportedReasoningEfforts: [effort("low")], defaultReasoningEffort: "low", isDefault: false },
  { id: "gpt-fake", model: "gpt-fake", displayName: "GPT Fake", description: "Fake default", hidden: false,
    supportedReasoningEfforts: [effort("low"), effort("high")], defaultReasoningEffort: "low", isDefault: true },
  { id: "gpt-third", model: "gpt-third", displayName: "GPT Third", description: "", hidden: false,
    supportedReasoningEfforts: [], defaultReasoningEffort: "medium", isDefault: false },
];

// Things a turn waits for: "interrupt", or "reply:<id>" (an approval answer).
const waiters = new Map();
const until = (key, ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiters.delete(key);
      resolve(null);
    }, ms);
    waiters.set(key, (value) => {
      clearTimeout(timer);
      waiters.delete(key);
      resolve(value ?? true);
    });
  });

let turns = 0;
async function runTurn(id, params) {
  turns += 1;
  const threadId = params.threadId;
  const turnId = `turn-${turns}`;
  const turn = (status) => ({ id: turnId, status, items: [], error: null });
  answer(id, { turn: turn("inProgress") });
  notify("turn/started", { threadId, turn: turn("inProgress") });
  if (mode === "hang" && turns === 1) {
    const stopped = await until("interrupt", 30000);
    notify("turn/completed", { threadId, turn: turn(stopped ? "interrupted" : "completed") });
    return;
  }
  notify("item/reasoning/summaryTextDelta", { threadId, turnId, itemId: "r1", delta: "Thinking it over.", summaryIndex: 0 });
  notify("item/agentMessage/delta", { threadId, turnId, itemId: "m1", delta: "Listing files. " });
  const command = { type: "commandExecution", id: "c1", command: "ls", cwd: "/project", status: "inProgress", aggregatedOutput: null, exitCode: null };
  notify("item/started", { threadId, turnId, item: command, startedAtMs: 0 });
  let ran = true;
  if (mode === "perm") {
    out({ id: 77, method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId: "c1", command: "ls", cwd: "/project", reason: null } });
    const reply = await until("reply:77", 30000);
    ran = ["accept", "acceptForSession"].includes(reply?.result?.decision);
  }
  const done = ran ? { ...command, status: "completed", aggregatedOutput: "notes.txt\n", exitCode: 0 } : { ...command, status: "declined" };
  notify("item/completed", { threadId, turnId, item: done, completedAtMs: 0 });
  const last = { totalTokens: 1500, inputTokens: 1400, cachedInputTokens: 1000, cacheWriteInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 20 };
  const total = { ...last, totalTokens: 1500 * turns };
  notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total, last, modelContextWindow: 272000 } });
  notify("item/agentMessage/delta", { threadId, turnId, itemId: "m2", delta: "Done." });
  notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: "m2", text: "Done.", phase: null }, completedAtMs: 0 });
  notify("turn/completed", { threadId, turn: turn("completed") });
}

readline
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    appendFileSync(log, line + "\n");
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params = {} } = message;
    if (method === undefined) {
      waiters.get(`reply:${id}`)?.(message);
      return;
    }
    switch (method) {
      case "initialize":
        return answer(id, { userAgent: "fake_codex/0.172.0 (Test; x86_64) fake", codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "linux" });
      case "initialized":
        return;
      case "account/read":
        return answer(
          id,
          mode === "signed-out"
            ? { account: null, requiresOpenaiAuth: true }
            : { account: { type: "chatgpt", email: "someone@example.com", planType: "plus", workspaceName: null }, requiresOpenaiAuth: true },
        );
      case "account/rateLimits/read":
        return answer(id, {
          rateLimits: { primary: { usedPercent: 3, windowDurationMins: 43200, resetsAt: 1798013114 }, secondary: null, planType: "free" },
          rateLimitResetCredits: { availableCount: 0, credits: [] },
        });
      case "model/list":
        return answer(id, params.cursor ? { data: models.slice(2), nextCursor: null } : { data: models.slice(0, 2), nextCursor: "page-2" });
      case "thread/start":
        notify("thread/started", { thread: { id: "thread-new" } });
        return answer(id, { thread: { id: "thread-new" }, model: params.model ?? "gpt-fake" });
      case "thread/resume":
        if (params.threadId === "thread-gone") return out({ id, error: { code: -32600, message: "no rollout found for thread id thread-gone" } });
        notify("item/agentMessage/delta", { threadId: params.threadId, turnId: "old", itemId: "old-1", delta: "OLD HISTORY" });
        return answer(id, { thread: { id: params.threadId }, model: "gpt-fake" });
      case "turn/start":
        return void runTurn(id, params);
      case "turn/interrupt":
        answer(id, {});
        waiters.get("interrupt")?.();
        return;
      default:
        return out({ id, error: { code: -32601, message: `unknown method ${method}` } });
    }
  })
  .on("close", () => process.exit(0));
