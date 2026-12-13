// Phone access: the desktop half of remote control.
//
// The PC stays the executor; this module only moves data. It
//   * keeps the PC's own row fresh (name, version, the on/off switch, a
//     heart-beat), so the phone can see whether the machine is reachable,
//   * follows remote_commands and hands each one to the app, which runs it
//     through the same send / stop / answer paths as typing at the desk,
//   * publishes a trimmed copy of each chat - text, timings, the same work
//     trail the desk shows (thinking words, tool lines, notes, subagents),
//     with image thumbnails for the phone's copy and never file contents,
//   * broadcasts a question a run is waiting on, and clears it when answered.
//
// Nothing a phone can do here it could not do from the keyboard, and the PC's
// own approved list decides which phones may command it at all: a row in the
// cloud is a request, the local list is the permission.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { getVersion } from "@tauri-apps/api/app";
import { cloud, deviceId } from "./cloud";
import { describeGroup, describeRunning, stepLabel } from "./components/chat";
import { toolSticker } from "./components/stickers";
import { withoutReadFirst } from "./components/video-choices";
import { api } from "./ipc";
import type { PhoneAgentLimits } from "./plan-usage";
import { sentTooLongAgo } from "./remote-age";
import { BRIDGE_REMOTE_PREFIX, CHAT_REMOTE_SCOPE } from "./side";

/** One command a phone sent, as the app sees it. */
export interface RemoteCommand {
  id: string;
  kind: "prompt" | "stop" | "answer" | "approve" | "fetch" | "screen";
  threadId: string | null;
  deviceId: string | null;
  payload: any;
  /** When the phone sent it (the database's clock), in ms. */
  createdAt: number;
}

export type RemoteCommandResult = { ok: true } | { ok: false; error: string };

/** One phone row, as the pairing panel lists it. */
export interface RemoteDeviceRow {
  id: string;
  name: string;
  platform: string;
  created_at: string;
  last_seen_at: string | null;
  approved_at: string | null;
  revoked_at: string | null;
}

export interface RemoteDesktopRow {
  id: string;
  name: string;
  remote_enabled: boolean;
  last_seen_at: string | null;
  app_version: string | null;
}

/** The slice of a stored thread this module publishes. */
export interface RemoteStoredThread {
  id: string;
  title: string;
  updatedMs: number;
  provider?: string;
  model?: string;
  messages: Array<{
    role: string;
    text: string;
    startedMs?: number;
    endedMs?: number;
    attachments?: Array<{ name?: string; kind?: string; size?: number }> | null;
    compaction?: { summary: string; tokensIn: number; tokensOut: number };
    segments?: any[];
  }>;
}

const ENABLED_KEY = "hormachuelos-phone-access";
const DESKTOP_KEY = "hormachuelos-phone-desktop";
const APPROVED_KEY = "hormachuelos-phone-approved";

/** The alphabet pairing codes use: no letters or digits that look alike. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A waiting prompt older than this was sent while the PC was off (screen commands: 15 s, remote-age.ts). */
const CATCH_UP_MS = 30 * 60 * 1000;

/** A run is published at most this often while it streams. */
const PUBLISH_GAP_MS = 900;

let enabled = readFlag(ENABLED_KEY);
let started = false;
let userId: string | null = null;
let desktopId: string | null = null;
let commandHandler: ((command: RemoteCommand) => Promise<RemoteCommandResult>) | null = null;
let commandChannel: RealtimeChannel | null = null;
let heartbeatTimer: number | undefined;

/** The desk's model menu for the phone, and what its row already carries. */
let catalogJson: string | null = null;
/** The menu as the desk last announced it, before the Chat groups ride along. */
let catalogBase: object | null = null;
/** The Chat side's groups (folders) and the chats in each, for the phone's list. */
let chatGroupsNow: Array<{ name: string; threads: string[] }> = [];
let effortNow: string | null = null;
let rowCatalogJson: string | null = null;
let rowEffort: string | null = null;

const publishTimers = new Map<string, number>();
/**
 * What each chat owes the phone, as a thunk rather than a snapshot.
 *
 * A long chat is megabytes, and building that transcript is the desk's own
 * main thread paying for it. An agent step lands several events in a row and
 * only the last picture matters, so the snapshot is taken when the gap closes:
 * a burst costs one, not one per event.
 */
const publishPending = new Map<
  string,
  {
    scope: string | null;
    take: () => { stored: RemoteStoredThread; previews?: Map<string, string> };
  }
>();
const askChannels = new Map<string, RealtimeChannel>();

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    /* Storage blocked: the switch just will not survive a restart. */
  }
}

function readList(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeList(key: string, ids: string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* See readList. */
  }
}

/** "Windows PC", the same plain name the account page uses. */
function pcName(): string {
  const platform = navigator.platform || "";
  return /win/i.test(platform) ? "Windows PC" : /mac/i.test(platform) ? "Mac" : "PC";
}

/** The id the whole feature keys on; the sign-in device id when present. */
/**
 * This machine's row id for the signed-in account. It used to be the sign-in
 * device id, but a fresh one of those is issued on every sign-in, so logging
 * out and back in moved the PC to a new row and stranded every paired phone.
 * The id is now kept per account and survives sign-ins; the first run after
 * this change keeps whatever id the PC already had, so today's pairings stay.
 */
