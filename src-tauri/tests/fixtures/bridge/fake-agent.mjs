// A stand-in coding agent for the Bridge tests (src/bridge/mod.rs).
//   node fake-agent.mjs <fixture.jsonl> <stdin-log> [hang] [agent args...]
// Like the real agent it stays up between turns: every user message replays
// the fixture. Its arguments go to the log as one "ARGS [...]" line, then
// every stdin line is appended. Control requests are answered at once
// (initialize with one model); an interrupt ends the turn in progress. After
// a permission request it waits for the answer. With "hang" it waits 30 s
// after the first line, as a long turn would.
import { appendFileSync, readFileSync } from "node:fs";
import readline from "node:readline";

const [fixture, log, mode] = process.argv.slice(2);
appendFileSync(log, `ARGS ${JSON.stringify(process.argv.slice(5))}\n`);
appendFileSync(log, `ENV ${process.env.CLAUDE_CONFIG_DIR ?? ""}\n`);
const lines = readFileSync(fixture, "utf8").split(/\r?\n/).filter(Boolean);
const out = (value) => process.stdout.write((typeof value === "string" ? value : JSON.stringify(value)) + "\n");

const inbox = [];
let wake = null;
let ended = false;
let interrupted = false;
let cancelHang = null;
const deliver = (message) => {
  if (wake) {
    const resume = wake;
    wake = null;
    resume(message);
  } else inbox.push(message);
};
const next = () =>
  inbox.length ? Promise.resolve(inbox.shift()) : ended ? Promise.resolve(null) : new Promise((resume) => (wake = resume));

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
    if (message.type === "control_request") {
      const subtype = message.request?.subtype;
      const response =
        subtype === "initialize"
          ? {
              models: [
                {
                  value: "opus",
                  displayName: "Opus",
                  description: "Fake",
                  supportsEffort: true,
                  supportedEffortLevels: ["low", "high"],
                  supportsFastMode: true,
                },
              ],
            }
          : subtype === "get_usage"
            ? {
                rate_limits_available: true,
                rate_limits: {
                  five_hour: { utilization: 5, resets_at: "2026-11-30T06:40:00.128152+00:00" },
                  seven_day: { utilization: 14, resets_at: "2026-12-04T04:00:00.128173+00:00" },
                },
              }
            : {};
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
      if (subtype === "interrupt") {
        interrupted = true;
        cancelHang?.();
      }
      return;
    }
    deliver(message);
  })
  .on("close", () => {
    ended = true;
    if (wake) deliver(null);
  });

for (;;) {
  const message = await next();
  if (!message) break;
  if (message.type !== "user") continue;
  interrupted = false;
  for (const [index, line] of lines.entries()) {
    if (interrupted) break;
    out(line);
    if (mode === "hang" && index === 0) {
      await new Promise((resume) => {
        cancelHang = resume;
        setTimeout(resume, 30000);
      });
      cancelHang = null;
    }
    if (interrupted) break;
    if (line.includes('"control_request"') && !(await next())) break;
  }
  if (interrupted) out({ type: "result", subtype: "error_during_execution", is_error: true, result: "", session_id: "fake" });
}
