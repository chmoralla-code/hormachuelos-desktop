// The extension's HORMACHUELOS account and its cloud link to the app.
//
// Signing in works as it does in the app: the extension asks device-token for
// a code, opens hormachuelos.com/authorize.html with it, and the account owner
// approves it there. The session that comes back is kept in chrome.storage.
//
// Signed in, the worker joins the account's private Realtime channel
// "chrome-link-<user id>". The account alone is not trusted: every session of
// it can join that channel, so the extension and an app are paired once by the
// person (the same six-digit code on both screens), and only paired keys are
// heard. Every message is sealed end to end (relay-crypto.js). The app does
// the same on its side (src/chrome-relay.ts).

import { createClient } from "./vendor/supabase.js";
import { cut, loadIdentity, makeJoiner, makeSealer, pairCode } from "./relay-crypto.js";

const SUPABASE_URL = "https://harkwgkotfovpsctoxuy.supabase.co";
const SUPABASE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";
const DEVICE_URL = `${SUPABASE_URL}/functions/v1/device-token`;
const AUTHORIZE_URL = "https://hormachuelos.com/authorize.html?code=";
/** Characters per channel message: well under Realtime's payload cap. */
const PIECE = 120000;
const MACHINE_KEY = "hormachuelos-machine";
const IDENTITY_KEY = "relay-key";
const trustedKey = (user) => `relay-trusted-${user}`;

const storage = {
  getItem: async (key) => (await chrome.storage.local.get(key))[key] ?? null,
  setItem: (key, value) => chrome.storage.local.set({ [key]: value }),
  removeItem: (key) => chrome.storage.local.remove(key),
};

