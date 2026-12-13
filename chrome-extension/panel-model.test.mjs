// node chrome-extension/panel-model.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { ago, forgetTask, pageFor, rememberTask, RECENT_MAX, splitPage, stepOf } from "./panel-model.js";

test("a task goes to the top of the recent list once", () => {
  let recent = rememberTask([], { id: "a", title: "Book a table", updatedMs: 1 });
  recent = rememberTask(recent, { id: "b", title: "Find flights", updatedMs: 2 });
  recent = rememberTask(recent, { id: "a", title: "Book a table for 4", updatedMs: 3 });
  assert.deepEqual(recent.map((item) => [item.id, item.title]), [["a", "Book a table for 4"], ["b", "Find flights"]]);
  assert.equal(recent[0].scope, "global");
  assert.deepEqual(forgetTask(recent, "a").map((item) => item.id), ["b"]);
  for (let i = 0; i < 30; i++) recent = rememberTask(recent, { id: `t${i}`, updatedMs: i });
  assert.equal(recent.length, RECENT_MAX);
});

test("how long ago reads short", () => {
  const now = 10 * 24 * 3600000;
  assert.equal(ago(now - 20000, now), "just now");
  assert.equal(ago(now - 5 * 60000, now), "5m");
  assert.equal(ago(now - 3 * 3600000, now), "3h");
  assert.equal(ago(now - 2 * 24 * 3600000, now), "2d");
});

test("only a web page can ride along with a message", () => {
  assert.deepEqual(pageFor({ url: "https://mail.google.com/mail/u/0/", title: "Inbox (148)" }), {
    url: "https://mail.google.com/mail/u/0/",
    title: "Inbox (148)",
  });
  assert.equal(pageFor({ url: "https://example.com/a", title: "" }).title, "example.com");
  assert.equal(pageFor({ url: "chrome://extensions/" }), null);
  assert.equal(pageFor({ url: "https://chromewebstore.google.com/detail/x" }), null);
  assert.equal(pageFor({ url: "https://chrome.google.com/webstore/devconsole" }), null);
  assert.equal(pageFor(undefined), null);
});

test("the page line the app adds splits back off the message", () => {
  const sent = 'Summarize this\n\n(Sent from my Chrome while on "Inbox (148)" https://mail.google.com/ - open it with target chrome to work on it.)';
  assert.deepEqual(splitPage(sent), { text: "Summarize this", page: { title: "Inbox (148)", url: "https://mail.google.com/" } });
  assert.deepEqual(splitPage("Plain words"), { text: "Plain words", page: null });
});

test("work rows use the app's labels", () => {
  assert.deepEqual(stepOf({ kind: "tool", label: "Clicking Save", status: "running" }), {
    kind: "step",
    label: "Clicking Save",
    status: "running",
  });
  assert.equal(stepOf({ kind: "group", label: "Read 3 files", items: [{}, {}, {}] }).count, 3);
  assert.equal(stepOf({ kind: "thinking", startedMs: 1000, endedMs: 4200 }).label, "Thought for 3s");
  assert.equal(stepOf({ kind: "thinking", startedMs: 1000, endedMs: null }).status, "running");
  assert.equal(stepOf({ kind: "subagent", description: "Check prices", status: "error" }).status, "error");
  assert.deepEqual(stepOf({ kind: "text", text: "Done." }), { kind: "text", text: "Done." });
  assert.equal(stepOf({ kind: "mystery" }), null);
});
