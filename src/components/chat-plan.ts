/**
 * The run's checklist (`update_plan`, src-tauri/src/plan.rs): one block per
 * reply, written where the plan was first made and updated in place, so the
 * user sees which step the AI is on instead of a wall of tool rows.
 */

import { icon } from "./icons";

export type PlanStatus = "pending" | "in_progress" | "done" | "skipped";

export interface PlanItem {
  text: string;
  status: PlanStatus;
}

const STATUS_WORDS: Record<string, PlanStatus> = {
  pending: "pending",
  todo: "pending",
  not_started: "pending",
  in_progress: "in_progress",
  active: "in_progress",
  doing: "in_progress",
  working: "in_progress",
  done: "done",
  completed: "done",
  complete: "done",
  finished: "done",
  skipped: "skipped",
  skip: "skipped",
  dropped: "skipped",
  cancelled: "skipped",
  canceled: "skipped"
};

export function planItemsFrom(args: unknown): PlanItem[] | null {
  let raw: unknown = (args as { items?: unknown } | null)?.items;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return null;
  const items: PlanItem[] = [];
  for (const entry of raw) {
    const record = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : null;
    const field = record === null ? undefined : "text" in record ? record["text"] : record["step"];
    let text = (typeof entry === "string" ? entry : typeof field === "string" ? field : "")
      .split(/\s+/)
      .filter(Boolean)
      .join(" ");
    if ([...text].length > 200) text = [...text].slice(0, 199).join("") + "…";
    const word = String(typeof entry === "string" ? "pending" : typeof record?.["status"] === "string" ? record["status"] : "pending")
      .trim()
      .toLowerCase()
      .replace(/[ -]/g, "_");
    const status = STATUS_WORDS[word];
    if (!text || !status) return null;
    items.push({ text, status });
  }
  return items;
}

/** Draw (or redraw) the checklist into its block. */
export function paintPlan(block: HTMLElement, items: PlanItem[], live: boolean) {
  // The count names the ticked steps only; a skipped step is counted apart.
  const done = items.filter((item) => item.status === "done").length;
  const skipped = items.filter((item) => item.status === "skipped").length;
  block.classList.toggle("plan-complete", done + skipped === items.length && items.length > 0);
  // The bar under the title fills with the steps that are closed (app.css).
  block.style.setProperty("--plan-progress", `${items.length ? ((done + skipped) / items.length) * 100 : 0}%`);
  let head = block.querySelector<HTMLElement>(".plan-head");
  if (!head) {
    head = document.createElement("div");
    head.className = "plan-head";
    const title = document.createElement("span");
    title.className = "plan-title";
    title.append(icon("list", 13), document.createTextNode("Plan"));
    const count = document.createElement("span");
    count.className = "plan-count";
    head.append(title, count);
    block.appendChild(head);
  }
  head.querySelector<HTMLElement>(".plan-count")!.textContent =
    `${done} of ${items.length} done` + (skipped > 0 ? ` · ${skipped} skipped` : "");

  const list = document.createElement("ol");
  list.className = "plan-list";
  for (const item of items) {
    const row = document.createElement("li");
    // A step still in progress once the run has ended is shown as waiting:
    // nothing is working on it any more.
    const status = !live && item.status === "in_progress" ? "pending" : item.status;
    row.className = `plan-item is-${status.replace("_", "-")}`;
    const mark = document.createElement("span");
    mark.className = "plan-mark";
    mark.setAttribute("aria-hidden", "true");
    if (status === "done") mark.appendChild(icon("check", 13));
    else if (status === "in_progress") mark.appendChild(icon("arrowRight", 13));
    else if (status === "skipped") mark.appendChild(icon("x", 11));
    const words = document.createElement("span");
    words.className = "plan-text";
    words.textContent = item.text;
    row.title =
      status === "done" ? "Done" : status === "skipped" ? "Skipped" : status === "in_progress" ? "Working on it" : "Not started";
    row.append(mark, words);
    list.appendChild(row);
  }
  const previous = block.querySelector(".plan-list");
  if (previous) previous.replaceWith(list);
  else block.appendChild(list);
}
