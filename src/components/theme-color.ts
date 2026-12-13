import "./theme-color.css";
import { icon } from "./icons";
import { api } from "../ipc";
import { buildTextStylePicker } from "./text-style";
import { buildPickerStylePicker } from "./picker-style";

/**
 * The theme colour: one colour the client picks, and the whole app takes it on.
 *
 * Buttons, links and highlights wear the colour itself (--accent and its two
 * companions), and the surfaces - page, sidebar, bubbles, code, borders - take
 * a soft tint of it, so it reads as a theme rather than a few coloured
 * buttons. The tint is mixed in JS from the look's own tokens (read live from
 * tokens.css, so the two never drift) and set inline on <html>; text is never
 * tinted, so contrast stays where the look put it. An accent too faint to read
 * against the page is darkened (light) or lightened (gray, dark) until it is.
 *
 * The colour is kept per machine (localStorage). No colour means the stock look.
 * It is picked in the header's Appearance popover or in Settings > General:
 * a saturation/brightness square and a hue bar to drag, presets, and a hex box.
 */

const KEY = "themeColor";

/** The stock accent: what Reset returns to, and where a fresh picker starts. */
const DEFAULT = "#0f9d76";

/** What the picker shows with no colour picked: Gray's own accent is what black gives it. */
function stockColor(): string {
  return document.documentElement.dataset["theme"] === "gray" ? "#000000" : DEFAULT;
}

export const PRESETS: Array<[name: string, hex: string]> = [
  ["Emerald", "#0f9d76"],
  ["Teal", "#0d9488"],
  ["Sky", "#0284c7"],
  ["Blue", "#2563eb"],
  ["Indigo", "#4f46e5"],
  ["Violet", "#7c3aed"],
  ["Pink", "#db2777"],
  ["Red", "#dc2626"],
  ["Orange", "#ea580c"],
  ["Amber", "#d97706"],
  ["Slate", "#475569"]
];

/** How much of the colour each surface takes, in the light and the dark look. */
const TINTS: Record<string, [light: number, dark: number]> = {
  bg: [0.025, 0.04],
  "bg-elevated": [0.02, 0.05],
  "bg-sidebar": [0.06, 0.05],
  "bg-sidebar-hover": [0.12, 0.12],
  "bg-composer": [0.02, 0.05],
  "bg-bubble-user": [0.09, 0.11],
  "bg-tool": [0.05, 0.05],
  "bg-code": [0.05, 0.03],
  "bg-modal": [0.02, 0.05],
  // Outlines take only a hint of the colour: at 0.18 a white pick lifted every
  // hairline from #26262c to #4d4d52, a bright line the 1px width could not soften.
  border: [0.08, 0.07]
};
const ACCENT_TOKENS = ["accent", "accent-strong", "accent-soft", "on-accent"];

type Rgb = [number, number, number];

let color: string | null = load();
let committed: () => void = () => {};
let lastPaneTheme = "";

