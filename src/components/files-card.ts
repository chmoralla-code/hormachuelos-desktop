import { icon } from "./icons";
import { changeWords, splitPath, tally, type FileChange, type FileStatus } from "./files-changed";
import "./files-card.css";

/**
 * The "Files changed" line under a reply that changed files: one closed line -
 * how many, their names, "1 new · 1 edited · 1 deleted" and a check once the
 * run's own check found them saved. Opened, it lists each file on a short row
 * of its own; a row opens to that file's red and green changes.
 */

export interface FilesCardHooks<T> {
  /** The chat's folder: names inside it read without it. */
  project: string | null;
  /** The run's check found every changed file on disk as written. */
  saved: boolean;
  /** Draw one step's own view into `el`: an edit's red and green lines, what a write saved. */
  paintStep: (step: T, el: HTMLElement) => void;
  showInFolder: (path: string) => void;
}

const LABEL: Record<FileStatus, string> = { new: "New", edited: "Edited", deleted: "Deleted", moved: "Moved" };

function span(className: string, text = ""): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

function chevron(): HTMLSpanElement {
  const el = span("fc-chev");
  el.appendChild(icon("chevron", 14));
  return el;
}

export function filesCard<T>(changes: FileChange<T>[], hooks: FilesCardHooks<T>): HTMLDetailsElement {
  const card = document.createElement("details");
  card.className = "files-card";
  const bar = document.createElement("summary");
  bar.className = "fc-bar";
  const count = changes.length;
  const title = span("fc-title", `${count} ${count === 1 ? "file" : "files"}`);
  title.appendChild(span("fc-title-more", " changed"));
  const names = changes.map((change) => splitPath(change.path, hooks.project).name).join(", ");
  const pills = span("fc-tally");
  for (const [status, n] of tally(changes)) pills.appendChild(span(`fc-pill fc-${status}`, `${n} ${status}`));
  bar.append(chevron(), title, span("fc-names-line", names), pills);
  if (hooks.saved) {
    const saved = span("fc-saved");
    saved.title =
      count === 1
        ? "Checked: saved on your computer exactly as written"
        : `All ${count} checked: saved on your computer exactly as written`;
    const ok = span("fc-ok");
    ok.appendChild(icon("check", 13));
    saved.append(ok, span("fc-saved-word", "Saved"));
    bar.appendChild(saved);
  }
  const list = document.createElement("div");
  list.className = "fc-list";
  for (const change of changes) list.appendChild(fileRow(change, hooks));
  card.append(bar, list);
  return card;
}

function fileRow<T>(change: FileChange<T>, hooks: FilesCardHooks<T>): HTMLElement {
  // A deleted file has nothing left to show: its row does not open.
  const deleted = change.status === "deleted";
  const row = document.createElement(deleted ? "div" : "details");
  row.className = `fc-file fc-${change.status}`;
  const head = document.createElement(deleted ? "div" : "summary");
  head.className = "fc-row";
  head.title = change.path;
  const fileIcon = span("fc-icon");
  fileIcon.appendChild(icon("file", 15));
  const { name, folder } = splitPath(change.path, hooks.project);
  const names = span("fc-names");
  names.appendChild(span("fc-name", name));
  if (folder) names.appendChild(span("fc-folder", `in ${folder}`));
  const words = span("fc-words");
  changeWords(change).forEach((word, index) => {
    if (index > 0) words.appendChild(document.createTextNode(" · "));
    words.appendChild(span(`fc-${word.tone}`, word.text));
  });
  head.append(fileIcon, names, span("fc-badge", LABEL[change.status]), words, deleted ? span("fc-chev") : chevron());
  if (!(row instanceof HTMLDetailsElement)) {
    row.appendChild(head);
    return row;
  }
  const detail = document.createElement("div");
  detail.className = "fc-detail";
  row.append(head, detail);
  // Each step's view is drawn the first time the row opens, not before.
  row.addEventListener("toggle", () => {
    if (!row.open || detail.firstChild) return;
    for (const step of change.refs) {
      const view = document.createElement("div");
      view.className = "tool-body step-view";
      hooks.paintStep(step, view);
      detail.appendChild(view);
    }
    const actions = document.createElement("div");
    actions.className = "fc-actions";
    const show = document.createElement("button");
    show.type = "button";
    show.className = "fc-btn";
    show.textContent = "Show in folder";
    show.addEventListener("click", () => hooks.showInFolder(change.path));
    actions.appendChild(show);
    detail.appendChild(actions);
  });
  return row;
}
