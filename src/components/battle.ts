/**
 * Build battle, the screen side: the dialog that starts one (what to build,
 * model A, model B) and the bar over the two side-by-side chats that shows
 * each side's progress and lets the user keep a winner or discard both.
 * main.ts does the work: copies of the project (battle.rs), two chats in
 * split view, the same prompt sent to both.
 */

import { icon } from "./icons";
import "./battle.css";

export interface BattleModel {
  provider: string;
  model: string;
  label: string;
}

export type BattleSide = "a" | "b";

/** The dialog: a prompt and two model pickers. `onStart` gets them once valid. */
export function openBattleDialog(
  models: BattleModel[],
  current: { provider: string; model: string } | null,
  onStart: (prompt: string, a: BattleModel, b: BattleModel) => void
): void {
  if (document.querySelector(".battle-overlay")) return;
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay battle-overlay";
  const card = document.createElement("div");
  card.className = "battle-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "battle-title");

  const head = document.createElement("div");
  head.className = "battle-head";
  const badge = document.createElement("span");
  badge.className = "battle-badge";
  badge.appendChild(icon("swords", 18));
  const titles = document.createElement("div");
  const title = document.createElement("h2");
  title.id = "battle-title";
  title.textContent = "Build battle";
  const sub = document.createElement("p");
  sub.textContent = "Two AIs build the same thing at once, each in its own copy of your project. Keep the one you like.";
  titles.append(title, sub);
  head.append(badge, titles);

  const prompt = document.createElement("textarea");
  prompt.className = "battle-prompt";
  prompt.rows = 3;
  prompt.placeholder = "Make a landing page for my taho shop with a GCash order button";
  prompt.setAttribute("aria-label", "What should both AIs build?");
  const error = document.createElement("div");
  error.className = "battle-error";
  error.hidden = true;

  const index = (selection: { provider: string; model: string } | null) =>
    selection ? models.findIndex((m) => m.provider === selection.provider && m.model === selection.model) : -1;
  const first = Math.max(0, index(current));
  const second = models.findIndex((_, i) => i !== first);
  const picker = (side: BattleSide, chosen: number) => {
    const wrap = document.createElement("label");
    wrap.className = `battle-pick battle-pick-${side}`;
    const tag = document.createElement("span");
    tag.className = "battle-side-tag";
    tag.textContent = side.toUpperCase();
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Model ${side.toUpperCase()}`);
    models.forEach((m, i) => {
      const option = document.createElement("option");
      option.value = String(i);
      option.textContent = m.label;
      option.selected = i === chosen;
      select.appendChild(option);
    });
    wrap.append(tag, select);
    return { wrap, select };
  };
  const pickA = picker("a", first);
  const pickB = picker("b", second < 0 ? first : second);
  const versus = document.createElement("span");
  versus.className = "battle-vs";
  versus.textContent = "vs";
  const picks = document.createElement("div");
  picks.className = "battle-picks";
  picks.append(pickA.wrap, versus, pickB.wrap);

  const actions = document.createElement("div");
  actions.className = "battle-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "battle-btn";
  cancel.textContent = "Cancel";
  const start = document.createElement("button");
  start.type = "button";
  start.className = "battle-btn battle-btn-go";
  start.append(icon("swords", 14), Object.assign(document.createElement("span"), { textContent: "Start battle" }));
  actions.append(cancel, start);

  card.append(head, prompt, error, picks, actions);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  prompt.focus();

  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) close();
  });
  cancel.addEventListener("click", close);
  const showError = (text: string) => {
    error.textContent = text;
    error.hidden = false;
  };
  prompt.addEventListener("input", () => (error.hidden = true));
  start.addEventListener("click", () => {
    const text = prompt.value.trim();
    if (!text) return showError("Write what both AIs should build first.");
    const a = models[Number(pickA.select.value)];
    const b = models[Number(pickB.select.value)];
    if (!a || !b) return showError("Pick a model for each side.");
    close();
    onStart(text, a, b);
  });
  prompt.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) start.click();
  });
}

/** The bar over the two chats: each side's state, its page, and Keep A / Keep B / Discard. */
export class BattleBar {
  node: HTMLElement;
  private sides: Record<BattleSide, HTMLElement>;
  private buttons: HTMLButtonElement[] = [];

  constructor(
    labels: Record<BattleSide, string>,
    handlers: { keep: (side: BattleSide) => void; discard: () => void; preview: (side: BattleSide) => void }
  ) {
    this.node = document.createElement("div");
    this.node.className = "battle-bar";
    this.node.setAttribute("role", "status");
    const mark = document.createElement("span");
    mark.className = "battle-bar-mark";
    mark.appendChild(icon("swords", 14));
    const side = (key: BattleSide) => {
      const chip = document.createElement("span");
      chip.className = `battle-chip battle-chip-${key}`;
      chip.dataset["state"] = "running";
      chip.title = labels[key];
      const tag = document.createElement("b");
      tag.textContent = key.toUpperCase();
      const name = document.createElement("span");
      name.className = "battle-chip-name";
      name.textContent = labels[key];
      const state = document.createElement("span");
      state.className = "battle-chip-state";
      state.textContent = "building…";
      chip.append(tag, name, state);
      return chip;
    };
    this.sides = { a: side("a"), b: side("b") };
    const button = (text: string, kind: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `battle-bar-btn ${kind}`;
      b.textContent = text;
      b.addEventListener("click", run);
      this.buttons.push(b);
      return b;
    };
    const preview = (key: BattleSide) => {
      const b = button("", "preview", () => handlers.preview(key));
      b.appendChild(icon("eye", 14));
      b.title = `See ${key.toUpperCase()}'s page`;
      b.setAttribute("aria-label", `See ${key.toUpperCase()}'s page`);
      return b;
    };
    this.node.append(
      mark,
      this.sides.a,
      preview("a"),
      Object.assign(document.createElement("span"), { className: "battle-vs", textContent: "vs" }),
      this.sides.b,
      preview("b"),
      button("Keep A", "keep", () => handlers.keep("a")),
      button("Keep B", "keep", () => handlers.keep("b")),
      button("Discard", "discard", () => handlers.discard())
    );
  }

  /** A side's run ended: done, stopped or failed. */
  finish(side: BattleSide, outcome: "done" | "stopped" | "error") {
    const chip = this.sides[side];
    chip.dataset["state"] = outcome;
    (chip.querySelector(".battle-chip-state") as HTMLElement).textContent =
      outcome === "done" ? "done ✓" : outcome === "stopped" ? "stopped" : "error";
  }

  /** While keeping or discarding: the buttons wait. */
  setBusy(busy: boolean) {
    for (const button of this.buttons) button.disabled = busy;
    this.node.classList.toggle("busy", busy);
  }
}
