import "./zoom.css";

/**
 * Reading zoom for the conversation. The transcript is scaled with the CSS
 * `zoom` property (set from `--chat-zoom`), so a client can make replies
 * bigger or smaller - text, code blocks, tables and images together - while
 * the composer and controls keep their size. The level is global (every chat
 * shares it) and remembered between launches.
 *
 * Two ways to change it, the way any app does: Ctrl and the + / - / 0 keys,
 * and Ctrl with the mouse wheel over the conversation. The corner pill stays
 * hidden and only flashes the new level for a moment after a change.
 */

const KEY = "chatZoom";
const MIN = 0.6;
const MAX = 2.0;
const STEP = 0.1;

let level = 1;
let pill: HTMLElement | null = null;
let label: HTMLButtonElement | null = null;
let hideTimer = 0;

function clamp(value: number): number {
  return Math.min(MAX, Math.max(MIN, Math.round(value * 100) / 100));
}

function load(): number {
  try {
    const saved = Number(localStorage.getItem(KEY));
    if (Number.isFinite(saved) && saved > 0) return clamp(saved);
  } catch {
    /* private mode or blocked storage: the default is fine */
  }
  return 1;
}

function apply(next: number, flash: boolean) {
  level = clamp(next);
  document.documentElement.style.setProperty("--chat-zoom", String(level));
  try {
    localStorage.setItem(KEY, String(level));
  } catch {
    /* nothing to do: the level still holds for this run */
  }
  if (label) label.textContent = `${Math.round(level * 100)}%`;
  if (pill && flash) {
    pill.classList.add("show");
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => pill?.classList.remove("show"), 1400);
  }
}

export function chatZoom(): number {
  return level;
}

export function setChatZoom(value: number) {
  apply(value, false);
}

function zoomIn() {
  apply(level + STEP, true);
}
function zoomOut() {
  apply(level - STEP, true);
}
function reset() {
  apply(1, true);
}

function buildPill(host: HTMLElement) {
  pill = document.createElement("div");
  pill.className = "chat-zoom";
  const makeButton = (text: string, title: string, run: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-zoom-btn";
    button.textContent = text;
    button.title = title;
    button.addEventListener("click", run);
    return button;
  };
  label = document.createElement("button");
  label.className = "chat-zoom-level";
  label.type = "button";
  label.title = "Reset zoom (Ctrl+0)";
  label.addEventListener("click", reset);
  pill.append(
    makeButton("−", "Zoom out (Ctrl+-)", zoomOut),
    label,
    makeButton("+", "Zoom in (Ctrl++)", zoomIn)
  );
  host.appendChild(pill);
}

/**
 * Turn on reading zoom. `host` is the chat column; the pill sits in its
 * corner. Call once after the column is on the page.
 */
export function installZoom(host: HTMLElement) {
  level = load();
  buildPill(host);
  apply(level, false);

  window.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      zoomIn();
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomOut();
    } else if (event.key === "0") {
      event.preventDefault();
      reset();
    }
  });

  // Ctrl and the wheel over the conversation: zoom instead of the page's own
  // pinch-zoom. Passive is off so the default zoom can be prevented.
  window.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      if (!(event.target instanceof Element) || !event.target.closest(".transcript")) return;
      event.preventDefault();
      if (event.deltaY < 0) zoomIn();
      else if (event.deltaY > 0) zoomOut();
    },
    { passive: false }
  );
}
