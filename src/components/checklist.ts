import type { ProjectInfo } from "../ipc";
import { icon } from "./icons";
import { showRichMenu, showRichMenuAt, type RichMenuEntry } from "./rich-menu";
import "./checklist.css";


export type ChecklistColor = "red" | "orange" | "yellow" | "green" | "blue" | "purple";

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
  color?: ChecklistColor;
  /** A due day as YYYY-MM-DD, read in local time. */
  due?: string;
  created: number;
}

/** What each colour is called where it is picked or filtered. */
export const CHECKLIST_COLORS: { id: ChecklistColor; label: string }[] = [
  { id: "red", label: "Red" },
  { id: "orange", label: "Orange" },
  { id: "yellow", label: "Yellow" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" }
];

/** The list that belongs to no workspace. */
const PERSONAL = "";
const STORE_KEY = "horma.checklist";
const UI_KEY = "horma.checklistView";

type StatusFilter = "all" | "open" | "done";

interface ChecklistView {
  status: StatusFilter;
  color: ChecklistColor | null;
  /** Lists the user opened or closed, by scope. */
  expanded: Record<string, boolean>;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...(JSON.parse(raw) as T) } : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* kept for this session only */
  }
}

/** Today as YYYY-MM-DD in local time, the form a date input speaks. */
function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "Today", "Tomorrow", "Yesterday" or "Nov 5" for a due day. */
function dueLabel(due: string): string {
  const [y, m, d] = due.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((day.getTime() - base.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return day.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(day.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {})
  });
}

export class Checklist {
  node: HTMLElement;
  /** Fires when the filter changes, so the header can show it is on. */
  onFilterChange: (active: boolean) => void = () => {};
  private lists: Record<string, ChecklistItem[]> = readJson(STORE_KEY, {});
  private view: ChecklistView = readJson<ChecklistView>(UI_KEY, { status: "all", color: null, expanded: {} });
  private workspaces: ProjectInfo[] = [];
  private current: string | null = null;
  /** The workspaces drawn last, so a sidebar redraw that changed none of them leaves the page alone. */
  private drawnFor = "";
  /** The to-do being dragged, and the list it came from. */
  private dragging: { scope: string; id: string } | null = null;

  constructor() {
    this.node = document.createElement("div");
    this.node.className = "checklist";
    this.node.hidden = true;
  }

  /** The workspaces the sidebar knows, the open one first among equals. */
  setWorkspaces(workspaces: ProjectInfo[], current: string | null) {
    this.workspaces = workspaces.filter((project) => project.exists);
    this.current = current;
    const key = `${current}|${this.workspaces.map((project) => `${project.path}=${project.name}`).join("|")}`;
    if (key === this.drawnFor || this.node.hidden) return;
    this.render();
  }

  show(on: boolean) {
    this.node.hidden = !on;
    if (on) this.render();
  }

  /** Open to-dos in one workspace (or the personal list). */
  openCount(scope: string): number {
    return (this.lists[scope] ?? []).filter((item) => !item.done).length;
  }

  filterActive(): boolean {
    return this.view.status !== "all" || this.view.color !== null;
  }

  /** The header's filter menu: status, colour, and tidying up. */
  showFilter(anchor: HTMLElement) {
    const set = (patch: Partial<ChecklistView>) => () => {
      this.view = { ...this.view, ...patch };
      this.saveView();
      this.onFilterChange(this.filterActive());
      this.render();
    };
    const v = this.view;
    const doneCount = Object.values(this.lists).reduce((sum, list) => sum + list.filter((item) => item.done).length, 0);
    const entries: RichMenuEntry[] = [
      { heading: "Show" },
      { label: "All to-dos", icon: "list", checked: v.status === "all", run: set({ status: "all" }) },
      { label: "Still to do", icon: "clock", checked: v.status === "open", run: set({ status: "open" }) },
      { label: "Done", icon: "check", checked: v.status === "done", run: set({ status: "done" }) },
      { divider: true },
      { heading: "Colour" },
      { label: "Any colour", icon: "palette", checked: v.color === null, run: set({ color: null }) },
      ...CHECKLIST_COLORS.map((color) => ({
        label: color.label,
        swatch: `var(--cl-${color.id})`,
        checked: v.color === color.id,
        run: set({ color: color.id })
      })),
      { divider: true },
      {
        label: doneCount ? `Clear ${doneCount} done` : "Clear done",
        icon: "trash",
        danger: true,
        disabled: !doneCount,
        run: () => {
          for (const scope of Object.keys(this.lists)) this.lists[scope] = this.lists[scope].filter((item) => !item.done);
          this.save();
          this.render();
        }
      }
    ];
    showRichMenuAt(anchor, entries, "Checklist filter");
  }