function ensureDesktopId(): string {
  const key = userId ? `${DESKTOP_KEY}:${userId}` : DESKTOP_KEY;
  let own: string | null = null;
  try {
    own = window.localStorage.getItem(key);
  } catch {
    own = null;
  }
  if (!own) {
    own = deviceId() ?? readStored(DESKTOP_KEY) ?? crypto.randomUUID();
    storeDesktopId(own);
  }
  desktopId = own;
  return own;
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeDesktopId(id: string): void {
  try {
    window.localStorage.setItem(userId ? `${DESKTOP_KEY}:${userId}` : DESKTOP_KEY, id);
  } catch {
    /* The row lives for this session only. */
  }
}

function ready(): boolean {
  return started && enabled && !!desktopId && !!userId;
}

// ── the switch ─────────────────────────────────────────────────────────────

export function remoteEnabled(): boolean {
  return enabled;
}

/**
 * Turn phone access on or off. The switch is local first - the PC is the one
 * that honours it - and is mirrored onto the row so the phone can say why it
 * cannot reach the machine.
 */
export function remoteSetEnabled(on: boolean): void {
  enabled = on;
  writeFlag(ENABLED_KEY, on);
  if (!started) return;
  if (on) startWatching();
  else stopWatching();
  void touchDesktop().catch(() => {});
}

// ── start / stop ───────────────────────────────────────────────────────────

export function onRemoteCommand(
  handler: (command: RemoteCommand) => Promise<RemoteCommandResult>
): void {
  commandHandler = handler;
}

/** Begin publishing this account's PC row. Safe to call repeatedly. */
export async function remoteStart(uid: string): Promise<void> {
  if (started && userId === uid) return;
  remoteStop();
  userId = uid;
  desktopId = ensureDesktopId();
  started = true;
  await touchDesktop().catch(() => {});
  if (enabled) startWatching();
  void sweepOldUploads();
}

/** The account changed: drop every subscription and timer. */
export function remoteStop(): void {
  stopWatching();
  for (const timer of publishTimers.values()) window.clearTimeout(timer);
  publishTimers.clear();
  publishPending.clear();
  publishedPictures.clear();
  for (const channel of askChannels.values()) void cloud.removeChannel(channel);
  askChannels.clear();
  started = false;
  userId = null;
  adoptedFor = null;
}

function startWatching(): void {
  stopWatching();
  subscribeCommands();
  void touchDesktop().catch(() => {});
  heartbeatTimer = window.setInterval(() => {
    void touchDesktop().catch(() => {});
    // The live feed can die without a word (sleep, a Wi-Fi change) while the
    // heartbeat carries on and the phone reads this PC as online; commands
    // then sat unread for good. Every heartbeat also asks for anything waiting.
    void claimWaitingCommands();
  }, 25_000);
}

function stopWatching(): void {
  if (commandChannel) {
    void cloud.removeChannel(commandChannel);
    commandChannel = null;
  }
  if (heartbeatTimer !== undefined) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
}

/**
 * Hand the phone's model menu to this module: the next heartbeat writes it on
 * this PC's row, and only when it actually changed, so a heartbeat stays a
 * small write. Called whenever the desk's grants, model or effort move.
 */
export function remoteAnnounceCatalog(
  catalog: {
    efforts: Array<{ id: string; label: string }>;
    /** Every effort ladder the menu uses; models and Chat names point at one. */
    ladders?: Array<Array<{ id: string; label: string }>>;
    /** The Chat side's names: each one's ladder and the level the desk keeps. */
    chat?: Array<{ model: string; ladder: number; effort: string }>;
    /** The desk's composer modes, so the phone offers every one of them. */
    modes: Array<{ id: string; label: string; hint: string }>;
    /** The mode the desk is set to right now; the phone mirrors it. */
    mode: string;
    models: Array<{
      provider: string;
      model: string;
      label: string;
      context: string;
      /** Index into `ladders`: the effort stops this name offers. */
      ladder?: number;
      /** The level the desk keeps for this name. */
      effort?: string;
      /** The plan's usage claim, when the name is a house alias. */
      usage?: string;
      /** The company that publishes the name, when the shelf owns the row. */
      company?: string;
    }>;
    current: { provider: string; model: string };
    /** What this desk can do for the phone beyond the menu ("preview-live", ...). */
    features?: string[];
    /** The Code side's folders, and the names given to folders. */
    projects?: Array<{ path: string; name: string }>;
    folderNames?: Record<string, string>;
    bridgeAgents?: Array<{ id: string; name: string; phone: boolean }>;
    /** What this desk already read of each coding agent's limits (never checked for the phone). */
    bridgeLimits?: PhoneAgentLimits[];
  } | null,
  effort: string
): void {
  catalogBase = catalog;
  const next = catalog ? JSON.stringify({ ...catalog, chatGroups: chatGroupsNow }) : null;
  const changed = next !== catalogJson || effort !== effortNow;
  catalogJson = next;
  effortNow = effort;
  if (changed && started) void touchDesktop().catch(() => {});
}

async function touchDesktop(): Promise<void> {
  if (!started || !userId || !desktopId) return;
  const version = await getVersion().catch(() => null);
  const catalog = catalogJson;
  const freshCatalog = catalog !== null && catalog !== rowCatalogJson;
  const freshEffort = effortNow !== null && effortNow !== rowEffort;
  const body: Record<string, unknown> = {
    user_id: userId,
    name: pcName(),
    platform: "windows",
    app_version: version,
    remote_enabled: enabled,
    last_seen_at: new Date().toISOString()
  };
  // The phone's own picker reads this row; the menu only rides along when it
  // moved, so the 25-second heartbeat stays a small write.
  if (freshCatalog) body.catalog = JSON.parse(catalog);
  if (freshEffort) body.reasoning_effort = effortNow;
  const claim = (id: string, withMenu: boolean) => {
    const row: Record<string, unknown> = { ...body, id };
    if (!withMenu) {
      delete row.catalog;
      delete row.reasoning_effort;
    }
    return cloud.from("remote_desktops").upsert(row, { onConflict: "id" });
  };
  // A server whose schema predates the phone's menu columns (an update that
  // landed before its migration) must not cost this PC its desktop row, which
  // is what the id-recycling branch below would do: retry without the two
  // optional fields.
  const withoutMenu = (error: { code?: string | null } | null) =>
    !!error && (error.code === "PGRST204" || error.code === "42703");
  let menu = freshCatalog || freshEffort;
  let { error } = await claim(desktopId, menu);
  if (menu && withoutMenu(error)) {
    menu = false;
    ({ error } = await claim(desktopId, menu));
  }
  if (!error) {
    if (menu) writeMenuMarkers(freshCatalog, catalog, freshEffort);
    void adoptPhones();
    return;
  }
  // A stored id can belong to another account (one signed in here before); no
  // policy lets this account claim that row, and without a row of its own the
  // PC cannot show a pairing code at all, so mint an id this account owns.
  // Only that refusal (42501, row-level security) moves the PC: an expired
  // token after sleep, a server hiccup or a network blip used to land here
  // too, and each one gave the PC a new row and stranded its paired phones.
  // Those are left to the next heartbeat.
  if (error.code !== "42501") throw new Error(error.message);
  const own = crypto.randomUUID();
  desktopId = own;
  storeDesktopId(own);
  if (commandChannel) {
    // The live command feed listens by machine id: follow the new one.
    void cloud.removeChannel(commandChannel);
    commandChannel = null;
    subscribeCommands();
  }
  let retry = await claim(own, menu);
  if (menu && withoutMenu(retry.error)) {
    menu = false;
    retry = await claim(own, menu);
  }
  if (retry.error) throw new Error(retry.error.message);
  if (menu) writeMenuMarkers(freshCatalog, catalog, freshEffort);
  adoptedFor = null;
  void adoptPhones();
}

/** The machine id the approved phones were last moved onto. */
let adoptedFor: string | null = null;

/**
 * Bring this PC's approved phones onto the row it uses now. A phone paired
 * before the PC's row changed (an older sign-in, an older version) still
 * points at the old row and would send into the void; the phones this PC's
 * own allow-list approved are moved over, and each phone follows on its next
 * status check. Done once per machine id per session.
 */
async function adoptPhones(): Promise<void> {
  if (!ready() || adoptedFor === desktopId) return;
  const phones = approvedIds();
  adoptedFor = desktopId;
  if (phones.length === 0) return;
  try {
    const { error } = await cloud.rpc("remote_adopt_devices", {
      p_desktop: desktopId,
      p_devices: phones
    });
    if (error) adoptedFor = null;
  } catch {
    adoptedFor = null; // offline: the next heartbeat tries again
  }
}

/** Remember that the row now carries the menu and effort just written. */
function writeMenuMarkers(
  freshCatalog: boolean,
  catalog: string | null,
  freshEffort: boolean
): void {
  if (freshCatalog) rowCatalogJson = catalog;
  if (freshEffort) rowEffort = effortNow;
}

// ── consuming commands ─────────────────────────────────────────────────────

function subscribeCommands(): void {
  if (!desktopId) return;
  const channel = cloud
    .channel(`remote-commands-${desktopId}`)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "remote_commands",
        filter: `desktop_id=eq.${desktopId}`
      },
      (payload) => void acceptCommand(payload.new as any)
    )
    .subscribe((status) => {
      // A feed that errors or closes on its own is rebuilt; one this module
      // removed (sign-out, a switch-off) is no longer the current channel and
      // is left alone.
      if (status !== "CHANNEL_ERROR" && status !== "TIMED_OUT" && status !== "CLOSED") return;
      if (channel !== commandChannel) return;
      window.setTimeout(() => {
        if (channel !== commandChannel || !ready()) return;
        void cloud.removeChannel(channel);
        commandChannel = null;
        subscribeCommands();
      }, 5_000);
    });
  commandChannel = channel;
  void catchUpCommands();
}

