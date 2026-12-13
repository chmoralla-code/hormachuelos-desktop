// Run with: node --test chrome-extension/store/publish.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { parseArgs, release, urls } from "./publish.mjs";

const ENV = {
  CWS_PUBLISHER_ID: "pub1",
  CWS_CLIENT_ID: "cid",
  CWS_CLIENT_SECRET: "secret",
  CWS_REFRESH_TOKEN: "refresh",
};
const noWait = async () => {};

/** A stand-in for Google's token endpoint and the store, recording what it was asked. */
async function fakeStore({ states = ["UPLOAD_IN_PROGRESS"], statuses = ["IN_PROGRESS", "SUCCEEDED"], publishFails = false } = {}) {
  const calls = [];
  let statusIndex = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.url === "/token") return reply(200, { access_token: "TOKEN", expires_in: 3600 });
      if (req.url.endsWith(":upload")) return reply(200, { uploadState: states[0], crxVersion: "9.9.9" });
      if (req.url.endsWith(":fetchStatus")) return reply(200, { lastAsyncUploadState: statuses[Math.min(statusIndex++, statuses.length - 1)] });
      if (req.url.endsWith(":publish")) return publishFails ? reply(400, { error: "no" }) : reply(200, { state: "PENDING_REVIEW" });
      reply(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, base, close: () => server.close() };
}

test("the three calls name the publisher and the item", () => {
  const where = urls("pub1", "item1", "https://x.test");
  assert.equal(where.upload, "https://x.test/upload/v2/publishers/pub1/items/item1:upload");
  assert.equal(where.status, "https://x.test/v2/publishers/pub1/items/item1:fetchStatus");
  assert.equal(where.publish, "https://x.test/v2/publishers/pub1/items/item1:publish");
  assert.deepEqual(parseArgs(["--dry-run"]), { uploadOnly: false, dryRun: true });
  assert.deepEqual(parseArgs(["--upload-only"]), { uploadOnly: true, dryRun: false });
});

test("a missing credential names what to set and calls nothing", async () => {
  await assert.rejects(
    release({ env: { CWS_CLIENT_ID: "x" }, zip: Buffer.from("z"), fetchImpl: () => assert.fail("no call") }),
    /CWS_PUBLISHER_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN/,
  );
});

test("a dry run checks the setup and calls nothing", async () => {
  const lines = [];
  const result = await release({
    env: ENV,
    flags: { dryRun: true },
    zip: Buffer.from("zip"),
    fetchImpl: () => assert.fail("no call"),
    log: (line) => lines.push(line),
  });
  assert.equal(result.dryRun, true);
  assert.match(lines.join("\n"), /3 bytes/);
});

test("uploads the zip, waits for processing, then submits for review", async () => {
  const store = await fakeStore();
  try {
    const zip = Buffer.from("PK-pretend-zip-bytes");
    const lines = [];
    const result = await release({
      env: { ...ENV, CWS_API_BASE: store.base, CWS_TOKEN_URL: `${store.base}/token` },
      zip,
      wait: noWait,
      log: (line) => lines.push(line),
    });
    assert.equal(result.published.state, "PENDING_REVIEW");
    const [token, upload, status1, status2, publish] = store.calls;
    assert.match(token.body.toString(), /grant_type=refresh_token/);
    assert.match(token.body.toString(), /refresh_token=refresh/);
    assert.equal(upload.auth, "Bearer TOKEN");
    assert.deepEqual(upload.body, zip, "the zip goes up as the raw body");
    assert.equal(upload.url, "/upload/v2/publishers/pub1/items/diamkehnddfpdnoanahhhffojpjobipg:upload");
    assert.equal(status1.method, "GET");
    assert.equal(status2.method, "GET");
    assert.equal(publish.method, "POST");
    assert.equal(publish.auth, "Bearer TOKEN");
    assert.ok(!lines.join("\n").includes("secret") && !lines.join("\n").includes("TOKEN"), "no secret is logged");
  } finally {
    store.close();
  }
});

test("upload-only stops at the draft", async () => {
  const store = await fakeStore({ states: ["SUCCEEDED"] });
  try {
    const result = await release({
      env: { ...ENV, CWS_API_BASE: store.base, CWS_TOKEN_URL: `${store.base}/token` },
      flags: { uploadOnly: true },
      zip: Buffer.from("z"),
      wait: noWait,
    });
    assert.equal(result.uploaded, true);
    assert.ok(!store.calls.some((call) => call.url.endsWith(":publish")), "nothing is submitted");
  } finally {
    store.close();
  }
});

test("a rejected upload says to check the version", async () => {
  const store = await fakeStore({ states: ["FAILED"] });
  try {
    await assert.rejects(
      release({ env: { ...ENV, CWS_API_BASE: store.base, CWS_TOKEN_URL: `${store.base}/token` }, zip: Buffer.from("z"), wait: noWait }),
      /version in manifest\.json/,
    );
    assert.ok(!store.calls.some((call) => call.url.endsWith(":publish")), "a failed upload is never submitted");
  } finally {
    store.close();
  }
});

test("a store error shows its answer", async () => {
  const store = await fakeStore({ states: ["SUCCEEDED"], publishFails: true });
  try {
    await assert.rejects(
      release({ env: { ...ENV, CWS_API_BASE: store.base, CWS_TOKEN_URL: `${store.base}/token` }, zip: Buffer.from("z"), wait: noWait }),
      /Submitting for review failed \(HTTP 400\)/,
    );
  } finally {
    store.close();
  }
});
