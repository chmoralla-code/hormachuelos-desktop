/**
 * The Chat side's one-line tool row (chat.ts `paintToolRow`): each step in
 * plain words with its target, the AI's latest step note, and "12s" while it
 * works; "Completed in 28s" once done.
 */

type Args = Record<string, unknown>;

/** "45s", "3m 18s", "1h 5m": the largest two units, so a long run stays short. */
export function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  if (total < 3600) {
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** "Q3 report.pdf" from a Windows or Unix path. */
function fileName(value: unknown): string {
  const parts = text(value).split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/** "bsp.gov.ph/rates" from "https://www.bsp.gov.ph/rates?x=1". */
function pageName(value: unknown): string {
  const raw = text(value);
  try {
    const url = new URL(raw);
    return url.hostname.replace(/^www\./, "") + url.pathname.replace(/\/+$/, "");
  } catch {
    return raw;
  }
}

/** The verb and its target, or the verb alone when the call named none. */
function onto(verb: string, target: string, alone: string): string {
  return target ? `${verb} ${target}` : alone;
}

/** The gallery connectors Chat may use, by id; a hand-added one reads from its own id. */
const APPS: Record<string, string> = {
  notion: "Notion",
  atlassian: "Jira & Confluence",
  linear: "Linear",
  clickup: "ClickUp",
  monday: "monday.com",
  github: "GitHub",
  context7: "Context7"
};

/** A connector step's app and what it asked: "mcp__notion__notion-search" is Notion, "search". */
function connectorCall(tool: string): { app: string; ask: string } | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!match) return undefined;
  // A second copy of a gallery connector gets "-2" on its id.
  const id = match[1].replace(/-\d+$/, "");
  const app = APPS[id] ?? (id.charAt(0).toUpperCase() + id.slice(1)).replace(/[-_]+/g, " ");
  const words = match[2].replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim().toLowerCase();
  return { app, ask: words.startsWith(`${id} `) ? words.slice(id.length + 1) : words };
}

/** A step in plain words: 'Searching "peso rate today"', "Reading Q3 report.pdf". */
export function stepLabel(tool: string, args: Args): string {
  switch (tool) {
    case "web_search":
      return onto("Searching", text(args.query) && `"${text(args.query)}"`, "Searching the web");
    case "read_page":
      return onto("Reading", pageName(args.url), "Reading a page");
    case "read_document": {
      const name = fileName(args.path);
      const page = typeof args.page === "number" && Number.isFinite(args.page) && args.page > 1 ? Math.floor(args.page) : 0;
      if (name && page) return `Reading ${name} (page ${page})`;
      return onto("Reading", name, "Reading a file");
    }
    case "list_folder":
      return onto("Looking in", fileName(args.path), "Looking in a folder");
    case "find_files":
      return onto("Finding", text(args.name) && `"${text(args.name)}"`, "Finding files");
    case "view_image":
      return onto("Looking at", fileName(args.path ?? (Array.isArray(args.paths) ? args.paths[0] : "")), "Looking at a picture");
    case "watch_video":
      return onto("Watching", fileName(args.path), "Watching a video");
    case "generate_image":
      return "Making an image";
    case "ask_user":
      return "Asking you";
    case "remember":
      return "Remembering";
    case "research_plan": {
      // The Research outline: its helpers read one section each.
      const n = Array.isArray(args.sections) ? args.sections.length : 0;
      return n ? `Reading for ${n} ${n === 1 ? "section" : "sections"}` : "Planning the outline";
    }
    default: {
      const call = connectorCall(tool);
      if (call) return `Using ${call.app}: ${call.ask}`;
      // The engine shows a Chat run no other tool; a stray one never shows its raw name.
      return "Working";
    }
  }
}

/**
 * Whether a reply's part folds into the Chat row (chat.ts `foldable`). A note
 * never does: a retry, a cut reply, the step limit are news the reader may act
 * on. Words fold only as a step note - a tool step lands after them before any
 * other words or note - so every answer the reader watched stream stays in
 * view. Once the reply has `settled`, every step narration (a sentence or two
 * of plain words) stays folded with the steps; words with a list, paragraphs or
 * a long stretch are an answer the AI wrote before a step, and come back into
 * view. The steps, thoughts and pictures the AI looked at fold.
 */
