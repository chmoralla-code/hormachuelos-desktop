import "./picker-style.css";

/**
 * The model picker's look: six layouts of the same menu, picked in the
 * header's Appearance popover or in Settings > General. Only the drawing
 * changes (picker-style.css keys on data-picker-style on <html>); every row,
 * switch, search and shortcut works the same in each. Kept per machine, like
 * the text style. Each choice shows a small picture of its layout, drawn in
 * the app's own colours so it matches the look in force.
 */

const KEY = "pickerStyle";

// ---- The pictures: a 120x76 miniature workspace showing each layout cleanly ----

const rect = (x: number, y: number, w: number, h: number, cls: string, r = 1) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" class="${cls}"/>`;
const logo = (x: number, y: number, n: number, r = 1.4) =>
  `<circle cx="${x}" cy="${y}" r="${r}" class="pv-l${n}"/>`;
const text = (x: number, y: number, w: number, strong = false) =>
  rect(x, y - 0.7, w, 1.4, strong ? "pv-strong" : "pv-line", 0.7);
const rule = (x: number, y: number, w: number, h = 0.45) => rect(x, y, w, h, "pv-rule", 0);

/** A model row: optional accent indicator, maker mark, name, and active check. */
const row = (x: number, y: number, w: number, n: number, active = false, withLogo = true, check = false) =>
  (active ? rect(x - 1.5, y - 2.3, w + 3, 4.6, "pv-soft", 1.4) : "") +
  (withLogo ? logo(x + 1.5, y, n, 1.25) + text(x + 4.4, y, w * 0.52, active) : text(x, y, w * 0.56, active)) +
  (active && check
    ? `<path d="M${x + w - 2.2} ${y - 0.1}l1 1 2-2.1" class="pv-check"/>`
    : "");

