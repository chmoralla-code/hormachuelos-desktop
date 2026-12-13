/**
 * Tool-group activity categories, counted summary lines, and completion clock
 * stamps for the Code transcript.
 */

export type WorkCategory =
  | "read"
  | "search"
  | "write"
  | "edit"
  | "files"
  | "commands"
  | "webSearch"
  | "browser"
  | "computer"
  | "media"
  | "video"
  | "subagents"
  | "questions"
  | "skills"
  | "tools";

/** Each category's live running label and generic past-tense fallback. */
export const WORK_LABELS: Record<WorkCategory, [running: string, done: string]> = {
  read: ["Reading files", "Read files"],
  search: ["Searching code", "Searched code"],
  write: ["Writing files", "Wrote files"],
  edit: ["Editing files", "Edited files"],
  files: ["Organizing files", "Organized files"],
  commands: ["Running commands", "Ran commands"],
  webSearch: ["Searching the web", "Searched the web"],
  browser: ["Using the browser", "Used the browser"],
  computer: ["Using the computer", "Used the computer"],
  media: ["Creating media", "Created media"],
  video: ["Watching the video", "Watched the video"],
  subagents: ["Coordinating subagents", "Coordinated subagents"],
  questions: ["Waiting for your answer", "Asked questions"],
  skills: ["Loading skills", "Loaded skills"],
  tools: ["Calling tools", "Called tools"]
};

/** A tool's category by its exact name; `done` is the closing word, not work. */
export function workCategory(name: string): WorkCategory | null {
  if (name === "done") return null;
  if (name === "read_file" || name === "read_document") return "read";
  if (
    name === "grep" ||
    name === "glob" ||
    name === "list_dir" ||
    name === "list_folder" ||
    name === "find_files"
  ) {
    return "search";
  }
  if (name === "write_file" || name === "make_dir") return "write";
  if (name === "edit_file") return "edit";
  if (name === "delete_path" || name === "move_path" || name === "copy_path") return "files";
  if (
    name === "run_command" ||
    name === "command_output" ||
    name === "command_stop" ||
    name === "check_project" ||
    name.startsWith("git_")
  ) {
    return "commands";
  }
  if (name === "web_search") return "webSearch";
  if (name.startsWith("browser_") || name === "read_page") return "browser";
  if (name.startsWith("desktop_") || name === "take_screenshot" || name === "request_full_power") {
    return "computer";
  }
  if (name === "generate_image" || name === "generate_video") return "media";
  if (name === "watch_video" || name === "view_image") return "video";
  if (name === "task" || name === "pi_run" || name === "helper") return "subagents";
  if (name === "ask_user") return "questions";
  if (name === "use_skill" || name === "save_skill") return "skills";
  return "tools";
}

type SummaryBucket = Exclude<WorkCategory, "write" | "edit" | "files"> | "change";

const SUMMARY_PHRASE: Record<SummaryBucket, (n: number) => string> = {
  commands: (n) => `ran ${n} ${n === 1 ? "command" : "commands"}`,
  change: (n) => `changed ${n} ${n === 1 ? "file" : "files"}`,
  read: (n) => `read ${n} ${n === 1 ? "file" : "files"}`,
  search: (n) => (n === 1 ? "searched code" : `searched ${n} times`),
  webSearch: (n) => (n === 1 ? "searched the web" : `searched the web ${n} times`),
  browser: (n) => `took ${n} ${n === 1 ? "browser step" : "browser steps"}`,
  computer: (n) => `took ${n} ${n === 1 ? "desktop step" : "desktop steps"}`,
  media: (n) => `created ${n} ${n === 1 ? "media item" : "media items"}`,
  video: (n) => `viewed ${n} ${n === 1 ? "media item" : "media items"}`,
  subagents: (n) => `ran ${n} ${n === 1 ? "helper" : "helpers"}`,
  questions: (n) => `asked ${n} ${n === 1 ? "question" : "questions"}`,
  skills: (n) => `loaded ${n} ${n === 1 ? "skill" : "skills"}`,
  tools: (n) => `performed ${n} ${n === 1 ? "action" : "actions"}`
};

function summaryBucket(category: WorkCategory): SummaryBucket {
  if (category === "write" || category === "edit" || category === "files") return "change";
  return category;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Counted summary of tool calls, sorted most-frequent first (tie-breaking on
 * first appearance):
 * - 0 steps -> "Analysis completed"
 * - 1 bucket -> "Read 4 files"
 * - 2 buckets -> "Ran 21 commands and read 45 files"
 * - 3+ buckets -> "Ran 4 commands, changed 9 files, and performed 5 other actions"
 */
export function describeKinds(names: string[]): string {
  const counts = new Map<SummaryBucket, number>();
  for (const name of names) {
    const category = workCategory(name);
    if (!category) continue;
    const bucket = summaryBucket(category);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  const ranked = [...counts.entries()]
    .map(([bucket, count], order) => ({ bucket, count, order }))
    .sort((a, b) => b.count - a.count || a.order - b.order);
  if (ranked.length === 0) return "Analysis completed";
  const phrase = (entry: { bucket: SummaryBucket; count: number }) =>
    SUMMARY_PHRASE[entry.bucket](entry.count);
  if (ranked.length === 1) return capitalize(phrase(ranked[0]!));
  if (ranked.length === 2) return `${capitalize(phrase(ranked[0]!))} and ${phrase(ranked[1]!)}`;
  const rest = ranked.slice(2).reduce((sum, entry) => sum + entry.count, 0);
  return `${capitalize(phrase(ranked[0]!))}, ${phrase(ranked[1]!)}, and performed ${rest} other ${rest === 1 ? "action" : "actions"}`;
}

/** Short 12-hour completion timestamp ("11:36 AM", "12:30 PM"), or "" if absent. */
export function formatClockTime(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return "";
  const when = new Date(ms);
  const hour = when.getHours();
  const minute = String(when.getMinutes()).padStart(2, "0");
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
}
