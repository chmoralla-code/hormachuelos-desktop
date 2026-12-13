// The phone's side of the account: the same Supabase project the app and the
// website use, with its own storage key so signing in here never disturbs a
// session elsewhere. The publishable key is public by design.

import { createClient } from "@supabase/supabase-js";
import type { PhoneAgentLimits } from "../../src/plan-usage";

const SUPABASE_URL = "https://harkwgkotfovpsctoxuy.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";

export const cloud = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storageKey: "hormachuelos-phone",
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    // Google sign-in comes back with a one-time ?code= that this page trades
    // for a session itself (see finishGoogleReturn), so the tokens never sit
    // in the address bar.
    flowType: "pkce"
  }
});

/**
 * Hands the phone to Google and gets it back here, signed in. Returns the
 * error when the hand-off could not be arranged, and null once the browser is
 * on its way.
 */
export async function signInWithGoogle(): Promise<Error | null> {
  // A provider the project has not switched on answers with a page of raw
  // JSON, so ask Supabase first and say it in words instead.
  const external = await enabledProviders();
  if (external && external.google !== true) {
    return new Error("Google sign-in is not switched on yet - use your email and password instead.");
  }
  const { data, error } = await cloud.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: location.origin + location.pathname,
      skipBrowserRedirect: true,
      // Otherwise Google reuses whichever account the browser is signed into.
      queryParams: { prompt: "select_account" }
    }
  });
  if (error) return error;
  if (!data?.url) return new Error("Google did not give us an address to go to - try again.");
  window.location.assign(data.url);
  return null;
}

/**
 * The trip back from Google: trade the one-time code for a session and clear
 * it from the address bar. Returns a message to show when it went wrong, or
 * null when there was nothing to finish or it worked.
 */
export async function finishGoogleReturn(): Promise<string | null> {
  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const code = query.get("code");
  const failure =
    query.get("error_description") ?? query.get("error") ?? hash.get("error_description") ?? hash.get("error");
  if (!code && !failure) return null;

  history.replaceState(null, "", location.pathname);
  if (failure) return `Google sign-in did not finish: ${failure}`;
  const { error } = await cloud.auth.exchangeCodeForSession(code!);
  return error ? "Google sign-in did not finish - please try again." : null;
}

/** Which social sign-ins the project has switched on, or null if unknown. */
async function enabledProviders(): Promise<Record<string, boolean> | null> {
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY }
    });
    if (!response.ok) return null;
    const settings = (await response.json()) as { external?: Record<string, boolean> };
    return settings.external ?? null;
  } catch {
    return null;
  }
}

/** One phone paired with one PC. The token never leaves this device. */
export interface Pairing {
  desktopId: string;
  deviceId: string;
  token: string;
  desktopName: string;
  deviceName: string;
  pairedAt: number;
  /** The account that paired it; another account's pairings stay hidden. */
  userId?: string;
  /** Claimed, but the PC has not clicked Allow yet. Kept so a reload resumes. */
  pending?: boolean;
}

const PAIRINGS_KEY = "hormachuelos-phone-pairings";

export function pairings(): Pairing[] {
  try {
    const raw = window.localStorage.getItem(PAIRINGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is Pairing =>
        !!item && typeof item === "object" && typeof (item as Pairing).token === "string"
    );
  } catch {
    return [];
  }
}

function writePairings(list: Pairing[]): void {
  try {
    window.localStorage.setItem(PAIRINGS_KEY, JSON.stringify(list));
  } catch {
    /* Private mode: the pairing lasts for this visit. */
  }
}

/** The first pairing is the PC the app opens on; a new one goes first. */
export function savePairing(pairing: Pairing): void {
  const list = pairings().filter((known) => known.deviceId !== pairing.deviceId);
  list.unshift(pairing);
  writePairings(list);
}

/** The PC picked in Settings is the one the app opens on next time. */
export function preferPairing(deviceId: string): void {
  const list = pairings();
  const chosen = list.find((known) => known.deviceId === deviceId);
  if (!chosen) return;
  writePairings([chosen, ...list.filter((known) => known !== chosen)]);
}

export function removePairing(deviceId: string): void {
  writePairings(pairings().filter((known) => known.deviceId !== deviceId));
}