const heat = (x: number, y: number, w: number, h: number, gradId: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="url(#${gradId})"/>`;

/** Subtle app backdrop: slim sidebar with hairline border, quiet chat skeleton, and composer pill. */
const app = () =>
  rect(0, 0, 120, 76, "pv-app", 0) +
  rect(0, 0, 21, 76, "pv-side", 0) +
  rule(21, 0, 0.45, 76) +
  text(4, 8, 12) +
  text(4, 13, 9) +
  text(4, 18, 11) +
  text(34, 14, 42) +
  text(34, 19, 32) +
  rect(29, 65.5, 74, 7.2, "pv-composer", 3) +
  logo(33.5, 69.1, 4, 1.2) +
  text(36.5, 69.1, 11);

function artFor(id: string, gradId: string): string {
  switch (id) {
    case "classic":
      return (
        app() +
        rect(30, 5, 50, 58, "pv-panel", 3.2) +
        rect(33.5, 8.2, 43, 4.6, "pv-fill", 1.6) +
        rule(30, 15, 50) +
        logo(35.5, 18.8, 1, 1.05) +
        text(38, 18.8, 11) +
        row(37, 23.5, 37, 1, false, false) +
        rect(35.5, 26.7, 1, 2.8, "pv-chip-on", 0.5) +
        row(37, 28.1, 37, 1, true, false, true) +
        row(37, 32.7, 37, 1, false, false) +
        logo(35.5, 37.8, 2, 1.05) +
        text(38, 37.8, 13) +
        row(37, 42.4, 37, 2, false, false) +
        rect(30.4, 48.2, 49.2, 14.4, "pv-dock", 2.8) +
        rule(30, 48.2, 50) +
        text(34, 52.2, 19, true) +
        heat(34, 55.4, 42, 2.1, gradId) +
        text(34, 59.8, 28)
      );
    case "split":
      // Mark rail | search over the models | Reasoning levels, Standard/Fast bar below.
      return (
        app() +
        rect(22, 5, 86, 58, "pv-panel", 3.2) +
        rect(22.4, 5.4, 9, 51, "pv-dock", 0) +
        rule(31.4, 5.4, 0.45, 51) +
        logo(26.9, 10.5, 1, 1.3) +
        logo(26.9, 16.5, 2, 1.3) +
        rect(30.3, 15, 1, 3, "pv-chip-on", 0.5) +
        logo(26.9, 22.5, 3, 1.3) +
        logo(26.9, 28.5, 4, 1.3) +
        text(34.5, 9.6, 20) +
        rule(34.5, 12.2, 42) +
        row(35.5, 17.6, 40, 2) +
        row(35.5, 22.6, 40, 2, true, true, true) +
        row(35.5, 27.6, 40, 2) +
        row(35.5, 32.6, 40, 2) +
        row(35.5, 37.6, 40, 2) +
        rule(79.6, 5.4, 0.45, 51) +
        text(82.5, 9.6, 12, true) +
        text(83, 17.6, 10) +
        text(83, 22.6, 12) +
        text(83, 27.6, 9, true) +
        `<path d="M101.5 27.5l1 1 2-2.1" class="pv-check"/>` +
        text(83, 32.6, 13) +
        rule(22, 56.4, 86) +
        rect(25, 58, 18, 3.6, "pv-fill", 1.6) +
        rect(25.6, 58.5, 8, 2.6, "pv-soft", 1.2)
      );
    case "gallery":
      return (
        app() +
        rect(19, 4, 86, 59, "pv-panel", 3.2) +
        rect(22.5, 7, 79, 4.4, "pv-fill", 1.5) +
        rule(19, 13.5, 86) +
        [22.5, 49.5, 76.5]
          .map(
            (x, i) =>
              rect(x, 16, 25, 14.5, i === 1 ? "pv-tile-on" : "pv-tile", 2.2) +
              rect(x + 2.4, 18.4, 5.2, 5.2, "pv-fill", 1.3) +
              logo(x + 5, 21, i + 1, 1.45) +
              text(x + 9.4, 20.2, 11.5, i === 1) +
              text(x + 9.4, 23.4, 7.5) +
              (i === 1 ? `<path d="M${x + 20.6} 18.8l0.9 0.9 1.7-1.8" class="pv-check"/>` : "")
          )
          .join("") +
        [22.5, 49.5, 76.5]
          .map(
            (x, i) =>
              rect(x, 33, 25, 14.5, "pv-tile", 2.2) +
              rect(x + 2.4, 35.4, 5.2, 5.2, "pv-fill", 1.3) +
              logo(x + 5, 38, ((i + 1) % 4) + 1, 1.45) +
              text(x + 9.4, 37.2, 11) +
              text(x + 9.4, 40.4, 7)
          )
          .join("") +
        rect(19.4, 50.2, 85.2, 12.4, "pv-dock", 2.8) +
        rule(19, 50.2, 86) +
        text(23, 54, 20, true) +
        heat(23, 57.4, 78, 2.1, gradId)
      );
    case "spotlight":
      return (
        app() +
        rect(0, 0, 120, 76, "pv-dim", 0) +
        rect(12, 8, 96, 54, "pv-panel", 3.5) +
        text(18, 13.5, 28, true) +
        rule(12, 18, 96) +
        row(17, 23, 46, 1) +
        row(17, 28.5, 46, 1, true, true, false) +
        row(17, 34, 46, 2) +
        row(17, 39.5, 46, 3) +
        row(17, 45, 46, 4) +
        [23, 28.5, 34, 39.5, 45].map((y) => rect(59.5, y - 1.3, 5.4, 2.6, "pv-key", 0.9)).join("") +
        rule(12, 55, 56.5) +
        text(17, 58.4, 24) +
        rect(68.5, 18.4, 39.1, 43.2, "pv-dock", 0) +
        rule(68.5, 18, 0.45, 44) +
        rect(73, 22, 9.5, 9.5, "pv-fill", 2.4) +
        logo(77.75, 26.75, 1, 2.4) +
        text(73, 35.5, 22, true) +
        rect(73, 38.2, 13, 3, "pv-fill", 1.5) +
        heat(73, 44.5, 30, 2.2, gradId) +
        text(73, 50.8, 26) +
        text(73, 54.8, 19)
      );
    case "drawer":
      return (
        app() +
        rect(0, 0, 72, 76, "pv-dim", 0) +
        rect(72, 0, 48, 76, "pv-panel", 0) +
        text(77, 6.2, 18, true) +
        rule(72, 10, 48) +
        rect(76, 12.8, 40, 13.5, "pv-card", 2.4) +
        logo(79.8, 17, 1, 1.5) +
        text(83, 17, 18, true) +
        heat(79, 21.2, 34, 2, gradId) +
        rect(76, 29, 40, 4.4, "pv-fill", 1.5) +
        [76, 85.5, 95, 104.5]
          .map((x, i) => rect(x, 35.6, 8.2, 3.4, i === 0 ? "pv-chip-on" : "pv-chip", 1.7))
          .join("") +
        row(78, 43.2, 35, 1) +
        row(78, 48.2, 35, 1, true, true, true) +
        row(78, 53.2, 35, 2) +
        row(78, 58.2, 35, 2) +
        row(78, 63.2, 35, 3) +
        row(78, 68.2, 35, 4)
      );
    case "minimal":
    default:
      return (
        app() +
        rect(36, 9, 44, 54, "pv-panel", 2.8) +
        text(40.5, 14, 15) +
        rule(36, 17.6, 44) +
        row(40.5, 22.4, 35, 1) +
        row(40.5, 27.4, 35, 1) +
        row(40.5, 32.4, 35, 2, true, true, true) +
        row(40.5, 37.4, 35, 2) +
        row(40.5, 42.4, 35, 3) +
        row(40.5, 47.4, 35, 4) +
        rule(36, 51.6, 44) +
        text(40.5, 55.4, 17, true) +
        heat(40.5, 58.8, 35, 1.6, gradId)
      );
  }
}

let gradientSeq = 0;

function makeHeatDefs(gradId: string): string {
  return (
    `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0">` +
    `<stop offset="0" stop-color="#60a5fa"/><stop offset=".5" stop-color="#a78bfa"/>` +
    `<stop offset=".78" stop-color="#f472b6"/><stop offset="1" stop-color="#f97316"/>` +
    `</linearGradient></defs>`
  );
}

