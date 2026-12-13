// The interactive CLI: the screen, the keyboard, the commands, and the one
// thing it exists for - talking to the models the desktop app uses, with the
// same account, the same allowance and the same reply layout.
//
// The command set is deliberately small: /login, /logout, /connect, /usage,
// /models, /reasoning, /update and /version. Everything else a terminal needs -
// typing a question, stopping a run, scrolling - is a key, not a command.

import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import readline from "node:readline";
import { CLI_VERSION, PACKAGE_DIR, loadConfig, saveConfig } from "./config.mjs";
import {
  CONNECT_PROVIDERS,
  activateKey,
  clearKey,
  connectProvider,
  keyForRun,
  isOwnKeyProvider,
  listKeys,
  listModels,
  keyState,
  maskKey,
  methodItems,
  saveKey,
  sourceWords,
  testKey
} from "./connect.mjs";
import { AUTHORIZE_URL, Cloud } from "./cloud.mjs";
import { EngineSession, findEngine } from "./engine.mjs";
import { chatStream, freeHaikuRefusal, isFreeModel, isHouseModel, setAliasLabelCards, setAliasMultiples, setServerHouseCards, weightedTokens } from "./llm.mjs";
import { ENGINE_APPENDIX, probeNote, systemPrompt } from "./prompt.mjs";
import { StreamScrubber, scrub } from "./scrub.mjs";
import { acquireSingleInstance, alreadyRunningMessage } from "./single-instance.mjs";
import { formatTokens, formatWhen } from "./render.mjs";
import { renderFrame } from "./view.mjs";

const catalog = JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8"));
const PROVIDERS = catalog.providers ?? [];
const EFFORTS = catalog.efforts ?? [];
const DEFAULT_EFFORT = catalog.defaultEffort ?? "medium";

const ALIAS_SHIPS = new Map();
for (const provider of PROVIDERS) {
  for (const model of provider.models) {
    ALIAS_SHIPS.set(model.model, { label: model.label, company: model.company ?? null });
  }
}

function applyAliasLabels(entries) {
  const wanted = new Map(
    (Array.isArray(entries) ? entries : [])
      .map((entry) => [String(entry?.aliasId ?? "").trim(), entry])
      .filter(([id, entry]) => id && String(entry?.label ?? "").trim())
  );
  for (const provider of PROVIDERS) {
    for (const model of provider.models) {
      const shipped = ALIAS_SHIPS.get(model.model);
      const rename = wanted.get(model.model);
      if (!rename) {
        // Back to the words this row ships with.
        if (shipped) {
          model.label = shipped.label;
          if (shipped.company) model.company = shipped.company;
          else delete model.company;
        }
        continue;
      }
      model.label = String(rename.label).trim();
      const company = rename.company ? String(rename.company).trim() : "";
      if (company) model.company = company;
      else if (shipped?.company) model.company = shipped.company;
      else delete model.company;
    }
  }
}

/** The multiple a house name the dashboard never touched carries (models.ts SHIPPED_MULTIPLE). */
const SHIPPED_MULTIPLE = 3;

/**
 * Each house name's usage badge, from the dashboard's figures: the same
 * "4.5× usage" the desk's picker states. Until they arrive a row shows none,
 * and the free name keeps its "Free".
 */
function applyAliasUsage(entries) {
  const multiples = new Map(entries.map((entry) => [entry.aliasId, entry.multiple]));
  // The same figures weigh this PC's reports (llm.mjs rateFor), so a plan
  // window stretches the same from the terminal and the desk.
  setAliasMultiples(entries);
  for (const provider of PROVIDERS) {
    for (const model of provider.models) {
      if (!isHouseModel(model.model) || model.model === "hormachuelos-fusion") continue;
      const multiple = multiples.get(model.model) ?? SHIPPED_MULTIPLE;
      model.usage = `${Number.isInteger(multiple) ? multiple : Number(multiple.toFixed(2))}× usage`;
    }
  }
}

export const COMMANDS = [
  { id: "login", label: "/login", description: "Sign in to your HORMACHUELOS account" },
  { id: "logout", label: "/logout", description: "Sign out on this PC" },
  { id: "usage", label: "/usage", description: "See this week's token allowance" },
  { id: "models", label: "/models", description: "Pick a model - typing filters the list" },
  { id: "connect", label: "/connect", description: "Connect a provider with your own key" },
  { id: "reasoning", label: "/reasoning", description: "Set how hard the model thinks" },
  { id: "update", label: "/update", description: "Check for a newer version" },
  { id: "version", label: "/version", description: "Show CLI, Node, model and folder" }
];

const HISTORY_LIMIT = 40;
const LEDGER_DAYS = 7;
const DAY_MS = 86_400_000;