/** Revoke this phone in the cloud too; its own token proves it. */
export async function forgetDevice(pairing: Pairing): Promise<void> {
  const { error } = await cloud.rpc("remote_forget_device", {
    p_device: pairing.deviceId,
    p_token: pairing.token
  });
  if (error) throw new Error(friendly(error.message));
}

/** A fresh random token; only its hash is stored on the server. */
function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Plain words for the errors the account server sends back. */
export function friendly(message: string): string {
  const text = (message || "").toLowerCase();
  if (text.includes("failed to fetch") || text.includes("network"))
    return "Can't reach the server - check your connection and try again.";
  return message || "Something went wrong. Try again.";
}

export interface ClaimResult {
  token: string;
  deviceId: string;
  desktopId: string;
  desktopName: string;
}

/** Send a typed pairing code up, and get back this phone's own token. */
export async function claimPairing(
  code: string,
  deviceName: string,
  platform: string
): Promise<ClaimResult> {
  const token = newToken();
  const { data, error } = await cloud.rpc("remote_claim_pairing", {
    p_code: code,
    p_token: token,
    p_device_name: deviceName,
    p_platform: platform
  });
  if (error) throw new Error(friendly(error.message));
  const row = data as any;
  return {
    token,
    deviceId: String(row.device_id),
    desktopId: String(row.desktop_id),
    desktopName: String(row.desktop_name ?? "My PC")
  };
}

export interface DeviceStatus {
  status: "pending" | "approved" | "revoked" | "unknown";
  desktopName: string | null;
  /** The machine row the phone belongs to now; it moves when the PC's row does. */
  desktopId: string | null;
}

/** Ask whether the PC has allowed this phone yet. */
export async function deviceStatus(deviceId: string, token: string): Promise<DeviceStatus> {
  const { data, error } = await cloud.rpc("remote_device_status", {
    p_device: deviceId,
    p_token: token
  });
  if (error) throw new Error(friendly(error.message));
  const row = data as any;
  return {
    status: (row?.status ?? "unknown") as DeviceStatus["status"],
    desktopName: row?.desktop_name ? String(row.desktop_name) : null,
    desktopId: row?.desktop_id ? String(row.desktop_id) : null
  };
}

/** The one write a phone ever makes: a command for its PC. Returns the command
 *  id, which the phone then follows through the realtime command channel. */
export async function sendCommand(
  pairing: Pairing,
  kind: "prompt" | "stop" | "answer" | "approve" | "fetch" | "screen",
  threadId: string | null,
  payload: unknown
): Promise<string> {
  const { data, error } = await cloud.rpc("remote_send", {
    p_token: pairing.token,
    p_desktop: pairing.desktopId,
    p_kind: kind,
    p_thread: threadId,
    p_payload: payload ?? {}
  });
  if (error) throw new Error(friendly(error.message));
  return String((data as any)?.command_id ?? "");
}

/**
 * Take back a command the PC has not picked up yet, so it cannot start on its
 * own when the PC wakes. Answers whether it was cancelled; when it was not,
 * `status` says what became of it (the PC got there first: "running", "done").
 */
export async function cancelCommand(
  pairing: Pairing,
  commandId: string
): Promise<{ cancelled: boolean; status: string | null }> {
  const { data, error } = await cloud.rpc("remote_cancel", {
    p_token: pairing.token,
    p_command: commandId
  });
  if (error) throw new Error(friendly(error.message));
  const row = data as any;
  return { cancelled: row?.cancelled === true, status: row?.status ? String(row.status) : null };
}

/** A file this phone hands to its PC, after the upload lands. */
export interface UploadedFile {
  path: string;
  name: string;
  mime: string;
  size: number;
}

/**
 * Upload one file for the PC to pick up. The path starts with the account id,
 * so the bucket's own rules let only this account touch it; the PC downloads
 * it before the run starts and re-saves it as a normal attachment.
 */