function load(): string | null {
  try {
    return normalHex(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

function store(value: string | null) {
  try {
    if (value) localStorage.setItem(KEY, value);
    else localStorage.removeItem(KEY);
  } catch {
    /* blocked storage: the colour still holds for this run */
  }
}

// ── colour maths ─────────────────────────────────────────────────────────────

function normalHex(value: string | null | undefined): string | null {
  const text = (value ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(text)) {
    return `#${text.split("").map((part) => part + part).join("").toLowerCase()}`;
  }
  return /^[0-9a-f]{6}$/i.test(text) ? `#${text.toLowerCase()}` : null;
}

function toRgb(hex: string): Rgb {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return [0, 1, 2].map((index) => from[index]! + (to[index]! - from[index]!) * amount) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** The label colour for an accent fill: white while it reads (3:1), else near-black. */
function onAccent(fill: Rgb): string {
  return contrast([255, 255, 255], fill) >= 3 ? "#ffffff" : "#111111";
}

/** hsv: h 0-360, s and v 0-1. */
function hsvToRgb(h: number, s: number, v: number): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return [f(5), f(3), f(1)];
}

function rgbToHsv([r, g, b]: Rgb): [number, number, number] {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const delta = max - Math.min(red, green, blue);
  let h = 0;
  if (delta) {
    if (max === red) h = ((green - blue) / delta) % 6;
    else if (max === green) h = (blue - red) / delta + 2;
    else h = (red - green) / delta + 4;
  }
  return [(h * 60 + 360) % 360, max ? delta / max : 0, max];
}

/** A token's value as the look set it ("#rrggbb" only; anything else is skipped). */
function tokenRgb(styles: CSSStyleDeclaration, token: string): Rgb | null {
  const hex = normalHex(styles.getPropertyValue(`--${token}`));
  return hex ? toRgb(hex) : null;
}

// ── applying ─────────────────────────────────────────────────────────────────

/**
 * Paint the current colour onto the current look. Called again whenever the
 * look changes (light, gray, dark), since every tint is mixed from that
 * look's own tokens.
 */
export function applyThemeColor(): void {
  const root = document.documentElement;
  for (const token of [...Object.keys(TINTS), ...ACCENT_TOKENS]) root.style.removeProperty(`--${token}`);
  if (!color) {
    delete root.dataset["customColor"];
    paintTitleBar();
    return;
  }
  root.dataset["customColor"] = "1";

  const styles = getComputedStyle(root);
  const page = tokenRgb(styles, "bg") ?? [255, 255, 255];
  const dark = luminance(page) < 0.4;
  const picked = toRgb(color);

  const tinted: Array<[string, string]> = [];
  // The Dark look's page and sidebar stay pure black whatever the colour.
  const pureBlack = root.dataset["theme"] === "dark" ? ["bg", "bg-sidebar"] : [];
  for (const [token, [light, darkAmount]] of Object.entries(TINTS)) {
    if (pureBlack.includes(token)) continue;
    const base = tokenRgb(styles, token);
    if (base) tinted.push([token, toHex(mix(base, picked, dark ? darkAmount : light))]);
  }

  // Readable on the page: nudged toward black (light look) or white (dark)
  // until it stands out from the background.
  let accent = picked;
  for (let step = 0; step < 24 && contrast(accent, page) < 3; step++) {
    accent = mix(accent, dark ? [255, 255, 255] : [0, 0, 0], 0.08);
  }
  const [r, g, b] = accent.map(Math.round) as Rgb;
  tinted.push(
    ["accent", toHex(accent)],
    ["accent-strong", toHex(mix(accent, [0, 0, 0], 0.16))],
    ["accent-soft", `rgba(${r}, ${g}, ${b}, ${dark ? 0.16 : 0.1})`],
    // Labels on an accent fill: white, unless the colour is too pale to carry
    // it (white or yellow on the dark look keeps its brightness), then near-black.
    ["on-accent", onAccent(accent)]
  );
  for (const [token, value] of tinted) root.style.setProperty(`--${token}`, value);
  paintTitleBar();
}

/**
 * The window's title bar takes the header's colour (--bg) and text, so the
 * strip above the app blends in. Windows 11 only; elsewhere it does nothing.
 */
function paintTitleBar(): void {
  const styles = getComputedStyle(document.documentElement);
  const background = normalHex(styles.getPropertyValue("--bg"));
  if (!background) return;
  const dark = luminance(toRgb(background)) < 0.4;
  const text = normalHex(styles.getPropertyValue("--text"));
  if (text) {
    void api.paintTitleBar(background, text, dark).catch(() => {});
  }
  const paneKey = `${background}:${dark ? 1 : 0}`;
  if (paneKey !== lastPaneTheme) {
    lastPaneTheme = paneKey;
    void api.paneBrowserTheme(background, dark).catch(() => {});
  }
}

/** The picked colour, or null for the stock look. */
export function themeColor(): string | null {
  return color;
}

/**
 * Set (or clear, with null) the colour. `commit` is the end of a drag or a
 * click: the colour is saved and the slower redraws run; mid-drag only paints.
 */
export function setThemeColor(value: string | null, commit: boolean): void {
  color = value ? normalHex(value) : null;
  applyThemeColor();
  if (commit) {
    store(color);
    committed();
    document.dispatchEvent(new CustomEvent("theme-color-change"));
  }
}

/** Run `onCommit` (e.g. a diagram redraw) whenever a new colour settles. */
export function installThemeColor(onCommit: () => void): void {
  committed = onCommit;
  applyThemeColor();
}

// ── the picker ───────────────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * A colour picker: drag the square for saturation and brightness, the bar for
 * hue; or take a preset, or type a hex. Every change paints live; the end of
 * a drag saves it. Two pickers (popover and Settings) stay in step.
 */
export function buildColorPicker(): HTMLElement {
  const wrap = el("div", "cp");
  const square = el("div", "cp-sv");
  const squareThumb = el("div", "cp-thumb");
  square.appendChild(squareThumb);
  square.tabIndex = 0;
  square.setAttribute("role", "slider");
  square.setAttribute("aria-label", "Colour saturation and brightness");
  const hueBar = el("div", "cp-hue");
  const hueThumb = el("div", "cp-thumb");
  hueBar.appendChild(hueThumb);
  hueBar.tabIndex = 0;
  hueBar.setAttribute("role", "slider");
  hueBar.setAttribute("aria-label", "Colour hue");
  hueBar.setAttribute("aria-valuemin", "0");
  hueBar.setAttribute("aria-valuemax", "360");

  const swatches = el("div", "cp-swatches");
  const presetButtons: HTMLButtonElement[] = [];
  for (const [name, hex] of PRESETS) {
    const swatch = el("button", "cp-swatch");
    swatch.type = "button";
    swatch.title = name;
    swatch.setAttribute("aria-label", `${name} theme colour`);
    swatch.style.background = hex;
    swatch.dataset["hex"] = hex;
    swatch.addEventListener("click", () => pick(hex, true));
    presetButtons.push(swatch);
    swatches.appendChild(swatch);
  }

  const footer = el("div", "cp-footer");
  const preview = el("span", "cp-preview");
  const hexInput = el("input", "cp-hex");
  hexInput.type = "text";
  hexInput.spellcheck = false;
  hexInput.maxLength = 7;
  hexInput.setAttribute("aria-label", "Theme colour as hex");
  const reset = el("button", "cp-reset", "Reset");
  reset.type = "button";
  reset.title = "Back to the default colour";
  footer.append(preview, hexInput, reset);
  wrap.append(square, hueBar, swatches, footer);

  let [h, s, v] = rgbToHsv(toRgb(color ?? stockColor()));
  let frame = 0;

  const paint = () => {
    const hex = toHex(hsvToRgb(h, s, v));
    square.style.setProperty("--cp-hue", `hsl(${Math.round(h)}, 100%, 50%)`);
    squareThumb.style.left = `${s * 100}%`;
    squareThumb.style.top = `${(1 - v) * 100}%`;
    squareThumb.style.background = hex;
    hueThumb.style.left = `${(h / 360) * 100}%`;
    hueThumb.style.background = `hsl(${Math.round(h)}, 100%, 50%)`;
    hueBar.setAttribute("aria-valuenow", String(Math.round(h)));
    preview.style.background = color ?? stockColor();
    if (document.activeElement !== hexInput) hexInput.value = (color ?? stockColor()).toUpperCase();
    for (const swatch of presetButtons) swatch.classList.toggle("active", swatch.dataset["hex"] === color);
    reset.disabled = color === null;
  };

  /** A colour from outside the drag (preset, hex, Reset, the other picker). */
  const pick = (hex: string | null, commit: boolean) => {
    setThemeColor(hex, commit);
    [h, s, v] = rgbToHsv(toRgb(color ?? stockColor()));
    paint();
  };

  /** A colour from the drag itself: painted on the next frame, saved on release. */
  const fromDrag = (commit: boolean) => {
    if (commit) {
      cancelAnimationFrame(frame);
      frame = 0;
      setThemeColor(toHex(hsvToRgb(h, s, v)), true);
      paint();
      return;
    }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      setThemeColor(toHex(hsvToRgb(h, s, v)), false);
      paint();
    });
  };

  const drag = (area: HTMLElement, read: (x: number, y: number) => void) => {
    const at = (event: PointerEvent) => {
      const box = area.getBoundingClientRect();
      read(
        Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
        Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))
      );
    };
    area.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      area.focus();
      area.setPointerCapture(event.pointerId);
      at(event);
      fromDrag(false);
    });
    area.addEventListener("pointermove", (event) => {
      if (!area.hasPointerCapture(event.pointerId)) return;
      at(event);
      fromDrag(false);
    });
    const end = (event: PointerEvent) => {
      if (!area.hasPointerCapture(event.pointerId)) return;
      area.releasePointerCapture(event.pointerId);
      fromDrag(true);
    };
    area.addEventListener("pointerup", end);
    area.addEventListener("pointercancel", end);
  };
  drag(square, (x, y) => {
    s = x;
    v = 1 - y;
  });
  drag(hueBar, (x) => {
    h = x * 360;
  });

  // Arrow keys move the thumbs too, a step at a time.
  square.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    if (event.key === "ArrowLeft") s = Math.max(0, s - step);
    else if (event.key === "ArrowRight") s = Math.min(1, s + step);
    else if (event.key === "ArrowUp") v = Math.min(1, v + step);
    else if (event.key === "ArrowDown") v = Math.max(0, v - step);
    else return;
    event.preventDefault();
    fromDrag(true);
  });
  hueBar.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 15 : 3;
    if (event.key === "ArrowLeft") h = (h - step + 360) % 360;
    else if (event.key === "ArrowRight") h = (h + step) % 360;
    else return;
    event.preventDefault();
    fromDrag(true);
  });

  hexInput.addEventListener("input", () => {
    const hex = normalHex(hexInput.value);
    if (hex && hexInput.value.replace("#", "").length === 6) pick(hex, true);
  });
  hexInput.addEventListener("blur", () => {
    hexInput.value = (color ?? stockColor()).toUpperCase();
  });
  hexInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") hexInput.blur();
  });
  reset.addEventListener("click", () => pick(null, true));

  // Another picker (or Reset elsewhere) changed the colour: follow it. A
  // picker that has left the page drops its listener.
  const follow = () => {
    if (!wrap.isConnected) {
      document.removeEventListener("theme-color-change", follow);
      return;
    }
    // This picker's own drag: its thumbs are already where the colour is. (Read
    // back from hex, black or grey would lose the hue and saturation it was
    // dragged with, and the thumb would jump.)
    if (toHex(hsvToRgb(h, s, v)) !== (color ?? stockColor())) {
      const [nextH, nextS, nextV] = rgbToHsv(toRgb(color ?? stockColor()));
      if (nextS > 0) h = nextH;
      s = nextS;
      v = nextV;
    }
    paint();
  };
  document.addEventListener("theme-color-change", follow);

  paint();
  return wrap;
}

