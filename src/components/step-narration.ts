/**
 * Pure gating rules for when an intermediate step narration stands on its own
 * outside a collapsed tool group vs. staying tucked inside it.
 */

export type MutationSurface = "files" | "external" | "shell";

/** Local filesystem tools that directly change the user's project files. */
export const CHANGING_TOOLS = new Set([
  "write_file",
  "edit_file",
  "delete_path",
  "move_path",
  "copy_path",
  "make_dir"
]);

/** Steps and wall-clock spacing between ordinary milestone notes. */
export const NOTE_SPACING = 5;
export const NOTE_GAP_MS = 25_000;
/** Slow operations (builds, migrations) earn a milestone note after 60s even in 1+ steps. */
export const NOTE_LONG_GAP_MS = 60_000;
/** Minimum breathing room before phase-pivot promotions (surface switch, verify, plan). */
export const PHASE_PIVOT_MIN_STEPS = 2;
export const PHASE_PIVOT_MIN_MS = 10_000;
/** Hold short partial streaming lines inside the group until enough words arrive or a tool lands. */
export const STREAM_PROMOTE_MIN_CHARS = 48;

export interface StepNoteContext {
  shown: number;
  runMs: number;
  stepsSinceNote: number;
  elapsedSinceLastMs: number;
  mutatedSurfaces?: ReadonlySet<MutationSurface>;
  verifiedAfterChange?: boolean;
  planCreated?: boolean;
  previous?: string;
  nextTool?: string;
  nextArgs?: unknown;
  streaming?: boolean;
}

/**
 * Maximum mid-run step notes allowed to stand on their own by elapsed run time.
 * The closing answer is never counted against this cap.
 */
export function maxShownNotes(runMs: number): number {
  if (runMs < 60_000) return 2;
  if (runMs < 180_000) return 3;
  if (runMs < 420_000) return 4;
  return 5;
}

/**
 * Words shaped like a standalone message rather than a one-line step note:
 * long text, multiple paragraphs, headings, lists, tables, or fenced code.
 */
export function substantialNote(text: string): boolean {
  const body = text.trim();
  if (body.length > 320) return true;
  return /\n\s*\n|^#{1,6}\s|\n#{1,6}\s|^\s*[-*]\s|\n\s*[-*]\s|\n\s*\d+\.\s|```|(^|\n)\s*\|.*\|/.test(
    body
  );
}

function parseArgs(args: unknown): Record<string, unknown> | null {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  if (typeof args === "string") {
    const trimmed = args.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

function commandString(args: unknown): string {
  const parsed = parseArgs(args);
  if (!parsed) return "";
  const raw = typeof parsed["command"] === "string" ? parsed["command"] : parsed["cmd"];
  return typeof raw === "string" ? raw : "";
}

function sqlString(args: unknown): string {
  const parsed = parseArgs(args);
  if (!parsed) return "";
  const raw = typeof parsed["query"] === "string" ? parsed["query"] : parsed["sql"];
  return typeof raw === "string" ? raw : "";
}

function isMutatingSql(sql: string): boolean {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, " ")
    .trim();
  if (!stripped) return false;
  if (/^(?:SELECT|EXPLAIN|SHOW|DESCRIBE|DESC|PRAGMA|VALUES)\b/i.test(stripped)) return false;
  if (/^WITH\b/i.test(stripped)) {
    return /\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|MERGE|GRANT|REVOKE|REPLACE)\b/i.test(
      stripped
    );
  }
  return /^(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|MERGE|GRANT|REVOKE|REPLACE|CALL|DO|COMMENT|REFRESH|VACUUM)\b/i.test(
    stripped
  );
}

const MCP_READ_PREFIX =
  /^(?:get|list|read|search|find|fetch|describe|inspect|show|view|check|lookup|query|count|select|status|info|health|ping|docs|explain|preview|screenshot|snapshot|logs?|tail|diff|history|blame|watch|poll|wait)(?:_|$)/i;
const MCP_MUTATE_PREFIX =
  /^(?:apply|create|update|edit|patch|write|set|put|post|delete|remove|drop|destroy|insert|upsert|mutate|deploy|publish|release|push|merge|rebase|commit|revert|close|reopen|archive|migrate|run_migration|reset|restart|start|stop|kill|send|reply|comment|approve|assign|unassign|link|unlink|trigger|invoke|execute|run|upload|sync|enable|disable|grant|revoke|refund|charge|cancel|schedule|pause|resume)(?:_|$)/i;
const MCP_MUTATE_SUFFIX = /_(?:migration|deploy|write|create|update|delete|mutate|publish|push|send|post)$/i;