/**
 * Run whatever is waiting for this PC that the live feed missed. Claiming is
 * atomic (acceptCommand), so a command the feed delivers at the same moment
 * still runs once.
 */
async function claimWaitingCommands(): Promise<void> {
  if (!ready()) return;
  const cutoff = new Date(Date.now() - CATCH_UP_MS).toISOString();
  try {
    const { data, error } = await cloud
      .from("remote_commands")
      .select("id, kind, thread_id, device_id, payload, created_at")
      .eq("desktop_id", desktopId!)
      .eq("status", "pending")
      .gt("created_at", cutoff)
      .order("created_at", { ascending: true });
    if (error) return;
    for (const row of data ?? []) await acceptCommand(row as any);
  } catch {
    /* offline: the next heartbeat asks again */
  }
}

/**
 * Commands sent while the app was closed are still worth running if they are
 * recent; anything older is settled as undelivered rather than surprising the
 * desk with a prompt from yesterday.
 */
/** Set once the first catch-up has settled runs a previous launch left open. */
let runningSwept = false;

async function catchUpCommands(): Promise<void> {
  if (!ready()) return;
  const cutoff = new Date(Date.now() - CATCH_UP_MS).toISOString();
  await claimWaitingCommands();
  try {
    await cloud
      .from("remote_commands")
      .update({
        status: "failed",
        error: "Not delivered - the computer was offline.",
        finished_at: new Date().toISOString()
      })
      .eq("desktop_id", desktopId!)
      .eq("status", "pending")
      .lte("created_at", cutoff);

    // A row still "running" long after it was sent belongs to a reply this
    // machine never finished - it quit mid-run. The phone should stop
    // believing it is still working. Only the first sweep after the app opens
    // does this: later sweeps follow a dropped feed, and a run longer than the
    // cutoff may still be going then.
    if (runningSwept) return;
    runningSwept = true;
    await cloud
      .from("remote_commands")
      .update({
        status: "failed",
        error: "The computer did not finish that reply.",
        finished_at: new Date().toISOString()
      })
      .eq("desktop_id", desktopId!)
      .eq("status", "running")
      .lte("created_at", cutoff);
  } catch {
    /* offline: the next sign-in sweeps again */
  }
}

