// The account contract, the same one the desktop app signs in and reports
// with: a device code approved in the browser, an API key handed to this
// account per provider, the weekly window, and the usage report that keeps the
// account's numbers honest. No password is ever typed into the CLI, and no key
// the account hands out is ever written to disk - those live in memory for the
// length of a run. Keys the user connects themselves are kept by connect.mjs.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const SUPABASE_URL = "https://harkwgkotfovpsctoxuy.supabase.co";

// The publishable key is public by design; nothing secret ships in the CLI.
const PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";

const DEVICE_URL = `${SUPABASE_URL}/functions/v1/device-token`;

/** Where the browser approves a code. */
export const AUTHORIZE_URL = "https://hormachuelos.com/authorize.html";

/** The header that carries this PC's id to the gateway on house runs. */
export const DEVICE_HEADER = "x-horma-device";

let fingerprint;

/**
 * This PC's id for free Haiku, salted and hashed exactly as the desktop app
 * does it (`llm::device_fingerprint`), so the app and the CLI on one PC share
 * one free day and a second account on it does not start the day over. Never
 * the raw id. Null where the machine has no id to read. Read once.
 */
export function deviceFingerprint() {
  if (fingerprint !== undefined) return fingerprint;
  const raw = machineId();
  fingerprint = raw ? createHash("sha256").update(`hormachuelos-free-haiku:${raw}`).digest("hex").slice(0, 32) : null;
  return fingerprint;
}

function machineId() {
  const quiet = { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 };
  try {
    if (process.platform === "win32") {
      // "    MachineGuid    REG_SZ    <guid>": the id is the line's last word.
      const out = execFileSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"], quiet);
      return out.split(/\r?\n/).find((line) => line.includes("MachineGuid"))?.trim().split(/\s+/).pop() ?? "";
    }
    if (process.platform === "darwin") {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], quiet);
      return /"IOPlatformUUID" = "([^"]+)"/.exec(out)?.[1] ?? "";
    }
    // systemd's machine id, the one the app's Linux build reads too. Under WSL
    // it is the distro's, not the Windows PC's, so there the two do not match.
    return readFileSync("/etc/machine-id", "utf8").trim();
  } catch {
    return "";
  }
}

/** Today's free Haiku time (my_free_haiku), in the app's own shape. */
function toFreeHaiku(raw) {
  if (!raw || typeof raw !== "object") return null;
  const resets = typeof raw.resets_at === "string" ? Date.parse(raw.resets_at) : NaN;
  return {
    enabled: raw.enabled === true,
    reason: typeof raw.reason === "string" ? raw.reason : null,
    allowanceMs: Number(raw.allowance_ms) || 0,
    bonusMs: Number(raw.bonus_ms) || 0,
    remainingMs: Number(raw.remaining_ms) || 0,
    resetsAt: Number.isFinite(resets) ? resets : null
  };
}

function toUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const resets = typeof raw.weekly_resets_at === "string" ? Date.parse(raw.weekly_resets_at) : NaN;
  return {
    plan: String(raw.plan ?? ""),
    planLabel: String(raw.plan_label ?? ""),
    trialEndsAt: typeof raw.trial_ends_at === "string" ? raw.trial_ends_at : null,
    used: Number(raw.weekly_used) || 0,
    limit: Number(raw.weekly_limit) || 0,
    resetsAt: Number.isFinite(resets) ? resets : null
  };
}

export class Cloud {
  #config;
  #save;

  constructor(config, save) {
    this.#config = config;
    this.#save = save;
  }

