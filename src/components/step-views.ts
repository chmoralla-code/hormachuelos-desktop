/**
 * What a step shows when opened, by the kind of work it did: a command and
 * what it printed, the lines a read read, a search's hits by file, a written
 * file in green, a web search's links - and for every other tool its inputs
 * and result as labelled rows. Never the raw arguments and result.
 *
 * This file only works out what to show; chat.ts draws it. Edits have their
 * own red and green view (edit-diff.ts).
 */

export interface ViewLine {
  text: string;
  /** The line's number in its file, when it has one. */
  num?: number;
  /**
   * "add": a line written to a file. "err": a line the command printed as an
   * error. "gap": where the app cut the middle out of a long result. "dim": a
   * thing in a list that is hidden on the page.
   */
  kind?: "add" | "err" | "gap" | "dim";
  /** Parts of `text` to mark, as [start, end) - a search's word. */
  marks?: [number, number][];
  /** A short word after the text: what kind of thing a list item is ("button"). */
  tag?: string;
}

export interface ViewGroup {
  /** The file a group of lines comes from, for a search's hits. */
  title?: string;
  lines: ViewLine[];
}

export interface ViewLink {
  title: string;
  url: string;
  site: string;
  snippet: string;
}

export interface StepView {
  /** The bar on top: what the step was on ("src/a.rs · lines 3–9"). */
  head?: string;
  /** A command's outcome: "exit 0", green when it went well. */
  chip?: { text: string; good: boolean };
  /** The command that ran, written after a "$". */
  command?: string;
  groups: ViewGroup[];
  links?: ViewLink[];
  rows?: [string, string][];
  /** One sentence under the rest: still running, cut, or why it failed. */
  note?: string;
  bad?: boolean;
}

/** The chat keeps this much of a step's result (TOOL_DETAIL_LIMIT in agent.rs). */
const CUT_NOTE = "Cut here: the app keeps the first 4,000 characters of a step's result.";
const CUT_MARKER = "\n... (truncated)";
/** The line agent.rs (`middle_cut`) puts where it cut the middle out of a long text. */
const MIDDLE_CUT = /^\.\.\. \((\d+) characters cut here\) \.\.\.$/;

/**
 * A step's result as data, even when it arrived cut: an open string is
 * closed, a key left without its value gets none, and every open bracket is
 * shut. `cut` says the text had to be mended. Null when it is not JSON at all.
 */
export function parseLoose(text: string | undefined): { value: any; cut: boolean } | null {
  if (!text) return null;
  try {
    return { value: JSON.parse(text), cut: false };
  } catch {
    // Mended below.
  }
  let body = text.endsWith(CUT_MARKER) ? text.slice(0, -CUT_MARKER.length) : text;
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of body) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") open.push("}");
    else if (char === "[") open.push("]");
    else if (char === "}" || char === "]") open.pop();
  }
  if (open.length === 0 && !inString) return null;
  if (inString) {
    // A cut "\u00" or a lone backslash would break the closing quote.
    body = escaped ? body.slice(0, -1) : body.replace(/\\u[0-9a-fA-F]{0,3}$/, "");
    body += '"';
  }
  body = body.replace(/[\s,]+$/, "");
  if (/:$/.test(body)) body += "null";
  else if (open[open.length - 1] === "}" && /[{,]\s*"(?:[^"\\]|\\.)*"$/.test(body)) body += ":null";
  body += open.reverse().join("");
  try {
    return { value: JSON.parse(body), cut: true };
  } catch {
    return null;
  }
}

function linesOf(text: string): string[] {
  const lines = text.replace(/\r/g, "").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.length === 1 && lines[0] === "" ? [] : lines;
}

/** A text's lines to show, the line where its middle was cut out as a gap. */
function viewLines(text: string): ViewLine[] {
  return linesOf(text).map((line) => {
    const cut = MIDDLE_CUT.exec(line);
    return cut ? { text: `… ${Number(cut[1]).toLocaleString("en-US")} characters left out …`, kind: "gap" } : { text: line };
  });
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const quoted = (text: string) => `“${text}”`;

/** A value as one readable cell: lists joined, other objects as compact JSON. */
function cell(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value) && value.every((item) => ["string", "number", "boolean"].includes(typeof item))) {
    return value.join(", ");
  }
  return JSON.stringify(value);
}

/** "waitFor" and "wait_for" both read "wait for". */
function label(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
}

/** One thing in a list, by its name and a short tag ("Skip to content", "a"); a hidden one dimmed. */
function thingLine(thing: Record<string, unknown>): ViewLine {
  const pick = (keys: string[]) => keys.map((key) => thing[key]).find((value): value is string => typeof value === "string" && !!value.trim());
  const name = pick(["label", "name", "title", "text"]);
  const tag = pick(["tag", "role", "type"]);
  const plain = Object.entries(thing).filter(([, value]) => value !== null && typeof value !== "object");
  const line: ViewLine = name
    ? { text: name.replace(/\s+/g, " ").trim(), ...(tag ? { tag } : {}) }
    : { text: plain.length ? plain.map(([key, value]) => `${label(key)}: ${value}`).join(" · ") : JSON.stringify(thing) };
  if (thing["visible"] === false || thing["hidden"] === true) line.kind = "dim";
  return line;
}

