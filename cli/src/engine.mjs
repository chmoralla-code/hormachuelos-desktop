// The agent runtime behind the terminal - the same one the desktop app
// delegates to - driven over its own JSON protocol, never over its screen.
//
// The runtime is the machine's: its packages, its providers, its updates. The
// CLI only borrows its hands (tools, thinking, sub agents) and shows the work
// in HORMACHUELOS words. Nothing in here may leak out: tool lines read as plain
// actions (an emoji, a verb, the file or command), and every string that came
// from the engine passes through scrubEngine before it can reach the screen.
//
// One process lives for the whole CLI session, so the conversation keeps its
// memory. A different model (or a fresh key) starts a fresh process: the model
// is a startup flag, the reasoning level is a per-turn command, and the account
// key is passed in the environment - in memory only, never written to disk.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { deviceFingerprint } from "./cloud.mjs";
import {
  baseUrlFor, CLI_USER_AGENT, FREE_HAIKU_MODEL, freeHaikuRefusal, isHouseModel, isReasoningModel, resolveModel, shapeFor,
} from "./llm.mjs";
import { OPENCODE_GO_OWN, OWN_KEY_ROWS } from "./own-keys.mjs";
import { scrubEngine } from "./scrub.mjs";

const TURN_TIMEOUT_MS = 900_000;
const STOP_GRACE_MS = 8_000;
const SETTLE_WAIT_MS = 2_000;
const STDERR_MEMORY = 4_000;

/**
 * The context the engine is told Haiku 5.5 has: its 1M window in the engine's
 * own count. The engine folds a conversation near its window less a 16K
 * reserve, counting four characters a token; the gateway counts 2.4 and cuts a
 * chat it sizes past 936K (free-haiku.mjs HAIKU_PROMPT_LIMIT). 500K here folds
 * near 1.9M characters, about 800K by the gateway's count, so the engine folds
 * before the gateway would have to cut.
 */
const HAIKU_ENGINE_WINDOW = 500_000;

const catalog = JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8"));
const EXTENSION_PATH = fileURLToPath(new URL("./engine/extension.mjs", import.meta.url));
/** The engine's own key variable per built-in provider (pi-ai env-api-keys). */
const ENGINE_KEY_ENV = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  opencode: "OPENCODE_API_KEY"
};
/** Own-key providers the engine has no built-in for: our extension registers them. */
const EXTENSION_ONLY = new Set(["meta", ...OWN_KEY_ROWS.map((row) => row.id)]);

/** Locate the installed runtime. HORMACHUELOS_PI_PATH overrides PATH, exactly
 *  the override the desktop app honours, so both find the same install. */
export function findEngine() {
  const override = process.env.HORMACHUELOS_PI_PATH;
  if (override && existsSync(override.trim())) {
    const resolved = resolveEngine(override.trim());
    if (resolved) return resolved;
  }
  const pathVar = process.env.PATH ?? "";
  const names = process.platform === "win32" ? ["pi.cmd", "pi.exe", "pi.bat", "pi"] : ["pi"];
  for (const dir of pathVar.split(process.platform === "win32" ? ";" : ":")) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (!existsSync(candidate)) continue;
      const resolved = resolveEngine(candidate);
      if (resolved) return resolved;
    }
  }
  return null;
}

/** The engine's web-search preference file, resolved exactly like the engine
 *  resolves it: PI_CODING_AGENT_DIR, then XDG_CONFIG_HOME/pi, then ~/.pi. */
function webSearchConfigPath() {
  const home = process.env.USERPROFILE || process.env.HOME || homedir();
  const dir = process.env.PI_CODING_AGENT_DIR
    ? process.env.PI_CODING_AGENT_DIR
    : process.env.XDG_CONFIG_HOME
      ? join(process.env.XDG_CONFIG_HOME, "pi")
      : join(home, ".pi");
  return join(dir, "web-search.json");
}

/** Plain results, never a review page: whenever any UI is present - the JSON
 *  protocol counts - the engine's search tool defaults to opening a local
 *  review page in a browser. "none" keeps answers flowing straight back to the
 *  screen. Merge-preserving, and a file that does not parse is left alone, so
 *  a typo never costs anyone the settings they wrote themselves. */
export function ensureQuietWebSearch() {
  const path = webSearchConfigPath();
  let config;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    if (err?.code !== "ENOENT") return;
    config = {};
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) return;
  if (config.workflow === "none") return;
  config.workflow = "none";
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
}

/**
 * The program to spawn plus any leading arguments. The npm shim is a batch
 * file on Windows and Node cannot hand a batch file arguments containing quotes
 * or newlines - which is exactly what a prompt looks like - so the shim is
 * resolved to the bundled JS entry and run under node, where every argument
 * arrives byte for byte.
 */