const GIT_WRITE_TOOL =
  /^git_(?:commit|push|merge|rebase|reset|revert|checkout|switch|stash|branch|tag|cherry_pick|apply|am|clean)$/i;

const SHELL_MUTATION_PATTERNS = [
  /\bgit\s+(?:commit|push|merge|rebase|cherry-pick|reset|revert|checkout|switch|branch\s+-[dDmM]|tag|clean|am|apply)\b/i,
  /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|remove|rm|uninstall|update|upgrade|publish|link)\b|\b(?:pip3?|uv)\s+(?:install|uninstall|add|remove|sync)\b|\bcargo\s+(?:add|remove|install|publish)\b|\b(?:brew|winget|choco|apt|apt-get|apk|pacman)\s+(?:install|remove|uninstall|upgrade)\b/i,
  /\b(?:supabase\s+(?:db\s+push|functions\s+deploy|migration)|wrangler\s+(?:deploy|publish|d1\s+execute|kv|r2|secret)|vercel\s+(?:deploy|--prod)|netlify\s+deploy|fly(?:ctl)?\s+deploy|firebase\s+deploy|terraform\s+(?:apply|destroy)|kubectl\s+(?:apply|delete|rollout|patch)|docker\s+(?:push|compose\s+up|rm)|prisma\s+(?:migrate|db\s+push)|drizzle-kit\s+(?:push|migrate)|gh\s+(?:pr\s+(?:create|merge|close)|issue\s+(?:create|close|edit)|release\s+create))\b/i,
  /(?:^|[\s;|&])(?:rm|rmdir|del|erase|mv|move|Remove-Item|Move-Item)\s/i
];

const VERIFICATION_COMMAND =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|check|lint|build|verify)\b|\b(?:cargo|go|dotnet)\s+(?:test|check|clippy|build)\b|\b(?:tsc|vitest|jest|pytest|mocha|playwright|eslint|biome|oxlint|ruff|mypy|pyright)\b|\b(?:node|bun)\s+--?test\b/i;

/**
 * Classify what external/project surface a tool call mutates, or `null` when it is read-only.
 */
export function mutationSurface(tool: string, args?: unknown): MutationSurface | null {
  if (!tool) return null;
  if (CHANGING_TOOLS.has(tool)) return "files";
  if (/^mcp[_:]/i.test(tool)) {
    const parts = tool.split("__");
    const action = (parts[parts.length - 1] ?? tool).toLowerCase();
    if (action === "execute_sql" || action === "run_sql" || action === "query_sql" || action === "sql") {
      return isMutatingSql(sqlString(args)) ? "external" : null;
    }
    if (MCP_READ_PREFIX.test(action)) return null;
    if (MCP_MUTATE_PREFIX.test(action) || MCP_MUTATE_SUFFIX.test(action)) return "external";
    return null;
  }
  if (GIT_WRITE_TOOL.test(tool)) return "shell";
  if (tool === "run_command" || tool === "bash" || tool === "shell" || tool === "execute") {
    const cmd = commandString(args);
    if (!cmd) return null;
    return SHELL_MUTATION_PATTERNS.some((pattern) => pattern.test(cmd)) ? "shell" : null;
  }
  return null;
}

/** Whether a tool call runs tests, typechecks, linters, or builds to verify work. */
export function isVerificationTool(tool: string, args?: unknown): boolean {
  if (tool === "check_project") return true;
  if (tool === "run_command" || tool === "bash" || tool === "shell" || tool === "execute") {
    const cmd = commandString(args);
    return Boolean(cmd && VERIFICATION_COMMAND.test(cmd));
  }
  return false;
}

const ROUTINE_OPENING =
  /^(?:(?:(?:ok(?:ay)?|alright|sure|great|good|right|now|so|then)[,.\s]+)*(?:let me|let's|i'?ll|i am going to|i'm going to|going to|now\s+)?(?:check|checking|read|reading|look|looking|inspect|inspecting|search|searching|scan|scanning|open|opening|view|viewing|list|listing|find|finding|fetch|fetching|run|running|continue|continuing|move|moving on|proceed|proceeding|take a look|have a look|dig|digging|peek|peeking|tignan|tingnan|icheck|i-check|basahin|hanapin)\b|(?:next|also|one more|another|still|back to|continuing|moving on)\b)/i;

const SUBSTANTIVE_SIGNAL =
  /\b(?:found|pinpoint(?:ed)?|turns out|root cause|bug|issue|problem|mismatch|broken|fail(?:s|ed|ing)?|error|missing|blocked|conflict|instead|however|actually|because|since|passed|passes|fixed|updated|created|applied|deployed|ready to|before (?:finalizing|editing|updating|applying|deploying|merging|rewriting)|nakita|mali|hindi|tapos na|handa na)\b/i;

/**
 * Deny-list for short routine narration ("Let me check...", "Next...") so natural
 * milestone phrasing and Taglish notes are preserved without an English keyword whitelist.
 */
export function isFillerNote(text: string): boolean {
  if (substantialNote(text)) return false;
  const flat = text.trim().replace(/\s+/g, " ");
  if (flat.length < 25) return true;
  return flat.length < 95 && ROUTINE_OPENING.test(flat) && !SUBSTANTIVE_SIGNAL.test(flat);
}

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "into", "onto", "over",
  "then", "now", "here", "there", "both", "all", "some", "more", "just", "also",
  "still", "only", "very", "will", "would", "could", "should", "have", "has",
  "had", "are", "was", "were", "been", "being", "its", "it's", "i'll", "i'm",
  "we'll", "we're", "let", "let's", "not", "but", "yet", "about", "after",
  "before", "while", "when", "where", "which", "what", "who", "how", "why",
  "ang", "mga", "yung", "ung", "ito", "iyan", "iyon", "para", "muna", "lang",
  "din", "rin", "naman", "pero", "kaya", "kasi", "dahil", "dito", "doon"
]);

function noteWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9']{3,}/g) ?? []).filter(
    (word) => !STOP_WORDS.has(word)
  );
}

/**
 * Whether a note repeats the previous shown note by sharing >= 50% of its content words
 * (ignoring common English/Tagalog function words) or opening the same short stub.
 */
export function repeatsNote(text: string, previous: string | undefined): boolean {
  if (!previous) return false;
  const now = noteWords(text);
  const before = noteWords(previous);
  if (now.length === 0 || before.length === 0) return false;
  const uniqueNow = new Set(now);
  const uniqueBefore = new Set(before);
  const shared = [...uniqueNow].filter((word) => uniqueBefore.has(word)).length;
  if (shared / Math.min(uniqueNow.size, uniqueBefore.size) >= 0.5) return true;
  return (
    now[0] === before[0] &&
    (text.trim().length < 70 || Math.min(uniqueNow.size, uniqueBefore.size) <= 4)
  );
}

/**
 * Far enough in steps and time from the last shown note (or past a 60s slow-step gap),
 * and not repeating what it said.
 */
export function spacedFromLastNote(
  ctx: Pick<StepNoteContext, "stepsSinceNote" | "elapsedSinceLastMs" | "previous">,
  words: string
): boolean {
  if (repeatsNote(words, ctx.previous)) return false;
  return (
    (ctx.stepsSinceNote >= NOTE_SPACING && ctx.elapsedSinceLastMs >= NOTE_GAP_MS) ||
    (ctx.stepsSinceNote >= 1 && ctx.elapsedSinceLastMs >= NOTE_LONG_GAP_MS)
  );
}

/**
 * Decide whether a step narration earns a visible line outside the work group:
 * 1. Opening move (`shown === 0`)
 * 2. Right before the first mutation of the run (files, DB/connector write, mutating shell)
 * 3. Phase pivot: entering a new mutation surface, post-mutation verification, or initial plan
 * 4. Sustained-work milestone after spacing (when neither filler nor a repeat, within cap)
 */
export function noteMayStand(words: string, ctx: StepNoteContext): boolean {
  const trimmed = words.trim();
  if (!trimmed) return false;
  if (ctx.shown === 0) return true;

  const hasMutated = (ctx.mutatedSurfaces?.size ?? 0) > 0;
  const nextSurface = ctx.nextTool ? mutationSurface(ctx.nextTool, ctx.nextArgs) : null;
  if (nextSurface !== null && !hasMutated) return !repeatsNote(trimmed, ctx.previous);

  if (ctx.shown >= maxShownNotes(ctx.runMs)) return false;
  if (repeatsNote(trimmed, ctx.previous)) return false;
  if (isFillerNote(trimmed)) return false;

  const pivotSpaced =
    ctx.stepsSinceNote >= PHASE_PIVOT_MIN_STEPS || ctx.elapsedSinceLastMs >= PHASE_PIVOT_MIN_MS;
  if (nextSurface !== null && !ctx.mutatedSurfaces?.has(nextSurface) && pivotSpaced) return true;
  if (
    hasMutated &&
    !ctx.verifiedAfterChange &&
    ctx.nextTool &&
    isVerificationTool(ctx.nextTool, ctx.nextArgs) &&
    pivotSpaced
  ) {
    return true;
  }
  if (ctx.nextTool === "update_plan" && !ctx.planCreated && pivotSpaced) return true;

  if (ctx.streaming && !substantialNote(trimmed) && trimmed.length < STREAM_PROMOTE_MIN_CHARS) {
    return false;
  }
  return spacedFromLastNote(ctx, trimmed);
}
