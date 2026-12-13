// node --test chrome-extension/problems.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { problemFrom, problemLog } from "./problems.js";

test("an uncaught error is a problem with its place", () => {
  const problem = problemFrom("Runtime.exceptionThrown", {
    exceptionDetails: {
      text: "Uncaught",
      url: "https://site.test/app.js",
      lineNumber: 11,
      exception: { description: "TypeError: save is not a function\n    at HTMLButtonElement.<anonymous> (app.js:12:5)" },
    },
  });
  assert.deepEqual(problem, {
    kind: "error",
    text: "Uncaught TypeError: save is not a function",
    at: "https://site.test/app.js:12",
  });
});

test("console.error is a problem; console.log is not", () => {
  const call = (type) => ({
    type,
    args: [
      { type: "string", value: "Save failed:" },
      { type: "object", description: "Error: 500\n    at save (app.js:3:9)" },
    ],
    stackTrace: { callFrames: [{ url: "https://site.test/app.js", lineNumber: 2 }] },
  });
  assert.deepEqual(problemFrom("Runtime.consoleAPICalled", call("error")), {
    kind: "error",
    text: "Save failed: Error: 500",
    at: "https://site.test/app.js:3",
  });
  assert.equal(problemFrom("Runtime.consoleAPICalled", call("log")), null);
  assert.equal(problemFrom("Runtime.consoleAPICalled", call("warning")), null);
});

test("a failed request is a problem with its address", () => {
  const entry = (text, url, source = "network", level = "error") => ({ entry: { source, level, text, url } });
  assert.deepEqual(
    problemFrom(
      "Log.entryAdded",
      entry("Failed to load resource: the server responded with a status of 500 ()", "https://site.test/api/save"),
    ),
    {
      kind: "request",
      text: "Failed to load resource: the server responded with a status of 500 ()",
      url: "https://site.test/api/save",
    },
  );
  // The browser's own complaints (a blocked script, a CORS refusal) are errors, not requests.
  assert.equal(problemFrom("Log.entryAdded", entry("Refused to load the script", "https://site.test/", "security")).kind, "error");
  // A warning is not a problem.
  assert.equal(problemFrom("Log.entryAdded", entry("Slow network", "https://site.test/", "network", "warning")), null);
});

test("what the user's own extensions cause is not the site's problem", () => {
  // An ad blocker stopping a request.
  assert.equal(
    problemFrom("Log.entryAdded", {
      entry: { source: "network", level: "error", text: "Failed to load resource: net::ERR_BLOCKED_BY_CLIENT", url: "https://ads.test/a.js" },
    }),
    null,
  );
  // Another extension's script throwing in the page.
  assert.equal(
    problemFrom("Runtime.exceptionThrown", {
      exceptionDetails: { text: "Uncaught", url: "chrome-extension://abc/content.js", lineNumber: 1, exception: { description: "Error: x" } },
    }),
    null,
  );
  assert.equal(problemFrom("Page.frameNavigated", {}), null);
});

test("long text and addresses are cut", () => {
  const problem = problemFrom("Log.entryAdded", {
    entry: { source: "network", level: "error", text: "x".repeat(900), url: `https://site.test/?q=${"y".repeat(900)}` },
  });
  assert.equal(problem.text.length, 300);
  assert.equal(problem.url.length, 200);
});

test("the log reports each problem once with a count, then starts again", () => {
  const log = problemLog();
  assert.equal(log.take(), null);
  const failed = { kind: "request", text: "Failed to load resource: 404", url: "https://site.test/a.png" };
  log.add(failed);
  log.add({ ...failed });
  log.add({ kind: "error", text: "Uncaught Error: boom", at: "https://site.test/app.js:1" });
  assert.deepEqual(log.take(), {
    problems: [
      { ...failed, count: 2 },
      { kind: "error", text: "Uncaught Error: boom", at: "https://site.test/app.js:1" },
    ],
  });
  assert.equal(log.take(), null);
});

test("a flood is capped and says how many were left out", () => {
  const log = problemLog(3);
  for (let i = 0; i < 5; i++) log.add({ kind: "error", text: `error ${i}` });
  const report = log.take();
  assert.equal(report.problems.length, 3);
  assert.equal(report.problemsLeftOut, 2);
});