  // ── drawing ───────────────────────────────────────────────────────────────

  private render() {
    // A to-do being typed or renamed must not be wiped by a redraw.
    if (this.node.contains(document.activeElement) && document.activeElement?.matches("input")) return;
    this.drawnFor = `${this.current}|${this.workspaces.map((project) => `${project.path}=${project.name}`).join("|")}`;
    this.node.replaceChildren();
    if (this.filterActive()) this.node.appendChild(this.filterBar());
    this.node.appendChild(this.group(PERSONAL, "My list", "Your own to-dos, outside any workspace"));
    for (const project of this.workspaces) this.node.appendChild(this.group(project.path, project.name, project.path));
    if (!this.workspaces.length) {
      const note = document.createElement("div");
      note.className = "threads-empty";
      note.textContent = "Open a workspace to keep a list for it.";
      this.node.appendChild(note);
    }
  }

  /** A line under the header while a filter is on, with one click to clear it. */
  private filterBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "cl-filter-bar";
    const words: string[] = [];
    if (this.view.status === "open") words.push("Still to do");
    if (this.view.status === "done") words.push("Done");
    const color = CHECKLIST_COLORS.find((entry) => entry.id === this.view.color);
    if (color) {
      bar.appendChild(Object.assign(document.createElement("span"), { className: `cl-swatch cl-${color.id}` }));
      words.push(color.label);
    }
    bar.append(Object.assign(document.createElement("span"), { textContent: `Showing: ${words.join(" · ")}` }));
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "cl-filter-clear";
    clear.textContent = "Show all";
    clear.addEventListener("click", () => {
      this.view = { ...this.view, status: "all", color: null };
      this.saveView();
      this.onFilterChange(false);
      this.render();
    });
    bar.appendChild(clear);
    return bar;
  }

  private isExpanded(scope: string): boolean {
    const saved = this.view.expanded[scope];
    if (saved !== undefined) return saved;
    // The personal list and the open workspace start open.
    return scope === PERSONAL || scope === this.current;
  }

  private group(scope: string, name: string, title: string): HTMLElement {
    const list = this.lists[scope] ?? [];
    const expanded = this.isExpanded(scope);
    const wrap = document.createElement("div");
    wrap.className = "project-group cl-group";

    const row = document.createElement("div");
    row.className = `thread-row project-row project-head${scope === this.current ? " current" : ""}${expanded ? " expanded" : ""}`;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "recent-btn project-toggle";
    toggle.title = title;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.appendChild(icon(scope === PERSONAL ? "user" : expanded ? "folderOpen" : "folder", 15));
    toggle.appendChild(Object.assign(document.createElement("span"), { className: "recent-label", textContent: name }));
    const done = list.filter((item) => item.done).length;
    if (list.length) {
      const count = document.createElement("span");
      count.className = `cl-count${done === list.length ? " all-done" : ""}`;
      count.textContent = `${done}/${list.length}`;
      count.title = `${done} of ${list.length} done`;
      toggle.appendChild(count);
    }
    toggle.addEventListener("click", () => {
      this.view.expanded[scope] = !expanded;
      this.saveView();
      this.render();
    });
    row.appendChild(toggle);
    wrap.appendChild(row);

    // A thin bar of how much of the list is done, under its head.
    if (list.length) {
      const track = document.createElement("div");
      track.className = "cl-progress";
      const fill = document.createElement("span");
      fill.style.width = `${Math.round((done / list.length) * 100)}%`;
      track.appendChild(fill);
      wrap.appendChild(track);
    }

    if (!expanded) return wrap;
    const body = document.createElement("div");
    body.className = "cl-items";
    const shown = list.filter((item) => this.passes(item));
    for (const item of shown) body.appendChild(this.itemRow(scope, item));
    if (list.length && !shown.length) {
      const note = document.createElement("div");
      note.className = "cl-empty";
      note.textContent = "Nothing here matches the filter.";
      body.appendChild(note);
    }
    body.appendChild(this.addRow(scope));
    wrap.appendChild(body);
    return wrap;
  }

  private passes(item: ChecklistItem): boolean {
    if (this.view.status === "open" && item.done) return false;
    if (this.view.status === "done" && !item.done) return false;
    return this.view.color === null || item.color === this.view.color;
  }

  private itemRow(scope: string, item: ChecklistItem): HTMLElement {
    const row = document.createElement("div");
    row.className = `cl-item${item.done ? " done" : ""}${item.color ? ` cl-${item.color}` : ""}`;
    row.draggable = true;
    row.dataset["id"] = item.id;

    const check = document.createElement("button");
    check.type = "button";
    check.className = "cl-check";
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", String(item.done));
    check.setAttribute("aria-label", item.done ? `Mark "${item.text}" not done` : `Mark "${item.text}" done`);
    if (item.done) check.appendChild(icon("check", 12));
    check.addEventListener("click", () => this.update(scope, item.id, { done: !item.done }));

    const main = document.createElement("div");
    main.className = "cl-main";
    const text = document.createElement("span");
    text.className = "cl-text";
    text.textContent = item.text;
    text.title = "Double-click to edit";
    text.addEventListener("dblclick", () => this.beginEdit(scope, item, text));
    main.appendChild(text);
    if (item.due) {
      const due = document.createElement("span");
      const overdue = !item.done && item.due < today();
      due.className = `cl-due${overdue ? " overdue" : item.due === today() ? " today" : ""}`;
      due.append(icon("clock", 11), document.createTextNode(dueLabel(item.due)));
      due.title = overdue ? "Overdue" : "Due";
      main.appendChild(due);
    }

    const actions = document.createElement("div");
    actions.className = "ws-row-actions cl-actions";
    actions.append(
      this.rowTool("Colour", "palette", (button) => this.pickColor(scope, item, button)),
      this.rowTool(item.due ? "Change the due date" : "Add a due date", "clock", (button) => this.pickDue(scope, item, button)),
      this.rowTool("Delete", "trash", () => this.remove(scope, item.id))
    );

    row.append(check, main, actions);
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.itemMenu(scope, item, text, event.clientX, event.clientY);
    });
    this.wireDrag(scope, row);
    return row;
  }

  private itemMenu(scope: string, item: ChecklistItem, text: HTMLElement, x: number, y: number) {
    const entries: RichMenuEntry[] = [
      { label: item.done ? "Mark not done" : "Mark done", icon: "check", run: () => this.update(scope, item.id, { done: !item.done }) },
      { label: "Edit", icon: "edit", run: () => this.beginEdit(scope, item, text) },
      { divider: true },
      { heading: "Colour" },
      { label: "No colour", icon: "x", checked: !item.color, run: () => this.update(scope, item.id, { color: undefined }) },
      ...CHECKLIST_COLORS.map((color) => ({
        label: color.label,
        swatch: `var(--cl-${color.id})`,
        checked: item.color === color.id,
        run: () => this.update(scope, item.id, { color: color.id })
      })),
      { divider: true },
      ...(item.due ? [{ label: "Remove the due date", icon: "clock", run: () => this.update(scope, item.id, { due: undefined }) }] : []),
      { label: "Delete", icon: "trash", danger: true, run: () => this.remove(scope, item.id) }
    ];
    showRichMenu(x, y, entries, "To-do");
  }

  /** A strip of swatches under the row: one click colours the to-do. */
  private pickColor(scope: string, item: ChecklistItem, anchor: HTMLElement) {
    const row = anchor.closest(".cl-item");
    const open = row?.nextElementSibling;
    if (open?.classList.contains("cl-swatches")) {
      open.remove();
      return;
    }
    this.node.querySelector(".cl-swatches")?.remove();
    const strip = document.createElement("div");
    strip.className = "cl-swatches";
    strip.setAttribute("role", "radiogroup");
    strip.setAttribute("aria-label", "Colour");
    const choices: { id: ChecklistColor | undefined; label: string }[] = [{ id: undefined, label: "No colour" }, ...CHECKLIST_COLORS];
    for (const choice of choices) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = `cl-swatch cl-${choice.id ?? "none"}${item.color === choice.id ? " picked" : ""}`;
      swatch.setAttribute("role", "radio");
      swatch.setAttribute("aria-checked", String(item.color === choice.id));
      swatch.setAttribute("aria-label", choice.label);
      swatch.dataset["tip"] = choice.label;
      swatch.addEventListener("click", () => this.update(scope, item.id, { color: choice.id }));
      strip.appendChild(swatch);
    }
    row?.after(strip);
    (strip.querySelector(".picked") as HTMLElement | null)?.focus();
  }

  /** The system date picker, opened straight from the clock button. */
  private pickDue(scope: string, item: ChecklistItem, anchor: HTMLElement) {
    const input = document.createElement("input");
    input.type = "date";
    input.className = "cl-date";
    input.value = item.due ?? today();
    anchor.after(input);
    const done = () => input.remove();
    input.addEventListener("change", () => {
      this.update(scope, item.id, { due: input.value || undefined });
      done();
    });
    input.addEventListener("blur", done);
    input.focus();
    try {
      input.showPicker();
    } catch {
      /* the field itself stays usable */
    }
  }

  private beginEdit(scope: string, item: ChecklistItem, text: HTMLElement) {
    const input = document.createElement("input");
    input.className = "cl-input cl-edit";
    input.value = item.text;
    input.maxLength = 300;
    text.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = (keep: boolean) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      input.blur();
      if (keep && value && value !== item.text) this.update(scope, item.id, { text: value });
      else this.render();
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finish(true);
      if (event.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  }

  /** The always-there row at the foot of a list: type and press Enter. */
  private addRow(scope: string): HTMLElement {
    const row = document.createElement("div");
    row.className = "cl-add";
    row.appendChild(icon("plus", 13));
    const input = document.createElement("input");
    input.className = "cl-input";
    input.placeholder = "Add a to-do";
    input.maxLength = 300;
    input.setAttribute("aria-label", "Add a to-do");
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        input.value = "";
        input.blur();
        return;
      }
      if (event.key !== "Enter" || !input.value.trim()) return;
      this.add(scope, input.value.trim());
      input.value = "";
      // The list redraws around the field; keep typing in the new one.
      input.blur();
      this.render();
      const fields = this.node.querySelectorAll<HTMLInputElement>(".cl-group .cl-add .cl-input");
      const groups = [PERSONAL, ...this.workspaces.map((project) => project.path)];
      const shownGroups = groups.filter((key) => this.isExpanded(key));
      fields[shownGroups.indexOf(scope)]?.focus();
    });
    row.appendChild(input);
    return row;
  }

  private rowTool(label: string, iconName: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sidebar-action ws-row-tool";
    button.setAttribute("aria-label", label);
    button.dataset["tip"] = label;
    button.appendChild(icon(iconName, 14));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      run(button);
    });
    return button;
  }

  // ── drag to reorder, within one list ──────────────────────────────────────

  private wireDrag(scope: string, row: HTMLElement) {
    row.addEventListener("dragstart", (event) => {
      this.dragging = { scope, id: row.dataset["id"]! };
      row.classList.add("dragging");
      event.dataTransfer?.setData("text/plain", row.dataset["id"]!);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragend", () => {
      this.dragging = null;
      row.classList.remove("dragging");
      this.node.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
    });
    row.addEventListener("dragover", (event) => {
      if (!this.dragging || this.dragging.scope !== scope || this.dragging.id === row.dataset["id"]) return;
      event.preventDefault();
      const box = row.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      row.classList.toggle("drop-after", after);
      row.classList.toggle("drop-before", !after);
    });
    row.addEventListener("dragleave", () => row.classList.remove("drop-before", "drop-after"));
    row.addEventListener("drop", (event) => {
      if (!this.dragging || this.dragging.scope !== scope) return;
      event.preventDefault();
      const list = [...(this.lists[scope] ?? [])];
      const from = list.findIndex((item) => item.id === this.dragging!.id);
      if (from < 0) return;
      const [moved] = list.splice(from, 1);
      let to = list.findIndex((item) => item.id === row.dataset["id"]);
      if (to < 0) return;
      if (row.classList.contains("drop-after")) to += 1;
      list.splice(to, 0, moved);
      this.lists[scope] = list;
      this.save();
      this.render();
    });
  }

  // ── changes ───────────────────────────────────────────────────────────────

  private add(scope: string, text: string) {
    const item: ChecklistItem = {
      id: crypto.randomUUID(),
      text,
      done: false,
      created: Date.now(),
      // A colour filter in force colours the new to-do, so it does not vanish.
      ...(this.view.color ? { color: this.view.color } : {})
    };
    this.lists[scope] = [...(this.lists[scope] ?? []), item];
    this.save();
  }

  private update(scope: string, id: string, patch: Partial<ChecklistItem>) {
    this.lists[scope] = (this.lists[scope] ?? []).map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, ...patch };
      // An emptied field is left off rather than stored as undefined.
      for (const key of ["color", "due"] as const) if (next[key] === undefined) delete next[key];
      return next;
    });
    this.save();
    this.render();
  }

  private remove(scope: string, id: string) {
    this.lists[scope] = (this.lists[scope] ?? []).filter((item) => item.id !== id);
    if (!this.lists[scope].length) delete this.lists[scope];
    this.save();
    this.render();
  }

  private save() {
    writeJson(STORE_KEY, this.lists);
  }

  private saveView() {
    writeJson(UI_KEY, this.view);
  }
}
