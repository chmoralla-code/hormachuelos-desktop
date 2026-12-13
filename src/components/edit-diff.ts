/**
 * An edit step drawn the way a code review shows it: removed lines in red,
 * added lines in green, the lines around them plain, each with its line number
 * in the file, and inside a changed line only the words that changed marked.
 *
 * Everything comes from what the step already carries: the old and new text
 * the edit sent, and the changed lines as the file now reads them, which
 * `edit_file` returns as `after` ("  412 | text" lines, "..." between parts).
 */

export interface DiffLine {
  kind: "same" | "del" | "add";
  text: string;
  /** The line's number in the file: the new file for plain and added lines, the old one for removed lines. */
  num?: number;
  /** The changed words inside a removed or added line, as [start, end) in `text`. */
  mark?: [number, number];
}

interface Change {
  old: string;
  new: string;
  all: boolean;
}

/** Past this many line pairs a diff is not worth working out: all old, then all new. */
const DIFF_CELL_LIMIT = 250_000;

function textLines(text: string): string[] {
  return text === "" ? [] : text.replace(/\r/g, "").split("\n");
}

/** The replacements an edit sent: its `edits` list, or its one old and new text. */
function changesOf(args: any): Change[] {
  let edits = args?.edits;
  // Some models send the list as a JSON string; the back end takes it (tools.rs `edit_list`).
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {
      edits = undefined;
    }
  }
  const list = Array.isArray(edits) && edits.length ? edits : [args ?? {}];
  return list
    .filter((edit: any) => typeof edit?.old_string === "string" || typeof edit?.new_string === "string")
    .map((edit: any) => ({
      old: String(edit.old_string ?? "").replace(/\r/g, ""),
      new: String(edit.new_string ?? "").replace(/\r/g, ""),
      all: edit.replaceAll === true || args?.replaceAll === true
    }));
}

const isWordChar = (char: string | undefined) => !!char && /[\w.]/.test(char);

/** Whether the code unit at `at` belongs to the character before it: an emoji's second half, an accent, a skin tone, or what a joiner joins. */
function joined(line: string, at: number): boolean {
  if (at <= 0 || at >= line.length) return false;
  if (/[\uDC00-\uDFFF]/.test(line[at]) || line[at - 1] === "‍") return true;
  return /^[\p{M}‍\u{1F3FB}-\u{1F3FF}]/u.test(line.slice(at, at + 2));
}

/** The changed part of two versions of a line, widened to whole words; none when it is the whole line. */
function wordMarks(before: string, after: string): [[number, number] | undefined, [number, number] | undefined] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  const widen = (line: string, from: number, to: number): [number, number] | undefined => {
    if (from >= to) return undefined;
    while (joined(line, from)) from--;
    while (joined(line, to)) to++;
    while (from > 0 && isWordChar(line[from - 1]) && isWordChar(line[from])) from--;
    while (to < line.length && isWordChar(line[to]) && isWordChar(line[to - 1])) to++;
    const indent = line.length - line.trimStart().length;
    return from <= indent && to >= line.length ? undefined : [from, to];
  };
  return [widen(before, start, before.length - end), widen(after, start, after.length - end)];
}

/** Old and new text as lines: the unchanged ones plain, the rest removed then added, words marked. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = textLines(before);
  const b = textLines(after);
  const raw: DiffLine[] = [];
  if (a.length * b.length > DIFF_CELL_LIMIT) {
    a.forEach((text) => raw.push({ kind: "del", text }));
    b.forEach((text) => raw.push({ kind: "add", text }));
  } else {
    // keep[i][j]: how many lines a[i..] and b[j..] have in common, in order.
    const keep = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        keep[i][j] = a[i] === b[j] ? keep[i + 1][j + 1] + 1 : Math.max(keep[i + 1][j], keep[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        raw.push({ kind: "same", text: a[i++] });
        j++;
      } else if (j >= b.length || (i < a.length && keep[i + 1][j] >= keep[i][j + 1])) {
        raw.push({ kind: "del", text: a[i++] });
      } else {
        raw.push({ kind: "add", text: b[j++] });
      }
    }
  }
  // Each run of changed lines reads removed first, then added; the n-th removed
  // line and the n-th added one are taken as one line rewritten.
  const out: DiffLine[] = [];
  for (let at = 0; at < raw.length; ) {
    if (raw[at].kind === "same") {
      out.push(raw[at++]);
      continue;
    }
    const run: DiffLine[] = [];
    while (at < raw.length && raw[at].kind !== "same") run.push(raw[at++]);
    const dels = run.filter((line) => line.kind === "del");
    const adds = run.filter((line) => line.kind === "add");
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      const [was, now] = wordMarks(dels[k].text, adds[k].text);
      if (was) dels[k].mark = was;
      if (now) adds[k].mark = now;
    }
    out.push(...dels, ...adds);
  }
  return out;
}

/** The lines an edit added and removed, counted as changed lines. */
export function editCounts(args: any): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const change of changesOf(args)) {
    for (const line of lineDiff(change.old, change.new)) {
      if (line.kind === "add") added++;
      if (line.kind === "del") removed++;
    }
  }
  return { added, removed };
}