// ── the header popover ───────────────────────────────────────────────────────

export type LookName = "light" | "gray" | "dark";

const LOOKS: Array<[LookName, string, string]> = [
  ["light", "Light", "sun"],
  ["gray", "Gray", "cloud"],
  ["dark", "Dark", "moon"]
];

let popover: HTMLElement | null = null;
let closeHandlers: (() => void) | null = null;

function closeAppearance() {
  popover?.remove();
  popover = null;
  closeHandlers?.();
  closeHandlers = null;
}

/**
 * The header button's popover: the look (Light, Gray, Dark), the text style
 * and the theme colour, in one place. A second click on the button closes it.
 */
export function toggleAppearance(
  anchor: HTMLElement,
  hooks: {
    look: () => LookName;
    setLook: (look: LookName) => void;
    /** A model picker style was picked: show the real menu in it, live. */
    previewPicker?: () => void;
  }
): void {
  if (popover) {
    closeAppearance();
    return;
  }
  const pop = el("div", "appearance-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Appearance");

  const looks = el("div", "appearance-looks");
  const lookButtons: Array<[LookName, HTMLButtonElement]> = [];
  const markLook = () => {
    const now = hooks.look();
    for (const [id, button] of lookButtons) {
      button.classList.toggle("active", id === now);
      button.setAttribute("aria-pressed", id === now ? "true" : "false");
    }
  };
  for (const [id, label, iconName] of LOOKS) {
    const button = el("button", "appearance-look");
    button.type = "button";
    button.append(icon(iconName, 14), el("span", "", label));
    button.addEventListener("click", () => {
      hooks.setLook(id);
      markLook();
    });
    lookButtons.push([id, button]);
    looks.appendChild(button);
  }
  markLook();

  pop.append(
    looks,
    el("div", "appearance-label", "Text style"),
    buildTextStylePicker(),
    el("div", "appearance-label", "Model picker"),
    buildPickerStylePicker(() => hooks.previewPicker?.()),
    el("div", "appearance-label", "Theme color"),
    buildColorPicker()
  );
  document.body.appendChild(pop);
  popover = pop;
  anchor.classList.add("active");

  // Under the button, kept inside the window.
  const place = () => {
    const box = anchor.getBoundingClientRect();
    const width = pop.offsetWidth;
    pop.style.top = `${Math.round(box.bottom + 6)}px`;
    pop.style.left = `${Math.round(Math.min(window.innerWidth - width - 8, Math.max(8, box.right - width)))}px`;
  };
  place();

  const onPointer = (event: PointerEvent) => {
    const target = event.target as Node;
    if (!pop.contains(target) && !anchor.contains(target)) closeAppearance();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      closeAppearance();
      anchor.focus();
    }
  };
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("keydown", onKey);
  window.addEventListener("resize", place);
  closeHandlers = () => {
    anchor.classList.remove("active");
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", place);
  };
}