function localDay(ts = Date.now()) {
  const date = new Date(ts);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanMessage(error) {
  const message = scrub(String(error?.message ?? error ?? "Something went wrong."))
    .replace(/\s+/g, " ")
    .trim();
  return message || "Something went wrong.";
}

function openExternal(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

export async function runCli() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("HORMACHUELOS CLI needs a real terminal. Run it from Windows Terminal or PowerShell.");
    return 1;
  }

  const instanceLock = await acquireSingleInstance({ mode: "cli" });
  if (!instanceLock.acquired) {
    console.error(alreadyRunningMessage(instanceLock.holder));
    return 1;
  }

  let onTerm = null;
  try {
  const config = loadConfig();
  // The session counters describe this run, not the device's lifetime total.
  config.sessionTokens = 0;
  config.sessionReplies = 0;
  const cloud = new Cloud(config, () => saveConfig(config));

  const state = {
    folder: basename(process.cwd()) || process.cwd(),
    entries: [],
    draft: "",
    caret: 0,
    overlay: null,
    // The /connect flow: which step it is on, which provider, and whether a
    // write or a test is out. Null means no connect flow is open.
    connect: null,
    scroll: 0,
    busy: false,
    busyPhase: "thinking",
    busyNote: "",
    frames: 0,
    access: null,
    usage: null,
    // Today's free Haiku time; null while signed out or unread: no Free words.
    freeHaiku: null,
    login: null,
    abort: null,
    question: null,
    shuttingDown: false
  };

  // The agent runtime: looked for once at startup, started on the first
  // message and kept for the whole session so the conversation has memory.
  // Without it the CLI still answers - just without tools.
  const engine = findEngine();
  let engineSession = null;
  let toolsOffNoted = false;

  function engineSessionFor() {
    if (!engineSession) engineSession = new EngineSession(process.cwd(), ENGINE_APPENDIX);
    return engineSession;
  }

  /** A short, safe reason for a fallback - never the plumbing's own words. */
  function engineReason(text) {
    const raw = String(text ?? "").trim();
    if (/model not found|unknown model|no such model|model .* not/i.test(raw)) return "this model is not available here";
    if (/api key|unauthor|401|403/i.test(raw)) return "the account key was not accepted";
    const first = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] ?? "";
    return first.replace(/\s+/g, " ").slice(0, 120);
  }

  // ── model bookkeeping ────────────────────────────────────────────────────

  function providerOf(id) {
    return PROVIDERS.find((provider) => provider.id === id) ?? ownProviderOf(id);
  }

  /**
   * A provider connected with /connect, as a catalog entry: the models its key
   * listed when it was connected. Null once the key is gone.
   */
  function ownProviderOf(id) {
    if (!isOwnKeyProvider(id)) return null;
    const models = Array.isArray(config.connected?.[id]) ? config.connected[id] : [];
    if (!models.length) return null;
    return { id, label: connectProvider(id)?.name ?? id, defaultModel: models[0].model, models };
  }

  /**
   * True when a choice runs on the user's own connected key. A provider the
   * catalog also carries (house names among its rows) is the user's only for a
   * row picked as theirs; connecting a key never turns the plan's rows into it.
   */
  function ownChoice(choice) {
    if (!choice || choice.provider === "hormachuelos" || ownProviderOf(choice.provider) === null) return false;
    return Boolean(choice.own) || !PROVIDERS.some((provider) => provider.id === choice.provider);
  }

  /** Makers already told this session that their shelf names run on the plan. */
  const planNoted = new Set();

  /**
   * A house name from a maker the user also holds a key for (GPT 6.1 Terra
   * with an OpenAI key) runs on the plan, and people expect their key to pay
   * for it. Said once a session per maker, with the way to the key's rows.
   */
  function notePlanNotKey(choice) {
    const rows = availableModels(state.access);
    const row = rows.find((item) => !item.own && item.provider === choice.provider && item.model === choice.model);
    if (!row?.company || planNoted.has(row.company) || !rows.some((item) => item.own === row.company)) return;
    planNoted.add(row.company);
    pushNotice(
      `${row.label} runs on your HORMACHUELOS plan, not your ${row.company} key - pick a "your ${row.company} key" row in /models to spend the key.`
    );
  }

  /** Read the models a connected key reaches and keep them for /models. */
  async function rememberModels(providerId) {
    const key = keyForRun(providerId);
    const models = key ? await listModels(providerId, key) : [];
    if (!config.connected || typeof config.connected !== "object") config.connected = {};
    // An empty answer from a key that is still there is a provider that could
    // not be reached right now: the rows it had stay.
    if (models.length) config.connected[providerId] = models;
    else if (!key) delete config.connected[providerId];
    saveConfig(config);
    return models.length;
  }

  function labelFor(choice) {
    const provider = providerOf(choice?.provider);
    const row = provider?.models.find((model) => model.model === choice?.model);
    return row?.label ?? choice?.model ?? "no model";
  }

  function effortLabelOf(id) {
    return EFFORTS.find((effort) => effort.id === id)?.label ?? id ?? DEFAULT_EFFORT;
  }

  function contextFor(choice) {
    const provider = providerOf(choice?.provider);
    const row = provider?.models.find((model) => model.model === choice?.model);
    return row?.context ?? "";
  }

  function validChoice(choice) {
    // A row picked as the user's own is looked up among that key's models, not the catalog's.
    const provider = choice?.own ? ownProviderOf(choice.provider) : providerOf(choice?.provider);
    if (!provider || !provider.models.some((model) => model.model === choice.model)) return null;
    return { provider: provider.id, model: choice.model, ...(choice.own ? { own: true } : {}) };
  }

  function defaultChoice() {
    const provider = providerOf(catalog.defaultProvider) ?? PROVIDERS[0];
    if (!provider) return null;
    return { provider: provider.id, model: provider.defaultModel };
  }

  function currentChoice() {
    return validChoice(config.model) ?? defaultChoice();
  }

  function availableModels(access) {
    const providers = Array.isArray(access?.providers) ? access.providers : [];
    const models = Array.isArray(access?.models) ? access.models : [];
    const rows = [];
    for (const provider of PROVIDERS) {
      if (providers.length && !providers.includes(provider.id)) continue;
      for (const model of provider.models) {
        if (models.length) {
          const names = [model.model, `${provider.id}:${model.model}`, `${provider.id}/${model.model}`];
          if (!names.some((name) => models.includes(name))) continue;
        }
        rows.push({ ...model, provider: provider.id });
      }
    }
    // The user's own keys: no grant narrows them, and they come after the shelf.
    for (const connected of CONNECT_PROVIDERS) {
      const own = ownProviderOf(connected.id);
      if (!own) continue;
      for (const model of own.models) rows.push({ ...model, provider: own.id, own: own.label });
    }
    return rows;
  }

  // ── the usage ledger ─────────────────────────────────────────────────────

  function ledgerRows() {
    if (!Array.isArray(config.usageLedger)) config.usageLedger = [];
    return config.usageLedger;
  }

  function ledgerAdd(model, usage) {
    const day = localDay();
    const rows = ledgerRows();
    let row = rows.find((entry) => entry.day === day && entry.model === model);
    if (!row) {
      row = { day, model, input: 0, output: 0, cache: 0 };
      rows.push(row);
    }
    row.input += usage.input;
    row.output += usage.output;
    row.cache += usage.cache;
    const cutoff = localDay(Date.now() - (LEDGER_DAYS - 1) * DAY_MS);
    config.usageLedger = rows.filter((entry) => entry.day >= cutoff);
  }

  function rollingModels() {
    const totals = new Map();
    for (const row of ledgerRows()) {
      const current = totals.get(row.model) ?? { model: row.model, input: 0, output: 0, cache: 0 };
      current.input += Number(row.input) || 0;
      current.output += Number(row.output) || 0;
      current.cache += Number(row.cache) || 0;
      totals.set(row.model, current);
    }
    return [...totals.values()];
  }

  // ── talking to the world ─────────────────────────────────────────────────

  // Every launch starts a fresh conversation: the CLI keeps the session in
  // memory for as long as it runs and never replays an older one.
  const messageHistory = [];

  const pending = { tokens: 0, key: null };

  function pushEntry(entry) {
    state.entries.push({ version: 0, ...entry });
  }

  function pushNotice(text, tone = "plain") {
    pushEntry({ kind: "notice", content: text, tone });
  }

  function pushCard(content, tone = "plain") {
    pushEntry({ kind: "card", content, tone });
  }

  async function loadAccount(force = false) {
    if (!cloud.signedIn) return;
    try {
      if (!(await cloud.ensureSession())) {
        pushNotice("Your sign-in expired - type /login to reconnect.", "error");
        scheduleDraw();
        return;
      }
      if (force || !state.access) state.access = await cloud.pullAccess();
      try {
        const renames = await cloud.pullAliasLabels();
        applyAliasLabels(renames);
        setAliasLabelCards(renames);
      } catch {
        /* offline, or a database that has not heard of renames yet */
      }
      // Dashboard price_* overrides so CLI stream weights match the server.
      try {
        setServerHouseCards(await cloud.pullHouseSettings());
      } catch {
        /* offline, or an older database */
      }
      // Each house name's usage figure, the one the desk's badges state.
      try {
        applyAliasUsage(await cloud.pullAliasUsage());
      } catch {
        /* offline: the rows keep the figures they already show, or none */
      }
      state.usage = await cloud.accountUsage();
      await refreshFreeHaiku();
    } catch (error) {
      pushNotice(cleanMessage(error), "error");
    }
    scheduleDraw();
  }

  /** Read today's free Haiku time again; a failed read shows no Free words rather than a guess. */
  async function refreshFreeHaiku() {
    state.freeHaiku = cloud.signedIn ? await cloud.freeHaiku().catch(() => null) : null;
  }

  /** Haiku with free time left today: it is spent before the plan's window. */
  function freeHaikuLeft(choice) {
    return isFreeModel(choice?.model) && state.freeHaiku?.enabled === true && state.freeHaiku.reason === null;
  }

  /** "42m left today", or why there is none right now - the app picker's words. */
  function freeHaikuCaption(free) {
    const back = free.resetsAt ? new Date(free.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "midnight";
    if (free.reason === "minutes") return `used up · back at ${back}`;
    if (free.reason === "global") return `paused today · back at ${back}`;
    if (free.reason === "verify") return "verify once on the website to unlock";
    if (free.reason === "email") return "needs a real email";
    if (free.reason) return "off right now";
    // Rounded up, so a run that can still go never reads "0m".
    const minutes = Math.ceil(free.remainingMs / 60_000);
    const hours = Math.floor(minutes / 60);
    const left = hours === 0 ? `${minutes}m` : minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
    return `${left} left today`;
  }

  async function flushReport() {
    if (!pending.tokens || !cloud.signedIn) return;
    if (!pending.key) pending.key = randomUUID();
    try {
      const usage = await cloud.reportUsage({
        tokens: pending.tokens,
        models: rollingModels(),
        key: pending.key
      });
      if (usage) state.usage = usage;
      pending.tokens = 0;
      pending.key = null;
    } catch {
      /* keep the delta for the next reply; the same key makes it safe to retry */
    }
  }

  function noteUsage(model, usage, report = true) {
    const tokens = usage.input + usage.output + usage.cache;
    // A reported run weighs the name by its own per-stream rates, the same
    // count the app reports (see HouseAlias::deal). A house run is metered by
    // the gateway, so it only feeds the session tally: reporting it here would
    // count the same tokens twice.
    if (report) {
      pending.tokens += weightedTokens(model, usage);
      ledgerAdd(model, usage);
    }
    config.sessionTokens = (Number(config.sessionTokens) || 0) + tokens;
    config.sessionReplies = (Number(config.sessionReplies) || 0) + 1;
    saveConfig(config);
  }

  const keyCache = new Map();

  async function apiKeyFor(provider, own) {
    // A key connected with /connect is the user's own, kept on this PC: it pays
    // for the rows they picked as theirs, and never for a row on the plan.
    if (own) {
      const key = keyForRun(provider);
      if (!key) throw new Error("Your key for that model is gone - connect it again with /connect.");
      return key;
    }
    if (keyCache.has(provider)) return keyCache.get(provider);
    const key = await cloud.pullKey(provider);
    if (!key) {
      throw new Error(
        "No key is set up for that model on your account yet - pick another model, or ask the operator to assign it."
      );
    }
    keyCache.set(provider, key);
    return key;
  }

  // ── cards ────────────────────────────────────────────────────────────────

  function usageMarkdown(usage) {
    const lines = ["## Usage"];
    lines.push(`- **Plan**: ${usage.planLabel || usage.plan || "not set"}`);
    if (usage.limit) {
      lines.push(`- **Left**: ${formatTokens(Math.max(0, usage.limit - usage.used))} of ${formatTokens(usage.limit)} this week`);
      lines.push(`- **Resets**: ${formatWhen(usage.resetsAt, { withTime: true }) || "when the oldest day ages out"}`);
    } else {
      lines.push("- **Weekly limit**: none on this plan");
    }
    if (usage.trialEndsAt) {
      const ends = Date.parse(usage.trialEndsAt);
      if (Number.isFinite(ends)) lines.push(`- **Trial ends**: ${formatWhen(ends, { withTime: false })}`);
    }
    if (state.freeHaiku?.enabled) {
      const daily = Math.round((state.freeHaiku.allowanceMs / 3_600_000) * 10) / 10;
      lines.push(`- **Free Haiku 5.5**: ${freeHaikuCaption(state.freeHaiku)} (${daily}h a day)`);
    }
    lines.push(`- **Session**: ${formatTokens(config.sessionTokens)} tokens`);
    return lines.join("\n");
  }

  function versionMarkdown() {
    const choice = currentChoice();
    const lines = ["## Version"];
    lines.push(`- **CLI**: v${CLI_VERSION}`);
    lines.push(`- **Node**: ${process.version}`);
    lines.push(`- **Model**: ${labelFor(choice)}`);
    lines.push(`- **Reasoning**: ${effortLabelOf(config.effort ?? DEFAULT_EFFORT)}`);
    lines.push(`- **Tools**: ${engine ? "ready" : "not set up on this PC"}`);
    lines.push(`- **Folder**: \`${process.cwd()}\``);
    lines.push(`- **Signed in**: ${cloud.signedIn ? cloud.email || "yes" : "no"}`);
    return lines.join("\n");
  }

  // ── commands ─────────────────────────────────────────────────────────────

  async function commandLogin() {
    if (state.login) {
      pushNotice("A sign-in is already waiting - esc cancels it.");
      return;
    }
    if (cloud.signedIn) {
      pushNotice(`Already signed in · ${cloud.email || "this account"} - a new code replaces it.`);
    }
    const started = await cloud.deviceStart();
    const url = `${AUTHORIZE_URL}?code=${encodeURIComponent(started.userCode)}`;
    state.login = { userCode: started.userCode, url, cancel: false };
    pushCard(
      [
        "## Sign in",
        `- **Code**: \`${started.userCode}\``,
        `- Approve this PC in the browser: ${url}`
      ].join("\n")
    );
    openExternal(url);
    scheduleDraw();

    const deadline = Date.now() + started.expiresIn * 1000;
    let result = null;
    while (!state.login.cancel && Date.now() < deadline) {
      await sleep(started.interval * 1000);
      if (state.login.cancel) break;
      try {
        result = await cloud.devicePoll(started.deviceCode);
      } catch (error) {
        pushNotice(cleanMessage(error), "error");
        result = null;
        break;
      }
      if (result.status !== "pending") break;
    }
    const cancelled = state.login?.cancel ?? false;
    state.login = null;

    if (result?.status === "approved") {
      keyCache.clear();
      pushNotice(`Signed in · ${result.email || cloud.email || "your account"}`, "success");
      await loadAccount(true);
    } else if (cancelled) {
      pushNotice("Sign-in cancelled.");
    } else if (result) {
      const wording = {
        denied: "The request was denied on the website.",
        expired: "The code expired before it was approved.",
        consumed: "That code was already used - start again with /login.",
        unknown: "That code is not recognised - start again with /login."
      }[result.status];
      pushNotice(wording ?? "The sign-in did not finish - try /login again.", "error");
    } else {
      pushNotice("The code expired before it was approved - try /login again.", "error");
    }
    scheduleDraw();
  }

  async function commandLogout() {
    if (!cloud.signedIn) {
      pushNotice("Not signed in on this PC.");
      return;
    }
    await cloud.signOut();
    keyCache.clear();
    state.usage = null;
    state.access = null;
    state.freeHaiku = null;
    pushNotice("Signed out", "success");
  }

  async function commandUsage() {
    if (!cloud.signedIn) {
      pushNotice("Sign in first - /login");
      return;
    }
    const usage = await cloud.accountUsage();
    if (!usage) {
      pushNotice("Could not read usage right now - try again in a moment.", "error");
      return;
    }
    state.usage = usage;
    await refreshFreeHaiku();
    pushCard(usageMarkdown(usage));
  }

  function openPalette() {
    state.overlay = {
      kind: "palette",
      all: COMMANDS.map((command) => ({
        label: command.label,
        description: command.description,
        id: command.id
      })),
      items: [],
      index: 0,
      emptyText: "no command matches - backspace to see them all"
    };
    refreshOverlay();
  }

  /** /models; with `onlyProvider`, just that provider's rows (a key just connected). */
  function openModelPicker(onlyProvider = null) {
    const choice = currentChoice();
    const rows = availableModels(state.access);
    // A maker the user also holds a key for lists twice: the shelf's row runs
    // on the plan, the "your key" row on the key - so the shelf one says so.
    const keyedMakers = new Set(rows.filter((row) => row.own).map((row) => row.own));
    state.overlay = {
      kind: "models",
      all: rows.filter((row) => !onlyProvider || row.provider === onlyProvider).map((row) => ({
        label: row.label,
        // The plan's usage claim and the context ride on the right, with the
        // publishing company named in front of them when the row has one: a
        // terminal cannot draw the maker's mark the desk's picker shows, so the
        // maker is said in words instead of left out.
        // Free Haiku shows the day's free time where the usage claim goes.
        right: [
          row.own ? `your ${row.own} key` : keyedMakers.has(row.company) ? `${row.company} · on your plan` : row.company,
          !row.own && isFreeModel(row.model) && state.freeHaiku?.enabled ? `Free · ${freeHaikuCaption(state.freeHaiku)}` : row.own ? "" : row.usage,
          row.context
        ]
          .filter(Boolean)
          .join(" · "),
        model: row.model,
        provider: row.provider,
        own: Boolean(row.own),
        current: row.model === choice?.model && row.provider === choice?.provider && Boolean(row.own) === ownChoice(choice)
      })),
      items: [],
      index: 0,
      emptyText: "no model matches that filter"
    };
    state.draft = "";
    state.caret = 0;
    refreshOverlay();
    const at = state.overlay.all.findIndex((item) => item.current);
    state.overlay.index = Math.max(0, at);
    state.draft = "";
  }

  function openReasoningPicker() {
    const active = config.effort ?? DEFAULT_EFFORT;
    state.overlay = {
      kind: "reasoning",
      all: EFFORTS.map((effort) => ({
        label: effort.label,
        right: effort.hint,
        id: effort.id,
        current: effort.id === active
      })),
      items: [],
      index: Math.max(
        0,
        EFFORTS.findIndex((effort) => effort.id === active)
      ),
      emptyText: "no level matches that filter"
    };
    state.draft = "";
    state.caret = 0;
    refreshOverlay();
    state.overlay.index = Math.max(
      0,
      state.overlay.items.findIndex((item) => item.current)
    );
  }


  /** The provider row with its current state, as the list shows it. */
  function connectRow(provider) {
    const current = keyState(provider.id, { signedIn: cloud.signedIn });
    const right = current.ready
      ? `${sourceWords(current.source)}${current.source === "stored" ? ` · ${current.label}` : ""}`
      : "not connected";
    return {
      label: provider.name,
      right,
      id: provider.id,
      current: current.ready
    };
  }

  function openConnect() {
    state.connect = { provider: null, stage: "provider", busy: false };
    state.overlay = {
      kind: "connect",
      all: CONNECT_PROVIDERS.map(connectRow),
      items: [],
      index: 0,
      emptyText: "no provider matches that filter",
      spacerNote: "pick a provider · enter to connect · esc to close"
    };
    state.draft = "";
    state.caret = 0;
    refreshOverlay();
    const at = state.overlay.all.findIndex((item) => item.current);
    state.overlay.index = Math.max(0, at);
    scheduleDraw();
  }

  /** Step two: the ways this one provider can be connected, key last. */
  function openConnectMethods(providerId) {
    const provider = connectProvider(providerId);
    if (!provider) return closeConnect();
    const items = methodItems(provider, { signedIn: cloud.signedIn, email: cloud.email });
    state.connect = { provider: provider.id, stage: "methods", busy: false };
    state.overlay = {
      kind: "connect",
      all: items,
      items: [],
      index: 0,
      emptyText: "nothing to connect here",
      spacerNote: `${provider.name} · enter to choose · esc to go back`
    };
    state.draft = "";
    state.caret = 0;
    refreshOverlay();
    scheduleDraw();
  }

  /** The composer becomes the key field: dots on screen, the real value in state. */
  function openConnectKey(providerId) {
    state.connect = { provider: providerId, stage: "key", busy: false };
    state.overlay = null;
    state.draft = "";
    state.caret = 0;
    pushNotice(`${connectProvider(providerId)?.name} · paste the key and press enter`);
    scheduleDraw();
  }

  function closeConnect() {
    state.connect = null;
    state.overlay = null;
    state.draft = "";
    state.caret = 0;
    scheduleDraw();
  }

  /**
   * Test the key, then keep it. A refused key is never saved, so it cannot
   * replace one that works; any other failure is still the user's call.
   */
  async function saveConnectKey(providerId, key) {
    if (state.connect?.busy) return;
    const provider = connectProvider(providerId);
    if (!provider) return closeConnect();
    const value = String(key ?? "").trim();
    if (!value) {
      pushNotice("Nothing was typed, so nothing was saved.", "error");
      return closeConnect();
    }
    const testing = { provider: providerId, stage: "key", busy: true };
    state.connect = testing;
    state.draft = "";
    state.caret = 0;
    scheduleDraw();
    const result = await testKey(providerId, value);
    // Esc during the test already said "Nothing was saved": keep that promise.
    if (state.connect !== testing) return;
    if (result.ok === false && /refused/i.test(result.reason)) {
      // A refused key is worth nothing kept.
      pushCard([`## ${provider.name}`, `- **Test**: ${result.reason}`, "- **Key**: not saved - paste it again"].join("\n"));
      return closeConnect();
    }
    if (!saveKey(providerId, value)) {
      pushNotice("Could not write the key file - nothing was saved.", "error");
      return closeConnect();
    }
    keyCache.delete(providerId);
    const lines = [`## ${provider.name}`, `- **Key**: saved on this PC · ${maskKey(value)}`];
    const count = await rememberModels(providerId);
    lines.push(count ? `- **Models**: ${count} in /models, on your own key` : "- **Models**: the provider sent no list yet");
    if (result.ok === true) lines.push("- **Test**: the provider accepted it");
    else if (result.ok === false) lines.push(`- **Test**: ${result.reason} (the key is still saved)`);
    else lines.push(`- **Test**: ${result.reason}`);
    if (provider.console) lines.push(`- **Keys**: ${provider.console}`);
    // People connect a key to use it, and the house names from the same maker
    // stay on the plan - so the connect ends on the key's own models.
    if (count) lines.push("- **Next**: pick one below to use it now · Esc keeps your current model");
    pushCard(lines.join("\n"));
    closeConnect();
    if (count) openModelPicker(providerId);
  }

  /** Ask the provider whether the saved key still works. */
  async function testSavedKey(providerId) {
    const provider = connectProvider(providerId);
    if (!provider) return closeConnect();
    const key = keyForRun(providerId);
    if (!key) {
      pushNotice(`No key is saved for ${provider.name}.`, "error");
      return closeConnect();
    }
    state.connect = { provider: providerId, stage: "methods", busy: true };
    scheduleDraw();
    const result = await testKey(providerId, key);
    if (result.ok === true) pushNotice(`${provider.name} · the provider accepted the key`, "success");
    else if (result.ok === false) pushNotice(`${provider.name} · ${result.reason}`, "error");
    else pushNotice(`${provider.name} · ${result.reason}`);
    openConnectMethods(providerId);
  }

  /** Do one choice from the methods list. */
  async function runConnectChoice(item) {
    // A test or a save is already out; a second press would race it.
    if (!item || state.connect?.busy) return;
    if (item.method === "edit" || item.method === "add") return openConnectKey(item.provider);
    if (item.method === "activate") {
      const name = connectProvider(item.provider)?.name;
      const label = listKeys(item.provider).find((key) => key.id === item.keyId)?.label;
      if (!activateKey(item.provider, item.keyId)) {
        pushNotice(`${name} · the key file could not be written - nothing switched`, "error");
        return openConnectMethods(item.provider);
      }
      keyCache.delete(item.provider);
      // The models a key reaches are the models /models shows: read them again.
      const pending = (state.connect = { provider: item.provider, stage: "methods", busy: true });
      scheduleDraw();
      const count = await rememberModels(item.provider);
      pushNotice(`${name} · now using ${label ?? "that key"}`, "success");
      if (!count) pushNotice(`${name} · the provider sent no model list - /models keeps the earlier rows until it does`);
      // Esc during the read already left this screen: do not pull the user back.
      if (state.connect !== pending) return;
      return openConnectMethods(item.provider);
    }
    if (item.method === "remove") {
      const name = connectProvider(item.provider)?.name;
      const label = listKeys(item.provider).find((key) => key.id === item.keyId)?.label;
      if (!clearKey(item.provider, item.keyId)) {
        pushNotice(`${name} · the key file could not be written - nothing removed`, "error");
        return openConnectMethods(item.provider);
      }
      keyCache.delete(item.provider);
      let pending = null;
      let count = 1;
      if (listKeys(item.provider).length) {
        // The active key may have changed with it: its models replace the old ones.
        pending = state.connect = { provider: item.provider, stage: "methods", busy: true };
        scheduleDraw();
        count = await rememberModels(item.provider);
      } else if (config.connected?.[item.provider]) {
        delete config.connected[item.provider];
        saveConfig(config);
      }
      pushNotice(`${name} · ${label ?? "key"} removed from this PC`, "success");
      if (!count) pushNotice(`${name} · the provider sent no model list - /models keeps the earlier rows until it does`);
      // Esc during the read already left this screen: do not pull the user back.
      if (pending && state.connect !== pending) return;
      return openConnectMethods(item.provider);
    }
    if (item.method === "test") return testSavedKey(item.provider);
    if (item.method === "env") {
      const provider = connectProvider(item.provider);
      const variable = provider?.envVar ?? "";
      pushCard(
        [
          `## ${provider?.name ?? "Provider"}`,
          `- **Variable**: \`${variable}\``,
          `- **Set**: ${process.env[variable] ? "yes, this terminal carries it" : "not in this terminal"}`,
          "- **Use**: set it before starting `hormachuelos` and it is picked up with nothing stored"
        ].join("\n")
      );
      return openConnectMethods(item.provider);
    }
    if (item.method === "login") {
      closeConnect();
      void runCommand("login");
    }
  }

  async function commandUpdate() {
    pushNotice("Checking for updates…");
    let latest = null;
    try {
      const response = await fetch("https://hormachuelos.com/downloads/latest.json", {
        signal: AbortSignal.timeout(8000)
      });
      if (response.ok) latest = await response.json();
    } catch {
      latest = null;
    }
    const lines = ["## Update"];
    lines.push(`- **CLI**: v${CLI_VERSION}`);
    if (latest?.version) {
      const published = Date.parse(latest.pub_date ?? "");
      lines.push(
        `- **App**: v${latest.version}${
          Number.isFinite(published) ? ` · ${formatWhen(published, { withTime: false })}` : ""
        }`
      );
    } else {
      lines.push("- **App**: no answer from the website - try again when you are online");
    }
    lines.push(`- **Reinstall**: \`npm install -g "${PACKAGE_DIR}"\``);
    pushCard(lines.join("\n"));
  }

  function commandVersion() {
    pushCard(versionMarkdown());
  }

  async function runCommand(id) {
    const run = {
      login: commandLogin,
      logout: commandLogout,
      usage: commandUsage,
      models: async () => openModelPicker(),
      connect: async () => openConnect(),
      reasoning: async () => openReasoningPicker(),
      update: commandUpdate,
      version: async () => commandVersion()
    }[id];
    if (!run) {
      pushNotice(`No command matches "${id}".`, "error");
      return;
    }
    try {
      await run();
    } catch (error) {
      pushNotice(cleanMessage(error), "error");
    }
    scheduleDraw();
  }

  // ── sending a turn ───────────────────────────────────────────────────────

  function openLive() {
    const live = { kind: "assistant", content: "", reasoning: "", streaming: true, version: 0 };
    state.entries.push(live);
    return live;
  }

  function addUsage(total, part) {
    if (!part) return total;
    const base = total ?? { input: 0, output: 0, cache: 0 };
    return {
      input: base.input + (part.input ?? 0),
      output: base.output + (part.output ?? 0),
      cache: base.cache + (part.cache ?? 0)
    };
  }

  /**
   * A tool or an installed package asks the user something. The question lands
   * in the transcript as a small card; a list opens as an overlay, a typed
   * answer uses the composer, and the answer goes back over the same wire.
   */
  function askUser(event, session) {
    // A newer question never strands the open one: that one is answered as cancelled.
    if (state.overlay?.kind === "ask") {
      state.overlay.answer(null);
      state.overlay = null;
    }
    if (state.question) {
      state.question.session.answer(state.question.id, { cancelled: true });
      state.question = null;
    }
    const title = (event.title || "A tool is asking").trim();
    pushCard(`## ${[title, event.message?.trim()].filter(Boolean).join("\n\n")}`);
    if (event.method === "select" || event.method === "confirm") {
      const options = event.method === "confirm" ? ["Yes", "No"] : event.options.length ? event.options : ["OK"];
      state.overlay = {
        kind: "ask",
        // The list shows the scrubbed label; the answer is the engine's own value.
        all: options.map((label, at) => ({ label, value: event.method === "select" ? event.values?.[at] ?? label : label })),
        items: [],
        index: 0,
        emptyText: "no options",
        answer: (value) => {
          if (value == null) session.answer(event.id, { cancelled: true });
          else if (event.method === "confirm") session.answer(event.id, { confirmed: /^y/i.test(value) });
          else session.answer(event.id, { value });
        }
      };
      refreshOverlay();
    } else {
      state.question = { id: event.id, session, title, prefill: event.prefill ?? "", rawPrefill: event.rawPrefill ?? "" };
      state.draft = event.prefill ?? "";
      state.caret = state.draft.length;
    }
    scheduleDraw();
  }

  function clearQuestion() {
    state.question = null;
    if (state.overlay?.kind === "ask") state.overlay = null;
    state.draft = "";
    state.caret = 0;
  }

  async function sendTurn(text) {
    if (state.busy) return;
    if (state.login) {
      pushNotice("Finish the sign-in first, or press esc to cancel it.");
      scheduleDraw();
      return;
    }
    pushEntry({ kind: "user", content: text });
    if (!cloud.signedIn) {
      pushNotice("Sign in first - /login");
      scheduleDraw();
      return;
    }
    // A run on the user's own key is theirs: no plan window stands in its way.
    const own = ownChoice(currentChoice());
    // Free Haiku time is spent before the plan's, so a spent window does not stop it.
    // A reading from before the reset, or a failed one, is read again first.
    if (!own && isFreeModel(currentChoice()?.model) && !(state.freeHaiku?.resetsAt > Date.now())) {
      state.busy = true; // no second send while the read is out
      try {
        await refreshFreeHaiku();
      } finally {
        state.busy = false;
      }
    }
    if (!own && state.usage?.limit && state.usage.used >= state.usage.limit && !freeHaikuLeft(currentChoice())) {
      pushCard(
        [
          "## Allowance used up",
          `- **Resets**: ${formatWhen(state.usage.resetsAt, { withTime: true }) || "when the oldest day ages out"}`,
          "- **Next**: try again after the reset, or raise the plan on the website"
        ].join("\n")
      );
      scheduleDraw();
      return;
    }
    const choice = currentChoice();
    if (!choice) {
      pushNotice("No models are configured - reinstall the CLI from its project folder.", "error");
      scheduleDraw();
      return;
    }
    const house = !own && isHouseModel(choice.model);
    if (house) notePlanNotKey(choice);

    const box = { live: openLive() };
    state.busy = true;
    state.busyPhase = "connecting";
    state.busyNote = "";
    state.scroll = 0;
    const controller = new AbortController();
    state.abort = controller;
    scheduleDraw();

    const scrubber = new StreamScrubber();
    const reasonScrubber = new StreamScrubber();
    const toolRows = new Map();
    const blocks = [];
    let usage = null;
    let stopped = false;
    // Free Haiku turned the run away: the gateway's sentence, shown as a card.
    let refusal = null;

    // Close the words block a tool line interrupted, so the transcript keeps
    // its order: words, action, words. An empty block leaves no trace.
    function seal() {
      const block = box.live;
      if (!block) return;
      box.live = null;
      block.streaming = false;
      block.version += 1;
      if (!block.content.trim() && !block.reasoning.trim() && !block.error) {
        const at = state.entries.indexOf(block);
        if (at !== -1) state.entries.splice(at, 1);
        return;
      }
      if (block.content.trim()) blocks.push(block.content.replace(/\n\n· stopped$/, ""));
    }

    function reopen() {
      if (!box.live) box.live = openLive();
      return box.live;
    }

    // The turn with hands: tools, thinking, sub agents, the packages the app
    // already has. It hands back a reason when it failed before the first word,
    // so the plain path can take over without the user staring at a broken
    // reply. An answer that already started keeps its own error line instead.
    async function throughEngine(apiKey) {
      const session = engineSessionFor();
      let sawOutput = false;
      let reason = null;
      for await (const event of session.turn({
        provider: choice.provider,
        model: choice.model,
        apiKey,
        effort: config.effort ?? DEFAULT_EFFORT,
        prompt: text,
        signal: controller.signal,
        own
      })) {
        if (event.type === "text") {
          sawOutput = true;
          const live = reopen();
          live.content += scrubber.push(event.text);
          live.version += 1;
          state.busyPhase = "writing";
          state.busyNote = "";
          scheduleDraw();
        } else if (event.type === "reasoning") {
          sawOutput = true;
          const live = reopen();
          live.reasoning += reasonScrubber.push(event.text);
          live.version += 1;
          scheduleDraw();
        } else if (event.type === "tool") {
          sawOutput = true;
          seal();
          const row = { kind: "tool", id: event.id, label: event.label, status: "running", version: 0 };
          toolRows.set(event.id, row);
          pushEntry(row);
          state.busyNote = event.label;
          scheduleDraw();
        } else if (event.type === "toolEnd") {
          const row = toolRows.get(event.id);
          if (row) {
            row.label = event.label;
            row.status = event.ok ? "done" : "error";
            row.version += 1;
          }
          state.busyNote = "";
          scheduleDraw();
        } else if (event.type === "question") {
          sawOutput = true;
          askUser(event, session);
        } else if (event.type === "notice") {
          pushNotice(event.text, event.tone === "error" ? "error" : "plain");
        } else if (event.type === "usage") {
          usage = addUsage(usage, event.usage);
        } else if (event.type === "refused") {
          // The plain path would only hear the same answer: no fallback.
          sawOutput = true;
          refusal = event.text;
        } else if (event.type === "error") {
          if (!sawOutput) reason = engineReason(event.text) || "the tools did not answer";
          else reopen().error = engineReason(event.text) || "the reply stopped early";
          scheduleDraw();
        }
      }
      return reason;
    }

    // The plain path: the model answers out of its own head, no tools.
    async function throughModel(apiKey) {
      const system =
        systemPrompt({
          // The folder's name only: the full path carries the user's own name.
          folder: basename(process.cwd()),
          platform: `${process.platform} ${process.arch}`,
          date: new Date().toDateString()
        }) + probeNote(text);
      const kept = messageHistory.filter((message) => message.content.trim()).slice(-HISTORY_LIMIT);
      const messages = kept.concat([{ role: "user", content: text }]);

      for await (const event of chatStream({
        provider: choice.provider,
        model: choice.model,
        apiKey,
        effort: config.effort ?? DEFAULT_EFFORT,
        system,
        messages,
        signal: controller.signal,
        own
      })) {
        if (event.type === "text") {
          const live = reopen();
          live.content += scrubber.push(event.text);
          live.version += 1;
          state.busyPhase = "writing";
          state.busyNote = "";
          scheduleDraw();
        } else if (event.type === "reasoning") {
          const live = reopen();
          live.reasoning += reasonScrubber.push(event.text);
          live.version += 1;
          scheduleDraw();
        } else if (event.type === "status") {
          state.busyNote = event.text;
          scheduleDraw();
        } else if (event.type === "usage") {
          usage = addUsage(usage, event.usage);
        }
      }
    }

    try {
      const apiKey = house ? await cloud.accessToken() : await apiKeyFor(choice.provider, own);
      state.busyPhase = "thinking";
      scheduleDraw();

      const fallback = engine ? await throughEngine(apiKey) : null;
      if (!engine || fallback) {
        if (fallback) {
          pushNotice(`Tools off · ${fallback}`);
        } else if (!toolsOffNoted) {
          toolsOffNoted = true;
          pushNotice("Tools off · not set up on this PC");
        }
        await throughModel(apiKey);
      }

      const live = reopen();
      live.content += scrubber.flush();
      live.reasoning += reasonScrubber.flush();
    } catch (error) {
      const aborted = controller.signal.aborted || /abort/i.test(String(error?.name ?? error?.message ?? ""));
      const live = reopen();
      // The scrubbers' held-back tail is part of the reply, stopped or not.
      live.content += scrubber.flush();
      live.reasoning += reasonScrubber.flush();
      if (aborted) {
        stopped = true;
        live.content = `${live.content}${live.content ? "\n\n" : ""}· stopped`;
      } else {
        const message = cleanMessage(error);
        const said = freeHaikuRefusal(message);
        if (said) {
          refusal = said;
        } else {
          if (/sign-in is no longer accepted/i.test(message)) keyCache.delete(choice.provider);
          // A refusal on the user's own key is about that key, not the sign-in.
          live.error =
            own && /sign-in is no longer accepted/i.test(message)
              ? `${connectProvider(choice.provider)?.name ?? "The provider"} refused your key - /connect to check it.`
              : message;
        }
      }
    } finally {
      state.busy = false;
      state.abort = null;
      if (state.question || state.overlay?.kind === "ask") clearQuestion();
      seal();

      const answer = blocks.join("\n\n");
      if (answer.trim()) {
        messageHistory.push({ role: "user", content: text });
        messageHistory.push({ role: "assistant", content: answer });
      }
      if (usage && (usage.input || usage.output)) {
        // Neither a house run (the gateway meters it) nor one on the user's own
        // key (their provider bills it) is reported to the plan from here.
        noteUsage(choice.model, usage, !house && !own);
        const total = usage.input + usage.output + usage.cache;
        if (total) pushNotice(stopped ? `${formatTokens(total)} tokens · stopped` : `${formatTokens(total)} tokens`);
        if (!house && !own) await flushReport();
      }
      if (refusal) pushCard(freeHaikuCard(refusal));
      scheduleDraw();
      // The run spent free time, or was refused for the lack of it: read the day again.
      if (isFreeModel(choice.model)) void refreshFreeHaiku().then(scheduleDraw);
    }
  }

  /** Free Haiku turned a run away: its own words, and the one way on. */
  function freeHaikuCard(said) {
    const next = said.startsWith("This chat is too long")
      ? "restart the CLI for a fresh chat"
      : /used up/.test(said)
        ? "pick another model with /models, or get a plan on the website for more time"
        : /human check/.test(said)
          ? ""
          : /too many requests/.test(said)
            ? "wait a minute, then send again"
            : "pick another model with /models";
    return ["## Free Haiku 5.5", `- ${said}`, ...(next ? [`- **Next**: ${next}`] : [])].join("\n");
  }

  // ── keyboard ─────────────────────────────────────────────────────────────

  function refreshOverlay() {
    const overlay = state.overlay;
    if (!overlay) return;
    if (overlay.kind === "ask") {
      // A question's options are a fixed list, not something to search.
      overlay.items = overlay.all.slice();
      return;
    }
    const query = state.draft.trim().toLowerCase().replace(/^\//, "");
    overlay.items = query
      ? overlay.all.filter((item) =>
          `${item.label} ${item.right ?? ""} ${item.model ?? ""} ${item.description ?? ""}`
            .toLowerCase()
            .includes(query)
        )
      : overlay.all.slice();
    overlay.index = Math.max(0, Math.min(overlay.index, overlay.items.length - 1));
  }

  function afterDraftChange() {
    if (state.overlay) {
      if (state.overlay.kind === "palette") {
        if (!state.draft.startsWith("/") || state.draft.includes(" ")) {
          state.overlay = null;
        } else {
          refreshOverlay();
        }
      } else {
        refreshOverlay();
      }
    } else if (state.draft.startsWith("/") && !state.draft.includes(" ")) {
      openPalette();
    }
    scheduleDraw();
  }

  function moveOverlay(step) {
    const overlay = state.overlay;
    if (!overlay?.items.length) return;
    overlay.index = Math.max(0, Math.min(overlay.items.length - 1, overlay.index + step));
    scheduleDraw();
  }

  function pickOverlay() {
    const overlay = state.overlay;
    const item = overlay?.items[overlay.index];
    if (!overlay) return;
    // Enter with no matching command: the draft gets the same verdict as without the list.
    if (!item) {
      if (overlay.kind === "palette") submitDraft();
      return;
    }
    if (overlay.kind === "ask") {
      state.overlay = null;
      state.draft = "";
      state.caret = 0;
      overlay.answer(item.value);
      scheduleDraw();
      return;
    }
    if (overlay.kind === "palette") {
      state.overlay = null;
      state.draft = "";
      state.caret = 0;
      void runCommand(item.id);
      return;
    }
    if (overlay.kind === "connect") {
      if (state.connect?.stage === "provider") openConnectMethods(item.id);
      else void runConnectChoice(item);
      return;
    }
    if (overlay.kind === "models") {
      config.model = { provider: item.provider, model: item.model, ...(item.own ? { own: true } : {}) };
      saveConfig(config);
      state.overlay = null;
      state.draft = "";
      state.caret = 0;
      pushNotice(`Model · ${item.label}${ownChoice(config.model) ? " · on your key, not your plan" : ""}`, "success");
      scheduleDraw();
      return;
    }
    config.effort = item.id;
    saveConfig(config);
    state.overlay = null;
    state.draft = "";
    state.caret = 0;
    pushNotice(`Reasoning · ${item.label}`, "success");
    scheduleDraw();
  }

  function submitDraft() {
    if (state.connect?.stage === "key") {
      const providerId = state.connect.provider;
      void saveConnectKey(providerId, state.draft);
      return;
    }
    const text = state.draft.trim();
    if (!text) return;
    if (text.startsWith("/")) {
      // Only an exact command name runs one: "/log is huge" is not /login.
      const word = text.split(/\s+/)[0];
      const command = COMMANDS.find((entry) => entry.label.toLowerCase() === word.toLowerCase());
      if (command) {
        state.draft = "";
        state.caret = 0;
        state.overlay = null;
        void runCommand(command.id);
        return;
      }
      // A mistyped command stays in the box to fix; "/usr/bin/env fails" is a message.
      if (/^\/[a-z-]+$/i.test(word)) {
        state.overlay = null;
        pushNotice(`"${word}" is not a command - type / to see them all.`, "error");
        scheduleDraw();
        return;
      }
    }
    state.draft = "";
    state.caret = 0;
    state.overlay = null;
    void sendTurn(text);
  }

  function handleOverlayKey(str, key) {
    const name = key?.name ?? "";
    const ctrl = Boolean(key?.ctrl);
    if (ctrl && name === "c") {
      cancelOrExit();
      return;
    }
    if (name === "escape") {
      if (state.overlay.kind === "ask") state.overlay.answer(null);
      // A connect list steps back one screen instead of closing whole.
      if (state.overlay.kind === "connect") {
        if (state.connect?.stage === "methods") {
          openConnect();
        } else {
          closeConnect();
        }
        return;
      }
      state.overlay = null;
      state.draft = "";
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (name === "up") return moveOverlay(-1);
    if (name === "down") return moveOverlay(1);
    if (name === "pageup") return moveOverlay(-5);
    if (name === "pagedown") return moveOverlay(5);
    if (name === "return" || name === "enter" || name === "tab") {
      if (name === "tab" && state.overlay.kind === "palette") {
        const item = state.overlay.items[state.overlay.index];
        if (item) {
          state.draft = `${item.label} `;
          state.caret = state.draft.length;
        }
        state.overlay = null;
        scheduleDraw();
        return;
      }
      pickOverlay();
      return;
    }
    if (name === "backspace") {
      if (state.caret > 0) {
        state.draft = state.draft.slice(0, state.caret - 1) + state.draft.slice(state.caret);
        state.caret -= 1;
      }
      afterDraftChange();
      return;
    }
    if (name === "delete") {
      if (state.caret < state.draft.length) {
        state.draft = state.draft.slice(0, state.caret) + state.draft.slice(state.caret + 1);
      }
      afterDraftChange();
      return;
    }
    if (name === "left") {
      state.caret = Math.max(0, state.caret - 1);
      scheduleDraw();
      return;
    }
    if (name === "right") {
      state.caret = Math.min(state.draft.length, state.caret + 1);
      scheduleDraw();
      return;
    }
    if (name === "home") {
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (name === "end") {
      state.caret = state.draft.length;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "u") {
      state.draft = state.draft.slice(state.caret);
      state.caret = 0;
      afterDraftChange();
      return;
    }
    if (ctrl && name === "a") {
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "e") {
      state.caret = state.draft.length;
      scheduleDraw();
      return;
    }
    if (str && !ctrl && !key?.meta && !/[\x00-\x1f\x7f]/.test(str)) {
      if (state.overlay?.kind === "ask") return; // an answer is chosen, not typed
      state.draft = state.draft.slice(0, state.caret) + str + state.draft.slice(state.caret);
      state.caret += str.length;
      afterDraftChange();
    }
  }

  function cancelOrExit() {
    if (state.abort) {
      state.abort.abort();
      scheduleDraw();
      return;
    }
    shutdown(0);
  }

  /** While a tool waits for an answer, the composer is the answer field. */
  function answerQuestion(value) {
    const question = state.question;
    if (!question) return;
    state.question = null;
    state.draft = "";
    state.caret = 0;
    if (value == null) question.session.answer(question.id, { cancelled: true });
    // An untouched prefill goes back as the engine sent it, not in its scrubbed form.
    else question.session.answer(question.id, { value: value === question.prefill ? question.rawPrefill : value });
    scheduleDraw();
  }

  function handleQuestionKey(str, key) {
    const name = key?.name ?? "";
    const ctrl = Boolean(key?.ctrl);
    if (ctrl && name === "c") {
      cancelOrExit();
      return;
    }
    if (name === "escape") {
      answerQuestion(null);
      return;
    }
    if (name === "return" || name === "enter") {
      answerQuestion(state.draft);
      return;
    }
    if (name === "backspace") {
      if (state.caret > 0) {
        state.draft = state.draft.slice(0, state.caret - 1) + state.draft.slice(state.caret);
        state.caret -= 1;
      }
      scheduleDraw();
      return;
    }
    if (name === "delete") {
      if (state.caret < state.draft.length) {
        state.draft = state.draft.slice(0, state.caret) + state.draft.slice(state.caret + 1);
      }
      scheduleDraw();
      return;
    }
    if (name === "left") {
      state.caret = Math.max(0, state.caret - 1);
      scheduleDraw();
      return;
    }
    if (name === "right") {
      state.caret = Math.min(state.draft.length, state.caret + 1);
      scheduleDraw();
      return;
    }
    if (name === "home") {
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (name === "end") {
      state.caret = state.draft.length;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "u") {
      state.draft = state.draft.slice(state.caret);
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "a") {
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "e") {
      state.caret = state.draft.length;
      scheduleDraw();
      return;
    }
    if (str && !ctrl && !key?.meta && !/[\x00-\x1f\x7f]/.test(str)) {
      state.draft = state.draft.slice(0, state.caret) + str + state.draft.slice(state.caret);
      state.caret += str.length;
      scheduleDraw();
    }
  }

  function handleKey(str, key) {
    const name = key?.name ?? "";
    const ctrl = Boolean(key?.ctrl);
    if (ctrl && name === "c") {
      cancelOrExit();
      return;
    }
    if (state.login) {
      if (name === "escape") {
        state.login.cancel = true;
        scheduleDraw();
      }
      return;
    }
    // The connect screen's key field. Nothing drawn here is the real value:
    // the composer shows dots, and the key itself only ever lives in
    // `state.draft` until Enter hands it to the store.
    if (state.connect?.stage === "key") {
      if (name === "escape") {
        pushNotice("Nothing was saved.");
        openConnectMethods(state.connect.provider);
        return;
      }
      if (name === "return" || name === "enter") {
        const providerId = state.connect.provider;
        const typed = state.draft;
        state.overlay = null;
        void saveConnectKey(providerId, typed);
        return;
      }
      if ((name === "backspace" || name === "delete") && state.draft) {
        state.draft = state.draft.slice(0, -1);
        state.caret = state.draft.length;
        scheduleDraw();
        return;
      }
      if (ctrl && name === "v") {
        pushNotice("Paste with the terminal's own paste (right-click, or ctrl+shift+v).");
        scheduleDraw();
        return;
      }
      if (str && !ctrl && !key?.meta && !/[\x00-\x1f\x7f]/.test(str)) {
        state.draft += str;
        state.caret = state.draft.length;
        scheduleDraw();
      }
      return;
    }
    if (state.overlay) {
      handleOverlayKey(str, key);
      return;
    }
    if (state.question) {
      handleQuestionKey(str, key);
      return;
    }
    if (ctrl && name === "d" && !state.draft) {
      shutdown(0);
      return;
    }
    if (ctrl && name === "l") {
      fullRedraw();
      return;
    }
    if (state.busy) {
      if (name === "up") {
        state.scroll += 1;
        scheduleDraw();
      } else if (name === "down") {
        state.scroll = Math.max(0, state.scroll - 1);
        scheduleDraw();
      } else if (name === "pageup") {
        state.scroll += 10;
        scheduleDraw();
      } else if (name === "pagedown") {
        state.scroll = Math.max(0, state.scroll - 10);
        scheduleDraw();
      }
      return;
    }
    if (name === "return" || name === "enter") {
      submitDraft();
      return;
    }
    if (name === "escape") {
      if (state.draft) {
        state.draft = "";
        state.caret = 0;
        state.overlay = null;
        scheduleDraw();
      }
      return;
    }
    if (name === "backspace") {
      if (state.caret > 0) {
        state.draft = state.draft.slice(0, state.caret - 1) + state.draft.slice(state.caret);
        state.caret -= 1;
      }
      afterDraftChange();
      return;
    }
    if (name === "delete") {
      if (state.caret < state.draft.length) {
        state.draft = state.draft.slice(0, state.caret) + state.draft.slice(state.caret + 1);
      }
      afterDraftChange();
      return;
    }
    if (name === "left") {
      state.caret = Math.max(0, state.caret - 1);
      scheduleDraw();
      return;
    }
    if (name === "right") {
      state.caret = Math.min(state.draft.length, state.caret + 1);
      scheduleDraw();
      return;
    }
    if (name === "up") {
      state.scroll += 1;
      scheduleDraw();
      return;
    }
    if (name === "down") {
      state.scroll = Math.max(0, state.scroll - 1);
      scheduleDraw();
      return;
    }
    if (name === "pageup") {
      state.scroll += 10;
      scheduleDraw();
      return;
    }
    if (name === "pagedown") {
      state.scroll = Math.max(0, state.scroll - 10);
      scheduleDraw();
      return;
    }
    if (name === "home") {
      if (state.draft) state.caret = 0;
      else state.scroll = Number.MAX_SAFE_INTEGER;
      scheduleDraw();
      return;
    }
    if (name === "end") {
      if (state.draft) state.caret = state.draft.length;
      else state.scroll = 0;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "a") {
      state.caret = 0;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "e") {
      state.caret = state.draft.length;
      scheduleDraw();
      return;
    }
    if (ctrl && name === "u") {
      state.draft = "";
      state.caret = 0;
      afterDraftChange();
      return;
    }
    if (ctrl && name === "w") {
      const before = state.draft.slice(0, state.caret).replace(/\S+\s*$/, "");
      state.draft = before + state.draft.slice(state.caret);
      state.caret = before.length;
      afterDraftChange();
      return;
    }
    if (str && !ctrl && !key?.meta && !/[\x00-\x1f\x7f]/.test(str)) {
      state.draft = state.draft.slice(0, state.caret) + str + state.draft.slice(state.caret);
      state.caret += str.length;
      afterDraftChange();
    }
  }

  // ── drawing ──────────────────────────────────────────────────────────────

  function barLabels() {
    if (!cloud.signedIn) return { usageLabel: "signed out", usageCommand: "/login" };
    if (isFreeModel(currentChoice()?.model) && state.freeHaiku?.enabled) {
      return { usageLabel: `Free Haiku · ${freeHaikuCaption(state.freeHaiku)}`, usageCommand: "/usage" };
    }
    if (state.usage?.limit) {
      const left = Math.max(0, state.usage.limit - state.usage.used);
      return { usageLabel: `${formatTokens(left)} left`, usageCommand: "/usage" };
    }
    return { usageLabel: cloud.email || "signed in", usageCommand: "/usage" };
  }

  function viewState() {
    const choice = currentChoice();
    const labels = barLabels();
    return {
      brand: "HORMACHUELOS",
      version: CLI_VERSION,
      folder: state.folder,
      cwd: process.cwd(),
      email: cloud.email ?? "",
      entries: state.entries,
      draft: state.draft,
      caret: state.caret,
      overlay: state.overlay,
      connecting: state.connect?.stage === "key" || Boolean(state.connect?.busy),
      connectProvider: state.connect?.provider ? connectProvider(state.connect.provider)?.name ?? "" : "",
      scroll: state.scroll,
      busy: state.busy || Boolean(state.login),
      loginActive: Boolean(state.login),
      busyPhase: state.login ? "signing in" : state.busyPhase,
      busyNote: state.question?.title ?? state.busyNote,
      question: state.question?.title ?? "",
      spinnerStep: state.frames,
      signedIn: cloud.signedIn,
      usageLabel: labels.usageLabel,
      usageCommand: labels.usageCommand,
      modelLabel: labelFor(choice),
      modelContext: contextFor(choice),
      effort: config.effort ?? DEFAULT_EFFORT,
      effortLabel: effortLabelOf(config.effort ?? DEFAULT_EFFORT)
    };
  }

  let dirty = true;
  let drawTimer = null;
  let lastDraw = 0;

  function draw() {
    // Work still finishing after a quit (a usage report, a login poll) must not
    // paint a frame into the user's own shell.
    if (state.shuttingDown) return;
    dirty = false;
    lastDraw = Date.now();
    const W = process.stdout.columns || 100;
    const H = process.stdout.rows || 30;
    const rows = renderFrame(viewState(), W, H);
    let out = "\x1b[H";
    for (let at = 0; at < H; at += 1) {
      out += rows[at] ?? "";
      out += "\x1b[K";
      if (at < H - 1) out += "\r\n";
    }
    process.stdout.write(out);
  }

  function scheduleDraw() {
    dirty = true;
    if (Date.now() - lastDraw > 32) {
      draw();
      return;
    }
    if (!drawTimer) {
      drawTimer = setTimeout(() => {
        drawTimer = null;
        if (dirty) draw();
      }, 32);
    }
  }

  function fullRedraw() {
    if (state.shuttingDown) return;
    process.stdout.write("\x1b[2J\x1b[H");
    draw();
  }

  // ── start, stop ──────────────────────────────────────────────────────────

  let resolveExit = () => {};
  const done = new Promise((resolve) => {
    resolveExit = resolve;
  });

  const spinner = setInterval(() => {
    if (!state.busy && !state.login) return;
    state.frames += 1;
    scheduleDraw();
  }, 110);

  function shutdown(code = 0) {
    if (state.shuttingDown) return;
    state.shuttingDown = true;
    if (state.login) state.login.cancel = true;
    state.abort?.abort();
    engineSession?.dispose();
    clearInterval(spinner);
    if (drawTimer) clearTimeout(drawTimer);
    saveConfig(config);
    if (onTerm) {
      process.off("SIGTERM", onTerm);
      process.off("SIGHUP", onTerm);
      onTerm = null;
    }
    void instanceLock.release();
    process.stdin.off("keypress", handleKey);
    process.stdout.off("resize", fullRedraw);
    process.stdin.setRawMode?.(false);
    process.stdin.pause();
    process.stdout.write("\x1b[0m\x1b[?25h\x1b[?1049l");
    process.exitCode = code;
    resolveExit(code);
  }

  // A first frame, a title, and the account waking up in the background.
  onTerm = () => shutdown(0);
  process.once("SIGTERM", onTerm);
  process.once("SIGHUP", onTerm);
  process.stdout.write(`\x1b]0;HORMACHUELOS\x07\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H`);
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("keypress", handleKey);
  process.stdout.on("resize", fullRedraw);

  draw();
  void loadAccount();
  // The keys connected with /connect (or set in the environment) list their
  // models again, so /models is current without a fresh /connect.
  void Promise.all(
    CONNECT_PROVIDERS.filter((provider) => provider.id !== "hormachuelos" && keyForRun(provider.id)).map((provider) =>
      rememberModels(provider.id).catch(() => 0)
    )
  ).then(scheduleDraw);
  if (cloud.signedIn) {
    void flushReport();
  }

  return await done;
  } finally {
    if (onTerm) {
      process.off("SIGTERM", onTerm);
      process.off("SIGHUP", onTerm);
      onTerm = null;
    }
    await instanceLock.release();
  }
}