/** [id, name, hint] */
export const PICKER_STYLES: Array<[id: string, name: string, hint: string]> = [
  ["classic", "Classic", "Compact grouped menu with docked controls below"],
  ["split", "Split", "Maker marks on a rail, models, and reasoning side by side"],
  ["gallery", "Gallery", "Visual card grid with maker badges and specs"],
  ["spotlight", "Spotlight", "Centered command palette with live detail inspector"],
  ["drawer", "Drawer", "Full-height side sheet with pinned active model card"],
  ["minimal", "Minimal", "Whisper-quiet flat list with zero visual clutter"]
];

const DEFAULT = "split";

function load(): string {
  try {
    const saved = localStorage.getItem(KEY);
    return PICKER_STYLES.some(([id]) => id === saved) ? saved! : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

let current = load();

export function applyPickerStyle(): void {
  document.documentElement.dataset["pickerStyle"] = current;
}

export function setPickerStyle(id: string): void {
  if (!PICKER_STYLES.some(([known]) => known === id)) return;
  current = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* blocked storage: the look still holds for this run */
  }
  applyPickerStyle();
  document.dispatchEvent(new CustomEvent("picker-style-change"));
}

const CHECK_SVG =
  `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2 5 8.6 9.5 3.6"/></svg>`;

/**
 * The six looks as picture tiles; every open picker stays in step. `onPick`
 * runs after a tile is chosen (Appearance opens the real menu with it).
 */
export function buildPickerStylePicker(onPick?: (id: string) => void): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "picker-styles";
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "Model picker style");
  const buttons: Array<[string, HTMLButtonElement]> = [];
  const mark = () => {
    for (const [id, button] of buttons) {
      const active = id === current;
      button.classList.toggle("active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
      button.tabIndex = active ? 0 : -1;
    }
  };
  for (const [id, name, hint] of PICKER_STYLES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "picker-style";
    button.setAttribute("role", "radio");
    button.title = `${name} — ${hint}`;

    const preview = document.createElement("span");
    preview.className = "picker-style-preview";
    const gradId = `pv-heat-${++gradientSeq}`;
    preview.innerHTML =
      `<svg class="picker-style-art" viewBox="0 0 120 76" aria-hidden="true">${makeHeatDefs(gradId)}${artFor(id, gradId)}</svg>` +
      `<span class="picker-style-check" aria-hidden="true">${CHECK_SVG}</span>`;

    const label = document.createElement("span");
    label.className = "picker-style-text";
    const title = document.createElement("span");
    title.className = "picker-style-name";
    title.textContent = name;
    const note = document.createElement("span");
    note.className = "picker-style-hint";
    note.textContent = hint;
    label.append(title, note);

    button.append(preview, label);
    button.addEventListener("click", () => {
      setPickerStyle(id);
      onPick?.(id);
    });
    buttons.push([id, button]);
    grid.appendChild(button);
  }
  grid.addEventListener("keydown", (event) => {
    const idx = buttons.findIndex(([, btn]) => btn === document.activeElement);
    if (idx < 0) return;
    let next = idx;
    if (event.key === "ArrowRight") next = (idx + 1) % buttons.length;
    else if (event.key === "ArrowLeft") next = (idx - 1 + buttons.length) % buttons.length;
    else if (event.key === "ArrowDown") next = (idx + 3) % buttons.length;
    else if (event.key === "ArrowUp") next = (idx - 3 + buttons.length) % buttons.length;
    else return;
    event.preventDefault();
    const [nextId, nextBtn] = buttons[next];
    setPickerStyle(nextId);
    nextBtn.focus();
  });
  mark();
  document.addEventListener("picker-style-change", mark);
  return grid;
}

applyPickerStyle();