  get signedIn() {
    return Boolean(this.#config.account?.refreshToken);
  }

  get email() {
    return this.#config.account?.email ?? "";
  }

  async #json(url, options = {}) {
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(20_000), ...options });
    } catch {
      throw new Error("Can't reach the server - check your connection and try again.");
    }
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const detail =
        body?.message ??
        body?.error_description ??
        body?.error?.message ??
        body?.msg ??
        (typeof body?.error === "string" ? body.error : "");
      const error = new Error(typeof detail === "string" && detail ? detail : `The server answered ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  #headers(token, extra = {}) {
    return {
      apikey: PUBLISHABLE_KEY,
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extra
    };
  }

  #adopt(session) {
    if (!session?.access_token || !session?.refresh_token) {
      throw new Error("The server sent an incomplete session back.");
    }
    const user = session.user ?? {};
    this.#config.account = {
      email: user.email ?? this.#config.account?.email ?? "",
      userId: user.id ?? this.#config.account?.userId ?? "",
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
      expiresAt:
        typeof session.expires_at === "number"
          ? session.expires_at * 1000
          : Date.now() + (Number(session.expires_in) || 3600) * 1000
    };
    this.#save();
  }

  /** True while a usable session is in hand, refreshing it when it is old. */
  async ensureSession() {
    const account = this.#config.account;
    if (!account?.refreshToken) return false;
    if (account.accessToken && Number(account.expiresAt || 0) - Date.now() > 60_000) return true;

    try {
      const body = await this.#json(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: this.#headers(null),
        body: JSON.stringify({ refresh_token: account.refreshToken })
      });
      this.#adopt(body);
      return true;
    } catch (error) {
      const message = String(error?.message ?? "").toLowerCase();
      if (/invalid|expired|revoked|not found|token/.test(message) && error.status !== undefined) {
        this.#config.account = null;
        this.#save();
        return false;
      }
      throw error;
    }
  }

  async #authed(url, options = {}) {
    if (!(await this.ensureSession())) throw new Error("Log in first - type /login.");
    try {
      return await this.#json(url, { ...options, headers: this.#headers(this.#config.account.accessToken) });
    } catch (error) {
      if (error.status !== 401) throw error;
      this.#config.account.expiresAt = 0;
      if (!(await this.ensureSession())) throw new Error("Your sign-in expired - type /login to reconnect.");
      return this.#json(url, { ...options, headers: this.#headers(this.#config.account.accessToken) });
    }
  }

  async rpc(name, args) {
    return this.#authed(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: "POST",
      body: JSON.stringify(args ?? {})
    });
  }

  // ── signing in with a code ────────────────────────────────────────────────
  // The browser approves this PC, so the CLI never handles the password; the
  // session it gets back belongs to the account that approved the code.

  async deviceStart() {
    const body = await this.#json(DEVICE_URL, {
      method: "POST",
      headers: this.#headers(null),
      body: JSON.stringify({ action: "start", client_name: "HORMACHUELOS CLI" })
    });
    if (!body?.user_code || !body?.device_code) {
      throw new Error(body?.error || "Could not start the sign-in.");
    }
    return {
      userCode: body.user_code,
      deviceCode: body.device_code,
      interval: Number(body.interval) || 3,
      expiresIn: Number(body.expires_in) || 600
    };
  }

  async devicePoll(deviceCode) {
    const body = await this.#json(DEVICE_URL, {
      method: "POST",
      headers: this.#headers(null),
      body: JSON.stringify({ action: "poll", device_code: deviceCode })
    });
    if (body?.status !== "approved") return { status: String(body?.status ?? "pending") };

    this.#adopt(body.session);
    this.#config.device = {
      id: typeof body.device_id === "string" ? body.device_id : null,
      name: typeof body.device_name === "string" ? body.device_name : "HORMACHUELOS CLI"
    };
    this.#save();
    return { status: "approved", email: this.#config.account.email };
  }

  async signOut() {
    // The server forgets this PC's session too, so a copied config file stops
    // working. Only this one: scope=global would also sign out the app and site.
    try {
      if (await this.ensureSession()) {
        await fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, {
          method: "POST",
          headers: this.#headers(this.#config.account.accessToken),
          signal: AbortSignal.timeout(5_000)
        });
      }
    } catch {
      /* offline: this PC still forgets the session */
    }
    this.#config.account = null;
    this.#config.device = null;
    this.#save();
  }

  // ── what the account hands this PC ────────────────────────────────────────

  /**
   * The account's session token, refreshed when it is old. House runs send it
   * to the gateway as the bearer: the gateway is the one that fetches provider
   * keys server-side, so none of them ever reaches this machine.
   */
  async accessToken() {
    if (!(await this.ensureSession())) throw new Error("Log in first - type /login.");
    return this.#config.account.accessToken;
  }

  async pullKey(provider) {
    const data = await this.rpc("my_api_key", { p_provider: provider });
    const row = Array.isArray(data) ? data[0] : data;
    const key = typeof row?.secret === "string" ? row.secret.trim() : "";
    return key || null;
  }

  async pullAccess() {
    const userId = this.#config.account?.userId;
    if (!userId) return { providers: [], models: [] };
    const rows = await this.#authed(
      `${SUPABASE_URL}/rest/v1/client_access?select=providers,models&user_id=eq.${encodeURIComponent(userId)}`
    );
    const row = Array.isArray(rows) ? rows[0] : rows;
    return {
      providers: Array.isArray(row?.providers) ? row.providers : [],
      models: Array.isArray(row?.models) ? row.models : []
    };
  }

  async pullAliasLabels() {
    const rows = await this.rpc("public_alias_labels");
    return (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        aliasId: String(row?.alias_id ?? "").trim(),
        label: String(row?.label ?? "").trim(),
        company: row?.company ? String(row.company).trim() : null
      }))
      .filter((entry) => entry.aliasId && entry.label);
  }

  /**
   * Each house name's usage multiple, as the dashboard set it. A name absent
   * here carries the shipped figure (app.mjs SHIPPED_MULTIPLE).
   */
  async pullAliasUsage() {
    const rows = await this.rpc("public_alias_usage");
    return (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        aliasId: String(row?.alias_id ?? "").trim(),
        multiple: Number(row?.multiple)
      }))
      .filter((entry) => entry.aliasId && Number.isFinite(entry.multiple) && entry.multiple > 0);
  }

  /** Per-name dashboard price_* cards (`public_house_settings`). */
  async pullHouseSettings() {
    const rows = await this.rpc("public_house_settings");
    return (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        aliasId: String(row?.alias_id ?? "").trim(),
        price:
          row?.price_input != null && row?.price_output != null && row?.price_cache != null
            ? [Number(row.price_input), Number(row.price_output), Number(row.price_cache)]
            : null
      }))
      .filter((entry) => entry.aliasId);
  }

  async accountUsage() {
    return toUsage(await this.rpc("account_usage"));
  }

  /** Today's free Haiku time; time this PC already spent for another account counts. */
  async freeHaiku() {
    return toFreeHaiku(await this.rpc("my_free_haiku", { p_device: deviceFingerprint() }));
  }

  /**
   * Add this PC's token delta to the account's rolling week. The key stays the
   * same until a report lands, so a retry after a lost reply is recognised and
   * the tokens are not counted twice.
   */
  async reportUsage({ tokens, models, key }) {
    return toUsage(
      await this.rpc("report_usage", {
        p_tokens: Math.max(0, Math.round(tokens)),
        p_models: models ?? [],
        p_device: this.#config.device?.id ?? null,
        p_key: key
      })
    );
  }
}