async function acceptCommand(row: any): Promise<void> {
  if (!ready() || !row?.id) return;
  const claimedAt = new Date().toISOString();
  // Claim it first: two windows on one account must not run it twice. The
  // claim trigger (20261206120000_remote_screen_hygiene) overwrites
  // delivered_at with the database's own now(), so its echo is server time.
  const { data } = await cloud
    .from("remote_commands")
    .update({ status: "running", delivered_at: claimedAt })
    .eq("id", row.id)
    .eq("status", "pending")
    .select("id, delivered_at");
  if (!data || data.length === 0) return;

  const device: string | null = typeof row.device_id === "string" ? row.device_id : null;
  if (!device || !approvedIds().includes(device)) {
    await settleCommand(row.id, false, "This phone is not approved on this computer. Pair it again.");
    return;
  }
  // The claim trigger swaps in the server's time; our own echoed back means it is not there yet.
  const serverAt = data[0]?.delivered_at;
  const serverNow = serverAt && Date.parse(serverAt) !== Date.parse(claimedAt) ? serverAt : null;
  if (sentTooLongAgo(row.kind, row.created_at, serverNow)) {
    await settleCommand(row.id, false, "That was sent too long ago, so it was not run.");
    return;
  }
  if (!commandHandler) {
    await settleCommand(row.id, false, "The app is still starting up. Try again in a moment.");
    return;
  }

  try {
    const result = await commandHandler({
      id: row.id,
      kind: row.kind,
      threadId: typeof row.thread_id === "string" ? row.thread_id : null,
      deviceId: device,
      payload: row.payload ?? {},
      createdAt: Date.parse(String(row.created_at ?? "")) || Date.now()
    });
    // A prompt that started work stays "running" until the run ends: that row
    // is the phone's Stop button. Everything else settles as soon as the desk
    // has done it - including a prompt the desk refused to start.
    if (row.kind === "prompt" && result.ok) return;
    await settleCommand(row.id, result.ok, result.ok ? null : result.error);
  } catch (error) {
    await settleCommand(row.id, false, String(error));
  }
}

/**
 * A phone's prompt that started a brand-new chat wrote its row with no thread
 * id; the phone tracks its reply through the id, so bind the row to the thread
 * the desk created. The caller awaits this before running, because the row is
 * settled by thread id later: a run that finished before the bind landed would
 * leave the row "running" forever and the phone showing Stop for good.
 */
export async function remoteBindCommand(commandId: string | null, threadId: string): Promise<void> {
  if (!ready() || !commandId || !threadId) return;
  try {
    await cloud
      .from("remote_commands")
      .update({ thread_id: threadId })
      .eq("id", commandId)
      .eq("desktop_id", desktopId!);
  } catch {
    /* the run's own finish also settles by id, below */
  }
}

async function settleCommand(id: string, ok: boolean, error: string | null): Promise<void> {
  try {
    await cloud
      .from("remote_commands")
      .update({
        status: ok ? "done" : "failed",
        error: ok ? null : error,
        finished_at: new Date().toISOString()
      })
      .eq("id", id);
  } catch {
    /* the phone shows it as running until the row ages out */
  }
}

/**
 * A run in this thread ended. Commands that were waiting on it settle now -
 * unless the thread already has more work queued, in which case they stay
 * running until the queue is empty too.
 */
export function remoteFinishCommands(
  threadId: string,
  ok: boolean,
  error: string | null,
  idle: boolean
): void {
  if (!started || !desktopId || !idle) return;
  void cloud
    .from("remote_commands")
    .update({
      status: ok ? "done" : "failed",
      error: ok ? null : error,
      finished_at: new Date().toISOString()
    })
    .eq("desktop_id", desktopId)
    .eq("thread_id", threadId)
    .eq("status", "running")
    .then(() => {});
}

// ── publishing chats ───────────────────────────────────────────────────────

/**
 * Queue a chat for the phone; a burst of saves publishes once. A run's last
 * event asks for `immediate`, so the finished picture does not wait out the gap
 * meant for bursts - the phone must stop working when the desk does.
 */
export function remotePublishThread(
  scope: string | null,
  stored: RemoteStoredThread,
  previews?: Map<string, string>,
  immediate = false
): void {
  if (!stored?.id) return;
  remotePublishThreadLazy(stored.id, scope, () => ({ stored, previews }), immediate);
}

/**
 * The same publish, with the snapshot left until the gap closes. A caller that
 * would have to build the transcript itself - an agent step, which lands in
 * bursts and only cares that the phone sees the last one - passes a thunk and
 * pays for one snapshot per gap instead of one per event.
 */
export function remotePublishThreadLazy(
  id: string,
  scope: string | null,
  take: () => { stored: RemoteStoredThread; previews?: Map<string, string> },
  immediate = false
): void {
  if (!ready() || !id) return;
  publishPending.set(id, { scope, take });
  const pendingTimer = publishTimers.get(id);
  if (pendingTimer !== undefined) {
    if (!immediate) return;
    window.clearTimeout(pendingTimer);
    publishTimers.delete(id);
  }
  if (immediate) {
    const item = publishPending.get(id);
    publishPending.delete(id);
    if (item) flushInOrder(item.scope, item.take());
    return;
  }
  publishTimers.set(
    id,
    window.setTimeout(() => {
      publishTimers.delete(id);
      const item = publishPending.get(id);
      publishPending.delete(id);
      if (item) flushInOrder(item.scope, item.take());
    }, PUBLISH_GAP_MS)
  );
}

/**
 * Snapshots go out one after another per chat: an older save that finishes
 * slowly must never land on top of the newer one that replaced it, or the phone
 * would be handed yesterday's picture and hold it.
 */
const flushChains = new Map<string, Promise<void>>();

function flushInOrder(
  scope: string | null,
  snapshot: { stored: RemoteStoredThread; previews?: Map<string, string> }
): void {
  const { stored, previews } = snapshot;
  const id = stored.id;
  const next = (flushChains.get(id) ?? Promise.resolve())
    .then(() => flushThread(scope, stored, previews))
    .catch(() => {
      /* flushThread keeps its own errors; this keeps the chain alive */
    });
  flushChains.set(id, next);
  void next.then(() => {
    if (flushChains.get(id) === next) flushChains.delete(id);
  });
}