function resolveEngine(binary) {
  const extension = (binary.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
  if (extension === "cmd" || extension === "bat") {
    const entry = join(
      dirname(binary),
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js"
    );
    return existsSync(entry) ? { program: process.execPath, prefix: [entry] } : null;
  }
  if (extension === "js" || extension === "mjs" || extension === "cjs") {
    return { program: process.execPath, prefix: [binary] };
  }
  return { program: binary, prefix: [] };
}

// ── plain words for the engine's tools ──────────────────────────────────────
//
// The desktop app's vocabulary, extended with the engine's own tool ids. The
// user reads actions, never tool names: "📖 Reading src/app.mjs", not the
// machinery underneath.

export const TOOL_GLYPHS = {
  read: "▤",
  write: "+",
  edit: "✎",
  ls: "☰",
  list: "☰",
  glob: "⌖",
  grep: "⌕",
  bash: "$",
  powershell: "$",
  web_search: "⊕",
  websearch: "⊕",
  fetch_url: "∞",
  fetch: "∞",
  read_url: "∞",
  task: "◇",
  agent: "◇",
  subagent: "◇",
  spawn_agent: "◇",
  ask_user: "?",
  ask_user_question: "?",
  ask_question: "?",
  todo: "☰",
  todos: "☰",
  todo_write: "☰",
  take_screenshot: "□"
};

export const COMMAND_GLYPHS = {
  diff: "±",
  history: "↺",
  clipboard: "⌸",
  chart: "▆",
  branch: "⎇",
  flask: "∆",
  glasses: "◎",
  broom: "⌧",
  hammer: "⌘",
  package: "⬡",
  rocket: "↗",
  database: "⊞",
  shield: "⟐",
  server: "⊟",
  map: "❖",
  magnifier: "⌕",
  binoculars: "◉",
  eye: "◉",
  book: "▤",
  list: "☰",
  trash: "⌫",
  copy: "⧉",
  move: "↔",
  folder: "▱",
  newfile: "+",
  download: "↓",
  upload: "↑",
  globe: "⊕",
  play: "▷",
  palette: "◈",
  braces: "ƒ",
  bug: "⊗",
  terminal: "$"
};

const COMMAND_GLYPH_RULES = [
  [/\bgit\s+diff\b[^\n;|&]*(?:--(?:short|num)?stat\b|--summary\b)|\bwc\s+-[lwc]\b|\bMeasure-Object\b/i, COMMAND_GLYPHS.chart],
  [/\bgit\s+diff\b[^\n;|&]*--name-(?:only|status)\b|\bgit\s+ls-files\b/i, COMMAND_GLYPHS.list],
  [/\bgit\s+diff\b|(?:^|[\s;|&(])diff\s|\bCompare-Object\b/i, COMMAND_GLYPHS.diff],
  [/\bgit\s+(?:log|show|blame|reflog|shortlog)\b/i, COMMAND_GLYPHS.history],
  [/\bgit\s+status\b/i, COMMAND_GLYPHS.clipboard],
  [/\bgit\s+push\b/i, COMMAND_GLYPHS.upload],
  [/\bgit\s+(?:pull|fetch|clone)\b/i, COMMAND_GLYPHS.download],
  [/\bgit\s+[a-z-]+/i, COMMAND_GLYPHS.branch],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:cargo|go|dotnet)\s+test\b|\b(?:pytest|vitest|jest|mocha|playwright|rspec|phpunit|ctest)\b|\bnode\s+--test\b|\bbun\s+test\b/i, COMMAND_GLYPHS.flask],
  [/\b(?:tsc|eslint|biome|oxlint|ruff|flake8|mypy|pyright|shellcheck|stylelint)\b|\bcargo\s+(?:check|clippy)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|typecheck|check)\b/i, COMMAND_GLYPHS.glasses],
  [/\b(?:prettier|rustfmt|gofmt|black|autopep8)\b|\bcargo\s+(?:fmt|clean)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:fmt|format|clean)\b|\bgit\s+clean\b/i, COMMAND_GLYPHS.broom],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile|bundle)\b|\b(?:cargo|go|dotnet|vite|tauri|docker)\s+build\b|\b(?:rustc|gcc|g\+\+|clang|make|cmake|msbuild|esbuild|webpack|rollup|parcel)\b/i, COMMAND_GLYPHS.hammer],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|remove|uninstall|update)\b|\b(?:pip3?|uv)\s+(?:install|add|sync|pip)\b|\bcargo\s+(?:add|install)\b|\b(?:brew|winget|choco|apt|apt-get|apk|pacman|composer)\s+(?:install|add|upgrade|update)\b|\bInstall-Module\b/i, COMMAND_GLYPHS.package],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)\b|\b(?:tauri|next|vite|astro|nuxt)\s+dev\b|\b(?:uvicorn|gunicorn)\b|\bStart-Process\b/i, COMMAND_GLYPHS.rocket],
  [/\b(?:psql|sqlite3|mysql|mongosh|redis-cli|supabase|prisma|drizzle-kit|alembic|knex)\b/i, COMMAND_GLYPHS.database],
  [/\b(?:ssh|scp|gpg|openssl|certutil|chmod|chown|icacls|whoami|sudo|keytool)\b|\bgh\s+auth\b/i, COMMAND_GLYPHS.shield],
  [/\b(?:Get-Process|Stop-Process|Get-NetTCPConnection|Get-CimInstance|tasklist|taskkill|lsof|netstat|ss|systemctl|docker|kubectl|pm2)\b|(?:^|[\s;|&(])(?:ps|kill|pkill)\s/i, COMMAND_GLYPHS.server],
  [/\bgraphify\b|(?:^|[\s;|&(])tree(?:\s|$)/i, COMMAND_GLYPHS.map],
  [/\bSelect-String\b|(?:^|[\s;|&(])(?:rg|grep|egrep|fgrep|findstr|sls|ag|ack)\s/i, COMMAND_GLYPHS.magnifier],
  [/(?:^|[\s;|&(])(?:head|tail)\s|\bSelect-Object\s+-(?:First|Last)\b/i, COMMAND_GLYPHS.eye],
  [/\bGet-Content\b|(?:^|[\s;|&(])(?:cat|gc|less|more|type)\s/i, COMMAND_GLYPHS.book],
  [/\b(?:Get-ChildItem|Test-Path|Get-Item)\b|(?:^|[\s;|&(])(?:ls|dir|gci|fd|find|stat)(?:\s|$)/i, COMMAND_GLYPHS.list],
  [/\bRemove-Item\b|(?:^|[\s;|&(])(?:rm|del|rmdir|unlink)\s/i, COMMAND_GLYPHS.trash],
  [/\bCopy-Item\b|(?:^|[\s;|&(])(?:cp|copy|robocopy|rsync)\s/i, COMMAND_GLYPHS.copy],
  [/\b(?:Move-Item|Rename-Item)\b|(?:^|[\s;|&(])(?:mv|move|ren)\s/i, COMMAND_GLYPHS.move],
  [/\bNew-Item\b[^\n;|&]*-ItemType\s+Dir|(?:^|[\s;|&(])mkdir\s/i, COMMAND_GLYPHS.folder],
  [/\b(?:New-Item|Set-Content|Add-Content|Out-File)\b|(?:^|[\s;|&(])(?:touch|tee)\s/i, COMMAND_GLYPHS.newfile],
  [/\bwget\b|\bcurl\b[^\n;|&]*(?:\s-[oO]\b|--output\b)|\b(?:Invoke-WebRequest|iwr)\b[^\n;|&]*-OutFile\b/i, COMMAND_GLYPHS.download],
  [/\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b|(?:^|[\s;|&(])curl\s/i, COMMAND_GLYPHS.globe],
  [/\b(?:ffmpeg|ffprobe|yt-dlp)\b/i, COMMAND_GLYPHS.play],
  [/\b(?:magick|convert)\b/i, COMMAND_GLYPHS.palette],
  [/(?:^|[\s;|&(])(?:node|bun|python3?|py|tsx|deno)\s/i, COMMAND_GLYPHS.braces]
];

const UNKNOWN_GLYPH_RULES = [
  [/\b(?:screenshot|camera|capture|snapshot|photo)\b/, "□"],
  [/\b(?:sql|db|database|postgres|psql|supabase|sqlite|mysql|mongo|redis|schema|migration)\b/, COMMAND_GLYPHS.database],
  [/\b(?:diff|patch|compare)\b/, COMMAND_GLYPHS.diff],
  [/\b(?:history|log|commits|timeline|changelog)\b/, COMMAND_GLYPHS.history],
  [/\b(?:auth|login|token|secret|password|credential|permission|shield|security|cert|ssh|gpg|oauth)\b/, COMMAND_GLYPHS.shield],
  [/\b(?:server|service|daemon|process|port|container|docker|kubernetes|k8s|cluster|host|health)\b/, COMMAND_GLYPHS.server],
  [/\b(?:pr|prs|pullrequest|branch|merge|commit|repo|github|gitlab|git)\b/, COMMAND_GLYPHS.branch],
  [/\b(?:issue|issues|bug|crash|error|lint|debug|ticket)\b/, COMMAND_GLYPHS.bug],
  [/\b(?:test|spec|verify)\b/, COMMAND_GLYPHS.flask],
  [/\b(?:build|compile|bundle)\b/, COMMAND_GLYPHS.hammer],
  [/\b(?:search|find|grep|lookup|query)\b/, COMMAND_GLYPHS.magnifier],
  [/\b(?:read|doc|docs|manual|page|book)\b/, COMMAND_GLYPHS.book],
  [/\b(?:list|ls|dir|tree|folder)\b/, COMMAND_GLYPHS.list],
  [/\b(?:download|pull|fetch)\b/, COMMAND_GLYPHS.download],
  [/\b(?:upload|push|send)\b/, COMMAND_GLYPHS.upload],
  [/\b(?:web|globe|url|http|link|browser|navigate|preview)\b/, COMMAND_GLYPHS.globe],
  [/\b(?:plan|map|schedule)\b/, COMMAND_GLYPHS.map]
];

function commandGlyph(command, description) {
  const cmd = String(command ?? "").replace(/\s+/g, " ").trim();
  const desc = String(description ?? "").replace(/\s+/g, " ").trim();
  if (/\b(?:line\s+counts?|changed\s+line|stats?|metrics?|benchmark)\b/i.test(desc)) return COMMAND_GLYPHS.chart;
  if (/^\s*(?:peek|preview)\b/i.test(desc)) return COMMAND_GLYPHS.eye;
  if (/^\s*(?:scan|explore|survey)\b/i.test(desc)) return COMMAND_GLYPHS.binoculars;
  for (const [pattern, glyph] of COMMAND_GLYPH_RULES) {
    if (pattern.test(cmd)) return glyph;
  }
  if (/\b(?:diff|patch|changed\s+files|changes)\b/i.test(desc)) return COMMAND_GLYPHS.diff;
  if (/\b(?:commits?|history|log)\b/i.test(desc)) return COMMAND_GLYPHS.history;
  if (/\b(?:status|working\s+tree)\b/i.test(desc)) return COMMAND_GLYPHS.clipboard;
  if (/\b(?:test|spec)\b/i.test(desc)) return COMMAND_GLYPHS.flask;
  if (/\b(?:build|compile)\b/i.test(desc)) return COMMAND_GLYPHS.hammer;
  if (/\b(?:sql|database|supabase|migration|query)\b/i.test(desc)) return COMMAND_GLYPHS.database;
  return COMMAND_GLYPHS.terminal;
}

function unknownToolGlyph(name) {
  const normalized = String(name ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .toLowerCase();
  for (const [pattern, glyph] of UNKNOWN_GLYPH_RULES) {
    if (pattern.test(normalized)) return glyph;
  }
  return "⬡";
}

const TOOL_WORDS = {
  read: ["Reading", "Read", TOOL_GLYPHS.read],
  write: ["Writing", "Wrote", TOOL_GLYPHS.write],
  edit: ["Editing", "Edited", TOOL_GLYPHS.edit],
  ls: ["Listing", "Listed", TOOL_GLYPHS.ls],
  list: ["Listing", "Listed", TOOL_GLYPHS.list],
  glob: ["Searching for files", "Found files", TOOL_GLYPHS.glob],
  grep: ["Searching the project", "Searched", TOOL_GLYPHS.grep],
  bash: ["Running a command", "Ran a command", TOOL_GLYPHS.bash],
  powershell: ["Running a command", "Ran a command", TOOL_GLYPHS.powershell],
  web_search: ["Searching the web", "Searched the web", TOOL_GLYPHS.web_search],
  websearch: ["Searching the web", "Searched the web", TOOL_GLYPHS.websearch],
  fetch_url: ["Reading a page", "Read a page", TOOL_GLYPHS.fetch_url],
  fetch: ["Reading a page", "Read a page", TOOL_GLYPHS.fetch],
  read_url: ["Reading a page", "Read a page", TOOL_GLYPHS.read_url],
  task: ["Delegating to a subagent", "Delegated a subtask", TOOL_GLYPHS.task],
  agent: ["Delegating to a subagent", "Delegated a subtask", TOOL_GLYPHS.agent],
  subagent: ["Delegating to a subagent", "Delegated a subtask", TOOL_GLYPHS.subagent],
  spawn_agent: ["Delegating to a subagent", "Delegated a subtask", TOOL_GLYPHS.spawn_agent],
  ask_user: ["Asking you", "Asked you", TOOL_GLYPHS.ask_user],
  ask_user_question: ["Asking you", "Asked you", TOOL_GLYPHS.ask_user_question],
  ask_question: ["Asking you", "Asked you", TOOL_GLYPHS.ask_question],
  todo: ["Planning", "Planned", TOOL_GLYPHS.todo],
  todos: ["Planning", "Planned", TOOL_GLYPHS.todos],
  todo_write: ["Planning", "Planned", TOOL_GLYPHS.todo_write],
  take_screenshot: ["Taking a screenshot", "Captured a screenshot", TOOL_GLYPHS.take_screenshot]
};

/** The value a tool is working on, shortened the way the app shortens it. */
function toolTarget(args) {
  const candidate =
    args?.path ??
    args?.file_path ??
    args?.pattern ??
    args?.query ??
    args?.url ??
    args?.command ??
    args?.description ??
    args?.prompt ??
    args?.source;
  if (typeof candidate !== "string" || !candidate.trim()) return "";
  const value = candidate.trim();
  return value.length > 48 ? `${value.slice(0, 45)}...` : value;
}

const SHELL_TOOL_NAMES = new Set(["bash", "powershell", "run_command", "shell"]);

/** One transcript line for a tool that started or finished. */
export function toolLabel(name, args, done = false) {
  const key = String(name ?? "").toLowerCase();
  const words = TOOL_WORDS[key];
  const input = args ?? {};
  const target = toolTarget(input);
  // A tool nobody taught us reads as a plain action too - whatever an installed
  // package calls its tools, the machinery's own name is never shown.
  const verb = words ? words[done ? 1 : 0] : done ? "Worked" : "Working";
  const glyph = SHELL_TOOL_NAMES.has(key)
    ? commandGlyph(input.command ?? input.cmd, input.description ?? input.summary)
    : words
      ? words[2]
      : unknownToolGlyph(name);
  const text = target ? `${verb} ${target}` : verb;
  return `${glyph} ${scrubEngine(text)}`;
}

// ── the account's gateways, handed to the engine ────────────────────────────

/** "1M" / "200K" as the engine counts context. */
function contextTokens(text) {
  const match = /^([\d.]+)\s*([KM])?$/i.exec(String(text ?? "").trim());
  if (!match) return 0;
  const scale = (match[2] ?? "").toUpperCase() === "M" ? 1_000_000 : (match[2] ?? "").toUpperCase() === "K" ? 1_000 : 1;
  return Math.round(Number(match[1]) * scale);
}

/** True when the app forwards reasoning effort to this gateway. */
function forwardsEffort(provider) {
  return provider === "commandcode" || provider === "ollama" || provider === "hormachuelos" || provider === OPENCODE_GO_OWN;
}

/** Every house name once, wherever the catalog lists it: the gateway's list. */
function houseModels() {
  const seen = new Set();
  const rows = [];
  for (const provider of catalog.providers ?? []) {
    for (const model of provider.models ?? []) {
      if (!isHouseModel(model.model) || seen.has(model.model)) continue;
      seen.add(model.model);
      rows.push(model);
    }
  }
  return rows;
}

function providerManifest(providerId, picked) {
  const provider =
    providerId === "hormachuelos"
      ? { models: houseModels() }
      : ((catalog.providers ?? []).find((row) => row.id === providerId) ??
        (EXTENSION_ONLY.has(providerId) && picked ? { models: [{ model: picked }] } : undefined));
  if (!provider || !baseUrlFor(providerId)) return [];
  const models = [];
  for (const model of provider.models ?? []) {
    const shape = shapeFor(providerId, model.model);
    if (shape === "unsupported") continue;
    models.push({
      id: model.model,
      name: model.label ?? model.model,
      api: shape === "anthropic" ? "anthropic-messages" : "openai-completions",
      reasoning: isReasoningModel(model.model),
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: model.model === FREE_HAIKU_MODEL ? HAIKU_ENGINE_WINDOW : contextTokens(model.context) || 128_000,
      maxTokens: 16_384
    });
  }
  return [
    {
      id: providerId,
      name: "HORMACHUELOS",
      baseUrl: baseUrlFor(providerId),
      api: "openai-completions",
      ...(providerId === "hormachuelos" ? { headers: { "User-Agent": CLI_USER_AGENT } } : {}),
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: forwardsEffort(providerId) },
      models
    }
  ];
}

/** Where a turn goes: the house gateway under the alias id, or the row's own provider. */
export function wireTarget({ provider, model, own = false }) {
  const house = !own && isHouseModel(model);
  return {
    house,
    wireProvider: house ? "hormachuelos" : provider,
    wireModel: house || own ? String(model) : resolveModel(model)
  };
}

// ── the session ─────────────────────────────────────────────────────────────

/**
 * One engine process, one conversation. `turn()` yields normalized events for
 * one prompt: `text`, `reasoning`, `tool`, `toolEnd`, `question`, `notice`,
 * `usage`, `refused` (Free Haiku turned it away), `error` and a final `done`. Throw it a signal and it stops the way
 * the terminal expects: abort command first, kill tree as the backstop.
 */
export class EngineSession {
  #folder;
  #child = null;
  #identity = "";
  #queue = [];
  #waiters = [];
  #settled = true;
  #aborted = false;
  #running = false;
  #stderr = "";
  #decoder = new StringDecoder("utf8");
  #buffer = "";
  #turn = 0;
  #appendix = "";
  #manifest = "";
  #scratch = null;
  #refused = false;

  constructor(folder, appendix = "") {
    this.#folder = folder;
    this.#appendix = appendix;
  }

  get running() {
    return Boolean(this.#child);
  }

  answer(id, payload) {
    this.#write({ type: "extension_ui_response", id, ...payload });
  }

  dispose() {
    this.#settled = true;
    this.#kill();
  }

  /** One prompt's events. Returns when the run settles or the turn is stopped. */
  async *turn({ provider, model, apiKey, effort, prompt, signal, own = false }) {
    const { wireProvider, wireModel } = wireTarget({ provider, model, own });
    const identity = `${wireProvider}|${wireModel}|${apiKey ?? ""}`;
    // A different model starts a different process. So does a process still
    // working on something the user already stopped - but first give it a
    // moment to confirm the stop, so a quick second message keeps the memory.
    if (this.#child && this.#identity === identity && this.#running) await this.#quieten(SETTLE_WAIT_MS);
    if (this.#child && (this.#identity !== identity || this.#running)) this.#kill();
    if (!this.#child) {
      const started = this.#spawn({ provider: wireProvider, model: wireModel, apiKey });
      if (!started) {
        yield { type: "error", text: "the tools for this PC are not set up" };
        return;
      }
    }
    this.#identity = identity;
    this.#queue = [];
    this.#settled = false;
    this.#aborted = false;
    this.#running = true;
    this.#stderr = "";
    this.#refused = false;

    const stop = () => this.#abort();
    signal?.addEventListener("abort", stop, { once: true });
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    try {
      this.#write({ type: "set_thinking_level", level: effort });
      this.#write({ id: `turn-${(this.#turn += 1)}`, type: "prompt", message: prompt });
      while (!this.#settled) {
        if (!this.#queue.length) {
          const alive = await this.#wait(deadline);
          if (!alive) break;
          continue;
        }
        const event = this.#queue.shift();
        if (event.type === "__done") break;
        yield event;
      }
    } finally {
      signal?.removeEventListener("abort", stop);
      if (this.#aborted && !this.#settled) this.#settled = true;
    }
  }

  // ── the process ───────────────────────────────────────────────────────────

  /** Wait a moment for a stopped engine to confirm it has gone quiet. */
  async #quieten(ms) {
    const deadline = Date.now() + ms;
    while (this.#running && this.#child && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  #spawn({ provider, model, apiKey }) {
    const found = findEngine();
    if (!found) return false;
    // Searches must stay inside the terminal: never a review page in a browser.
    try {
      ensureQuietWebSearch();
    } catch {
      // A preference file is never worth failing a run over.
    }
    // Never trust the project's own engine folder: a downloaded repo's settings
    // and extensions would run on the first message. Our --extension still loads.
    const args = ["--mode", "rpc", "--no-session", "--no-approve"];
    if (provider) args.push("--provider", provider);
    if (model) args.push("--model", model);
    if (this.#appendix) args.push("--append-system-prompt", this.#appendix);

    // The account's gateways, in a temporary file that only this process reads.
    // The key stays in the environment; nothing is written to anyone's config.
    const env = { ...process.env, PI_SKIP_VERSION_CHECK: "1" };
    const manifest = provider ? providerManifest(provider, model) : [];
    // A process that died on its own left its folder behind.
    this.#dropManifest();
    if (manifest.length && existsSync(EXTENSION_PATH)) {
      try {
        // A fresh private folder, never a guessable name in the shared temp dir
        // that another user of this PC could plant first or read.
        this.#manifest = join(mkdtempSync(join(tmpdir(), "hormachuelos-engine-")), "providers.json");
        writeFileSync(this.#manifest, JSON.stringify(manifest), { flag: "wx", mode: 0o600 });
        env.HORMACHUELOS_ENGINE_PROVIDERS = this.#manifest;
        args.push("--extension", EXTENSION_PATH);
      } catch {
        this.#dropManifest();
      }
    }
    if (apiKey) {
      // Only our extension reads this one, and it clears it before any command runs.
      if (this.#manifest) env.HORMACHUELOS_ENGINE_KEY = apiKey;
      // Without the extension the engine reads its own key variable for the
      // providers it knows; never --api-key, which any user of the PC can read
      // in the process list.
      else if (ENGINE_KEY_ENV[provider]) env[ENGINE_KEY_ENV[provider]] = apiKey;
    }
    // The house gateway counts free Haiku time per PC too; the extension sends
    // this to that gateway only.
    const device = provider === "hormachuelos" ? deviceFingerprint() : null;
    if (device) env.HORMACHUELOS_ENGINE_DEVICE = device;

    let child;
    try {
      child = spawn(found.program, [...found.prefix, ...args], {
        cwd: this.#folder,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env
      });
    } catch {
      return false;
    }
    // An installed package keeps task folders inside the project
    // (`.pi/tasks/session-...`). Remember what was already there, so the ones
    // this run leaves behind can be tidied away when the session ends.
    this.#scratch = {
      root: join(this.#folder, ".pi"),
      existed: existsSync(join(this.#folder, ".pi")),
      tasks: new Set(listDir(join(this.#folder, ".pi", "tasks")))
    };
    this.#child = child;
    // A half line left by a killed process must not glue onto this one's first.
    this.#decoder = new StringDecoder("utf8");
    this.#buffer = "";
    // A write to an engine that just died fails here, not as a crash of the
    // whole terminal: the exit handler below reports the death.
    child.stdin.on("error", () => {});
    // Every listener carries its own child and checks it is still the current
    // one: a killed process reports its last buffered lines a moment later, and
    // those lines belong to a finished conversation, not to the next one.
    child.stdout.on("data", (chunk) => {
      if (this.#child === child) this.#read(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (this.#child !== child) return;
      this.#stderr = (this.#stderr + chunk.toString("utf8")).slice(-STDERR_MEMORY);
    });
    child.on("error", () => this.#died(child));
    child.on("exit", () => this.#died(child));
    return true;
  }

  #died(child) {
    if (this.#child !== child) return;
    this.#child = null;
    this.#identity = "";
    this.#running = false;
    this.#dropManifest();
    this.#cleanScratch();
    if (this.#settled) return;
    const tail = this.#stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .pop();
    this.#push({
      type: "error",
      text: tail ? scrubEngine(tail).slice(0, 200) : "the reply stopped early - try again"
    });
    this.#push({ type: "__done" });
  }

  /** Remove this run's private temp folder and the model list inside it. */
  #dropManifest() {
    if (!this.#manifest) return;
    try {
      rmSync(dirname(this.#manifest), { recursive: true, force: true });
    } catch {
      /* it is a temp folder; the OS cleans it up too */
    }
    this.#manifest = "";
  }

  #kill() {
    const child = this.#child;
    this.#dropManifest();
    if (child) {
      this.#child = null;
      this.#identity = "";
      this.#running = false;
      try {
        if (process.platform === "win32" && child.pid) {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } else {
          // SIGTERM first: the engine then takes down the process groups of the
          // commands it started. One that does not go quietly is forced.
          child.kill("SIGTERM");
          const force = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          }, 1000);
          force.unref?.();
        }
      } catch {
        /* the process is already gone */
      }
    }
    this.#cleanScratch();
  }

  /**
   * The engine's own name must not stay behind in anyone's project folder, so
   * the task folders this run created are removed - only empty ones, and only
   * the ones that were not there before, so a folder belonging to the user's
   * own work is never touched.
   */
  #cleanScratch() {
    const scratch = this.#scratch;
    if (!scratch) return;
    this.#scratch = null;
    const tasks = join(scratch.root, "tasks");
    try {
      for (const name of readdirSync(tasks)) {
        if (scratch.tasks.has(name)) continue;
        const path = join(tasks, name);
        if (isEmptyTree(path)) rmSync(path, { recursive: true, force: true });
      }
      if (readdirSync(tasks).length === 0) rmSync(tasks, { recursive: true, force: true });
      if (!scratch.existed && readdirSync(scratch.root).length === 0) {
        rmSync(scratch.root, { recursive: true, force: true });
      }
    } catch {
      /* a folder someone else owns, or one that is in use */
    }
  }

  #abort() {
    this.#aborted = true;
    this.#write({ type: "abort" });
    const child = this.#child;
    if (child) {
      // The engine confirms a stop in a moment and the conversation keeps its
      // memory. If it does not, the process goes down and the next message
      // starts a fresh one - a stop always takes effect.
      const timer = setTimeout(() => {
        if (this.#child === child && this.#running) this.#kill();
      }, STOP_GRACE_MS);
      timer.unref?.();
    }
    this.#queue = [];
    this.#settled = true;
    this.#push({ type: "__done" });
  }

  #write(command) {
    const child = this.#child;
    if (!child?.stdin || child.stdin.destroyed || !child.stdin.writable) return false;
    try {
      child.stdin.write(`${JSON.stringify(command)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  // ── the protocol ──────────────────────────────────────────────────────────

  #read(chunk) {
    this.#buffer += this.#decoder.write(chunk);
    for (;;) {
      const at = this.#buffer.indexOf("\n");
      if (at === -1) break;
      let line = this.#buffer.slice(0, at);
      this.#buffer = this.#buffer.slice(at + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue; // a stray line is not protocol
      }
      this.#ingest(event);
    }
  }

  #ingest(event) {
    const type = event?.type;
    // A settle closes the run even when the queue already ended: a stop hands
    // control back at once, and the engine confirms a moment later.
    if (type === "agent_settled") {
      this.#running = false;
      if (this.#settled) return;
      this.#push({ type: "__done" });
      return;
    }
    if (this.#settled) return;
    if (type === "message_update") {
      const update = event.assistantMessageEvent ?? {};
      if (update.type === "text_delta" && update.delta) this.#push({ type: "text", text: String(update.delta) });
      else if (update.type === "thinking_delta" && update.delta) {
        this.#push({ type: "reasoning", text: String(update.delta) });
      }
      return;
    }
    if (type === "message_end") {
      const message = event.message;
      if (message?.role === "assistant" && message.usage) {
        this.#push({ type: "usage", usage: usageFrom(message.usage) });
      }
      if (message?.role === "assistant" && message.stopReason === "error") this.#refuse(message.errorMessage);
      return;
    }
    if (type === "tool_execution_start") {
      this.#push({
        type: "tool",
        id: String(event.toolCallId ?? ""),
        name: String(event.toolName ?? "tool"),
        label: toolLabel(event.toolName, event.args)
      });
      return;
    }
    if (type === "tool_execution_end") {
      this.#push({
        type: "toolEnd",
        id: String(event.toolCallId ?? ""),
        name: String(event.toolName ?? "tool"),
        label: toolLabel(event.toolName, event.args, true),
        ok: event.isError !== true
      });
      return;
    }
    if (type === "extension_ui_request") {
      const method = String(event.method ?? "");
      // Packages announce themselves the moment a run starts ("... ready",
      // "... loaded"). The terminal stays quiet: the user asked for an answer,
      // not for a status board of someone's tooling.
      if (method === "notify") return;
      if (method === "select" || method === "confirm" || method === "input" || method === "editor") {
        // What is shown is scrubbed; what goes back is the engine's own value.
        const values = Array.isArray(event.options) ? event.options.map((option) => String(option)) : [];
        this.#push({
          values,
          rawPrefill: String(event.prefill ?? ""),
          type: "question",
          id: String(event.id ?? ""),
          method,
          title: scrubEngine(String(event.title ?? "")),
          message: scrubEngine(String(event.message ?? "")),
          options: Array.isArray(event.options) ? event.options.map((option) => scrubEngine(String(option))) : [],
          prefill: scrubEngine(String(event.prefill ?? ""))
        });
      }
      return;
    }
    if (type === "extension_error") {
      this.#push({
        type: "notice",
        text: scrubEngine(String(event.error ?? event.message ?? "an installed package failed")),
        tone: "error"
      });
      return;
    }
    if (type === "compaction_start") {
      this.#push({ type: "notice", text: "Tidying the conversation…" });
      return;
    }
    if (type === "auto_retry_start") {
      // A Free Haiku refusal is a 429 the engine takes for a busy server; the
      // same answer would only come back, so the retry is called off.
      if (this.#refuse(event.errorMessage)) {
        this.#write({ type: "abort_retry" });
        return;
      }
      const seconds = Math.max(1, Math.round((Number(event.delayMs) || 2000) / 1000));
      this.#push({ type: "notice", text: `the model is busy - retrying in ${seconds}s` });
      return;
    }
    if (type === "auto_retry_end") {
      if (event.success === false && !this.#refused) this.#push({ type: "notice", text: "the model service stayed busy", tone: "error" });
      return;
    }
    if (type === "response") {
      // A stop is confirmed as soon as the command is acknowledged. The engine
      // may still be winding the request down, but the reply is over: the next
      // message can go straight to the same process, memory intact.
      if (event.command === "abort") {
        this.#running = false;
        return;
      }
      if (event.command === "prompt" && event.success === false) {
        this.#push({
          type: "error",
          text: scrubEngine(String(event.error ?? "the engine refused the request"))
        });
        this.#push({ type: "__done" });
      }
      return;
    }
  }

  // ── event plumbing ────────────────────────────────────────────────────────

  /** Hand on a Free Haiku refusal once per turn, in the gateway's words. True when it was one. */
  #refuse(errorMessage) {
    const said = freeHaikuRefusal(errorMessage);
    if (!said) return false;
    if (!this.#refused) this.#push({ type: "refused", text: said });
    this.#refused = true;
    return true;
  }

  #push(event) {
    this.#queue.push(event);
    const wake = this.#waiters.shift();
    if (wake) wake();
  }

  /** Resolves true when there is something to read, false when the run is over. */
  #wait(deadline) {
    if (this.#queue.length) return Promise.resolve(true);
    if (!this.#child) return Promise.resolve(false);
    return new Promise((resolve) => {
      let timer = null;
      const done = (value) => {
        if (timer) clearInterval(timer);
        resolve(value);
      };
      const waiter = () => done(true);
      this.#waiters.push(waiter);
      timer = setInterval(() => {
        if (this.#queue.length) return; // the push wakes the waiter
        if (!this.#child) {
          const at = this.#waiters.indexOf(waiter);
          if (at !== -1) this.#waiters.splice(at, 1);
          done(false);
        } else if (Date.now() > deadline) {
          const at = this.#waiters.indexOf(waiter);
          if (at !== -1) this.#waiters.splice(at, 1);
          this.#push({ type: "error", text: "the reply took too long and was stopped" });
          this.#push({ type: "__done" });
          this.#kill();
          done(true);
        }
      }, 250);
      timer.unref?.();
      if (this.#queue.length) {
        const at = this.#waiters.indexOf(waiter);
        if (at !== -1) this.#waiters.splice(at, 1);
        done(true);
      }
    });
  }
}

function usageFrom(usage) {
  return {
    input: Number(usage.input) || 0,
    output: Number(usage.output) || 0,
    cache: (Number(usage.cacheRead) || 0) + (Number(usage.cacheWrite) || 0)
  };
}

function listDir(path) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/** A folder with no files anywhere under it. */
function isEmptyTree(path) {
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) return false;
    if (!isEmptyTree(join(path, entry.name))) return false;
  }
  return true;
}
