// A web search row's site logos: node --test src/components/site-icons.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { resultHosts } from "./site-icons.ts";

const detail = (urls) => JSON.stringify({ ok: true, query: "q", results: urls.map((url) => ({ title: "t", url, snippet: "s" })) }, null, 2);

test("the sites come in result order, once each, without www", () => {
  const hosts = resultHosts(
    detail(["https://www.github.com/tauri-apps/tauri", "https://v2.tauri.app/develop/", "https://github.com/other", "https://docs.rs/tauri"])
  );
  assert.deepEqual(hosts, ["github.com", "v2.tauri.app", "docs.rs"]);
});

test("no more than the limit, and three by default", () => {
  const urls = ["https://a.com", "https://b.com", "https://c.com", "https://d.com"];
  assert.equal(resultHosts(detail(urls)).length, 3);
  assert.deepEqual(resultHosts(detail(urls), 2), ["a.com", "b.com"]);
});

test("a result cut short still gives the sites it had room for", () => {
  const cut = detail(["https://a.com/x", "https://b.com/y"]).slice(0, -40) + "\n... (truncated)";
  assert.deepEqual(resultHosts(cut), ["a.com"]);
});

test("nothing for a search still running, failed, or with no web links", () => {
  assert.deepEqual(resultHosts(undefined), []);
  assert.deepEqual(resultHosts("not json"), []);
  assert.deepEqual(resultHosts(detail(["file:///C:/x.txt", "javascript:alert(1)"])), []);
});