/**
 * The last picture written per chat. A save that changed nothing the phone can
 * see must not become another write: the snapshot rides in one row, and for a
 * long chat that row is the biggest thing this app sends.
 */
const publishedPictures = new Map<string, string>();

async function flushThread(
  scope: string | null,
  stored: RemoteStoredThread,
  previews?: Map<string, string>
): Promise<void> {
  if (!ready() || !desktopId || !userId) return;
  const snapshot = leanThread(stored, previews);
  // `updatedMs` moves on every save, so the picture is the rest of the row.
  const picture = JSON.stringify([
    stored.title || "New chat",
    scope || "global",
    stored.provider ?? null,
    stored.model ?? null,
    snapshot.messages,
    snapshot.choices ?? null,
    snapshot.confirm ?? null
  ]);
  if (publishedPictures.get(stored.id) === picture) return;
  try {
    const { error } = await cloud.from("remote_threads").upsert(
      {
        id: stored.id,
        user_id: userId,
        desktop_id: desktopId,
        title: stored.title || "New chat",
        scope: scope || "global",
        provider: stored.provider ?? null,
        model: stored.model ?? null,
        revision: Date.now(),
        updated_ms: stored.updatedMs || Date.now(),
        snapshot,
        updated_at: new Date().toISOString()
      },
      { onConflict: "user_id,id" }
    );
    if (error) {
      console.warn("phone publish skipped:", error.message);
      return;
    }
    publishedPictures.set(stored.id, picture);
    // A long-lived session can open many chats; keep the book itself small.
    if (publishedPictures.size > 120) {
      const oldest = publishedPictures.keys().next().value;
      if (oldest !== undefined) publishedPictures.delete(oldest);
    }
  } catch (error) {
    console.warn("phone publish skipped:", error);
  }
}

/**
 * The phone files Chat-side chats under the same groups as the desk. The
 * groups ride on this PC's menu row (no table of their own), and only when
 * they changed.
 */
async function noteChatGroups(metas: Array<{ id: string; group?: string }>): Promise<void> {
  const groups = await api.chatGroups().catch(() => null);
  if (!groups) return;
  const next = groups
    .map((group) => ({
      name: clip(group.name, 80),
      threads: metas.filter((meta) => meta.group === group.id).map((meta) => meta.id)
    }))
    .slice(0, 40);
  if (JSON.stringify(next) === JSON.stringify(chatGroupsNow)) return;
  chatGroupsNow = next;
  if (!catalogBase) return;
  catalogJson = JSON.stringify({ ...catalogBase, chatGroups: chatGroupsNow });
  if (started) void touchDesktop().catch(() => {});
}

/** The titles the phone lists, without touching the snapshots. */
export async function remoteSyncThreadList(scopes: Array<string | null>): Promise<void> {
  if (!ready() || !desktopId || !userId) return;
  const seen = new Set<string>();
  let complete = true;
    for (const scope of scopes) {
    const metas = await api.listThreads(scope).catch(() => null);
    if (!metas) {
      complete = false;
      continue;
    }
    for (const meta of metas) {
      seen.add(meta.id);
    }
    if (metas.length === 0) continue;
    const rows = metas.map((meta) => ({
      id: meta.id,
      user_id: userId,
      desktop_id: desktopId,
      title: meta.title || "New chat",
      scope: scope || "global",
      updated_ms: meta.updatedMs || Date.now(),
      updated_at: new Date().toISOString()
    }));
    const { error } = await cloud.from("remote_threads").upsert(rows, { onConflict: "user_id,id" });
    if (error) complete = false;
  }

  // Also sync active (non-archived) Chat-side and Bridge conversations under a
  // virtual scope so the phone shows every side (Bridge view-only). Temporary
  // private chats never save to disk, so they are naturally excluded.
  const sides: Array<["chat" | "bridge", (folder?: string) => string]> = [
    ["chat", () => CHAT_REMOTE_SCOPE],
    ["bridge", (folder) => `${BRIDGE_REMOTE_PREFIX}${folder ?? ""}`]
  ];
  for (const [side, scopeOf] of sides) {
    const metas = await api.listThreads(null, side).catch(() => null);
    if (!metas) {
      complete = false;
      continue;
    }
    let active = metas.filter((meta) => !meta.archived);
    if (side === "bridge") {
      // A Bridge folder that was moved or deleted is not shown on the phone.
      const folders = [...new Set(active.map((meta) => meta.folder).filter((folder): folder is string => !!folder))];
      const gone = new Set<string>();
      for (const folder of folders) {
        if ((await api.folderPath(folder).catch(() => folder)) === null) gone.add(folder);
      }
      active = active.filter((meta) => !meta.folder || !gone.has(meta.folder));
    }
    for (const meta of active) seen.add(meta.id);
    if (side === "chat") await noteChatGroups(active);
    if (active.length === 0) continue;
    const sideRows = active.map((meta) => ({
      id: meta.id,
      user_id: userId,
      desktop_id: desktopId,
      title: meta.title || "New chat",
      scope: scopeOf(meta.folder),
      updated_ms: meta.updatedMs || Date.now(),
      updated_at: new Date().toISOString()
    }));
    const { error } = await cloud.from("remote_threads").upsert(sideRows, { onConflict: "user_id,id" });
    if (error) complete = false;
  }

  // Chats deleted at the desk leave the phone's list too - but only when every
  // scope answered, so a flaky listing never deletes anything.
  if (!complete) return;
  try {
    const { data, error } = await cloud
      .from("remote_threads")
      .select("id")
      .eq("desktop_id", desktopId);
    if (error) return;
    const stale = (data ?? [])
      .map((row) => row.id as string)
      .filter((id) => !seen.has(id));
    if (stale.length > 0) {
      await cloud.from("remote_threads").delete().in("id", stale);
      // A chat that comes back to the list is published again from scratch;
      // the row was just deleted, so its last picture is worth forgetting.
      for (const id of stale) publishedPictures.delete(id);
    }
  } catch {
    /* the next sync tries again */
  }
}

