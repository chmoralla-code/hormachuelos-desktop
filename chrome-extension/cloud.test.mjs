// node --test chrome-extension/cloud.test.mjs
//
// The real cloud.js and the real vendored Supabase client, against a fake
// Realtime server. Start-up raises several auth events at once; joins running
// side by side bound the same channel again and one command from the app ran
// once per binding, so a typed word went into a field two or three times.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cut, loadIdentity, makeSealer } from "./relay-crypto.js";

const USER = "11111111-2222-3333-4444-555555555555";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base64url = (object) => Buffer.from(JSON.stringify(object)).toString("base64url");

// The client's heartbeat and disconnect timers (25 s and more) belong to a live
// worker: left holding the process, the test would sit a minute after it passed.
const startTimer = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...rest) => {
  const timer = startTimer(callback, ms, ...rest);
  if (ms >= 5000) timer.unref();
  return timer;
};

// chrome.storage, answering a few milliseconds late the way Chrome's does: with no
// delay the joins happen to run one after the other and the race never shows.
const store = {};
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        await sleep(4);
        return key in store ? { [key]: store[key] } : {};
      },
      async set(object) {
        await sleep(4);
        Object.assign(store, object);
      },
      async remove(key) {
        delete store[key];
      },
    },
  },
  runtime: { async getPlatformInfo() { return {}; } },
  tabs: { async create() { return {}; } },
};

const sockets = [];
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  constructor() {
    this.readyState = 0;
    this.listeners = new Map();
    sockets.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.dispatch("open", {});
    }, 5);
  }
  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
  }
  dispatch(type, event) {
    this["on" + type]?.(event);
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  // The server's side: every join and heartbeat is accepted.
  send(data) {
    const [joinRef, ref, topic, event] = JSON.parse(data);
    if (event === "phx_join") this.emit([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]);
    else if (event === "heartbeat") this.emit([null, ref, "phoenix", "phx_reply", { status: "ok", response: {} }]);
  }
  emit(frame) {
    setTimeout(() => this.dispatch("message", { data: JSON.stringify(frame) }), 1);
  }
  close() {
    this.readyState = 3;
    this.dispatch("close", { code: 1000, reason: "" });
  }
}
globalThis.WebSocket = FakeSocket;

test("one command from the app reaches the extension once, though start-up raced", async () => {
  // A stored login that has run out: start-up refreshes it, which is the busiest case.
  const exp = Math.floor(Date.now() / 1000) + 86400;
  const user = { id: USER, aud: "authenticated", role: "authenticated", email: "t@example.com", app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  const token = (tail) => `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url({ sub: USER, role: "authenticated", aud: "authenticated", exp })}.${tail}`;
  globalThis.fetch = async (url) =>
    new Response(
      String(url).includes("/auth/v1/token")
        ? JSON.stringify({ access_token: token("fresh"), token_type: "bearer", expires_in: 86400, expires_at: exp, refresh_token: "r2", user })
        : "{}",
      { status: 200, headers: { "content-type": "application/json" } },
    );
  store["hormachuelos-account"] = JSON.stringify({
    access_token: token("old"),
    token_type: "bearer",
    expires_in: 86400,
    expires_at: Math.floor(Date.now() / 1000) - 600,
    refresh_token: "r1",
    user,
  });

  let extensionPair;
  const extension = await loadIdentity(null, (pair) => (extensionPair = pair));
  store["relay-key"] = extensionPair;
  const app = await loadIdentity(null, () => {});
  store[`relay-trusted-${USER}`] = [app.pub];

  const cloud = await import("./cloud.js");
  let ran = 0;
  await cloud.startCloud({ onFrame: () => void (ran += 1), onChange() {} });
  await sleep(500);

  const sealed = await makeSealer(app).seal(extension.pub, "chrome", { id: 1, session: "s", action: "type", args: { text: "HORMACHUELOS" } });
  const [piece] = cut(sealed, 120000);
  for (const socket of sockets) {
    socket.emit([null, null, `realtime:chrome-link-${USER}`, "broadcast", { type: "broadcast", event: "frame", payload: { to: "chrome", app: "app-1", from: app.pub, ...piece } }]);
  }
  await sleep(500);
  assert.equal(ran, 1, "one command must run once");
});