export async function uploadRemoteFile(desktopId: string, file: File): Promise<UploadedFile> {
  const uid = await signedInUserId();
  if (!uid) throw new Error("Your session ended - sign in again, then attach the file.");
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80) || "file";
  const path = `${uid}/${desktopId}/${crypto.randomUUID()}-${safe}`;
  const options = { contentType: file.type || "application/octet-stream" };

  let { error } = await cloud.storage.from("remote-files").upload(path, file, options);
  if (error && soundsLikeStaleToken(error.message)) {
    // The phone may have slept past the token's hour. One fresh refresh and
    // one more try, so the same file lands without the user doing anything.
    await cloud.auth.refreshSession().catch(() => {});
    ({ error } = await cloud.storage.from("remote-files").upload(path, file, options));
  }
  if (error) throw new Error(friendly(error.message));
  return { path, name: file.name, mime: file.type || "application/octet-stream", size: file.size };
}

/** The account id behind the stored session; the client refreshes it when due. */
async function signedInUserId(): Promise<string | null> {
  const { data } = await cloud.auth.getSession();
  return data.session?.user?.id ?? null;
}

/** Whether an upload error reads as a stale token rather than a real refusal. */
function soundsLikeStaleToken(message: string): boolean {
  const text = (message || "").toLowerCase();
  return text.includes("jwt") || text.includes("token") || text.includes("401");
}

/** One model as the desk's own picker shows it: a name and its window. */
export interface RemoteModelOption {
  provider: string;
  model: string;
  label: string;
  context: string;
  /** Index into the catalog's `ladders`: the effort stops this name offers. */
  ladder?: number;
  /** The level the desk keeps for this name. */
  effort?: string;
  /** The plan's usage claim, when the name is a house alias (no longer shown). */
  usage?: string;
  /** Input, output and cached price, USD per 1M tokens (desks from 0.2.130). */
  price?: number[];
  /** The company that publishes the name, when it has a known maker. */
  company?: string;
}

/** One composer mode as the desk's own picker shows it. */
export interface RemoteModeOption {
  id: string;
  label: string;
  hint: string;
}

/** The desk's model menu, carried on its row so the phone shows the same. */
export interface RemoteCatalog {
  /** The ladder of the model the desk is on (all a desk before 0.2.127 sends). */
  efforts: Array<{ id: string; label: string }>;
  /** Every model's own ladder, pointed at by index (desk 0.2.127 and later). */
  ladders?: Array<Array<{ id: string; label: string }>>;
  /** The Chat side's names: each one's ladder and the level the desk keeps. */
  chat?: Array<{ model: string; ladder: number; effort: string }>;
  models: RemoteModelOption[];
  current?: { provider: string; model: string };
  /** The desk's composer modes (None, Plan, Ask, Build, Ultra, Fast). */
  modes?: RemoteModeOption[];
  /** The mode the desk is set to right now. */
  mode?: string;
  /** What the desk can do beyond the menu ("preview-live", "preview-replay", ...). */
  features?: string[];
  /** The Code side's folders, empty ones too (desk "manage-folders"). */
  projects?: Array<{ path: string; name: string }>;
  /** The names given to folders, by path. */
  folderNames?: Record<string, string>;
  /** The coding agents on the PC while Bridge messages from the phone are on; `phone` false = computer only. */
  bridgeAgents?: Array<{ id: string; name: string; phone: boolean }>;
  /** What the desk already read of those agents' limits (desk "agent-limits"). */
  bridgeLimits?: PhoneAgentLimits[];
}

export interface DesktopRow {
  id: string;
  name: string;
  remote_enabled: boolean;
  last_seen_at: string | null;
  app_version: string | null;
  reasoning_effort: string | null;
  catalog: RemoteCatalog | null;
}

/** The account's PCs, as the pairing screen lists them. */
export async function desktops(): Promise<DesktopRow[]> {
  const columns =
    "id, name, remote_enabled, last_seen_at, app_version, reasoning_effort, catalog";
  const legacy = "id, name, remote_enabled, last_seen_at, app_version";
  const read = (list: string) =>
    cloud
      .from("remote_desktops")
      .select(list)
      .order("last_seen_at", { ascending: false });
  let { data, error } = await read(columns);
  // A server whose schema predates the phone's model menu must not blank the
  // pairing screen: read the older columns and let the menu stay hidden.
  if (error && /column|schema cache/i.test(error.message)) {
    ({ data, error } = await read(legacy));
  }
  if (error) throw new Error(friendly(error.message));
  return (data ?? []) as unknown as DesktopRow[];
}

