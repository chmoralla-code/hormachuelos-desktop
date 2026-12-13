// The cloud link to the Chrome extension.
//
// Chrome's native host joins the extension to this app on the PC, but it only
// runs while the extension's worker is awake, and that often failed. When the
// extension is signed in to the same account (the code approved on
// hormachuelos.com, like this app), both meet on the private Realtime channel
// "chrome-link-<user id>" (supabase/migrations/20261109150000_chrome_link_relay.sql).
//
// Every session of the account can join that channel, so the account alone is
// not trusted: this app and the extension are paired once by the person (the
// same six-digit code on both screens), only paired keys are heard, and every
// message is sealed end to end (chrome-extension/relay-crypto.js, shared with
// the extension). Without that, a stolen password would let another app drive
// this person's signed-in Chrome, or another extension send tasks to this PC.
//
// Rust prefers the native link and uses this one when it is the only one
// there (chrome.rs `chrome_cloud`): its frames come out as `chrome-cloud-send`
// events, and the extension's frames go back in through `chrome_cloud_frame`.

import { listen } from "@tauri-apps/api/event";
import type { RealtimeChannel, Session } from "@supabase/supabase-js";
import {
  cut,
  loadIdentity,
  makeJoiner,
  makeSealer,
  pairCode,
  type RelayIdentity,
  type Sealer,
  type StoredPair
} from "../chrome-extension/relay-crypto.js";
import { cloud, onAuthChange } from "./cloud";
import { confirmAction } from "./components/confirm";
import { api } from "./ipc";

/** Characters per channel message: well under Realtime's payload cap. */
const PIECE = 120_000;
const IDENTITY_KEY = "hormachuelos-relay-key";
const trustedKey = (user: string) => `hormachuelos-relay-trusted-${user}`;
/** This app run, so two PCs on one account each hear only their own replies. */
const INSTANCE = crypto.randomUUID();

interface ChromePeer {
  pub: string;
  trusts: string[];
  at: number;
}

let identity: RelayIdentity | null = null;
let sealer: Sealer | null = null;
let channel: RealtimeChannel | null = null;
let userId: string | null = null;
let trusted = new Set<string>();
let chromes: ChromePeer[] = [];
let chromeOnline = false;
let computerName = "";
/** Pairing asks already answered or on screen this run, by key. */
const asked = new Set<string>();
const joiner = makeJoiner();

function readJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked: the pairing lasts this run only */
  }
}

/** A Chrome this app trusts and that trusts this app back. */
function paired(peer: ChromePeer): boolean {
  return !!identity && trusted.has(peer.pub) && peer.trusts.includes(identity.pub);
}

function newestPaired(): ChromePeer | null {
  return chromes.filter(paired).reduce<ChromePeer | null>((best, peer) => (!best || peer.at > best.at ? peer : best), null);
}

function refreshOnline(): void {
  const next = Boolean(channel) && chromes.some(paired);
  if (next === chromeOnline) return;
  chromeOnline = next;
  void api.chromeCloud(next).catch(() => {});
}

function track(): void {
  if (!channel || !identity) return;
  void channel.track({ kind: "app", app: INSTANCE, pub: identity.pub, name: computerName, trusts: [...trusted], at: Date.now() });
}

function send(message: unknown): void {
  const target = newestPaired();
  const on = channel;
  if (!on || !target || !sealer || !identity) return;
  const from = identity.pub;
  void sealer.seal(target.pub, "chrome", message).then((text) => {
    for (const piece of cut(text, PIECE)) {
      void on.send({ type: "broadcast", event: "frame", payload: { to: "chrome", app: INSTANCE, from, ...piece } });
    }
  });
}

async function receive(payload: any): Promise<void> {
  if (payload?.to !== "app" || payload.app !== INSTANCE || typeof payload.from !== "string") return;
  // Only a paired Chrome is heard; anything else is not even joined up.
  if (!trusted.has(payload.from) || !sealer) return;
  const text = joiner.add({ ...payload, key: `${payload.from}:${payload.key}` });
  if (text === null) return;
  const message = await sealer.open(payload.from, "app", text);
  if (message === null) return;
  void api.chromeCloudFrame(message).catch(() => {});
}

/**
 * The extension asked to pair (its person clicked Pair there). Trust its key
 * only after the person sees the same code here and says yes.
 */
async function onPairAsk(payload: any): Promise<void> {
  if (payload?.to !== "app" || payload.app !== INSTANCE || typeof payload.from !== "string" || !identity) return;
  const pub: string = payload.from;
  if (trusted.has(pub) || asked.has(pub) || !chromes.some((peer) => peer.pub === pub)) return;
  asked.add(pub);
  const code = await pairCode(identity.pub, pub);
  const yes = await confirmAction({
    title: "Pair HORMACHUELOS in Chrome?",
    message: `Chrome's side panel should show the code ${code}. Pair only if it does: a paired Chrome can run steps for this app, and its side panel can send tasks here.`,
    confirmLabel: `Pair (${code})`,
    tone: "primary"
  });
  const user = userId;
  if (!yes || !user) return;
  trusted.add(pub);
  writeJson(trustedKey(user), [...trusted]);
  track();
  refreshOnline();
}

function leave(): void {
  if (channel) void cloud.removeChannel(channel);
  channel = null;
  chromes = [];
  joiner.clear();
  refreshOnline();
}

async function join(id: string, session: Session): Promise<void> {
  if (!identity) {
    identity = await loadIdentity(readJson<StoredPair>(IDENTITY_KEY), (pair) => writeJson(IDENTITY_KEY, pair));
    sealer = makeSealer(identity);
  }
  if (!computerName) computerName = await api.computerName().catch(() => "");
  if (userId !== id) return;
  const stored = readJson<unknown>(trustedKey(id));
  trusted = new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : []);
  await cloud.realtime.setAuth(session.access_token);
  if (userId !== id) return;
  const next = cloud.channel(`chrome-link-${id}`, {
    config: { private: true, broadcast: { self: false }, presence: { key: `app-${INSTANCE}` } }
  });
  channel = next;
  next
    .on("broadcast", { event: "frame" }, ({ payload }) => void receive(payload))
    .on("broadcast", { event: "pair" }, ({ payload }) => void onPairAsk(payload))
    .on("presence", { event: "sync" }, () => {
      chromes = (Object.values(next.presenceState()).flat() as any[])
        .filter((entry) => entry?.kind === "chrome" && typeof entry.pub === "string")
        .map((entry) => ({
          pub: entry.pub as string,
          trusts: Array.isArray(entry.trusts) ? entry.trusts.filter((key: unknown) => typeof key === "string") : [],
          at: Number(entry.at) || 0
        }));
      refreshOnline();
    })
    .subscribe((status) => {
      if (channel !== next) return;
      if (status === "SUBSCRIBED") track();
      else {
        chromes = [];
        refreshOnline();
      }
    });
}

/** Join the account's Chrome channel while signed in; once per app run. */
export function startChromeRelay(): void {
  onAuthChange((session) => {
    const id = session?.user?.id ?? null;
    if (id === userId) return;
    leave();
    userId = id;
    asked.clear();
    // Supabase's own calls must not run inside its auth callback.
    if (id && session) setTimeout(() => void join(id, session), 0);
  });
  void listen<unknown>("chrome-cloud-send", (event) => send(event.payload));
}
