import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/nunito/index.css";

/**
 * The text style: which typeface the whole app's text uses. It swaps
 * --font-ui (tokens.css) on <html>; code keeps --font-code. Every face is
 * bundled or already on the computer, so it works offline. Kept per machine
 * (localStorage), like the theme colour. Picked in the header's Appearance
 * popover or in Settings > General.
 */

const KEY = "textStyle";

export const TEXT_STYLES: Array<[id: string, name: string, stack: string]> = [
  ["serif", "Serif", '"Source Serif 4 Variable", Georgia, Cambria, "Times New Roman", serif'],
  ["sans", "Sans", '"Inter Variable", "Segoe UI", system-ui, sans-serif'],
  ["rounded", "Rounded", '"Nunito Variable", "Segoe UI", system-ui, sans-serif'],
  ["system", "System", 'system-ui, -apple-system, "Segoe UI", Ubuntu, Cantarell, sans-serif'],
  ["classic", "Classic", '"Libre Caslon Text", Georgia, serif'],
  ["mono", "Mono", 'ui-monospace, "Cascadia Code", Consolas, "SF Mono", Menlo, "DejaVu Sans Mono", monospace']
];

const DEFAULT = "system";

function load(): string {
  try {
    const saved = localStorage.getItem(KEY);
    return TEXT_STYLES.some(([id]) => id === saved) ? saved! : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

let current = load();

export function textStyle(): string {
  return current;
}

/** Paint the saved style; the default leaves tokens.css in charge. */
export function applyTextStyle(): void {
  const root = document.documentElement;
  const stack = TEXT_STYLES.find(([id]) => id === current)?.[2];
  if (current === DEFAULT || !stack) root.style.removeProperty("--font-ui");
  else root.style.setProperty("--font-ui", stack);
}

export function setTextStyle(id: string): void {
  if (!TEXT_STYLES.some(([known]) => known === id)) return;
  current = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* blocked storage: the style still holds for this run */
  }
  applyTextStyle();
  document.dispatchEvent(new CustomEvent("text-style-change"));
}

/**
 * The choices as a grid of "Aa" tiles, each drawn in its own face. Two
 * pickers (popover and Settings) stay in step through the change event.
 */
export function buildTextStylePicker(): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "text-styles";
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "Text style");
  const buttons: Array<[string, HTMLButtonElement]> = [];
  const mark = () => {
    for (const [id, button] of buttons) {
      button.classList.toggle("active", id === current);
      button.setAttribute("aria-checked", id === current ? "true" : "false");
    }
  };
  for (const [id, name, stack] of TEXT_STYLES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "text-style";
    button.setAttribute("role", "radio");
    button.style.fontFamily = stack;
    const sample = document.createElement("span");
    sample.className = "text-style-sample";
    sample.textContent = "Aa";
    const label = document.createElement("span");
    label.className = "text-style-name";
    label.textContent = name;
    button.append(sample, label);
    button.addEventListener("click", () => setTextStyle(id));
    buttons.push([id, button]);
    grid.appendChild(button);
  }
  mark();
  document.addEventListener("text-style-change", mark);
  return grid;
}

applyTextStyle();