export interface CommandOutcome {
  status: "pending" | "running" | "done" | "failed";
  error: string | null;
}

/**
 * One command row's outcome. The PC's refusal of a command lands here and
 * nowhere else, so a viewer that wants to explain "why nothing is happening"
 * has to ask for it.
 */
export async function commandState(id: string): Promise<CommandOutcome | null> {
  if (!id) return null;
  const { data, error } = await cloud
    .from("remote_commands")
    .select("status, error")
    .eq("id", id)
    .maybeSingle();
  if (error) return null;
  if (!data) return null;
  const row = data as { status?: string; error?: string | null };
  return {
    status: (row.status ?? "pending") as CommandOutcome["status"],
    error: row.error ?? null
  };
}

export interface ThreadRow {
  id: string;
  title: string;
  scope: string;
  updated_ms: number;
  model: string | null;
  provider: string | null;
  /** The newest message's role and times (text from the snapshot): whether a reply is still being written. */
  last_role?: string | null;
  last_started?: string | null;
  last_ended?: string | null;
}

/** The chat list for one PC; the transcript stays out of this read. */
/** How far back the Working and Done board looks: older chats are not news. */
const BOARD_WINDOW_MS = 3 * 86_400_000;

export async function threadList(desktopId: string): Promise<ThreadRow[]> {
  const [list, recent] = await Promise.all([
    cloud
      .from("remote_threads")
      .select("id, title, scope, updated_ms, model, provider")
      .eq("desktop_id", desktopId)
      .eq("hidden", false)
      .order("updated_ms", { ascending: false }),
    // The newest message's role and times, read only for recent chats: each read
    // opens that chat's whole snapshot on the server, and this runs every second
    // or so while a reply streams.
    cloud
      .from("remote_threads")
      .select(
        "id, last_role:snapshot->messages->-1->>role, last_started:snapshot->messages->-1->>startedMs, last_ended:snapshot->messages->-1->>endedMs"
      )
      .eq("desktop_id", desktopId)
      .eq("hidden", false)
      .gte("updated_ms", Date.now() - BOARD_WINDOW_MS)
  ]);
  if (list.error) throw new Error(friendly(list.error.message));
  // The board is extra: if its read fails, the list still shows.
  // The typed client cannot parse "->-1" (the last array item); PostgREST can.
  const last = new Map(((recent.error ? [] : recent.data ?? []) as unknown as ThreadRow[]).map((row) => [row.id, row]));
  return (list.data ?? []).map((row) => ({ ...row, ...last.get(row.id) }) as ThreadRow);
}

export interface ThreadSnapshot {
  revision: number;
  snapshot: any;
}

export async function threadSnapshot(id: string): Promise<ThreadSnapshot | null> {
  const { data, error } = await cloud
    .from("remote_threads")
    .select("revision, snapshot")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!data) return null;
  return { revision: Number(data.revision ?? 0), snapshot: data.snapshot };
}

/**
 * Just the newest revision of a chat: a few bytes, cheap enough to ask for
 * often. A phone whose realtime socket slept through an update has no other way
 * to learn that the desk moved on.
 */
export async function threadRevision(id: string): Promise<number | null> {
  const { data, error } = await cloud
    .from("remote_threads")
    .select("revision")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!data) return null;
  return Number(data.revision ?? 0);
}

/** The plan's windows, as account_usage() answers them (read with planFromAccountUsage). */
export async function readPlanUsage(): Promise<unknown> {
  const { data, error } = await cloud.rpc("account_usage");
  if (error) throw new Error(friendly(error.message));
  return data;
}

/** The account's own usage history over `days`, bucketed in this phone's local time. */
export async function readUsageHistory(days: number): Promise<unknown> {
  // getTimezoneOffset is minutes west of UTC; the server wants minutes east.
  const { data, error } = await cloud.rpc("my_usage_history", { p_days: days, p_offset_minutes: -new Date().getTimezoneOffset() });
  if (error) throw new Error(friendly(error.message));
  return data;
}
