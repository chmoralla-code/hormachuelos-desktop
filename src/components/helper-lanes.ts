/**
 * The words and numbers of a helper's row (chat.ts draws it): the timer, the
 * one line under its name, its report split into a plain line and the
 * details, and the count on the Helpers panel.
 */

/** "0:41", "12:03", "1:02:03"; empty when the start was never recorded (a chat saved before lanes). */
export function elapsedLabel(startedMs?: number, endedMs?: number, now = Date.now()): string {
  if (startedMs === undefined) return "";
  const seconds = Math.max(0, Math.floor(((endedMs ?? now) - startedMs) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** The note the engine puts under a report it had to cut (agent.rs capped_report). */
const CUT_MARK = "(report cut)";
/** "In short:" (bold or not, any case) opening a report, as helpers are told to write. */
const IN_SHORT = /^(?:\*\*|__)?in short(?:\*\*|__)?\s*[:\-]\s*(?:\*\*|__)?\s*/i;

/**
 * A helper's report as its card shows it: the plain "In short" line (empty
 * when the helper wrote none), the details after it, and whether the engine
 * cut the report short.
 */
export function splitReport(summary: string): { short: string; rest: string; cut: boolean } {
  let text = summary.trim();
  const cut = text.endsWith(CUT_MARK);
  if (cut) text = text.slice(0, -CUT_MARK.length).trimEnd();
  const lead = IN_SHORT.exec(text);
  if (!lead) return { short: "", rest: text, cut };
  const body = text.slice(lead[0].length);
  const end = body.indexOf("\n");
  const line = end < 0 ? body : body.slice(0, end);
  return { short: line.trim(), rest: end < 0 ? "" : body.slice(end + 1).trim(), cut };
}

/** A report this long opens folded, with "Show full report" under it. */
export function reportFolds(rest: string): boolean {
  return rest.split("\n").length > 8 || rest.length > 600;
}

/** The row shows a line's start only, so a long line is cut to this before its marks come off. */
const LINE_MAX = 300;
/** A line worth showing has a letter or a digit (not a rule or a lone mark). */
const WORDY = /[\p{L}\p{N}]/u;

/** One line without markdown's marks: bold, code ticks, a heading, quote or list lead. */
function plainLine(line: string): string {
  return line
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a working helper's row says under its name: the last line it wrote, as plain words. */
export function liveLine(text: string): string {
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf("\n", end - 1);
    const line = plainLine(text.slice(start + 1, Math.min(end, start + 1 + LINE_MAX)));
    if (WORDY.test(line)) return line;
    end = start;
  }
  return "";
}

/** What a helper's row says under its name once back: its In short line, else the report's first line of words. */
export function reportLine(summary: string): string {
  const { short, rest } = splitReport(summary);
  for (const line of [short, ...rest.split("\n")]) {
    if (/^\s*#/.test(line)) continue;
    const plain = plainLine(line);
    if (WORDY.test(plain)) return plain;
  }
  return "";
}

/**
 * The helpers' card count: "3 of 6 done · 2 working · 1 waiting" while they
 * work, then "All 6 done", "5 of 6 done · 1 stuck", or "... · stopped" when
 * the run ended before every helper started.
 */
export function swarmCount(counts: { ok: number; stuck: number; working: number; total: number }, over: boolean): string {
  const { ok, stuck, working, total } = counts;
  if (over && ok >= total) return `All ${total} done`;
  const waiting = total - ok - stuck - working;
  const parts = [`${ok} of ${total} done`];
  if (stuck > 0) parts.push(`${stuck} stuck`);
  if (!over && working > 0) parts.push(`${working} working`);
  if (!over && waiting > 0) parts.push(`${waiting} waiting`);
  if (over && ok + stuck < total) parts.push("stopped");
  return parts.join(" · ");
}
