/**
 * Bridge: the coding agents installed on this PC, run from the app's third
 * side (src-tauri/src/bridge). Kept free of the DOM, so its test runs under
 * plain node.
 */


/** How freely the agent may act: from the app's approval level and mode. */
export type BridgeMode = "ask" | "auto" | "full" | "plan";

/** One provider set up and found on this PC (`bridge_agents`). */
export interface BridgeAgent {
  /** The provider instance ("claude", "claude-work"). */
  id: string;
  /** What drives it ("claude"); older callers may leave it out. */
  driver?: string;
  name: string;
  version: string | null;
}

/** Tools that can log into other companies' subscriptions (which those companies ban for). */
export const BRIDGE_THIRD_PARTY = new Set(["opencode", "pi", "kilo", "cline", "acp", "commandcode"]);

/**
 * Whether a phone may send this agent a message. The companies' own agents
 * (and API-key ones) may; a third-party tool may be signed in to a Claude or
 * Google subscription, where a message from outside their own apps is the
 * kind of use those companies ban for, so it stays on the computer.
 */
export function bridgePhoneOk(driver: string | undefined): boolean {
  return !!driver && !BRIDGE_THIRD_PARTY.has(driver);
}

/** One variable a provider sets for its agent. A sensitive one's value is kept in the system keyring. */
export interface EnvVar {
  name: string;
  value: string;
  sensitive: boolean;
}

/** A provider the user set up (`bridge-providers.json`), shaped after T3 Code's instances. */
export interface ProviderInstance {
  id: string;
  driver: string;
  displayName: string;
  /** "#rrggbb", or empty for none. */
  accentColor: string;
  enabled: boolean;
  binaryPath: string;
  homePath: string;
  shadowHomePath: string;
  autoCompactWindow: string;
  launchArgs: string;
  environment: EnvVar[];
}

/** A kind of agent Bridge can run (`bridge_drivers`). */
export interface BridgeDriver {
  id: string;
  name: string;
  program: string;
  protocol: "claude" | "acp" | "codex" | "pi";
  args: string[];
  homeEnv: string | null;
  homeFlag: string | null;
  homeDefault: string;
  npm: string | null;
  update: string[];
  featured: boolean;
}

/** How a provider stands (`bridge_providers`). */
export interface ProviderStatus {
  instance: ProviderInstance;
  name: string;
  installed: boolean;
  version: string | null;
  program: string | null;
  status: "ready" | "warning" | "error" | "disabled";
  auth: { status: "authenticated" | "unauthenticated" | "unknown"; label: string | null };
  email: string | null;
  message: string | null;
  models: number;
  /** The newest version published, when it is newer. */
  latest: string | null;
  updateCommand: string | null;
  /** The ways the page can sign it in. */
  signIn: SignInMethod[];
  canSignOut: boolean;
  /** The PC it runs on. */
  device: string;
  checkedAt: number;
  /** Its plan's limits, read from the agent itself at the check; absent when it reports none. */
  usageLimits?: UsageLimits | null;
}

/** One limit window of a plan (the 5-hour session, the week, the month). */
export interface UsageWindow {
  id: string;
  kind: "session" | "weekly" | "monthly" | "other";
  label: string;
  /** 0..100, used (not left). */
  usedPercent: number;
  /** ISO time it resets. */
  resetsAt?: string;
  windowDurationMins?: number;
}

/** A provider's plan limits, as its agent reported them. */
export interface UsageLimits {
  checkedAt: string;
  windows: UsageWindow[];
  /** Banked rate-limit reset credits. */
  resetCredits?: { availableCount: number; nextExpiresAt?: string };
  zeroSpendCap?: boolean;
  unavailable?: { reason: "unsupported" | "probeFailed"; message?: string };
}

/** Tokens (or US dollars) split by kind. */
export interface TokenSplit {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** One model's use in the period, read from the agents' own log files. */
export interface UsageModel {
  /** Driver id: "claude" or "codex". */
  provider: string;
  model: string;
  tokens: TokenSplit;
  /** US dollars by kind (list price); null when the model has no known price. */
  cost: TokenSplit | null;
  /** US dollars saved by cache reads vs uncached input pricing. */
  cacheSavings?: number;
  /** One entry per `UsageSummary.buckets` entry. */
  buckets: Array<{ tokens: number; cost: number }>;
}

/** Cost and tokens over a period: `bridge_usage_summary({ days, offsetMinutes })`. */
export interface UsageSummary {
  resolution: "hour" | "day";
  /** ms since 1970. */
  start: number;
  end: number;
  /** Each bucket's start, ms since 1970, oldest first. */
  buckets: number[];
  models: UsageModel[];
  /** Sessions per provider in the period. */
  sessions: Record<string, number>;
}

/** One way to sign a provider in: a command in a terminal on the page, or the agent itself (browser). */
export interface SignInMethod {
  id: string;
  name: string;
  description: string;
  kind: "terminal" | "agent";
}

/** What a sensitive value that is set shows as. */
export const SECRET_PLACEHOLDER = "••••••";

/** A valid instance id, as T3 Code allows: a letter, then letters, digits, "-" or "_", at most 64. */
export function validInstanceId(id: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id) && id.length <= 64;
}

