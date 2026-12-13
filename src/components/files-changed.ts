/**
 * The files a reply changed, one entry per file, for the "Files changed" line
 * under the reply (files-card.ts). Plain data in and out, so it is tested on
 * its own (files-changed.test.mjs).
 */

export type FileStatus = "new" | "edited" | "deleted" | "moved";

/** One file step of the reply, as chat.ts hands it over. */
export interface FileStep<T = unknown> {
  /** write_file, edit_file, delete_path, move_path or copy_path; others are skipped. */
  name: string;
  args: any;
  ok: boolean;
  /** write_file: the file was not there before. Older saved chats do not say. */
  created?: boolean;
  /** The lines the step added and removed (the step row's own counts). */
  added: number;
  removed: number;
  /** The step itself, handed back so its own view can be drawn. */
  ref: T;
}

export interface FileChange<T = unknown> {
  /** As the reply's last step on it wrote it. */
  path: string;
  status: FileStatus;
  added: number;
  removed: number;
  /** Written over whole: the lines it lost are not known. */
  rewritten?: boolean;
  /** Moved or copied from here. */
  from?: string;
  refs: T[];
}

/** A word of a file's counts, and its colour. */
export interface ChangeWord {
  text: string;
  tone: "add" | "del" | "muted";
}

const ORDER: FileStatus[] = ["new", "edited", "deleted", "moved"];

/**
 * A path's name and its folder, the folder read from inside the project when
 * the path is in it ("" for the project's top). Separators stay as written.
 */
export function splitPath(path: string, project: string | null): { name: string; folder: string } {
  const sep = path.includes("\\") ? "\\" : "/";
  let rest = path.trim().replace(/\\/g, "/");
  if (project) {
    const root = `${project.trim().replace(/\\/g, "/").replace(/\/+$/, "")}/`;
    if (rest.toLowerCase().startsWith(root.toLowerCase())) rest = rest.slice(root.length);
  }
  rest = rest.replace(/^(\.\/)+/, "");
  const at = rest.lastIndexOf("/");
  if (at < 0) return { name: rest, folder: "" };
  return { name: rest.slice(at + 1), folder: rest.slice(0, at).split("/").join(sep) };
}

/** One file however its path is written: relative, absolute, ./, either slash. */
function fileKey(path: string, project: string | null): string {
  const { name, folder } = splitPath(path, project);
  return `${folder.replace(/\\/g, "/")}/${name}`.toLowerCase();
}

/**
 * With no project folder, the folder a full path and a short path of the same
 * file share ("C:/work/site" from "C:/work/site/src/a.ts" and "src/a.ts").
 */