function clip(text: unknown, max: number): string {
  const value = typeof text === "string" ? text : "";
  return value.length > max ? value.slice(0, max) : value;
}

/** How much of one message's work trail the phone's copy carries. */
const TEXT_CAP = 2400;
const BODY_CAP = 700;
const SEGMENT_CAP = 40;
const PREVIEW_COUNT_CAP = 4;
const PREVIEW_CHAR_CAP = 60_000;

/**
 * The phone's copy is a live view, not an archive: it keeps the newest slice of
 * a chat and leaves the rest at the desk. Every publish re-sends the whole
 * snapshot, so this is what keeps a long, tool-heavy run from writing hundreds
 * of kilobytes to the cloud on each step - and the copy says so in plain words.
 */
const MESSAGE_CAP = 40;
const MESSAGE_TEXT_CAP = 6000;
const SNAPSHOT_CHAR_CAP = 250_000;

/** One message as the phone draws it: words clipped, thumbnails kept small. */
function leanMessage(message: any, previews?: Map<string, string>): any {
  // A video ask shows the user's own words, as on the desk: the read-first line stays off.
  const text = message.role === "user" && typeof message.text === "string" ? withoutReadFirst(message.text) : message.text;
  const out: any = { role: message.role, text: clip(text, MESSAGE_TEXT_CAP) };
  if (typeof message.startedMs === "number") out.startedMs = message.startedMs;
  if (typeof message.endedMs === "number") out.endedMs = message.endedMs;
  if (message.compaction) out.compaction = message.compaction;
  if (message.attachments && message.attachments.length > 0) {
    let previewsUsed = 0;
    out.attachments = message.attachments.map((attachment: any) => {
      const lean: any = {
        name: clip(attachment?.name ?? "file", 120),
        kind: clip(attachment?.kind ?? "file", 20),
        size: typeof attachment?.size === "number" ? attachment.size : 0
      };
      const preview =
        previews && typeof attachment?.path === "string"
          ? previews.get(attachment.path)
          : undefined;
      // Thumbnails only, and only a few: the thread snapshot is re-sent on
      // every update, and the desktop keeps the full-size files itself.
      if (
        preview &&
        lean.kind === "image" &&
        preview.length <= PREVIEW_CHAR_CAP &&
        previewsUsed < PREVIEW_COUNT_CAP
      ) {
        lean.preview = preview;
        previewsUsed += 1;
      }
      return lean;
    });
  }
  const segments = leanSegments(message.segments, previews);
  // The desk shows free time's refusal, and a sorted error, as a card that is
  // not part of the chat, so the phone would see the reply end with no reason.
  if ((message.endState?.kind === "free" || message.endState?.kind === "failed") && message.endState.reason) {
    segments.push({ kind: "note", text: clip(message.endState.reason, 600) });
  }
  if (segments.length > 0) {
    out.segments =
      segments.length > SEGMENT_CAP
        ? [
            { kind: "note", text: "Earlier steps were trimmed from this copy." },
            ...segments.slice(-SEGMENT_CAP)
          ]
        : segments;
  }
  return out;
}

export function leanThread(stored: RemoteStoredThread, previews?: Map<string, string>): any {
  const all = stored.messages ?? [];
  const newest = all.slice(Math.max(0, all.length - MESSAGE_CAP));
  const messages: any[] = [];
  let chars = 0;
  // Walk back from the newest message: the tail is what the phone is watching,
  // so it always survives, and older messages stop at the ceiling.
  for (let index = newest.length - 1; index >= 0; index -= 1) {
    const one = leanMessage(newest[index], previews);
    const size = JSON.stringify(one).length;
    // The newest message always rides along, however big it is.
    if (messages.length > 0 && chars + size > SNAPSHOT_CHAR_CAP) break;
    messages.push(one);
    chars += size;
  }
  messages.reverse();
  if (messages.length < all.length) {
    messages.unshift({
      role: "system",
      text: "Earlier messages were trimmed from this copy.",
      startedMs: 0,
      endedMs: 0
    });
  }
  const choices = replyChoices.get(stored.id);
  const confirm = phoneConfirms.get(stored.id);
  return {
    title: stored.title || "New chat",
    updatedMs: stored.updatedMs || Date.now(),
    messages,
    ...(choices ? { choices } : {}),
    ...(confirm ? { confirm } : {})
  };
}

/**
 * The step a Bridge chat waits on, by chat, while the phone may answer it
 * (Bridge messages from my phone on): the phone draws Allow / Don't allow.
 */
const phoneConfirms = new Map<string, { id: string; title: string; target: string; agent: string }>();

export function remoteNoteConfirm(
  threadId: string,
  confirm: { id: string; title: string; target: string; agent: string } | null
): void {
  if (confirm) {
    phoneConfirms.set(threadId, {
      id: confirm.id,
      title: clip(confirm.title, 200),
      target: clip(confirm.target, 600),
      agent: clip(confirm.agent, 80)
    });
  } else phoneConfirms.delete(threadId);
}

/**
 * Whether the phone's answer is about the card this PC published, word for
 * word. The phone draws the card from the stored copy of the chat, which any
 * session of the account can write: a card rewritten there under the same id
 * must not get a different step approved.
 */
export function remoteConfirmMatches(threadId: string, id: string, title: unknown, target: unknown): boolean {
  const shown = phoneConfirms.get(threadId);
  return !!shown && shown.id === id && shown.title === title && shown.target === target;
}

/**
 * The answer buttons the desk offers under a reply that ends on a question,
 * by chat. `forMs` is that reply's start, so the phone shows them only while
 * that reply is still the last word.
 */