/** A valid variable name: letters, digits and "_", not led by a digit, at most 128. */
export function validEnvName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name.length <= 128;
}

/**
 * The id a new provider gets, as T3 Code derives it: the driver's own id when
 * the label is empty or the driver's name, else "<driver>_<label slug>";
 * "_2", "_3"... when taken.
 */
export function instanceIdFor(driver: string, driverName: string, label: string, taken: string[]): string {
  const clean = label.trim();
  const slug = clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const base = !clean || clean.toLowerCase() === driverName.toLowerCase() || !slug ? driver : `${driver}_${slug}`;
  let id = base;
  for (let n = 2; taken.some((entry) => entry.toLowerCase() === id.toLowerCase()); n++) id = `${base}_${n}`;
  return id;
}

/** A new provider of `driver`: its id is the driver's, numbered past any taken. */
export function newInstance(driver: string, taken: string[], label = "", driverName = ""): ProviderInstance {
  return {
    id: instanceIdFor(driver, driverName || driver, label, taken),
    driver,
    displayName: label.trim(),
    accentColor: "",
    enabled: true,
    binaryPath: "",
    homePath: "",
    shadowHomePath: "",
    autoCompactWindow: "",
    launchArgs: "",
    environment: []
  };
}

/** The line under a provider's name, as T3 Code words it. */
export function providerLine(status: ProviderStatus): string {
  if (!status.checkedAt) return "Checking provider status";
  if (status.status === "disabled") return "Disabled";
  if (!status.installed) return "Not found";
  const method = status.auth.label ?? "";
  if (status.auth.status === "unauthenticated") return method ? `Not authenticated · ${method}` : "Not authenticated";
  if (status.status === "warning") return "Needs attention";
  if (status.status === "error") return "Unavailable";
  if (status.auth.status === "authenticated") return method ? `Authenticated · ${method}` : "Authenticated";
  return "Available";
}

/** Connected or not, for the provider list's dot and line. */
export function connection(status: ProviderStatus): {
  state: "connected" | "disconnected" | "attention" | "idle";
  text: string;
} {
  if (!status.checkedAt) return { state: "idle", text: "Checking" };
  if (status.status === "disabled") return { state: "idle", text: "Off" };
  if (!status.installed) return { state: "disconnected", text: "Not connected · Not installed" };
  if (status.auth.status === "unauthenticated") return { state: "disconnected", text: "Not connected · Not signed in" };
  if (status.status === "error") return { state: "disconnected", text: "Not connected · Unavailable" };
  if (status.status === "warning") return { state: "attention", text: "Needs attention" };
  const method = status.auth.label;
  return { state: "connected", text: method ? `Connected · ${method}` : "Connected" };
}

/** A version as T3 Code shows it: "v" in front when it starts with a digit. */
export function shownVersion(version: string | null): string {
  if (!version) return "";
  const bare = version.replace(/\s*\(.*\)$/, "").trim();
  return /^\d/.test(bare) ? `v${bare}` : bare;
}

/** "just now", "5m ago", "2h ago", "3d ago". */
export function checkedAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** One model an agent offers (`bridge_models`). `efforts` ends with "ultrathink" when it takes effort. */
export interface BridgeModel {
  value: string;
  label: string;
  description: string;
  efforts: string[];
  fast: boolean;
}

/** What a Bridge chat runs with. Null means the agent's own default. */
export interface BridgeSelection {
  model: string | null;
  effort: string | null;
  fast: boolean;
}

/**
 * The app's approval levels (Ask first / Approve for me / Full access) as an
 * agent mode. The Plan mode wins: the agent reads and plans, changes nothing.
 */
export function bridgeModeFor(level: string | null | undefined, mode?: string | null): BridgeMode {
  if (mode === "plan") return "plan";
  if (level === "auto") return "auto";
  if (level === "full") return "full";
  return "ask";
}