/** The `after` excerpt as runs of numbered lines, one run per part of the file. */
function excerptBlocks(detail: string | undefined): { start: number; lines: string[] }[] {
  let after: unknown;
  try {
    after = JSON.parse(detail ?? "")?.after;
  } catch {
    return [];
  }
  if (typeof after !== "string") return [];
  const blocks: { start: number; lines: string[] }[] = [];
  let current: { start: number; lines: string[] } | null = null;
  for (const row of after.split("\n")) {
    const match = /^\s*(\d+) \| ?(.*)$/.exec(row);
    const num = match ? Number(match[1]) : NaN;
    if (!match || !current || num !== current.start + current.lines.length) {
      current = null;
      if (!match) continue;
    }
    if (!current) {
      current = { start: num, lines: [] };
      blocks.push(current);
    }
    current.lines.push(match[2]);
  }
  return blocks;
}

/**
 * An edit as the pieces of the file it changed, each a list of lines with
 * their numbers. A piece of the file is a part of `after`; the old text of
 * that part is rebuilt by putting each edit's old text back in place of its
 * new one. An edit `after` does not show (a deletion, a cut excerpt, a step
 * still running) comes last, as its old and new text without numbers.
 */
export function editHunks(args: any, detail: string | undefined): DiffLine[][] {
  const changes = changesOf(args);
  const blocks = excerptBlocks(detail);
  const placed: { block: number; at: number; change: Change }[] = [];
  const unplaced: Change[] = [];
  for (const change of changes) {
    // shortcut: the back end centres `after` on the first place the new text
    // shows in the file (tools.rs `edit_excerpt`), which need not be where the
    // edit landed, so new text that fits more than one place stays unplaced.
    // Exact once edit_file returns where each edit landed.
    const spots: { block: number; at: number }[] = [];
    if (change.new.trim()) {
      for (let block = 0; block < blocks.length && spots.length < 2; block++) {
        const text = blocks[block].lines.join("\n");
        for (let at = text.indexOf(change.new); at >= 0 && spots.length < 2; at = text.indexOf(change.new, at + 1)) {
          const clashes = placed.some(
            (other) => other.block === block && at < other.at + other.change.new.length && other.at < at + change.new.length
          );
          if (!clashes) spots.push({ block, at });
        }
      }
    }
    if (spots.length === 1) placed.push({ ...spots[0], change });
    else unplaced.push(change);
  }
  // Old line numbers are only sure when every edit is placed exactly once.
  const sureOfOld = unplaced.length === 0 && !changes.some((change) => change.all);
  const netLines = (change: Change) => textLines(change.new).length - textLines(change.old).length;
  const hunks: DiffLine[][] = [];
  let shift = 0;
  blocks.forEach((block, index) => {
    const mine = placed.filter((spot) => spot.block === index).sort((x, y) => y.at - x.at);
    if (mine.length === 0) return;
    const now = block.lines.join("\n");
    let was = now;
    for (const spot of mine) {
      was = was.slice(0, spot.at) + spot.change.old + was.slice(spot.at + spot.change.new.length);
    }
    let newNum = block.start;
    let oldNum = block.start - shift;
    const lines = lineDiff(was, now).map((line) => {
      if (line.kind === "del") return { ...line, num: sureOfOld ? oldNum++ : undefined };
      if (line.kind === "add") return { ...line, num: newNum++ };
      oldNum++;
      return { ...line, num: newNum++ };
    });
    hunks.push(lines);
    shift += mine.reduce((sum, spot) => sum + netLines(spot.change), 0);
  });
  // shortcut: an edit `after` cannot place shows bare, with no surrounding lines or numbers.
  for (const change of unplaced) {
    const lines = lineDiff(change.old, change.new);
    if (lines.length) hunks.push(lines);
  }
  return hunks;
}