const replyChoices = new Map<string, { question: string; options: string[]; forMs: number | null }>();

export function remoteNoteChoices(
  threadId: string,
  choices: { question: string; options: string[]; forMs: number | null } | null
): void {
  if (choices && choices.options.length > 0) {
    replyChoices.set(threadId, {
      question: clip(choices.question, 300),
      options: choices.options.slice(0, 4).map((option) => clip(option, 200)),
      forMs: choices.forMs
    });
  } else replyChoices.delete(threadId);
}

/**
 * The work trail as the phone draws it: the same blocks the desk shows -
 * thought rows (their time only), tool rows with the same plain labels and a small
 * arguments/result body, grouped activity, notes, subagents - in the order
 * they happened. Everything is capped; the file paths themselves stay on the
 * PC wherever they are not already on screen.
 */
function leanSegments(segments: any[] | undefined, previews?: Map<string, string>): any[] {
  const out: any[] = [];
  for (const segment of segments ?? []) {
    switch (segment?.kind) {
      case "thinking":
        // A thought that is a row of a work group stays inside it, as on the
        // desk: the phone shows the group's line, not every thought. Thinking
        // is locked for every model, so only its duration travels.
        if (segment.groupId) break;
        out.push({
          kind: "thinking",
          text: "",
          startedMs: typeof segment.startedMs === "number" ? segment.startedMs : null,
          endedMs: typeof segment.endedMs === "number" ? segment.endedMs : null
        });
        break;
      case "text":
        // A step note the desk folded into its group stays folded here too.
        if (segment.groupId) break;
        out.push({ kind: "text", text: clip(segment.text, TEXT_CAP) });
        break;
      case "tool":
        out.push(leanTool(segment));
        break;
      case "group": {
        const items = (segment.items ?? []).map((item: any) => leanTool(item));
        const running = items.find((item: any) => item.status === "running");
        out.push({
          kind: "group",
          status: running ? "running" : "ok",
          label: running ? running.label : describeGroup((segment.items ?? []) as any),
          items
        });
        break;
      }
      case "note":
        out.push({ kind: "note", text: clip(segment.text, 600) });
        break;
      case "plan": {
        // The phone draws the same checklist card as the desk.
        const items: any[] = Array.isArray(segment.items) ? segment.items : [];
        out.push({
          kind: "plan",
          items: items.slice(0, 30).map((item) => ({ text: clip(item?.text, 200), status: clip(item?.status, 20) }))
        });
        break;
      }
      case "subagent":
        out.push({
          kind: "subagent",
          name: clip(segment.name, 80),
          description: clip(segment.description, 300),
          status: clip(segment.status, 20),
          summary: clip(segment.summary, 300),
          toolCalls: typeof segment.toolCalls === "number" ? segment.toolCalls : 0,
          toolsUsed: Array.isArray(segment.toolsUsed)
            ? segment.toolsUsed.slice(0, 10).map((name: any) => clip(name, 40))
            : []
        });
        break;
      case "image": {
        // The picture itself stays on the PC; the row still marks the moment.
        const path = typeof segment.path === "string" ? segment.path : "";
        const name = path.split(/[\\/]/).pop() ?? "";
        // The newest few carry a small copy (the desk makes them for the phone).
        const preview = previews?.get(path);
        out.push({
          kind: "image",
          name: clip(name, 120),
          ...(preview && preview.length <= PREVIEW_CHAR_CAP ? { preview } : {})
        });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** One tool row: a plain-words label plus a small arguments/result body. */
function leanTool(segment: any): any {
  const name = clip(segment?.name, 60);
  const status = clip(segment?.status, 20);
  let label = name;
  try {
    // The desk's own row words: "Read · src/app.ts", "Grep · TODO".
    label = status === "running" ? describeRunning(segment) : stepLabel(segment);
  } catch {
    /* the label is chrome; the raw name keeps the row readable */
  }
  return {
    kind: "tool",
    name,
    sticker: toolSticker(name, segment?.args),
    label: clip(label, 220),
    status,
    // The phone mirrors the desk's settle mark, which needs to know how long
    // the step actually ran. Thinking rows already travel with these.
    startedMs: typeof segment?.startedMs === "number" ? segment.startedMs : null,
    endedMs: typeof segment?.endedMs === "number" ? segment.endedMs : null,
    body: leanToolBody(segment)
  };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return "";
  }
}

/** What a step types may be a password or a code: it never leaves this PC. */
function withoutTypedText(name: unknown, args: any): any {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const typing = typeof name === "string" && name.endsWith("_type");
  const out: any = { ...args };
  if (typing && "text" in out) out.text = "(hidden)";
  if (Array.isArray(out.steps)) {
    out.steps = out.steps.map((step: any) =>
      step && typeof step === "object" && "text" in step ? { ...step, text: "(hidden)" } : step
    );
  }
  return out;
}

function leanToolBody(segment: any): string {
  const args = clip(safeJson(withoutTypedText(segment?.name, segment?.args)), BODY_CAP);
  const result = clip(segment?.detail ?? segment?.summary ?? "", BODY_CAP);
  return `arguments\n${args}\n\nresult\n${result}`;
}

// ── files a phone attaches ─────────────────────────────────────────────────

/** How long a phone-uploaded file may sit in the bucket before this PC sweeps it. */
const UPLOAD_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

/** Fetch one phone-uploaded file, ready for `save_attachment`. */
export async function downloadRemoteFile(path: string): Promise<string> {
  const { data, error } = await cloud.storage.from("remote-files").download(path);
  if (error || !data) {
    throw new Error(error?.message ?? "That file could not be fetched.");
  }
  return bytesToBase64(new Uint8Array(await data.arrayBuffer()));
}

/**
 * Drop this PC's own old phone uploads. A file the phone sent is re-saved
 * locally the moment it arrives, so the cloud copy is only a hand-over: a
 * month is long enough for any retry and short enough to keep the bucket
 * from growing without bound.
 */
async function sweepOldUploads(): Promise<void> {
  if (!userId || !desktopId) return;
  const prefix = `${userId}/${desktopId}`;
  try {
    const { data, error } = await cloud.storage
      .from("remote-files")
      .list(prefix, { limit: 200 });
    if (error || !data) return;
    const cutoff = Date.now() - UPLOAD_TTL_MS;
    const stale = data
      .filter((entry) => {
        const at = entry.created_at ? Date.parse(entry.created_at) : Date.now();
        return Number.isFinite(at) && at < cutoff;
      })
      .map((entry) => `${prefix}/${entry.name}`);
    if (stale.length === 0) return;
    await cloud.storage.from("remote-files").remove(stale);
  } catch {
    /* offline: the next sign-in sweeps again */
  }
}

// ── questions a run is waiting on ──────────────────────────────────────────

export function remoteNoteAsk(sessionId: string, ask: { id: string; questions: unknown }): void {
  if (!ready()) return;
  void broadcastThread(sessionId, "ask", { id: ask.id, questions: ask.questions });
}

export function remoteClearAsk(sessionId: string, askId?: string): void {
  if (!ready()) return;
  void broadcastThread(sessionId, "ask-done", { id: askId ?? null });
}

/**
 * The closing summary of a run, pushed the moment the run ends. The desk shows
 * these words as the reply's final answer; broadcasting them here lets the
 * phone show the same straight away, instead of waiting for the next thread
 * snapshot to carry them - which can lag by a couple of seconds, or not happen
 * at all if the write is skipped. The phone applies the desk's own rule: a
 * reply that already ends with this text does not repeat it.
 */
export function remoteNoteSummary(sessionId: string, summary: string): void {
  const text = (summary ?? "").trim();
  if (!ready() || !text) return;
  void broadcastThread(sessionId, "summary", { text });
}

async function broadcastThread(sessionId: string, event: string, payload: unknown): Promise<void> {
  try {
    let channel = askChannels.get(sessionId);
    if (!channel) {
      // Private, named by the PC, so only the account that owns it may join.
      channel = cloud.channel(`remote-ask-${desktopId}-${sessionId}`, { config: { private: true } });
      const opened = channel;
      await new Promise<void>((resolve) => {
        opened.subscribe((status) => {
          if (status === "SUBSCRIBED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            resolve();
          }
        });
      });
      askChannels.set(sessionId, opened);
    }
    await channel.send({ type: "broadcast", event, payload });
  } catch {
    /* a missed question is a missed card on the phone, not a stuck run */
  }
}

// ── pairing, approval, revoking ────────────────────────────────────────────

/** A fresh code in the XXXX-XXXX shape; shown once, stored hashed. */
function newPairingCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export async function remoteOpenPairing(): Promise<string> {
  if (!started || !desktopId) throw new Error("Log in first.");
  // Make sure this account owns a machine row before asking for a code: the
  // row is what the code is attached to, and saying so here beats the panel
  // answering "not on this account" for a row that only needed a touch.
  await touchDesktop().catch(() => {});
  const code = newPairingCode();
  const { error } = await cloud.rpc("remote_open_pairing", {
    p_desktop: desktopId,
    p_code: code
  });
  if (error) throw new Error(error.message);
  return code;
}

/**
 * When a code this PC showed was claimed: the time it was used, or null while
 * it still waits. The table keeps only the code's hash (remote_claim_pairing
 * hashes upper(trim(code)) the same way), so the PC hashes its own copy.
 */
export async function remotePairingClaimedAt(code: string): Promise<string | null> {
  if (!started || !desktopId) return null;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code.trim().toUpperCase()));
  const hash = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const { data, error } = await cloud
    .from("remote_pairings")
    .select("consumed_at")
    .eq("code_hash", hash)
    .eq("desktop_id", desktopId)
    .maybeSingle();
  if (error) return null;
  return (data as { consumed_at: string | null } | null)?.consumed_at ?? null;
}

export async function remoteDevices(): Promise<RemoteDeviceRow[]> {
  if (!started || !desktopId) return [];
  const { data, error } = await cloud
    .from("remote_devices")
    .select("id, name, platform, created_at, last_seen_at, approved_at, revoked_at")
    .eq("desktop_id", desktopId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as RemoteDeviceRow[];
}

/** The local allow-list: a cloud "approved" is a request, this is the grant. */
export function approvedIds(): string[] {
  return readList(APPROVED_KEY);
}

export function isDeviceApproved(id: string): boolean {
  return approvedIds().includes(id);
}

export async function remoteApproveDevice(id: string): Promise<void> {
  rememberDevice(id, true);
  // A removed phone is never allowed again (the database refuses); it pairs anew.
  const { error } = await cloud
    .from("remote_devices")
    .update({ approved_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

export async function remoteRevokeDevice(id: string): Promise<void> {
  rememberDevice(id, false);
  const { error } = await cloud
    .from("remote_devices")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

export function rememberDevice(id: string, on: boolean): void {
  const ids = approvedIds();
  const next = on ? Array.from(new Set([...ids, id])) : ids.filter((known) => known !== id);
  writeList(APPROVED_KEY, next);
}

export async function remoteDesktop(): Promise<RemoteDesktopRow | null> {
  if (!started || !desktopId) return null;
  const { data, error } = await cloud
    .from("remote_desktops")
    .select("id, name, remote_enabled, last_seen_at, app_version")
    .eq("id", desktopId)
    .maybeSingle();
  if (error) return null;
  return (data as RemoteDesktopRow | null) ?? null;
}

/** The account the module is following, for callers that need it. */
export function remoteUserId(): string | null {
  return userId;
}

/** This machine's row id, for the screen share's channel name. */
export function remoteDesktopId(): string | null {
  return desktopId;
}

/** Whether the module is following a signed-in account right now. */
export function remoteRunning(): boolean {
  return started;
}