function sharedRoot(paths: string[]): string | null {
  const norm = paths.map((path) => path.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "")).filter(Boolean);
  const full = norm.filter((path) => /^(?:[a-z]:)?\//i.test(path));
  const short = norm.filter((path) => !/^(?:[a-z]:)?\//i.test(path));
  for (const whole of full) {
    for (const part of short) {
      if (whole.toLowerCase().endsWith(`/${part.toLowerCase()}`)) return whole.slice(0, whole.length - part.length - 1);
    }
  }
  return null;
}

/** The reply's file steps folded into one entry per file, in the order first touched. */
export function filesChanged<T>(steps: FileStep<T>[], project: string | null): FileChange<T>[] {
  const files = new Map<string, FileChange<T>>();
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  project ??= sharedRoot(steps.flatMap((step) => [text(step.args?.path), text(step.args?.from), text(step.args?.to)]));
  for (const step of steps) {
    if (!step.ok) continue;
    const args = step.args ?? {};
    switch (step.name) {
      case "write_file":
      case "edit_file": {
        const path = text(args.path);
        if (!path) break;
        const key = fileKey(path, project);
        const rewrite = step.name === "write_file" && step.created !== true;
        const change = files.get(key);
        if (!change) {
          files.set(key, {
            path,
            status: step.name === "write_file" && step.created === true ? "new" : "edited",
            added: step.added,
            removed: step.removed,
            rewritten: rewrite || undefined,
            refs: [step.ref]
          });
          break;
        }
        // Deleted earlier in the reply and written again: it was there before.
        if (change.status === "deleted") change.status = "edited";
        if (rewrite && change.status === "edited") change.rewritten = true;
        change.path = path;
        if (step.name === "write_file") {
          // A write is the whole file: what it holds now is this write alone.
          change.added = step.added;
          change.removed = 0;
        } else {
          change.added += step.added;
          change.removed += step.removed;
        }
        change.refs.push(step.ref);
        break;
      }
      case "delete_path": {
        const path = text(args.path);
        if (!path) break;
        const key = fileKey(path, project);
        const change = files.get(key);
        // Made and removed in the same reply: nothing changed.
        if (change?.status === "new") {
          files.delete(key);
          break;
        }
        files.set(key, {
          path,
          status: "deleted",
          added: 0,
          removed: 0,
          refs: [...(change?.refs ?? []), step.ref]
        });
        break;
      }
      case "move_path":
      case "copy_path": {
        const from = text(args.from);
        const to = text(args.to);
        if (!from || !to) break;
        const fromKey = fileKey(from, project);
        const earlier = files.get(fromKey);
        let change: FileChange<T>;
        if (step.name === "move_path" && earlier) {
          files.delete(fromKey);
          change = { ...earlier, path: to, refs: [...earlier.refs, step.ref] };
        } else {
          change = {
            path: to,
            status: step.name === "move_path" ? "moved" : "new",
            added: 0,
            removed: 0,
            from,
            refs: [step.ref]
          };
        }
        files.set(fileKey(to, project), change);
        break;
      }
    }
  }
  return [...files.values()];
}

/** A file's counts in plain words: "3 lines", "2 added", "1 removed", "from a/old.txt". */
export function changeWords(change: FileChange<unknown>): ChangeWord[] {
  const lines = (count: number) => `${count} ${count === 1 ? "line" : "lines"}`;
  switch (change.status) {
    case "new":
      if (change.from) return [{ text: `copy of ${splitPath(change.from, null).name}`, tone: "muted" }];
      // A new file's lines are what it ends with, edits after it was made included.
      return change.added - change.removed > 0
        ? [{ text: lines(change.added - change.removed), tone: "add" }]
        : [{ text: "empty", tone: "muted" }];
    case "edited": {
      if (change.rewritten) return [{ text: `rewritten, ${lines(change.added)}`, tone: "muted" }];
      const words: ChangeWord[] = [];
      if (change.added > 0) words.push({ text: `${change.added} added`, tone: "add" });
      if (change.removed > 0) words.push({ text: `${change.removed} removed`, tone: "del" });
      return words;
    }
    case "moved":
      return change.from ? [{ text: `from ${change.from}`, tone: "muted" }] : [];
    default:
      return [];
  }
}

/** How many files of each kind, in a fixed order, kinds with none left out. */
export function tally(changes: { status: FileStatus }[]): [FileStatus, number][] {
  return ORDER.map((status): [FileStatus, number] => [status, changes.filter((change) => change.status === status).length]).filter(
    ([, count]) => count > 0
  );
}

/** "Files changed: `a`, `b`" on a line of its own, bold or not. */
const FILES_LINE = /^[ \t]*(?:\*\*|__)?Files changed:?(?:\*\*|__)?:?[ \t]/i;

/**
 * A reply without the "Files changed: `path`" line the model ends with: the
 * line feeds the run's own check, and the files line under the reply says the
 * same for the reader.
 */
export function withoutFilesLine(text: string): string {
  const kept: string[] = [];
  let inCode = false;
  let removed = false;
  for (const line of text.split("\n")) {
    if (/^[ \t]*(```|~~~)/.test(line)) inCode = !inCode;
    if (!inCode && FILES_LINE.test(line)) {
      removed = true;
      // The blank line before it goes with it, so no gap is left behind.
      if (kept.length && !kept[kept.length - 1].trim()) kept.pop();
      continue;
    }
    kept.push(line);
  }
  return removed ? kept.join("\n").trim() : text;
}
