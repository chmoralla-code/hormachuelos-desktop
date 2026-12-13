// The Hormachuelos account, shared with the website.
//
// The app talks to the same Supabase project as hormachuelos.vercel.app: the
// same email and password open both, and the app pushes its usage snapshot so
// the website account page shows the same numbers. The publishable key is
// public by design; nothing secret ships in the app.

import { createClient, type RealtimeChannel, type Session } from "@supabase/supabase-js";
import { api, type ServerModelUsage, type UsageSummary } from "./ipc";
import { PROVIDERS } from "./components/models";
import type { UsageRefills } from "./components/usage";

export type { Session };

const SUPABASE_URL = "https://harkwgkotfovpsctoxuy.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";
const ALL_MODEL_IDS = [
  ...new Set(PROVIDERS.flatMap((provider) => provider.models.map((model) => model.model)))
];

export const cloud = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storageKey: "hormachuelos-account",
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false
  }
});

/** Plain words for the errors the auth server sends back. */
export function friendlyCloudError(message: string): string {
  const text = message.toLowerCase();
  if (text.includes("invalid login credentials"))
    return "Email or password is incorrect.";
  if (text.includes("email not confirmed"))
    return "Please confirm your email first - check your inbox for the link.";
  if (text.includes("already registered"))
    return "That email already has an account - log in instead.";
  if (text.includes("password should be at least"))
    return "That password is too short - use at least 6 characters.";
  if (text.includes("rate") || text.includes("too many"))
    return "Too many attempts - please wait a minute and try again.";
  if (text.includes("failed to fetch") || text.includes("network"))
    return "Can't reach the server - check your connection and try again.";
  return message;
}

export async function currentSession(): Promise<Session | null> {
  try {
    const { data } = await cloud.auth.getSession();
    return data.session;
  } catch {
    return null;
  }
}

/**
 * POST to one of the project's edge functions with the user's own login.
 * Answers with the HTTP status and the JSON body; status 0 means it never
 * arrived (offline), 401 that nobody is signed in.
 */
export async function callFunction(name: string, body: unknown): Promise<{ status: number; data: any }> {
  const session = await currentSession();
  if (!session) return { status: 401, data: { message: "Log in first." } };
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

export async function logIn(email: string, password: string): Promise<Session> {
  const { data, error } = await cloud.auth.signInWithPassword({ email, password });
  if (error) throw new Error(friendlyCloudError(error.message));
  if (!data.session) throw new Error("No session came back - please try again.");
  return data.session;
}

/** Returns true when the address still needs the emailed confirmation click. */
export async function signUp(email: string, password: string): Promise<boolean> {
  const { data, error } = await cloud.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: "https://hormachuelos.vercel.app/account.html" }
  });
  if (error) throw new Error(friendlyCloudError(error.message));
  return !data.session;
}

export async function logOut(): Promise<void> {
  try {
    // Local: this PC only. A global sign-out would revoke the account's other
    // sessions too - the phone would keep working until its next token
    // refresh, then suddenly ask to sign in again.
    await cloud.auth.signOut({ scope: "local" });
  } catch {
    /* signing out must never fail loudly */
  }
  // The device id identifies this PC to the account that issued it; without a
  // session it means nothing, and keeping it around is what lets a later
  // sign-in write under the wrong account.
  setDeviceId(null);
}

/** Refresh failures that mean the session is gone, not that Auth is busy. */
const DEAD_SESSION_CODES = new Set([
  "refresh_token_not_found",
  "refresh_token_already_used",
  "session_not_found",
  "session_expired",
  "user_not_found",
  "user_banned"
]);

/**
 * The gateway refused this PC's sign-in token. A session signed out from
 * elsewhere (another device's "sign out everywhere") keeps an access token
 * that looks fine here: auth-js holds on to it until it expires, up to an
 * hour, even after its refresh token was refused. Every run would retry that
 * dead token meanwhile. So ask for a new one now: a live session hands it
 * back, and a dead one is signed out here, which brings up the sign-in screen.
 */
export async function renewRefusedSession(): Promise<string | null> {
  const { data, error } = await cloud.auth.refreshSession();
  if (data.session?.access_token) return data.session.access_token;
  const code = (error as { code?: string } | null)?.code ?? "";
  if (DEAD_SESSION_CODES.has(code) || error?.name === "AuthSessionMissingError") await logOut();
  return null;
}

export function onAuthChange(
  handler: (session: Session | null, event: string) => void
): void {
  cloud.auth.onAuthStateChange((event, session) => handler(session, event));
}

// ── signing in through the browser ─────────────────────────────────────────
// No password is ever typed into the app. The app asks the server for a code,
// opens hormachuelos.com with it, and the account owner approves the PC there.
// Only an approved code - approved by a signed-in account - yields a session,
// and that session belongs to the account that approved it.

const FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1/device-token`;

/** How long the waiting screen keeps asking before it gives up. */
const DEVICE_POLL_MS = 3_000;

const DEVICE_KEY = "hormachuelos-device";

/** The device these numbers belong to, so the account can sign this PC out. */
export function deviceId(): string | null {
  try {
    return window.localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
}

export function setDeviceId(id: string | null): void {
  try {
    if (id) window.localStorage.setItem(DEVICE_KEY, id);
    else window.localStorage.removeItem(DEVICE_KEY);
  } catch {
    /* Storage blocked: this PC simply will not appear in the device list. */
  }
}

/** "MY-LAPTOP (Windows)": what the account page lists for this PC. */
async function clientName(): Promise<string> {
  const platform = navigator.platform || "";
  const kind = /win/i.test(platform) ? "Windows" : /mac/i.test(platform) ? "Mac" : "PC";
  const name = await api.computerName().catch(() => "");
  return name ? `${name} (${kind})` : kind === "Windows" ? "Windows PC" : kind;
}

const MACHINE_KEY = "hormachuelos-machine";

/**
 * A random id this app keeps for its computer, made once. Approving the same
 * computer again then updates its row on the account page instead of adding a
 * new one. It survives logging out; it says nothing about the person.
 */
function machineId(): string | null {
  try {
    let id = window.localStorage.getItem(MACHINE_KEY);
    if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      id = crypto.randomUUID();
      window.localStorage.setItem(MACHINE_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

export interface DeviceStart {
  user_code: string;
  device_code: string;
  interval: number;
}

/** 52x are the gateway's "origin unreachable" family: a shut door, not a no. */
function gatewayStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 529);
}

/** The status the sign-in function tucked into its own error text, if any. */
function statusIn(text: string): number | null {
  const found = /\((\d{3})\)/.exec(text);
  return found ? Number(found[1]) : null;
}

/**
 * Ask the server for a code, with a couple of quiet retries: these gateway
 * hiccups last seconds, and a person waiting to log in should not be handed a
 * raw status number for them.
 */
export async function startDeviceLogin(): Promise<DeviceStart> {
  let message = "Could not reach the sign-in service.";
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 900 * (attempt - 1)));
    let response: Response;
    try {
      response = await fetch(FUNCTIONS_URL, {
        method: "POST",
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", client_name: await clientName(), machine_id: machineId() })
      });
    } catch {
      message = "Can't reach the sign-in service - check your connection and try again.";
      continue;
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok && body?.user_code && body?.device_code) {
      return {
        user_code: body.user_code,
        device_code: body.device_code,
        interval: typeof body.interval === "number" ? body.interval : DEVICE_POLL_MS / 1000
      };
    }
    const detail = typeof body?.error === "string" && body.error ? body.error : "";
    const status = statusIn(detail) ?? response.status;
    if (!gatewayStatus(status)) {
      throw new Error(detail || `Could not start the sign-in (${response.status}).`);
    }
    message = "The sign-in service is briefly unavailable. Please try again in a minute.";
  }
  throw new Error(message);
}

export type DevicePoll =
  | { status: "pending" | "denied" | "expired" | "consumed" | "unknown" }
  | { status: "approved"; device_id: string | null; device_name: string | null };

/**
 * One check of a waiting authorization. On approval the browser has already
 * said yes; this installs the session the server minted for it.
 */
export async function pollDeviceLogin(deviceCode: string): Promise<DevicePoll> {
  const response = await fetch(FUNCTIONS_URL, {
    method: "POST",
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "poll", device_code: deviceCode })
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const detail = typeof body?.error === "string" && body.error ? body.error : "";
    const status = statusIn(detail) ?? response.status;
    if (gatewayStatus(status)) throw new Error("Still checking - the sign-in service hiccuped.");
    throw new Error(detail || "Could not check the sign-in.");
  }
  if (body?.status !== "approved") {
    const waiting = body?.status;
    if (waiting === "denied" || waiting === "expired" || waiting === "consumed" || waiting === "unknown") {
      return { status: waiting };
    }
    return { status: "pending" };
  }

  const session = body.session;
  if (!session?.access_token || !session?.refresh_token) {
    throw new Error("The sign-in came back incomplete. Please try again.");
  }

  // Store which device this is before the session goes in: installing the
  // session fires the auth listeners, and the phone layer reads this id the
  // moment it hears about the account. Stored the other way round, it grabs
  // the previous account's device id, and the machine row it writes under the
  // new account is turned away for belonging to someone else.
  setDeviceId(typeof body.device_id === "string" ? body.device_id : null);

  const { error } = await cloud.auth.setSession({
    access_token: session.access_token,
    refresh_token: session.refresh_token
  });
  if (error) throw new Error(error.message);

  return {
    status: "approved",
    device_id: body.device_id ?? null,
    device_name: body.device_name ?? null
  };
}

/** The account fields an admin edit can change while the app is running. */
export interface AccountRow {
  plan: string;
  plan_label: string | null;
  /** When the free month runs out; null while a trial is not in play. */
  trial_ends_at?: string | null;
  admin_reset_at: string | null;
  usage_set_at: string | null;
  usage_set_pct: number | null;
  /** The dashboard's switches: the weekly cap (off = a rolling month) and
   *  the 5-hour cap. Missing on a database from before them. */
  limit_weekly_on?: boolean | null;
  limit_5h_on?: boolean | null;
  /** The account's window: "week", "day" or "month". */
  usage_window?: string | null;
  /** A payment opened the one-time setup and the client has not chosen yet. */
  usage_setup_pending?: boolean | null;
}

/** The plan the account holds: billing sets it, the app only reads it. */
export async function pullAccount(): Promise<AccountRow | null> {
  const session = await currentSession();
  if (!session) return null;

  const fetch = async (columns: string) => {
    const { data, error } = await cloud
      .from("app_usage")
      .select(columns)
      .eq("user_id", session.user.id)
      .maybeSingle();
    return { row: (data as unknown as AccountRow | null) ?? null, error };
  };

  const withSwitches = await fetch(
    "plan, plan_label, trial_ends_at, admin_reset_at, usage_set_at, usage_set_pct, limit_weekly_on, limit_5h_on, usage_window, usage_setup_pending"
  );
  if (!withSwitches.error) return withSwitches.row;

  const withTrial = await fetch(
    "plan, plan_label, trial_ends_at, admin_reset_at, usage_set_at, usage_set_pct"
  );
  if (!withTrial.error) return withTrial.row;

  // The trial columns arrive with scripts\trial.sql. If a build is installed
  // before that migration is run, the account would fail to load and a paying
  // customer would silently lose their plan - so ask again without them.
  const withoutTrial = await fetch(
    "plan, plan_label, admin_reset_at, usage_set_at, usage_set_pct"
  );
  if (withoutTrial.error) throw new Error(withoutTrial.error.message);
  return withoutTrial.row ? { ...withoutTrial.row, trial_ends_at: null } : null;
}

/**
 * The account's provider/model access; empty lists mean "not restricted".
 * Global hidden_models is applied here as well, so a hidden name is absent
 * even for an unrestricted account. An older database without the table keeps
 * the previous client_access-only behavior.
 */
export async function pullAccess(): Promise<{
  providers: string[];
  models: string[];
} | null> {
  const session = await currentSession();
  if (!session) return null;
  const [accessResult, hiddenResult] = await Promise.all([
    cloud.rpc("my_client_access"),
    cloud.from("hidden_models").select("model_id")
  ]);
  if (accessResult.error) throw new Error(accessResult.error.message);
  const hidden = hiddenResult.error
    ? new Set<string>()
    : new Set<string>(
        ((hiddenResult.data ?? []) as Array<{ model_id: string }>).map((row) => row.model_id)
      );
  const access = (accessResult.data ?? { providers: [], models: [] }) as {
    providers: string[];
    models: string[];
  };
  const baseModels = access.models.length > 0 ? access.models : ALL_MODEL_IDS;
  return {
    providers: access.providers,
    models: baseModels.filter((model) => !hidden.has(model))
  };
}

export async function pullProviderKey(provider: string): Promise<string | null> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no key was asked for.");
  if (provider === "hormachuelos") return session.access_token;
  const { data, error } = await cloud.rpc("my_api_key", { p_provider: provider });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  const key = typeof row?.secret === "string" ? row.secret.trim() : "";
  return key || null;
}

export async function reportRejectedKey(provider: string, keyTail: string, detail: string): Promise<void> {
  const session = await currentSession();
  if (!session) return;
  await cloud.rpc("report_rejected_key", {
    p_provider: provider,
    p_key_tail: keyTail,
    p_detail: detail.slice(0, 300)
  });
}

/** One question round, as the dashboard counts it. No question text leaves the
 *  machine - only its shape and what became of it. */
export interface AskReport {
  mode: string;
  questions: number;
  withOptions: boolean;
  withPreview: boolean;
  /** answered | partial | skipped | dismissed | timed_out | phone */
  outcome: string;
  remembered: number;
  /** From the card appearing to the round ending. */
  ms: number;
}

export async function reportAsk(report: AskReport): Promise<void> {
  const session = await currentSession();
  if (!session) return;
  await cloud.rpc("report_ask", {
    p_mode: report.mode.slice(0, 20),
    p_questions: report.questions,
    p_with_options: report.withOptions,
    p_with_preview: report.withPreview,
    p_outcome: report.outcome,
    p_remembered: report.remembered,
    p_ms: Math.max(0, Math.round(report.ms))
  });
}

export interface BackupAccount {
  provider: string;
  model: string;
  secret: string;
  primaryFull: boolean;
}

export async function pullBackupAccount(): Promise<BackupAccount | null> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no backup was asked for.");
  const { data, error } = await cloud.rpc("my_backup_key");
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  const secret = typeof row?.secret === "string" ? row.secret.trim() : "";
  if (!row || !secret || !row.provider || !row.model) return null;
  return {
    provider: String(row.provider),
    model: String(row.model),
    secret,
    primaryFull: Boolean(row.primary_full)
  };
}

export interface AliasRoute {
  aliasId: string;
  provider: string;
  model: string;
  key: string;
}

/**
 * One renamed house name: the words the dashboard set for it. The id never
 * changes, so a rename reaches every existing client without touching an
 * access list.
 */
export interface AliasLabel {
  aliasId: string;
  label: string;
  company: string | null;
}

export async function pullAliasLabels(): Promise<AliasLabel[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no names were asked for.");
  const { data, error } = await cloud.rpc("public_alias_labels");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({
      aliasId: String(row?.alias_id ?? "").trim(),
      label: String(row?.label ?? "").trim(),
      company: row?.company ? String(row.company).trim() : null
    }))
    .filter((entry) => entry.aliasId && entry.label);
}

/** One house name as the dashboard lists it, for a build that never shipped it. */
export interface HouseName {
  aliasId: string;
  label: string;
  company: string | null;
  topTierOnly: boolean;
  context: string;
}

/**
 * Every house name the dashboard has, in the words and rules it set. This is
 * what lets the dashboard add a name that is pickable on the next refresh with
 * no client update: the app merges the entries its build lacks onto the house
 * shelf (models.ts setServerHouseNames). No session, or a database without the
 * function yet, throws so the caller keeps the shelf it already has.
 */
export async function pullHouseNames(): Promise<HouseName[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no names were asked for.");
  const { data, error } = await cloud.rpc("public_house_names");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({
      aliasId: String(row?.alias_id ?? "").trim(),
      label: String(row?.label ?? "").trim(),
      company: row?.company ? String(row.company).trim() : null,
      topTierOnly: row?.top_tier_only === true,
      context: String(row?.context ?? "").trim()
    }))
    .filter((entry) => entry.aliasId && entry.label);
}

/** One house name's usage multiple, as the dashboard set it. */
export interface AliasMultiple {
  aliasId: string;
  multiple: number;
}

/**
 * The oldest app version the account server still supports, or null when it
 * names none (or cannot be reached - an unreachable server never nags).
 * Readable signed out too, so a client who is not signed in is told as well.
 */
export async function pullMinAppVersion(): Promise<string | null> {
  try {
    const { data, error } = await cloud.rpc("app_min_version");
    if (error) return null;
    const version = typeof data === "string" ? data.trim() : "";
    return /^\d+\.\d+\.\d+/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** One house name's delivery pace, in tokens per second. */
export interface AliasPace {
  aliasId: string;
  tps: number;
}

export async function pullAliasPace(): Promise<AliasPace[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no pace figures were asked for.");
  const { data, error } = await cloud.rpc("public_alias_pace");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({
      aliasId: String(row?.alias_id ?? "").trim(),
      tps: Number(row?.tps)
    }))
    .filter((entry) => entry.aliasId && Number.isFinite(entry.tps) && entry.tps > 0);
}

/** One house name's settings from the dashboard's Models tab; null keeps the build's own. */
export interface HouseSettings {
  aliasId: string;
  efforts: string[] | null;
  paceMin: number | null;
  paceMax: number | null;
  fastMin: number | null;
  fastMax: number | null;
  /** The price card in USD per 1M tokens; all three or none. */
  priceInput: number | null;
  priceOutput: number | null;
  priceCache: number | null;
  /** The picker card says "Free" instead of the figures (display only). */
  priceFree: boolean;
  /** Minimal and Extra High on the ladder go out as themselves (config.rs lists_level). */
  levelsAsListed: boolean;
}

/** Every house name's ladder, tok/s bands and price card, as the dashboard set them. */
export async function pullHouseSettings(): Promise<HouseSettings[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no house settings were asked for.");
  const { data, error } = await cloud.rpc("public_house_settings");
  if (error) throw new Error(error.message);
  const figure = (value: unknown) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({
      aliasId: String(row?.alias_id ?? "").trim(),
      efforts: Array.isArray(row?.efforts) ? row.efforts.map((level: unknown) => String(level)) : null,
      paceMin: figure(row?.pace_min),
      paceMax: figure(row?.pace_max),
      fastMin: figure(row?.fast_min),
      fastMax: figure(row?.fast_max),
      priceInput: figure(row?.price_input),
      priceOutput: figure(row?.price_output),
      priceCache: figure(row?.price_cache),
      priceFree: row?.price_free === true,
      levelsAsListed: row?.levels_as_listed === true
    }))
    .filter((entry) => entry.aliasId);
}

/** One maker's uploaded logo, as a data URL (`data:image/...;base64,...`). */
export interface ProviderLogo {
  company: string;
  logo: string;
}

/**
 * Every maker logo the dashboard uploaded, read at sign-in and on the refresh
 * tick. Only a base64 image data URL is accepted, so a row can never smuggle
 * markup into the picker's mark.
 */
export async function pullProviderLogos(): Promise<ProviderLogo[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no provider logos were asked for.");
  const { data, error } = await cloud.rpc("public_provider_logos");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({ company: String(row?.company ?? "").trim(), logo: String(row?.logo ?? "") }))
    .filter(
      (entry) =>
        entry.company &&
        entry.logo.length <= 400_000 &&
        /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(entry.logo)
    );
}
export async function pullAliasUsage(): Promise<AliasMultiple[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no multiples were asked for.");
  const { data, error } = await cloud.rpc("public_alias_usage");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({
      aliasId: String(row?.alias_id ?? "").trim(),
      multiple: Number(row?.multiple)
    }))
    .filter((entry) => entry.aliasId && Number.isFinite(entry.multiple) && entry.multiple > 0);
}

export async function pullAliasRoutes(): Promise<AliasRoute[]> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no routes were asked for.");
  const { data, error } = await cloud.rpc("my_alias_routes");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : [])
    .map((row: any) => ({
      aliasId: String(row?.alias_id ?? ""),
      provider: String(row?.provider ?? ""),
      model: String(row?.model ?? ""),
      key: typeof row?.secret === "string" ? row.secret.trim() : ""
    }))
    .filter((route) => route.aliasId && route.provider && route.model && route.key);
}

export async function pullFreeKey(avoid: string | null = null): Promise<string | null> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no key was asked for.");
  const { data, error } = await cloud.rpc("my_free_key", { p_avoid: avoid });
  if (error) throw new Error(error.message);
  const key = typeof data === "string" ? data.trim() : "";
  return key || null;
}

export async function pullFreeFallbackKey(): Promise<string | null> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in - no key was asked for.");
  const { data, error } = await cloud.rpc("my_free_fallback_key");
  if (error) throw new Error(error.message);
  const key = typeof data === "string" ? data.trim() : "";
  return key || null;
}

/** Today's free Haiku time as the account measures it (my_free_haiku). */
export interface FreeHaiku {
  enabled: boolean;
  /** Why a run would be refused right now; null while time is left. */
  reason: "off" | "email" | "verify" | "global" | "minutes" | "auth" | null;
  allowanceMs: number;
  usedMs: number;
  /** Referral time, spent after the day's allowance; already in remainingMs. */
  bonusMs: number;
  remainingMs: number;
  /** Midnight Manila, when the day starts over; null if the server sent none. */
  resetsAt: number | null;
  paid: boolean;
  /** One started hour's length; 0 from a server before free hours, which
   *  counted working time instead and has no Start. */
  sessionMs: number;
  /** When the running free hour ends; null while none runs. */
  sessionEndsAt: number | null;
  /** Hours (or the day's last part-hour) still to start today, referral time included. */
  sessionsLeft: number;
}

/** A free hour is running now: the free names answer without a Start. */
export function freeHourRunning(state: FreeHaiku | null): boolean {
  return state?.sessionEndsAt != null && state.sessionEndsAt > Date.now();
}

/** my_free_haiku's row in the app's shape. */
function toFreeHaiku(data: any): FreeHaiku {
  const resets = typeof data.resets_at === "string" ? Date.parse(data.resets_at) : NaN;
  const ends = typeof data.session_ends_at === "string" ? Date.parse(data.session_ends_at) : NaN;
  return {
    enabled: data.enabled === true,
    reason: typeof data.reason === "string" ? data.reason : null,
    allowanceMs: Number(data.allowance_ms) || 0,
    usedMs: Number(data.used_ms) || 0,
    bonusMs: Number(data.bonus_ms) || 0,
    remainingMs: Number(data.remaining_ms) || 0,
    resetsAt: Number.isFinite(resets) ? resets : null,
    paid: data.paid === true,
    sessionMs: Number(data.session_ms) || 0,
    sessionEndsAt: Number.isFinite(ends) ? ends : null,
    sessionsLeft: Number(data.sessions_left) || 0
  };
}

/**
 * The picker's free Haiku timer. `device` is this PC's fingerprint, so time
 * already spent here by another account counts too. Null when signed out or
 * the read failed: the picker then shows no Free UI rather than a guess.
 */
export async function pullFreeHaiku(device: string | null): Promise<FreeHaiku | null> {
  const session = await currentSession();
  if (!session) return null;
  const { data, error } = await cloud.rpc("my_free_haiku", { p_device: device });
  if (error || !data) return null;
  return toFreeHaiku(data);
}

/**
 * The Start button: begins the account's next free hour (one already running
 * is left as it is). `refused` is why none started ("minutes" when the day is
 * used up), null when an hour now runs.
 */
export async function startFreeHour(device: string | null): Promise<{ state: FreeHaiku; refused: string | null }> {
  const session = await currentSession();
  if (!session) throw new Error("Not signed in");
  const { data, error } = await cloud.rpc("start_my_free_hour", { p_device: device });
  if (error || !data) throw new Error(error?.message ?? "No answer from the account");
  return { state: toFreeHaiku(data), refused: typeof data.refused === "string" ? data.refused : null };
}

/** Everything this account has used since it joined - never reset. */
export interface UsageTotal {
  realTokens: number;
  planTokens: number;
  since: string | null;
}

export async function pullUsageTotal(): Promise<UsageTotal | null> {
  const session = await currentSession();
  if (!session) return null;
  const { data, error } = await cloud.rpc("my_usage_total");
  if (error || !data) return null;
  return {
    realTokens: Number(data.real_tokens) || 0,
    planTokens: Number(data.plan_tokens) || 0,
    since: typeof data.first_at === "string" ? data.first_at : null
  };
}

/** Usage reset cards the dashboard gave this account (usage_reset_cards). */
export interface ResetCards {
  /** Cards that can still be spent: zero once their week is over. */
  available: number;
  used: number;
  /** When the unused cards stop working (a week after the last gift), or null. */
  expiresAt: string | null;
  /** True when the account's only limit is the month: there a card refills
   *  the whole month (use_usage_reset_card) instead of the short meters. */
  monthOnly: boolean;
}

export async function pullResetCards(): Promise<ResetCards | null> {
  const session = await currentSession();
  if (!session) return null;
  const [withDate, limits] = await Promise.all([
    cloud.from("usage_reset_cards").select("available, used, expires_at").eq("user_id", session.user.id).maybeSingle(),
    cloud.from("app_usage").select("usage_window, limit_5h_on").eq("user_id", session.user.id).maybeSingle()
  ]);
  // Before the expiry column exists (20261211200000) the read without it still works.
  const cards = withDate.error
    ? await cloud.from("usage_reset_cards").select("available, used").eq("user_id", session.user.id).maybeSingle()
    : withDate;
  if (cards.error) return null;
  const monthOnly = limits.data?.usage_window === "month" && limits.data?.limit_5h_on !== true;
  const date: unknown = (cards.data as { expires_at?: unknown } | null)?.expires_at;
  const expiresAt = typeof date === "string" ? date : null;
  const expired = expiresAt !== null && Date.parse(expiresAt) <= Date.now();
  return {
    available: expired ? 0 : Number(cards.data?.available) || 0,
    used: Number(cards.data?.used) || 0,
    expiresAt,
    monthOnly
  };
}

/** What spending a card left: the cards and what is left of the month. */
export interface ResetCardResult {
  cardsLeft: number;
  /** The card refilled the whole month (a monthly-only plan). */
  monthRefilled: boolean;
  monthlyLimit: number | null;
  monthlyRemaining: number | null;
}

/**
 * Spend one card: the 5-hour, daily or weekly meter goes back to zero, and
 * the month's spend stays (use_usage_reset_card, the dashboard's keep-monthly
 * reset); on a monthly-only plan the whole month refills instead. Throws the
 * server's own sentence when there is no card to spend.
 */
export async function useResetCard(): Promise<ResetCardResult> {
  const { data, error } = await cloud.rpc("use_usage_reset_card");
  if (error) throw new Error(error.message);
  const number = (value: unknown) => (Number.isFinite(Number(value)) && value !== null ? Number(value) : null);
  return {
    cardsLeft: Number(data?.cards_left) || 0,
    monthRefilled: data?.month_refilled === true,
    monthlyLimit: number(data?.monthly_limit),
    monthlyRemaining: number(data?.monthly_remaining)
  };
}

let accountChannel: RealtimeChannel | null = null;

/**
 * Follow this account's row so admin edits (a usage reset, a plan change)
 * land while the app is running instead of waiting for the next sign-in.
 * Realtime applies the same row-level security as a normal read, so a client
 * only ever hears about its own row.
 */
export async function watchAccount(
  handler: (row: AccountRow) => void
): Promise<void> {
  stopWatchingAccount();
  const session = await currentSession();
  if (!session) return;
  accountChannel = cloud
    .channel("account-row")
    .on(
      "postgres_changes",
      {
        event: "UPDATE",
        schema: "public",
        table: "app_usage",
        filter: `user_id=eq.${session.user.id}`
      },
      (payload) => handler(payload.new as unknown as AccountRow)
    )
    .subscribe();
}

export function stopWatchingAccount(): void {
  if (!accountChannel) return;
  void cloud.removeChannel(accountChannel);
  accountChannel = null;
}

/** The providers/models an admin grants; empty lists mean "not restricted". */
export interface AccessRow {
  providers: string[];
  models: string[];
}

let accessChannel: RealtimeChannel | null = null;

/**
 * Follow this account's model-access row so a dashboard edit (a model granted
 * or taken away) reaches the open app instead of waiting for a restart. A
 * deleted row reads as "no restriction". Realtime applies the same row-level
 * security as a normal read, so a client only ever hears about its own row.
 */
export async function watchAccess(
  handler: (row: AccessRow | null) => void
): Promise<void> {
  stopWatchingAccess();
  const session = await currentSession();
  if (!session) return;
  accessChannel = cloud
    .channel("access-row")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "client_access",
        filter: `user_id=eq.${session.user.id}`
      },
      (payload) => {
        if (payload.eventType === "DELETE") {
          handler(null);
          return;
        }
        handler(payload.new as unknown as AccessRow);
      }
    )
    .subscribe();
}

export function stopWatchingAccess(): void {
  if (!accessChannel) return;
  void cloud.removeChannel(accessChannel);
  accessChannel = null;
}

let visibilityChannel: RealtimeChannel | null = null;

/**
 * Follow the global model deny list. A dashboard hide/unhide reaches an open
 * app through this channel; the caller re-reads effective access, so the
 * client_access row and the deny list are always applied together.
 */
export async function watchModelVisibility(handler: () => void): Promise<void> {
  stopWatchingModelVisibility();
  const session = await currentSession();
  if (!session) return;
  visibilityChannel = cloud
    .channel("model-visibility")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "hidden_models"
      },
      () => handler()
    )
    .subscribe();
}

export function stopWatchingModelVisibility(): void {
  if (!visibilityChannel) return;
  void cloud.removeChannel(visibilityChannel);
  visibilityChannel = null;
}

/** An announcement banner shown under the app header across all workspaces. */
export interface AppAnnouncement {
  active: boolean;
  badge: string;
  message: string;
  linkLabel: string;
  linkUrl: string;
  revision: number;
  popupRevision: number;
  popupAt: string | null;
}

function parseAnnouncement(row: any): AppAnnouncement | null {
  if (!row || typeof row !== "object") return null;
  const rev = Number(row.revision);
  const popupRev = Number(row.popup_revision);
  return {
    active: Boolean(row.active),
    badge: String(row.badge ?? "").trim(),
    message: String(row.message ?? "").trim(),
    linkLabel: String(row.link_label ?? "").trim(),
    linkUrl: String(row.link_url ?? "").trim(),
    revision: Number.isFinite(rev) && rev >= 1 ? Math.floor(rev) : 1,
    popupRevision: Number.isFinite(popupRev) && popupRev >= 0 ? Math.floor(popupRev) : 0,
    popupAt: typeof row.popup_at === "string" && row.popup_at.trim() ? row.popup_at.trim() : null
  };
}

/** Fetch the current announcement row (works whether signed in or on the cover). */
export async function pullAppAnnouncement(): Promise<AppAnnouncement | null> {
  try {
    const { data, error } = await cloud
      .from("app_announcements")
      .select("active, badge, message, link_label, link_url, revision, popup_revision, popup_at")
      .eq("id", "current")
      .maybeSingle();
    if (error || !data) return null;
    return parseAnnouncement(data);
  } catch {
    return null;
  }
}

let announcementChannel: RealtimeChannel | null = null;

/** Listen for live announcement edits so open windows update immediately. */
export function watchAppAnnouncement(handler: (row: AppAnnouncement) => void): void {
  stopWatchingAppAnnouncement();
  try {
    announcementChannel = cloud
      .channel("app-announcements")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "app_announcements",
          filter: "id=eq.current"
        },
        (payload) => {
          if (payload.eventType === "DELETE") {
            handler({
              active: false,
              badge: "",
              message: "",
              linkLabel: "",
              linkUrl: "",
              revision: 1,
              popupRevision: 0,
              popupAt: null
            });
            return;
          }
          const parsed = parseAnnouncement(payload.new);
          if (parsed) handler(parsed);
        }
      )
      .subscribe();
  } catch {
    /* ignore realtime subscribe failure; periodic refresh still polls */
  }
}

export function stopWatchingAppAnnouncement(): void {
  if (!announcementChannel) return;
  void cloud.removeChannel(announcementChannel);
  announcementChannel = null;
}

// Usage only moves when a model call finishes, and a busy run finishes many.
// One upsert every PUSH_INTERVAL_MS keeps the account fresh without a write
// per tool result; the trailing call always sends the newest numbers.
const PUSH_INTERVAL_MS = 15_000;
let lastPushMs = 0;
let pushTimer: number | undefined;
let pending: UsageSummary | null = null;
let flushing = false;

/**
 * Drop any queued usage. Called when the account changes, so a summary the
 * previous login measured can never be flushed onto the new account's row.
 */
export function resetUsagePush(): void {
  pending = null;
  if (pushTimer !== undefined) {
    window.clearTimeout(pushTimer);
    pushTimer = undefined;
  }
}

export function pushUsage(summary: UsageSummary): void {
  pending = summary;
  const wait = Math.max(0, PUSH_INTERVAL_MS - (Date.now() - lastPushMs));
  if (wait === 0) {
    void flushUsage();
    return;
  }
  if (pushTimer === undefined) {
    pushTimer = window.setTimeout(() => {
      pushTimer = undefined;
      void flushUsage();
    }, wait);
  }
}

/**
 * The account's real windows, as the server computes them: every PC on the
 * account added together. This is what the app shows and stops at when it
 * arrives, so one allowance is shared instead of each machine keeping its own.
 * The 5-hour cap is the account's switch: limit 0 while it is off.
 */
export interface ServerUsage {
  /** The account's window, set from the dashboard: "week" (a rolling 7 days,
   *  the default), "day" (a seventh of it, from midnight PH time) or "month"
   *  (a rolling 30 days). used/limit/resetsAt describe that window. */
  window: "day" | "week" | "month";
  used: number;
  limit: number;
  resetsAt: number | null;
  fiveHourUsed: number;
  fiveHourLimit: number;
  fiveHourResetsAt: number | null;
  /** Per-model cap-weighted tokens for the rolling week, across every PC. */
  models: ServerModelUsage[];
  plan: string;
  planLabel: string;
  trialEndsAt: string | null;
  /** When the usage comes back, step by step; null from an older server. */
  refills: UsageRefills | null;
}

/** account_usage's `refills`, as the app reads it. */
function toRefills(raw: unknown): UsageRefills | null {
  const row = (raw ?? null) as Record<string, unknown> | null;
  if (!row || !Array.isArray(row.steps)) return null;
  const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);
  const steps = (row.steps as Record<string, unknown>[])
    .map((step) => ({ at: time(step?.at), tokens: Number(step?.tokens) || 0 }))
    .filter((step) => Number.isFinite(step.at));
  const fullAt = time(row.full_at);
  return {
    window: row.window === "day" || row.window === "month" ? row.window : "week",
    steps,
    fullAt: Number.isFinite(fullAt) ? fullAt : null,
  };
}

/** The account's per-model list, as account_usage() builds it. */
function toServerModels(raw: unknown): ServerModelUsage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const item = (entry ?? null) as Record<string, unknown> | null;
    if (!item || typeof item.model !== "string" || item.model === "") return [];
    const input = Number(item.input) || 0;
    const output = Number(item.output) || 0;
    const cache = Number(item.cache) || 0;
    const tokens = Number(item.tokens);
    return [
      {
        model: item.model,
        tokens: Number.isFinite(tokens) ? tokens : input + output + cache,
        input,
        output,
        cache
      }
    ];
  });
}

function toServerUsage(raw: unknown): ServerUsage | null {
  const row = (raw ?? null) as Record<string, unknown> | null;
  if (!row) return null;
  const resets = typeof row.weekly_resets_at === "string" ? Date.parse(row.weekly_resets_at) : NaN;
  const fiveResets =
    typeof row.five_hour_resets_at === "string" ? Date.parse(row.five_hour_resets_at) : NaN;
  return {
    window: row.window === "month" || row.window === "day" ? row.window : "week",
    used: Number(row.weekly_used) || 0,
    limit: Number(row.weekly_limit) || 0,
    resetsAt: Number.isFinite(resets) ? resets : null,
    fiveHourUsed: Number(row.five_hour_used) || 0,
    fiveHourLimit: Number(row.five_hour_limit) || 0,
    fiveHourResetsAt: Number.isFinite(fiveResets) ? fiveResets : null,
    models: toServerModels(row.models),
    plan: typeof row.plan === "string" ? row.plan : "",
    planLabel: typeof row.plan_label === "string" ? row.plan_label : "",
    trialEndsAt: typeof row.trial_ends_at === "string" ? row.trial_ends_at : null,
    refills: toRefills(row.refills)
  };
}

/** The account's own usage by model, bucketed for a chart: my_usage_history()'s raw answer. */
export async function pullUsageHistory(days: number, offsetMinutes: number): Promise<unknown> {
  const session = await currentSession();
  if (!session) throw new Error("Sign in to see your usage.");
  const { data, error } = await cloud.rpc("my_usage_history", { p_days: days, p_offset_minutes: offsetMinutes });
  if (error) throw new Error(error.message);
  return data;
}

/** Read the account's window without reporting anything. */
export async function pullAccountUsage(): Promise<ServerUsage | null> {
  const session = await currentSession();
  if (!session) return null;
  const { data, error } = await cloud.rpc("account_usage");
  if (error) throw new Error(error.message);
  return toServerUsage(data);
}

/**
 * Called with the account's window after every report, so the app adopts the
 * account's numbers as its own. Kept in a variable rather than imported back,
 * because main.ts owns the window and this module owns the wire.
 */
let serverUsageHandler: ((usage: ServerUsage) => void) | null = null;

export function setServerUsageHandler(handler: ((usage: ServerUsage) => void) | null): void {
  serverUsageHandler = handler;
}

/** Told when a usage report could not be sent (see flushUsage). */
let usageReportFailed: ((detail: string) => void) | null = null;

/**
 * Be told each time a usage report fails. A report that keeps failing leaves
 * the account short of this PC's usage until the gateway refuses it, and the
 * failure used to be a console line nobody saw.
 */
export function onUsageReportFailed(handler: (detail: string) => void): void {
  usageReportFailed = handler;
}

/**
 * The two answers that mean this PC is no longer approved on the account -
 * report_usage's own words (supabase, `report_usage`): no row for this PC at
 * all, or a row that was signed out from the website. Neither is fixed by
 * waiting, updating or restarting: only signing in again is. Until then every
 * report fails, the account sees nothing this PC spends, and the gateway
 * eventually refuses the account as "usage has not been reported" - which the
 * client reads as the models being busy.
 */
const DEVICE_REFUSED = /this pc (?:was signed out|is not authorized)/i;

/** Told when reports are refused because this PC is signed out (see above). */
let deviceRefused: (() => void) | null = null;

/** Be told when the account refuses this PC's reports until it signs in again. */
export function onUsageReportDeviceRefused(handler: (() => void) | null): void {
  deviceRefused = handler;
}

/**
 * Whether this PC is still an approved device on the account, asked before
 * the first report rather than after the run that needed it.
 *
 * Null when the answer is not knowable (signed out, offline, or this PC has
 * no id yet - a fresh sign-in writes it): only a definite "no" is worth
 * telling the client about.
 */
export async function thisDeviceAuthorized(): Promise<boolean | null> {
  const id = deviceId();
  if (!id) return null;
  if (!(await currentSession())) return null;
  const { data, error } = await cloud.rpc("my_devices");
  if (error || !Array.isArray(data)) return null;
  return data.some((row: any) => String(row?.id ?? "") === id);
}

/**
 * Report what this PC spent since its last report, and adopt the account's
 * answer. What is sent is the increase in this machine's own ledger, so several
 * PCs add up on the server instead of overwriting each other, and the window
 * that comes back - not the local tally - is what the app shows and stops at.
 */
/** The most report pieces one flush sends; 20 x 400M covers any real backlog. */
const MAX_REPORT_PIECES = 20;

async function flushUsage(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const summary = pending;
    pending = null;
    if (!summary) return;
    const session = await currentSession();
    if (!session) return;
    lastPushMs = Date.now();

    // The summary the panel holds is the account's window, with every PC's
    // spending already in it; the delta the server adds has to come from this
    // machine's own ledger instead. That goes for the per-model part too: the
    // report carries this machine's own cap-weighted model deltas, added to the
    // account's model ledger server-side. The key stays the same until the
    // account answers, so a reply lost after the tokens landed is a retry, not
    // new spending.
    //
    // A backlog bigger than the account accepts in one report (it refuses any
    // single report over 500M) comes in pieces, oldest first: each piece lands
    // and moves the boundary before the next is measured. Capped, so a fault
    // can never loop; whatever is left goes with the next flush.
    for (let piece = 0; piece < MAX_REPORT_PIECES; piece++) {
      const { used, due, at, key, models, more } = await api.usageReportDue();

      const { data, error } = await cloud.rpc("report_usage", {
        p_tokens: due,
        // Cap-weighted tokens per model since the last landed report; the
        // dashboard's client list and the app's By-model box read them back.
        p_models: models,
        p_device: deviceId(),
        p_key: key
      });
      if (error) throw new Error(error.message);

      // The account has counted this much of the week, so the next report starts
      // after it.
      await api.usageMarkReported(used, at).catch(() => {});

      const server = toServerUsage(data);
      if (server) serverUsageHandler?.(server);
      if (!more) break;
    }
  } catch (error) {
    // Offline, or the account is not reachable: the next refresh tries again.
    const said = error instanceof Error ? error.message : String(error);
    console.warn("usage sync skipped:", said);
    usageReportFailed?.(said);
    // A PC the account has signed out cannot report at all, however often it
    // tries - the client has to hear that from the app, not from a gateway
    // that can only say the account stopped reporting.
    if (DEVICE_REFUSED.test(said)) deviceRefused?.();
  } finally {
    flushing = false;
    if (pending) void flushUsage();
  }
}

/**
 * Sends a note from the app's "Send feedback" box. Null when it went, or a
 * plain sentence saying why it did not.
 */
export async function submitFeedback(message: string, appVersion: string): Promise<string | null> {
  const session = await currentSession();
  if (!session) return "Sign in to your account first (bottom of the sidebar), then send your feedback.";
  const { data, error } = await cloud.rpc("submit_feedback", { p_message: message, p_app_version: appVersion });
  if (error) return friendlyCloudError(error.message);
  const result = data as { ok?: boolean; detail?: string } | null;
  return result?.ok ? null : (result?.detail ?? "Could not send your feedback. Try again in a moment.");
}

/** The team's answer to one of this account's feedback notes (answered from Telegram). */
export interface FeedbackReply {
  id: number;
  /** The client's own note, as they sent it. */
  feedback: string;
  askedAt: string;
  reply: string;
  repliedAt: string;
  read: boolean;
}

/** This account's answers from the team, newest first. Empty when signed out. */
export async function pullFeedbackReplies(): Promise<FeedbackReply[]> {
  const session = await currentSession();
  if (!session) return [];
  const { data, error } = await cloud.rpc("my_feedback_replies");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : []).map((row: any) => ({
    id: Number(row?.id),
    feedback: String(row?.feedback ?? ""),
    askedAt: String(row?.asked_at ?? ""),
    reply: String(row?.reply ?? ""),
    repliedAt: String(row?.replied_at ?? ""),
    read: Boolean(row?.read)
  }));
}

/** One message in a feedback conversation: the client's, or the team's reply. */
export interface FeedbackMessage {
  kind: "you" | "team";
  id: number;
  /** The conversation it belongs to (the first note's id). */
  thread: number;
  body: string;
  at: string;
  /** False only for a team reply the client has not seen yet. */
  read: boolean;
}

/** This account's recent conversations with the team, every message in order. */
export async function pullFeedbackThread(): Promise<FeedbackMessage[]> {
  const session = await currentSession();
  if (!session) return [];
  const { data, error } = await cloud.rpc("my_feedback_thread");
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : []).map((row: any) => ({
    kind: row?.kind === "team" ? "team" : "you",
    id: Number(row?.id),
    thread: Number(row?.thread),
    body: String(row?.body ?? ""),
    at: String(row?.at ?? ""),
    read: Boolean(row?.read)
  }));
}

/** Answer one of the team's replies. Null when it went, or why it did not. */
export async function replyToTeam(replyId: number, message: string, appVersion: string): Promise<string | null> {
  const session = await currentSession();
  if (!session) return "Sign in to your account first, then send your reply.";
  const { data, error } = await cloud.rpc("reply_to_team", {
    p_reply: replyId,
    p_message: message,
    p_app_version: appVersion
  });
  if (error) return friendlyCloudError(error.message);
  const result = data as { ok?: boolean; detail?: string } | null;
  return result?.ok ? null : (result?.detail ?? "Could not send your reply. Try again in a moment.");
}

/** The client has seen these answers. */
export async function markFeedbackRepliesRead(ids: number[]): Promise<void> {
  if (!ids.length) return;
  const { error } = await cloud.rpc("mark_feedback_replies_read", { p_ids: ids });
  if (error) throw new Error(error.message);
}

// ── Group chat (supabase/migrations/20261104170000_group_chat.sql) ──────────
// Reads go through row-level security (members only); every change but a new
// message goes through the chat_group_* functions.

export interface ChatGroup {
  id: string;
  name: string;
  role: "owner" | "member";
  muted: boolean;
  /** This account's name in the group. */
  displayName: string;
  memberCount: number;
  unread: number;
  lastMessageAt: string;
}

export interface GroupMember {
  userId: string;
  displayName: string;
  role: "owner" | "member";
}

export interface GroupMessage {
  id: string;
  groupId: string;
  /** Null once the author's account is gone. */
  authorId: string | null;
  body: string;
  replyTo: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}

const MESSAGE_COLUMNS = "id, group_id, author_id, body, reply_to, created_at, edited_at, deleted_at";

function toGroupMessage(row: any): GroupMessage {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    authorId: row.author_id ? String(row.author_id) : null,
    body: String(row.body ?? ""),
    replyTo: row.reply_to ? String(row.reply_to) : null,
    createdAt: String(row.created_at),
    editedAt: row.edited_at ? String(row.edited_at) : null,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null
  };
}

/** A chat_group_* function; its own words ("That group is full.") come back as the error. */
async function groupCall<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await cloud.rpc(fn, args);
  if (error) throw new Error(friendlyCloudError(error.message));
  return data as T;
}

export async function myUserId(): Promise<string | null> {
  return (await currentSession())?.user.id ?? null;
}

export async function listGroups(): Promise<ChatGroup[]> {
  if (!(await currentSession())) return [];
  const rows = await groupCall<any[]>("chat_group_list");
  return (rows ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    role: row.role === "owner" ? "owner" : "member",
    muted: Boolean(row.muted),
    displayName: String(row.display_name ?? ""),
    memberCount: Number(row.member_count ?? 0),
    unread: Number(row.unread ?? 0),
    lastMessageAt: String(row.last_message_at ?? "")
  }));
}

export const createGroup = (name: string, displayName: string) =>
  groupCall<string>("chat_group_create", { p_name: name, p_display_name: displayName });
export const createGroupInvite = (groupId: string) => groupCall<string>("chat_group_invite", { p_group: groupId });
export const joinGroup = (code: string, displayName: string) =>
  groupCall<string>("chat_group_join", { p_code: code, p_display_name: displayName });
export const editGroupMessage = (id: string, body: string) =>
  groupCall<void>("chat_group_edit", { p_message: id, p_body: body });
export const deleteGroupMessage = (id: string) => groupCall<void>("chat_group_delete_message", { p_message: id });
export const markGroupRead = (groupId: string) => groupCall<void>("chat_group_mark_read", { p_group: groupId });
export const setGroupMuted = (groupId: string, muted: boolean) =>
  groupCall<void>("chat_group_set_muted", { p_group: groupId, p_muted: muted });
export const renameGroup = (groupId: string, name: string) =>
  groupCall<void>("chat_group_rename", { p_group: groupId, p_name: name });
export const removeGroupMember = (groupId: string, userId: string) =>
  groupCall<void>("chat_group_remove_member", { p_group: groupId, p_user: userId });
export const leaveGroup = (groupId: string) => groupCall<void>("chat_group_leave", { p_group: groupId });
export const deleteGroup = (groupId: string) => groupCall<void>("chat_group_delete", { p_group: groupId });
export const reportGroupMessage = (id: string, reason: string) =>
  groupCall<void>("chat_group_report", { p_message: id, p_reason: reason });

export async function loadGroupMembers(groupId: string): Promise<GroupMember[]> {
  const { data, error } = await cloud
    .from("chat_group_members")
    .select("user_id, display_name, role")
    .eq("group_id", groupId)
    .order("joined_at");
  if (error) throw new Error(friendlyCloudError(error.message));
  return (data ?? []).map((row: any) => ({
    userId: String(row.user_id),
    displayName: String(row.display_name),
    role: row.role === "owner" ? "owner" : "member"
  }));
}

/** The 50 messages before `before` (or the newest 50), oldest first. */
export async function loadGroupMessages(groupId: string, before?: string): Promise<GroupMessage[]> {
  let query = cloud
    .from("chat_group_messages")
    .select(MESSAGE_COLUMNS)
    .eq("group_id", groupId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (before) query = query.lt("created_at", before);
  const { data, error } = await query;
  if (error) throw new Error(friendlyCloudError(error.message));
  return (data ?? []).map(toGroupMessage).reverse();
}

export async function sendGroupMessage(groupId: string, body: string, replyTo: string | null = null): Promise<GroupMessage> {
  const userId = await myUserId();
  if (!userId) throw new Error("Sign in to your account first.");
  const { data, error } = await cloud
    .from("chat_group_messages")
    .insert({ group_id: groupId, author_id: userId, body, reply_to: replyTo })
    .select(MESSAGE_COLUMNS)
    .single();
  if (error) throw new Error(friendlyCloudError(error.message));
  return toGroupMessage(data);
}

/**
 * New and changed messages in every group this account is in, live. Realtime
 * applies the members-only policy, so no filter is needed. Returns the stop.
 */
export function watchGroupMessages(handler: (message: GroupMessage) => void): () => void {
  const channel: RealtimeChannel = cloud
    .channel("group-messages")
    .on("postgres_changes", { event: "*", schema: "public", table: "chat_group_messages" }, (payload) => {
      if (payload.new && "id" in payload.new) handler(toGroupMessage(payload.new));
    })
    .subscribe();
  return () => void cloud.removeChannel(channel);
}