/** An object's fields as rows; with `lists`, a list of things goes there as its own group instead. */
function rowsOf(object: unknown, lists?: ViewGroup[]): [string, string][] {
  if (!object || typeof object !== "object" || Array.isArray(object)) return [];
  const rows: [string, string][] = [];
  for (const [key, value] of Object.entries(object as Record<string, unknown>)) {
    if (key === "ok" || value === null || value === undefined || value === "") continue;
    const things = Array.isArray(value) && value.length > 0 && value.every((item) => item && typeof item === "object" && !Array.isArray(item));
    if (lists && things) lists.push({ title: `${label(key)} · ${value.length}`, lines: value.map(thingLine) });
    else rows.push([label(key), cell(value)]);
  }
  return rows;
}

/** The reason in a failed step's summary: "run_command failed: exit 1: boom" gives exit 1 and "boom". */
function failure(summary: string): { code?: string; reason: string } {
  const rest = summary.replace(/^[\w ]*? failed: /, "");
  const exit = /^exit (-?\d+): ?/.exec(rest);
  return exit ? { code: exit[1], reason: rest.slice(exit[0].length) } : { reason: rest };
}

function isCommand(name: string): boolean {
  return ["run_command", "command_output", "command_stop", "check_project"].includes(name) || name.startsWith("git_");
}

function commandView(name: string, args: any, status: string, summary: string, result: any): StepView {
  const heads: Record<string, string> = {
    run_command: "Terminal",
    command_output: "Background command",
    command_stop: "Stopped command",
    check_project: "Project check"
  };
  let command: string | undefined = typeof args?.command === "string" ? args.command : result?.command;
  if (!command && name.startsWith("git_")) {
    command = `git ${name.slice(4).replace(/_/g, " ")}`;
    if (typeof args?.message === "string") command += ` -m ${JSON.stringify(args.message)}`;
  }
  const view: StepView = { head: heads[name] ?? (name.startsWith("git_") ? "Git" : "Command"), command, groups: [] };
  if (status === "running") {
    view.note = "Running…";
    return view;
  }
  if (status === "error") {
    const { code, reason } = failure(summary);
    view.chip = { text: code ? `exit ${code}` : "failed", good: false };
    view.bad = true;
    view.groups.push({ lines: linesOf(reason).map((text) => ({ text, kind: "err" })) });
    return view;
  }
  if (typeof result?.exitCode === "number") view.chip = { text: `exit ${result.exitCode}`, good: result.exitCode === 0 };
  else if (result?.running === true) view.chip = { text: "running", good: true };
  const out = [result?.stdout, result?.output, result?.text].find((value) => typeof value === "string") ?? "";
  const lines = viewLines(out);
  if (typeof result?.stderr === "string") lines.push(...viewLines(result.stderr).map((line) => ({ kind: "err" as const, ...line })));
  if (lines.length) view.groups.push({ lines });
  else if (result && typeof result === "object" && !("stdout" in result || "output" in result)) {
    const rows = rowsOf(result).filter(([key]) => !["exit code", "command"].includes(key));
    if (rows.length) view.rows = rows;
  }
  if (!lines.length && !view.rows) view.note = "No output.";
  return view;
}