/** The agent to use: the one picked before when it is still installed, else the first. */
export function pickAgent(agents: BridgeAgent[], saved: string | null | undefined): BridgeAgent | null {
  return agents.find((agent) => agent.id === saved) ?? agents[0] ?? null;
}

const EFFORT_NAMES: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultrathink: "Ultrathink"
};

/** A reasoning level as the menu shows it. */
export function effortName(level: string): string {
  return EFFORT_NAMES[level] ?? level.charAt(0).toUpperCase() + level.slice(1);
}

/**
 * A selection kept to what the model offers: a model no longer listed falls
 * back to the agent's default, an effort it lacks is dropped, and Fast holds
 * only where the model has it. With no list yet, the selection stands.
 */
export function fitSelection(models: BridgeModel[], selection: BridgeSelection): BridgeSelection {
  if (!models.length) return selection;
  const model = models.find((item) => item.value === selection.model) ?? null;
  const shape = model ?? models[0];
  return {
    model: model?.value ?? null,
    effort: selection.effort && shape.efforts.includes(selection.effort) ? selection.effort : null,
    fast: selection.fast && shape.fast
  };
}

/** The pill's words: the model and the level, when either is set. */
export function selectionLabel(models: BridgeModel[], selection: BridgeSelection): string {
  const model = models.find((item) => item.value === selection.model);
  const name = model?.label.replace(/\s*\(recommended\)\s*$/i, "") ?? (selection.model || "Default");
  const parts = [name];
  if (selection.effort) parts.push(effortName(selection.effort));
  if (selection.fast) parts.push("Fast");
  return parts.join(" · ");
}

const AGENT_KEY = "hm.bridgeAgent";
const SELECTION_KEY = "hm.bridgeSelection";
const SELECTIONS_KEY = "hm.bridgeSelections";

export function loadBridgeAgent(storage: Storage | null): string | null {
  try {
    return storage?.getItem(AGENT_KEY) ?? null;
  } catch {
    return null;
  }
}

export function saveBridgeAgent(storage: Storage | null, id: string): void {
  try {
    storage?.setItem(AGENT_KEY, id);
  } catch {
    /* blocked storage: the pick holds for this run */
  }
}

/** The last selection made, which a new Bridge chat starts on. */
export function loadBridgeSelection(storage: Storage | null): BridgeSelection {
  try {
    const parsed = JSON.parse(storage?.getItem(SELECTION_KEY) ?? "null");
    if (parsed && typeof parsed === "object") {
      return {
        model: typeof parsed.model === "string" ? parsed.model : null,
        effort: typeof parsed.effort === "string" ? parsed.effort : null,
        fast: parsed.fast === true
      };
    }
  } catch {
    /* unreadable: the default */
  }
  return { model: null, effort: null, fast: false };
}

export function saveBridgeSelection(storage: Storage | null, selection: BridgeSelection): void {
  try {
    storage?.setItem(SELECTION_KEY, JSON.stringify(selection));
  } catch {
    /* blocked storage: the pick holds for this run */
  }
}

export function loadBridgeSelectionFor(storage: Storage | null, agentId: string): BridgeSelection {
  if (!agentId) return { model: null, effort: null, fast: false };
  try {
    const map = JSON.parse(storage?.getItem(SELECTIONS_KEY) ?? "null");
    const entry = map && typeof map === "object" ? map[agentId] : null;
    if (entry && typeof entry === "object") {
      return {
        model: typeof entry.model === "string" ? entry.model : null,
        effort: typeof entry.effort === "string" ? entry.effort : null,
        fast: entry.fast === true
      };
    }
  } catch {
    /* unreadable: the default */
  }
  return { model: null, effort: null, fast: false };
}

export function saveBridgeSelectionFor(storage: Storage | null, agentId: string, selection: BridgeSelection): void {
  if (!agentId) return;
  try {
    const raw = JSON.parse(storage?.getItem(SELECTIONS_KEY) ?? "null");
    const map = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    map[agentId] = selection;
    storage?.setItem(SELECTIONS_KEY, JSON.stringify(map));
  } catch {
    /* blocked storage: the pick holds for this run */
  }
}

/** The first line a new Bridge chat shows. */
export const BRIDGE_EMPTY_LINE =
  "Bridge runs the coding agents you already have on this PC, signed in with your own account. Like T3 Code, it puts all of them in one app - pick one below and ask away.";