export function foldsIntoRow(
  parts: ReadonlyArray<{ kind: string; items?: readonly unknown[]; text?: string }>,
  index: number,
  settled = false
): boolean {
  const kind = parts[index]?.kind;
  if (kind === "note") return false;
  if (kind !== "text") return true;
  if (settled && !isNarration(parts[index].text ?? "")) return false;
  for (const next of parts.slice(index + 1)) {
    if (next.kind === "text" || next.kind === "note") return false;
    if (next.kind === "tool" || (next.kind === "group" && (next.items?.length ?? 0) > 0)) return true;
  }
  return false;
}

/**
 * A step's mark in the opened row. A tick means done, so only a step that came
 * back fine gets one; a step the run's end cut short (`stopped`) never does.
 */
export function stepMark(step: { status: "running" | "ok" | "error"; stopped?: boolean }): "running" | "done" | "failed" | "stopped" {
  if (step.stopped) return "stopped";
  return step.status === "running" ? "running" : step.status === "error" ? "failed" : "done";
}

/** The AI's step note on the row: its first sentence, at most 80 characters. */
export function stepNote(words: string): string {
  const line = words.replace(/\*\*|`/g, "").trim().split("\n")[0].trim();
  const sentence = /^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  return sentence.length > 80 ? `${sentence.slice(0, 79).trimEnd()}…` : sentence;
}

/** The longest step narration: a sentence or two ("The path is different... Let me look inside it."). */
const NARRATION_CHARS = 300;

/** A step narration: one line of plain words, no list, heading, table or code, not too long. */
function isNarration(words: string): boolean {
  const plain = words.replace(/\*\*|`/g, "").trim();
  return plain.length <= NARRATION_CHARS && !plain.includes("\n");
}

/** The row's three parts: the step (or the outcome), the note, and the time. No step count. */
export function rowLabel(r: {
  live: boolean;
  current?: string;
  note?: string;
  ms: number;
  end?: "done" | "stopped" | "failed";
}): { lead: string; note: string; tail: string } {
  const took = formatDuration(r.ms);
  if (r.live) return { lead: r.current || "Working", note: r.note ?? "", tail: took };
  const outcome = r.end === "stopped" ? "Stopped after" : r.end === "failed" ? "Failed after" : "Completed in";
  return { lead: `${outcome} ${took}`, note: "", tail: "" };
}

export type StepState = ReturnType<typeof stepMark>;
export interface RowStep {
  tool: string;
  state: StepState;
  words: string;
  /** The sites a web search found, for their logos on the line. */
  hosts: string[];
}
/**
 * A line of the opened row: a step note whole, one run of steps, or a Research
 * helper (its section, and the pages it has read) under the outline step.
 */
export type RowLine =
  | { kind: "note"; words: string }
  | { kind: "run"; steps: RowStep[] }
  | { kind: "helper"; state: StepState | "waiting"; words: string; pages: string };

/** A Research helper's row line: its section, and the pages it has read (or "waiting"). */
export type HelperLine = { state: StepState | "waiting"; words: string; pages: string };

/** "3 pages read": what a Research helper has read so far. */
export function pagesRead(n: number): string {
  return `${n} ${n === 1 ? "page" : "pages"} read`;
}

/** The section headings of a `research_plan` call's arguments, in order; none until they are known. */
export function plannedSections(args: Args): string[] {
  if (!Array.isArray(args.sections)) return [];
  return args.sections.flatMap((section: unknown) => {
    const heading = text((section as { heading?: unknown } | null)?.heading);
    return heading ? [heading] : [];
  });
}

/**
 * A Research run's helper lines: one per planned section, in the outline's
 * order, from the moment the outline is known. A section whose helper has not
 * started reads "waiting" (only while the run `live`: once it is over, a
 * section that never started has no line). A started helper takes the first
 * unclaimed line with its heading, so sections that share one match in the
 * order they started; a helper no section names gets its own line at the end.
 */