const client = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { storage, storageKey: "hormachuelos-account", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

let hooks = { onFrame: () => {}, onChange: () => {} };
let identity = null;
let sealer = null;
let channel = null;
let userId = null;
let email = null;
/** App keys this person paired, for the signed-in account. */
let trusted = new Set();
/** Apps on the channel now: {app, pub, name, trusts, at}. */
let apps = [];
/** The six digits for each app key on the channel. */
const codes = new Map();
/** A sign-in waiting for its approval: {code, cancelled}. */
let signing = null;
let lastError = "";
const joiner = makeJoiner();
const presenceKey = `chrome-${crypto.randomUUID()}`;

function changed() {
  try {
    hooks.onChange();
  } catch {
    // A panel that went away is not the account's problem.
  }
}

/** An app this extension trusts and that trusts this extension back. */
function paired(entry) {
  return trusted.has(entry.pub) && entry.trusts.includes(identity?.pub);
}

function newest(list) {
  return list.reduce((best, entry) => (!best || entry.at > best.at ? entry : best), null);
}

/** What the side panel shows about the account, and a pairing waiting on the person. */
export function account() {
  if (signing) return { state: "waiting", code: signing.code };
  if (!userId) return { state: "out", error: lastError };
  const out = { state: "in", email };
  if (!apps.some(paired)) {
    const candidate = newest(apps);
    if (candidate && codes.has(candidate.pub)) {
      out.pair = {
        pub: candidate.pub,
        name: candidate.name || "your PC",
        code: codes.get(candidate.pub),
        step: trusted.has(candidate.pub) ? "waiting" : "confirm",
      };
    }
  }
  return out;
}

/** Whether a paired app is on the channel to answer. */
export function appOnline() {
  return Boolean(channel) && apps.some(paired);
}

/** The paired app that hears panel messages: the one that joined last. */
function newestPaired() {
  return newest(apps.filter(paired));
}

/** Seal one message for a paired app and send it, in pieces when large. */
export function send(message, target = newestPaired()) {
  if (!channel || !target || !sealer || !trusted.has(target.pub)) return false;
  const on = channel;
  void sealer.seal(target.pub, "app", message).then((text) => {
    for (const piece of cut(text, PIECE)) {
      void on.send({ type: "broadcast", event: "frame", payload: { to: "app", app: target.app, from: identity.pub, ...piece } });
    }
  });
  return true;
}

async function receive(payload) {
  if (payload?.to !== "chrome" || typeof payload.from !== "string" || typeof payload.app !== "string") return;
  // Only a paired app is heard; anything else is not even joined up.
  if (!trusted.has(payload.from) || !sealer) return;
  const text = joiner.add({ ...payload, key: `${payload.from}:${payload.key}` });
  if (text === null) return;
  const message = await sealer.open(payload.from, "chrome", text);
  if (message === null) return;
  hooks.onFrame(message, { app: payload.app, pub: payload.from });
}

function leave() {
  if (channel) void client.removeChannel(channel);
  channel = null;
  apps = [];
  codes.clear();
  joiner.clear();
}

function track() {
  if (!channel || !identity) return;
  void channel.track({ kind: "chrome", pub: identity.pub, trusts: [...trusted], at: Date.now() });
}

async function readPresence(next) {
  apps = Object.values(next.presenceState())
    .flat()
    .filter((entry) => entry?.kind === "app" && typeof entry.app === "string" && typeof entry.pub === "string")
    .map((entry) => ({
      app: entry.app,
      pub: entry.pub,
      name: typeof entry.name === "string" ? entry.name.slice(0, 80) : "",
      trusts: Array.isArray(entry.trusts) ? entry.trusts.filter((key) => typeof key === "string") : [],
      at: Number(entry.at) || 0,
    }));
  for (const entry of apps) if (!codes.has(entry.pub)) codes.set(entry.pub, await pairCode(identity.pub, entry.pub));
  changed();
}

/**
 * One join at a time. Start-up raises several auth events together (the stored
 * session, its refresh, and startCloud's own look), and joins running side by
 * side each bound the same channel again: a command then ran once per binding,
 * so one typed word went into a field two or three times.
 */
let applying = Promise.resolve();
function apply(session) {
  const turn = applying.then(() => applyNow(session));
  applying = turn.catch(() => {});
  return turn;
}

async function applyNow(session) {
  const id = session?.user?.id ?? null;
  email = session?.user?.email ?? null;
  if (id === userId && (channel || !id)) {
    changed();
    return;
  }
  leave();
  userId = id;
  trusted = new Set();
  changed();
  if (!id) return;
  const stored = (await chrome.storage.local.get(trustedKey(id)))[trustedKey(id)];
  trusted = new Set(Array.isArray(stored) ? stored.filter((key) => typeof key === "string") : []);
  await client.realtime.setAuth(session.access_token);
  if (userId !== id) return;
  const next = client.channel(`chrome-link-${id}`, {
    config: { private: true, broadcast: { self: false }, presence: { key: presenceKey } },
  });
  channel = next;
  next
    .on("broadcast", { event: "frame" }, ({ payload }) => void receive(payload))
    .on("presence", { event: "sync" }, () => void readPresence(next))
    .subscribe((status) => {
      if (channel !== next) return;
      if (status === "SUBSCRIBED") track();
      else apps = [];
      changed();
    });
}

/** Start the account: this extension's key, the stored session, then every change to it. */
export async function startCloud(nextHooks) {
  hooks = { ...hooks, ...nextHooks };
  const stored = (await chrome.storage.local.get(IDENTITY_KEY))[IDENTITY_KEY];
  identity = await loadIdentity(stored, (pair) => chrome.storage.local.set({ [IDENTITY_KEY]: pair }));
  sealer = makeSealer(identity);
  client.auth.onAuthStateChange((_event, session) => {
    // Supabase's own calls must not run inside its callback; the next turn is free.
    setTimeout(() => void apply(session), 0);
  });
  const { data } = await client.auth.getSession();
  await apply(data.session);
}

/**
 * The person checked the code and paired this extension with that app: trust
 * its key, and ask the app to show the same code for its own yes.
 */
export async function pair(pub) {
  if (!userId || !channel || !apps.some((entry) => entry.pub === pub)) return;
  trusted.add(pub);
  await chrome.storage.local.set({ [trustedKey(userId)]: [...trusted] });
  track();
  const target = apps.find((entry) => entry.pub === pub);
  void channel.send({ type: "broadcast", event: "pair", payload: { to: "app", app: target.app, from: identity.pub } });
  changed();
}

async function machineId() {
  let id = (await chrome.storage.local.get(MACHINE_KEY))[MACHINE_KEY];
  if (typeof id !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = crypto.randomUUID();
    await chrome.storage.local.set({ [MACHINE_KEY]: id });
  }
  return id;
}

async function device(body) {
  const response = await fetch(DEVICE_URL, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof reply?.error === "string" && reply.error ? reply.error : `Sign-in failed (${response.status}).`);
  return reply;
}

/** Sign in: a code approved on hormachuelos.com, as the app does it. */
export async function signIn() {
  if (signing || userId) return;
  lastError = "";
  let started;
  try {
    started = await device({ action: "start", client_name: "Chrome extension", machine_id: await machineId() });
  } catch (error) {
    lastError = String(error?.message || error);
    changed();
    return;
  }
  const mine = { code: started.user_code, cancelled: false };
  signing = mine;
  changed();
  void chrome.tabs.create({ url: AUTHORIZE_URL + encodeURIComponent(started.user_code) });
  const every = Math.max(2, Number(started.interval) || 3) * 1000;
  const until = Date.now() + (Number(started.expires_in) || 1200) * 1000;
  try {
    while (!mine.cancelled && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, every));
      // An extension call each round keeps Chrome from stopping the idle worker mid-wait.
      await chrome.runtime.getPlatformInfo();
      if (mine.cancelled) break;
      let reply;
      try {
        reply = await device({ action: "poll", device_code: started.device_code });
      } catch {
        continue; // a hiccup: ask again on the next round
      }
      if (reply.status === "approved" && reply.session) {
        const { error } = await client.auth.setSession({
          access_token: reply.session.access_token,
          refresh_token: reply.session.refresh_token,
        });
        if (error) lastError = error.message;
        return;
      }
      if (reply.status === "denied") {
        lastError = "The sign-in was declined.";
        return;
      }
      if (reply.status === "expired" || reply.status === "consumed" || reply.status === "unknown") break;
    }
    if (!mine.cancelled) lastError = "The code ran out. Sign in again.";
  } finally {
    if (signing === mine) signing = null;
    changed();
  }
}

/** Stop waiting for a sign-in's approval. */
export function cancelSignIn() {
  if (!signing) return;
  signing.cancelled = true;
  signing = null;
  changed();
}

/** Sign this Chrome out and forget its pairings; the app and other devices stay signed in. */
export async function signOut() {
  cancelSignIn();
  if (userId) await chrome.storage.local.remove(trustedKey(userId));
  try {
    await client.auth.signOut({ scope: "local" });
  } catch {
    // Signing out must never fail loudly; the session is gone locally either way.
  }
  await apply(null);
}