/** Every place `query` shows in `text`, any case; a pattern when it is not found as written. */
function marksOf(text: string, query: string): [number, number][] {
  const marks: [number, number][] = [];
  if (!query) return marks;
  // Matched in the text itself: lowercasing can change a text's length ("İ"), and the marks with it.
  const find = (pattern: string) => {
    for (const match of text.matchAll(new RegExp(pattern, "gi"))) {
      if (match[0] && match.index !== undefined) marks.push([match.index, match.index + match[0].length]);
    }
  };
  find(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (marks.length) return marks;
  try {
    find(query);
  } catch {
    // Not a pattern either: nothing to mark.
  }
  return marks;
}

function readView(args: any, result: any): StepView {
  const path = result?.path ?? args?.path ?? "";
  const content = typeof result?.content === "string" ? result.content : "";
  const offset = typeof result?.offset === "number" ? result.offset : Number(args?.offset ?? 0) || 0;
  const total = typeof result?.totalLines === "number" ? result.totalLines : undefined;
  const limit = Math.trunc(Number(args?.limit));
  const lines = viewLines(content);
  const cut = lines.findIndex((line) => line.kind === "gap");
  // Past a middle cut the lines count back from the last line the read reached;
  // without the file's length they go unnumbered.
  const last = cut < 0 ? offset + lines.length : total === undefined ? undefined : limit > 0 ? Math.min(offset + limit, total) : total;
  lines.forEach((line, index) => {
    if (cut < 0 || index < cut) line.num = offset + index + 1;
    else if (index > cut && last !== undefined) line.num = last - (lines.length - 1 - index);
  });
  const end = last ?? offset + lines.length - 1;
  const part = total !== undefined && (offset > 0 || end < total);
  const head = part ? `${path} · lines ${offset + 1}–${end} of ${total}` : `${path} · ${plural(end - offset, "line")}`;
  return { head, groups: lines.length ? [{ lines }] : [], note: lines.length ? undefined : "The file is empty." };
}

function grepView(args: any, result: any): StepView {
  const query = String(args?.query ?? args?.pattern ?? "");
  const groups: ViewGroup[] = [];
  const matches = Array.isArray(result?.matches) ? result.matches : [];
  for (const match of matches) {
    if (!match || typeof match.text !== "string") continue;
    const file = String(match.file ?? "");
    let group = groups.find((existing) => existing.title === file);
    if (!group) {
      group = { title: file, lines: [] };
      groups.push(group);
    }
    const marks = marksOf(match.text, query);
    group.lines.push({ text: match.text, num: Number(match.line) || undefined, ...(marks.length ? { marks } : {}) });
  }
  const hits = groups.reduce((sum, group) => sum + group.lines.length, 0);
  const more = result?.truncated ? "+" : "";
  return {
    head: `${quoted(query)} · ${hits}${more} ${hits === 1 && !more ? "hit" : "hits"} in ${plural(groups.length, "file")}`,
    groups,
    note: hits ? undefined : "Nothing found."
  };
}

function listView(name: string, args: any, result: any): StepView {
  const items: string[] = [];
  if (name === "glob") {
    for (const match of Array.isArray(result?.matches) ? result.matches : []) {
      const path = typeof match === "string" ? match : match?.path ?? match?.file;
      if (typeof path === "string") items.push(path);
    }
  } else {
    for (const entry of Array.isArray(result?.entries) ? result.entries : []) {
      if (typeof entry?.name === "string") items.push(entry.type === "dir" ? `${entry.name}/` : entry.name);
    }
  }
  const head =
    name === "glob"
      ? `${args?.pattern ?? ""} · ${plural(items.length, "file")}`
      : `${args?.path || "."} · ${plural(items.length, "entry", "entries")}`;
  return {
    head,
    groups: items.length ? [{ lines: items.map((text) => ({ text })) }] : [],
    note: items.length ? undefined : "Nothing found."
  };
}

function writeView(args: any): StepView {
  const lines = linesOf(String(args?.content ?? "")).map((text, index) => ({ text, num: index + 1, kind: "add" as const }));
  return { head: `${args?.path ?? ""} · ${plural(lines.length, "line")}`, groups: lines.length ? [{ lines }] : [], note: lines.length ? undefined : "An empty file." };
}

function webView(args: any, result: any): StepView {
  const links: ViewLink[] = [];
  for (const item of Array.isArray(result?.results) ? result.results : []) {
    const url = String(item?.url ?? "");
    if (!/^https?:\/\//i.test(url)) continue;
    let site: string;
    try {
      site = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    links.push({ title: String(item?.title || site), url, site, snippet: String(item?.snippet ?? "") });
  }
  const query = String(result?.query ?? args?.query ?? "");
  return { head: `${quoted(query)} · ${plural(links.length, "result")}`, groups: [], links, note: links.length ? undefined : "No results." };
}

/** What an opened step shows. `detail` is its result as the chat keeps it. */
export function stepView(name: string, args: any, status: "running" | "ok" | "error", summary: string, detail: string | undefined): StepView {
  const parsed = parseLoose(detail);
  const result = parsed?.value;
  let view: StepView;
  if (isCommand(name)) {
    view = commandView(name, args, status, summary, result);
  } else if (status === "ok" && name === "read_file") {
    view = readView(args, result);
  } else if (status === "ok" && name === "grep") {
    view = grepView(args, result);
  } else if (status === "ok" && (name === "glob" || name === "list_dir")) {
    view = listView(name, args, result);
  } else if (status === "ok" && name === "write_file") {
    view = writeView(args);
  } else if (status === "ok" && name === "web_search") {
    view = webView(args, result);
  } else {
    // Every other tool, and any step still running or failed: its inputs,
    // then what came back, as labelled rows, each list of things one per line.
    const groups: ViewGroup[] = [];
    const rows = rowsOf(args, groups);
    // A saved step from an older version can carry its failure as an "ok" result.
    const failed = status === "error" || (status === "ok" && !parsed && /^[\w ]+ failed: /.test(detail || summary));
    if (status === "ok" && !failed) {
      if (parsed && typeof result === "object") {
        // A field the result repeats from the inputs (delete_path's path) shows once.
        for (const row of rowsOf(result, groups)) if (!rows.some(([key, value]) => key === row[0] && value === row[1])) rows.push(row);
      } else if (detail || summary) rows.push(["result", detail || summary]);
    }
    view = { groups, rows };
    if (status === "running") view.note = "Running…";
    if (failed) {
      view.note = status === "error" ? summary : detail || summary;
      view.bad = true;
    }
  }
  if (parsed?.cut && status === "ok") view.note = view.note ? `${view.note} ${CUT_NOTE}` : CUT_NOTE;
  return view;
}