export function helperLines(
  planned: readonly string[],
  started: ReadonlyArray<{ heading: string; state: StepState; pages: number }>,
  live: boolean
): HelperLine[] {
  const line = (helper: { heading: string; state: StepState; pages: number }) => ({
    state: helper.state,
    words: text(helper.heading),
    pages: pagesRead(helper.pages)
  });
  const claimed = new Set<number>();
  const lines = planned.flatMap<HelperLine>((heading) => {
    const at = started.findIndex((helper, index) => !claimed.has(index) && text(helper.heading) === heading);
    if (at < 0) return live ? [{ state: "waiting", words: heading, pages: "waiting" }] : [];
    claimed.add(at);
    return [line(started[at])];
  });
  started.forEach((helper, index) => {
    if (!claimed.has(index)) lines.push(line(helper));
  });
  return lines;
}

/**
 * The opened row's lines: every stretch of steps with no note between them
 * becomes one run, shown on one line (`runSummary`) that opens to its steps.
 * A line with `pages` is a Research helper's own line, and ends the run.
 */
export function stepRuns(
  lines: ReadonlyArray<
    | { state: StepState | "note"; tool?: string; words: string; hosts?: string[]; pages?: undefined }
    | (HelperLine & { tool?: string })
  >
): RowLine[] {
  const out: RowLine[] = [];
  for (const line of lines) {
    if (line.state === "note") {
      out.push({ kind: "note", words: line.words });
      continue;
    }
    if (line.pages !== undefined) {
      out.push({ kind: "helper", state: line.state, words: line.words, pages: line.pages });
      continue;
    }
    const step = { tool: line.tool ?? "", state: line.state, words: line.words, hosts: line.hosts ?? [] };
    const last = out[out.length - 1];
    if (last?.kind === "run") last.steps.push(step);
    else out.push({ kind: "run", steps: [step] });
  }
  return out;
}

/** What each tool did, once and many times. */
const DID: Record<string, [string, (n: number) => string]> = {
  list_folder: ["looked in a folder", (n) => `looked in ${n} folders`],
  read_document: ["read a file", (n) => `read ${n} files`],
  read_page: ["read a page", (n) => `read ${n} pages`],
  web_search: ["searched the web", (n) => `searched the web ${n} times`],
  find_files: ["searched for files", (n) => `searched for files ${n} times`],
  view_image: ["looked at a picture", (n) => `looked at ${n} pictures`],
  watch_video: ["watched a video", (n) => `watched ${n} videos`],
  generate_image: ["made an image", (n) => `made ${n} images`],
  ask_user: ["asked you", (n) => `asked you ${n} times`],
  remember: ["remembered something", (n) => `remembered ${n} things`],
  research_plan: ["planned the report", () => "planned the report"]
};
const OTHER: [string, (n: number) => string] = ["took a step", (n) => `took ${n} steps`];

/** The sites a run's web searches found, in order, once each, at most `limit`. */
export function runHosts(steps: readonly RowStep[], limit: number): string[] {
  return [...new Set(steps.flatMap((step) => step.hosts))].slice(0, limit);
}

/** "Looked in a folder, read 4 files": one run in plain words, kinds in the order first done. */
export function runSummary(tools: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const kind = tool in DID ? tool : (connectorCall(tool)?.app ?? "");
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const words = [...counts].map(([kind, n]) => {
    const used: [string, (n: number) => string] = [`used ${kind}`, (n) => `used ${kind} ${n} times`];
    const [one, many] = DID[kind] ?? (kind ? used : OTHER);
    return n === 1 ? one : many(n);
  });
  const line = words.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** A run's mark: spinning while a step runs, cut short if one was, a cross only when every step failed. */
export function runMark(states: readonly StepState[]): StepState {
  if (states.includes("running")) return "running";
  if (states.includes("stopped")) return "stopped";
  if (states.length > 0 && states.every((state) => state === "failed")) return "failed";
  return "done";
}
