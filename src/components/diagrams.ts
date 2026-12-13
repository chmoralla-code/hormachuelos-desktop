/**
 * Diagrams in the chat: Mermaid text the AI writes, drawn as a picture.
 *
 * markdown.ts turns a ```mermaid block into a placeholder that still shows
 * the text (`.diagram[data-diagram]`); `drawDiagrams` finds those and draws
 * them. Every model can write Mermaid, and the drawing happens here on the
 * PC, so it works the same in every mode and on every model.
 *
 * A streaming reply is repainted many times a second, which recreates its
 * placeholders each time. Drawings are cached by theme and text, so a
 * repaint puts a finished diagram back at once instead of drawing it again;
 * only a diagram seen for the first time is drawn, one at a time (Mermaid
 * keeps global settings, so two drawings must never overlap).
 *
 * Mermaid is loaded the first time a diagram appears, not at start-up.
 *
 * Three helpers ride on top:
 * - Speed: Mermaid loads while the app is idle after start-up, and every
 *   drawing is shown the moment it is ready.
 * - Change this: the user asks for a change in words, and the AI sends the
 *   updated diagram.
 * - Plan progress: a plan diagram that starts with "%% plan: name" is coloured
 *   by the "plan-progress" notes the AI writes while it builds - done, being
 *   worked on, not started - so the plan fills in as the work happens.
 */

import { icon } from "./icons";

type Theme = "light" | "dark";

/**
 * A reply's own drawing style, from the model that wrote it: GPT-6 Astra draws
 * in green on a fine grid with data flowing along its lines, FABLE 5 in warm
 * orange on a starfield with star trails travelling its lines. Every other
 * reply keeps the app's own look.
 */
type Flavor = "plain" | "astra" | "fable";

interface Drawn {
  svg?: string;
  error?: string;
  /** Too many boxes or too many long labels to read comfortably. */
  busy?: boolean;
}

/** What the host can do with a drawn diagram; the phone offers only Expand. */
export interface DiagramActions {
  /** Copy the picture (a PNG, as a data URL) to the clipboard. */
  copyImage?: (pngDataUrl: string) => Promise<void>;
  /** Save the picture (a PNG, as a data URL) where the user chooses. */
  saveImage?: (pngDataUrl: string) => Promise<void>;
  /** Ask the AI to fix a diagram that could not be drawn. */
  fix?: (code: string, error: string) => void;
  /** Ask the AI to change a diagram, in the user's own words. */
  edit?: (code: string, request: string) => void;
  /** A simpler version of a busy diagram, from the AI; null when not possible. */
  simplify?: (code: string) => Promise<string | null>;
  /** The simpler version replaces the busy one in the chat's saved text. */
  replaced?: (node: HTMLElement, original: string, simplified: string) => void;
}

let actions: DiagramActions = {};
const cache = new Map<string, Drawn>();
/** Busy diagram text -> its simpler version, for this session. */
const simplified = new Map<string, string>();

/** Boxes and labels past which a diagram is too busy to read at a glance. */
const MAX_BOXES = 15;
/** How big a diagram shows in the chat, against the size it is drawn at. */
const DISPLAY_SCALE = 0.85;
/** The tallest a diagram shows in the chat, in pixels; a click opens it full size. */
const PREVIEW_HEIGHT = 300;
const LONG_LABEL_CHARS = 48;
const LONG_LABEL_WORDS = 7;
const inFlight = new Map<string, Promise<void>>();
let queue: Promise<unknown> = Promise.resolve();
let renderSeq = 0;
let configuredFor: string | null = null;
/** Drawings that have already played their entrance, so a repaint mid-stream
 *  puts them back still instead of fading them in again. */
const entered = new Set<string>();
type MermaidApi = typeof import("mermaid")["default"];
let mermaidPromise: Promise<MermaidApi> | null = null;

export function configureDiagramActions(next: DiagramActions) {
  actions = next;
}

function currentTheme(): Theme {
  const value = document.documentElement.dataset["theme"];
  // Gray and Dark are both dark looks; their diagrams sit on a clear background.
  if (value === "dark" || value === "gray") return "dark";
  if (value === "light") return value;
  // The phone app has no theme switch: it follows the phone's own setting.
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import("mermaid").then((module) => module.default);
  return mermaidPromise;
}

/**
 * Load Mermaid - and the flowchart drawing code, the kind the AI writes most -
 * a few seconds after start-up while the app is idle, so the first diagram of
 * a session draws at once instead of waiting for it all to download and start.
 */
function warmUp() {
  const go = () => {
    queue = queue
      .then(async () => {
        const mermaid = await loadMermaid();
        await mermaid.parse("flowchart LR\n  A --> B");
      })
      .catch(() => {});
  };
  const idle = (window as Window & { requestIdleCallback?: (run: () => void, options?: { timeout: number }) => void })
    .requestIdleCallback;
  window.setTimeout(() => (idle ? idle(go, { timeout: 4000 }) : go()), 3000);
}

if (typeof window !== "undefined") warmUp();

const FLAVOR_FONT = '"Segoe UI Variable Display", "Segoe UI Variable Text", "Segoe UI", sans-serif';

/** The colours each model's style draws in, for the light and dark themes. */
const FLAVOR_COLORS: Record<Exclude<Flavor, "plain">, Record<"light" | "dark", Record<string, string | boolean>>> = {
  astra: {
    light: {
      primaryColor: "#eafbf3",
      primaryTextColor: "#0c2a1f",
      primaryBorderColor: "#10b981",
      secondaryColor: "#f0fbf6",
      tertiaryColor: "#f5fcf9",
      lineColor: "#0ea371",
      textColor: "#0c2a1f",
      noteBkgColor: "#ecfdf5",
      noteTextColor: "#0c2a1f",
      noteBorderColor: "#34d399",
      clusterBkg: "#f3fcf8",
      clusterBorder: "#a7f3d0",
      edgeLabelBackground: "#ffffff",
      actorBkg: "#eafbf3",
      actorBorder: "#10b981",
      signalColor: "#0ea371",
      signalTextColor: "#0c2a1f"
    },
    dark: {
      darkMode: true,
      primaryColor: "#0f2a21",
      primaryTextColor: "#e6fff4",
      primaryBorderColor: "#34d399",
      secondaryColor: "#12261f",
      tertiaryColor: "#0c1e18",
      lineColor: "#34d399",
      textColor: "#e6fff4",
      noteBkgColor: "#10261e",
      noteTextColor: "#e6fff4",
      noteBorderColor: "#34d399",
      clusterBkg: "#0c1f19",
      clusterBorder: "#1f6b51",
      edgeLabelBackground: "#0d1c17",
      actorBkg: "#0f2a21",
      actorBorder: "#34d399",
      signalColor: "#34d399",
      signalTextColor: "#e6fff4"
    }
  },
  fable: {
    light: {
      primaryColor: "#fff2e8",
      primaryTextColor: "#2b1608",
      primaryBorderColor: "#e8834a",
      secondaryColor: "#fff6ef",
      tertiaryColor: "#fffaf6",
      lineColor: "#d9773f",
      textColor: "#2b1608",
      noteBkgColor: "#fff0e2",
      noteTextColor: "#2b1608",
      noteBorderColor: "#f0a070",
      clusterBkg: "#fff8f2",
      clusterBorder: "#f5c9a8",
      edgeLabelBackground: "#fffaf6",
      actorBkg: "#fff2e8",
      actorBorder: "#e8834a",
      signalColor: "#d9773f",
      signalTextColor: "#2b1608"
    },
    dark: {
      darkMode: true,
      primaryColor: "#2a1a10",
      primaryTextColor: "#fff3ea",
      primaryBorderColor: "#ff9b57",
      secondaryColor: "#25170e",
      tertiaryColor: "#1c120b",
      lineColor: "#f5a46e",
      textColor: "#fff3ea",
      noteBkgColor: "#2d1b10",
      noteTextColor: "#fff3ea",
      noteBorderColor: "#ff9b57",
      clusterBkg: "#1e130c",
      clusterBorder: "#7a4526",
      edgeLabelBackground: "#1a110b",
      actorBkg: "#2a1a10",
      actorBorder: "#ff9b57",
      signalColor: "#f5a46e",
      signalTextColor: "#fff3ea"
    }
  }
};

/** Mermaid's settings for each of the app's looks, and each model's style. */
function configFor(theme: Theme, flavor: Flavor = "plain") {
  const shared = {
    startOnLoad: false,
    securityLevel: "strict" as const,
    // Plain SVG labels (no HTML inside the picture) so it can be copied as an image.
    htmlLabels: false,
    // Roomy and easy to read: big text, space around every box and between
    // the rows, and labels that wrap before a box gets wide.
    flowchart: {
      htmlLabels: false,
      curve: "basis" as const,
      padding: 14,
      nodeSpacing: 34,
      rankSpacing: 44,
      wrappingWidth: 170,
      useMaxWidth: true
    },
    sequence: { useMaxWidth: true, boxMargin: 8, messageFontSize: 14, actorFontSize: 14, noteFontSize: 13 },
    fontSize: 14
  };
  if (flavor !== "plain") {
    return {
      ...shared,
      // Mermaid's modern look: softer shapes with depth, which the styles'
      // glow and motion build on (app.css, `.diagram[data-flavor]`).
      look: "neo" as const,
      theme: "base" as const,
      fontFamily: FLAVOR_FONT,
      themeVariables: {
        background: "transparent",
        ...FLAVOR_COLORS[flavor][theme],
        fontSize: "14px",
        fontFamily: FLAVOR_FONT
      }
    };
  }
  if (theme === "dark") {
    return {
      ...shared,
      theme: "base" as const,
      fontFamily: '"Segoe UI Variable Text", "Segoe UI", sans-serif',
      // A diagram tool look: neutral cards with a hairline edge on a dotted
      // canvas (app.css), thin grey connectors, colour kept for what matters.
      themeVariables: {
        darkMode: true,
        background: "transparent",
        primaryColor: "#17191c",
        primaryTextColor: "#e8e9ec",
        primaryBorderColor: "#363a41",
        secondaryColor: "#1d2024",
        tertiaryColor: "#141518",
        lineColor: "#6c717b",
        textColor: "#e8e9ec",
        clusterBkg: "#121316",
        clusterBorder: "#2b2e34",
        edgeLabelBackground: "#141518",
        noteBkgColor: "#1f1d17",
        noteTextColor: "#e8e9ec",
        noteBorderColor: "#5a5034",
        actorBkg: "#17191c",
        actorBorder: "#363a41",
        signalColor: "#8a8f99",
        signalTextColor: "#e8e9ec",
        fontSize: "14px",
        fontFamily: '"Segoe UI Variable Text", "Segoe UI", sans-serif'
      }
    };
  }
  return {
    ...shared,
    theme: "base" as const,
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", sans-serif',
    themeVariables: {
      background: "transparent",
      primaryColor: "#ffffff",
      primaryTextColor: "#1b1c1f",
      primaryBorderColor: "#d5d8de",
      secondaryColor: "#f3f4f6",
      tertiaryColor: "#f8f9fa",
      lineColor: "#9a9ea7",
      textColor: "#1b1c1f",
      clusterBkg: "#f7f8fa",
      clusterBorder: "#e2e4e8",
      edgeLabelBackground: "#ffffff",
      noteBkgColor: "#fffaeb",
      noteTextColor: "#1b1c1f",
      noteBorderColor: "#ead9a6",
      actorBkg: "#ffffff",
      actorBorder: "#d5d8de",
      signalColor: "#7d828c",
      signalTextColor: "#1b1c1f",
      fontSize: "14px",
        fontFamily: '"Segoe UI Variable Text", "Segoe UI", sans-serif'
    }
  };
}

/** Draw one diagram's text in one theme; the result lands in the cache. */
function render(key: string, code: string, theme: Theme, flavor: Flavor = "plain"): Promise<void> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  const job = queue
    .then(async () => {
      const mermaid = await loadMermaid();
      const look = `${theme}|${flavor}`;
      if (configuredFor !== look) {
        mermaid.initialize(configFor(theme, flavor));
        configuredFor = look;
      }
      try {
        // render() reads the text itself and throws on a mistake, so a
        // separate parse first only read every diagram twice.
        const { svg: drawn } = await mermaid.render(`horma-diagram-${++renderSeq}`, code);
        const svg = centerCircleLabels(drawn);
        cache.set(key, { svg, busy: isBusy(svg) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        cache.set(key, { error: message.split("\n").slice(0, 4).join("\n") });
        // Mermaid leaves its failed attempt in the page; take it away.
        document.getElementById(`dhorma-diagram-${renderSeq}`)?.remove();
      }
    })
    .finally(() => inFlight.delete(key));
  queue = job.catch(() => {});
  inFlight.set(key, job);
  return job;
}

/** A button; with an icon it shows only the icon, its label read aloud and
 *  its title shown on hover. */
function button(label: string, title: string, onClick: () => void, iconName?: string): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "diagram-btn";
  if (iconName) {
    node.classList.add("diagram-icon-btn");
    node.setAttribute("aria-label", label);
    node.appendChild(icon(iconName, 14));
  } else {
    node.textContent = label;
  }
  node.title = title;
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return node;
}

/** The drawn SVG as a PNG data URL, at twice its size for a sharp copy. */
async function toPng(svgMarkup: string): Promise<string> {
  const holder = document.createElement("div");
  holder.innerHTML = svgMarkup;
  const svg = holder.querySelector("svg");
  if (!svg) throw new Error("no picture to copy");
  const box = svg.viewBox?.baseVal;
  const width = Math.ceil(box?.width || svg.getBoundingClientRect().width || 800);
  const height = Math.ceil(box?.height || svg.getBoundingClientRect().height || 600);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("the picture could not be read"));
      img.src = url;
    });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d")!;
    const theme = currentTheme();
    // The page's own background, so a Gray or Dark diagram saves on its own gray or black.
    const page = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    context.fillStyle = page || (theme === "dark" ? "#131316" : "#ffffff");
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The drawing's own size, from its viewBox (Mermaid draws at width 100%). */
function naturalSize(svg: SVGSVGElement): { width: number; height: number } {
  const box = svg.viewBox?.baseVal;
  if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
  const rect = svg.getBoundingClientRect();
  return { width: rect.width || 800, height: rect.height || 600 };
}

/** Full screen, sized to fill the window, with wheel zoom and drag to pan.
 *  Esc or a click outside closes it. */
function expand(svgMarkup: string, flavor: Flavor = "plain") {
  const overlay = document.createElement("div");
  overlay.className = "diagram-overlay";
  if (flavor !== "plain") overlay.dataset["flavor"] = flavor;
  const stage = document.createElement("div");
  stage.className = "diagram-overlay-stage";
  stage.innerHTML = svgMarkup;
  const close = button("✕", "Close", () => shut());
  close.classList.add("diagram-overlay-close");
  const hint = document.createElement("div");
  hint.className = "diagram-overlay-hint";
  hint.textContent = "Scroll to zoom · drag to move · Esc to close";
  overlay.append(stage, close, hint);
  document.body.appendChild(overlay);

  // Mermaid's picture says width="100%" with a max-width; in a box that sizes
  // to its content that is zero wide. Give it its real size, scaled to fill
  // most of the window - bigger than in the chat, which is the point.
  const svg = stage.querySelector("svg");
  if (svg) {
    const { width, height } = naturalSize(svg);
    const fit = Math.min((window.innerWidth * 0.9 - 48) / width, (window.innerHeight * 0.84 - 48) / height, 2.5);
    svg.removeAttribute("style");
    svg.setAttribute("width", String(Math.round(width * fit)));
    svg.setAttribute("height", String(Math.round(height * fit)));
  }

  let scale = 1;
  let x = 0;
  let y = 0;
  const apply = () => {
    stage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  };
  overlay.addEventListener("wheel", (event) => {
    event.preventDefault();
    scale = Math.min(6, Math.max(0.3, scale * (event.deltaY < 0 ? 1.12 : 1 / 1.12)));
    apply();
  }, { passive: false });
  let drag: { x: number; y: number } | null = null;
  stage.addEventListener("pointerdown", (event) => {
    drag = { x: event.clientX - x, y: event.clientY - y };
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener("pointermove", (event) => {
    if (!drag) return;
    x = event.clientX - drag.x;
    y = event.clientY - drag.y;
    apply();
  });
  stage.addEventListener("pointerup", () => (drag = null));
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) shut();
  });
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") shut();
  };
  document.addEventListener("keydown", onKey);
  function shut() {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
  }
}

/**
 * Center the words in a mind map's round nodes.
 *
 * With plain SVG labels (kept so a diagram copies as an image), Mermaid 11
 * shifts every boxed label left by half its width but leaves a circle's label
 * at x = 0, so "Programming basics" started at the middle of the bubble and ran
 * out past its edge. Anchoring that label's text on its middle puts it back.
 */
function centerCircleLabels(svgMarkup: string): string {
  if (!svgMarkup.includes("mindmap-node")) return svgMarkup;
  const holder = document.createElement("div");
  holder.innerHTML = svgMarkup;
  let changed = false;
  for (const node of Array.from(holder.querySelectorAll("g.mindmap-node"))) {
    const isCircle = !!node.querySelector(":scope > circle");
    const label = node.querySelector(":scope > g.label");
    const labelUnshifted = /^translate\(\s*0\s*,/.test(label?.getAttribute("transform") ?? "");
    if (!isCircle || !label || !labelUnshifted) continue;
    for (const text of Array.from(label.querySelectorAll("text"))) text.setAttribute("text-anchor", "middle");
    changed = true;
  }
  return changed ? holder.innerHTML : svgMarkup;
}

/** Whether a drawing is too busy to read at a glance: too many boxes, or
 *  labels that are sentences rather than names. */
function isBusy(svgMarkup: string): boolean {
  const holder = document.createElement("div");
  holder.innerHTML = svgMarkup;
  const boxes = Array.from(holder.querySelectorAll("g.node, .mindmap-node"));
  const labels = boxes.map((box) => (box.textContent ?? "").replace(/\s+/g, " ").trim());
  const long = labels.filter(
    (label) => label.length > LONG_LABEL_CHARS || label.split(" ").length > LONG_LABEL_WORDS
  );
  return boxes.length > MAX_BOXES || long.length >= 2 || labels.some((label) => label.length > 80);
}

/** A short, stable fingerprint of a text, for "is this still what is drawn". */
function fingerprint(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}

// ── plan progress ─────────────────────────────────────────────────────────

interface PlanState {
  done: Set<string>;
  doing: Set<string>;
}

/** The plan a diagram belongs to: its first line "%% plan: name". */
function planOf(code: string): string | null {
  const match = /^\s*%%\s*plan:\s*([\w-]+)/m.exec(code);
  return match ? match[1].toLowerCase() : null;
}

function isFlowchart(code: string): boolean {
  const first = code
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("%%"));
  return !!first && /^(flowchart|graph)\b/.test(first);
}

/** The boxes a flowchart defines, in order, with their labels. */
function planBoxes(code: string): Map<string, string> {
  const boxes = new Map<string, string>();
  const pattern = /(?:^|[\s;&>-])([A-Za-z][\w]*)\s*(\(\(|\(\[|\[\[|\[\(|\[\/|\[|\(|\{\{|\{|>)\s*"?([^"\]\)\}\n]*)"?/g;
  for (const line of code.split("\n")) {
    if (/^\s*(%%|flowchart|graph|classDef|class |style |linkStyle|subgraph|end\b)/.test(line)) continue;
    let match: RegExpExecArray | null;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(line))) {
      const id = match[1];
      if (!boxes.has(id)) boxes.set(id, match[3].trim());
    }
  }
  return boxes;
}

/** The latest progress note per plan, read in the order they were written. */
function planStates(scope: ParentNode): Map<string, PlanState> {
  const states = new Map<string, PlanState>();
  for (const note of Array.from(scope.querySelectorAll<HTMLElement>(".plan-progress[data-plan]"))) {
    const plan = (note.dataset["plan"] ?? "").toLowerCase();
    if (!plan) continue;
    const list = (value: string | undefined) => new Set((value ?? "").split(",").filter(Boolean));
    states.set(plan, { done: list(note.dataset["done"]), doing: list(note.dataset["doing"]) });
  }
  return states;
}

/** The progress colours for each look: done, being worked on, not started. */
function progressStyles(theme: Theme): string[] {
  const colours =
    theme === "dark"
      ? { done: ["#1d3a30", "#14b98b", "#ececf1"], doing: ["#3a3120", "#e0a526", "#ececf1"], todo: ["#1e1e24", "#44444f", "#8c8c97"] }
      : { done: ["#d9f2e6", "#0f9d76", "#0b3d2e"], doing: ["#fff1cc", "#d99a1c", "#4a3500"], todo: ["#f4f4f6", "#c4c4cc", "#8a8b93"] };
  return (["done", "doing", "todo"] as const).map((name) => {
    const [fill, stroke, text] = colours[name];
    const width = name === "doing" ? "3px" : "1.5px";
    return `classDef ${name} fill:${fill},stroke:${stroke},color:${text},stroke-width:${width}`;
  });
}

/** A plan diagram with its boxes coloured by the latest progress note. */
function withProgress(code: string, state: PlanState | undefined, theme: Theme): string {
  if (!state || !isFlowchart(code)) return code;
  const ids = Array.from(planBoxes(code).keys());
  const done = ids.filter((id) => state.done.has(id));
  const doing = ids.filter((id) => state.doing.has(id) && !state.done.has(id));
  const todo = ids.filter((id) => !done.includes(id) && !doing.includes(id));
  const lines = [code, ...progressStyles(theme)];
  if (done.length) lines.push(`class ${done.join(",")} done`);
  if (doing.length) lines.push(`class ${doing.join(",")} doing`);
  if (todo.length) lines.push(`class ${todo.join(",")} todo`);
  return lines.join("\n");
}

/** The slim line a progress note shows: "Plan · 3 of 8 done · Now: Leave". */
function fillProgress(note: HTMLElement, scope: ParentNode) {
  const plan = (note.dataset["plan"] ?? "").toLowerCase();
  const done = (note.dataset["done"] ?? "").split(",").filter(Boolean);
  const doing = (note.dataset["doing"] ?? "").split(",").filter(Boolean);
  const diagram = Array.from(scope.querySelectorAll<HTMLElement>(".diagram[data-diagram]")).find(
    (node) => planOf(effectiveCode(node.dataset["diagram"] ?? "")) === plan
  );
  const boxes = diagram ? planBoxes(effectiveCode(diagram.dataset["diagram"] ?? "")) : new Map<string, string>();
  const total = boxes.size || done.length + doing.length;
  const doneCount = boxes.size ? done.filter((id) => boxes.has(id)).length : done.length;
  const now = doing.map((id) => boxes.get(id) || id).filter(Boolean);
  const signature = `${doneCount}/${total}/${now.join("|")}`;
  if (note.dataset["filled"] === signature) return;
  note.dataset["filled"] = signature;

  const row = document.createElement("button");
  row.type = "button";
  row.className = "plan-progress-row";
  row.title = diagram ? "Show the plan" : "";
  const label = document.createElement("span");
  label.className = "plan-progress-label";
  const finished = total > 0 && doneCount >= total;
  label.textContent = finished
    ? `Plan done · all ${total} steps`
    : `Plan · ${doneCount} of ${total} done${now.length ? ` · Now: ${now.join(", ")}` : ""}`;
  const bar = document.createElement("span");
  bar.className = "plan-progress-bar";
  const fillBar = document.createElement("i");
  fillBar.style.width = `${total ? Math.round((doneCount / total) * 100) : 0}%`;
  bar.appendChild(fillBar);
  row.append(label, bar);
  row.classList.toggle("finished", finished);
  if (diagram) {
    row.addEventListener("click", () => {
      diagram.scrollIntoView({ behavior: "smooth", block: "center" });
      diagram.classList.remove("diagram-flash");
      void diagram.offsetWidth;
      diagram.classList.add("diagram-flash");
    });
  }
  note.replaceChildren(row);
}

// ── drawing ───────────────────────────────────────────────────────────────

/** The text a diagram is drawn from: its simpler version once there is one. */
function effectiveCode(code: string): string {
  return simplified.get(code) ?? code;
}

/** "Change…": a one-line box under the diagram; the AI sends the new one. */
function openChangeBox(node: HTMLElement, code: string, anchor: HTMLElement) {
  const edit = actions.edit;
  if (!edit) return;
  const existing = node.querySelector<HTMLFormElement>(".diagram-change");
  if (existing) {
    existing.querySelector("input")?.focus();
    return;
  }
  const form = document.createElement("form");
  form.className = "diagram-change";
  const input = document.createElement("input");
  input.className = "text-input";
  input.placeholder = "What should change? e.g. add a payroll step, make it simpler";
  const send = document.createElement("button");
  send.type = "submit";
  send.className = "diagram-btn primary";
  send.textContent = "Update";
  const cancel = button("Cancel", "Close", () => form.remove());
  form.append(input, send, cancel);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const request = input.value.trim();
    if (!request) {
      input.focus();
      return;
    }
    form.remove();
    edit(code, request);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      form.remove();
    }
  });
  anchor.after(form);
  input.focus();
}

/** Put a finished drawing (or its failure) into one placeholder. */
function fill(node: HTMLElement, code: string, drawCode: string, drawn: Drawn, drawnKey: string, flavor: Flavor = "plain") {
  node.dataset["drawn"] = drawnKey;
  delete node.dataset["pending"];
  node.classList.remove("diagram-pending");
  const source = node.querySelector<HTMLElement>(".diagram-source");
  // The Code button shows what is drawn - the simpler version, once it exists.
  const sourceText = source?.querySelector("code");
  if (sourceText) sourceText.textContent = effectiveCode(code);
  if (drawn.svg) {
    const svg = drawn.svg;
    const picture = document.createElement("div");
    picture.className = "diagram-picture";
    picture.innerHTML = svg;
    picture.title = "Click to enlarge";
    picture.addEventListener("click", () => expand(svg, flavor));
    // A styled drawing fades its boxes in once, the first time it is shown.
    if (flavor !== "plain" && !entered.has(drawnKey)) {
      entered.add(drawnKey);
      picture.classList.add("diagram-enter");
    }
    // A small preview, text and all, so the design stays exactly the same and
    // only takes less room: at most 85% of its drawn size, no taller than
    // PREVIEW_HEIGHT, and shrunk to the chat width (max-width in app.css).
    // A click opens it full size.
    const pictureSvg = picture.querySelector("svg");
    if (pictureSvg) {
      const { width, height } = naturalSize(pictureSvg);
      const scale = Math.min(DISPLAY_SCALE, PREVIEW_HEIGHT / height);
      pictureSvg.style.width = `${Math.round(width * scale)}px`;
    }

    const tools = document.createElement("div");
    tools.className = "diagram-tools";
    tools.appendChild(button("Expand", "Open full screen", () => expand(svg, flavor), "expand"));
    if (actions.edit) {
      tools.appendChild(
        button("Change", "Ask the AI to change it", () => openChangeBox(node, effectiveCode(code), tools), "edit")
      );
    }
    const note = document.createElement("span");
    note.className = "diagram-note";
    const run = (task: () => Promise<void>, done: string) => {
      note.textContent = "…";
      task()
        .then(() => (note.textContent = done))
        .catch((error: unknown) => (note.textContent = `Could not: ${String(error)}`))
        .finally(() => window.setTimeout(() => (note.textContent = ""), 2400));
    };
    if (actions.copyImage) {
      const copy = actions.copyImage;
      tools.appendChild(button("Copy image", "Copy as picture", () => run(async () => copy(await toPng(svg)), "Copied"), "copy"));
    }
    if (actions.saveImage) {
      const save = actions.saveImage;
      tools.appendChild(button("Save", "Save as PNG", () => run(async () => save(await toPng(svg)), "Saved"), "save"));
    }
    if (source) {
      source.hidden = true;
      const toggle = button("Code", "Show the text", () => {
        source.hidden = !source.hidden;
        toggle.setAttribute("aria-pressed", String(!source.hidden));
        toggle.title = source.hidden ? "Show the text" : "Hide the text";
      }, "code");
      toggle.setAttribute("aria-pressed", "false");
      tools.appendChild(toggle);
    }
    tools.appendChild(note);
    node.replaceChildren(picture, tools, ...(source ? [source] : []));
    return;
  }
  // It could not be drawn: the text stays, with a plain note and a way to fix it.
  if (source) source.hidden = false;
  const failed = document.createElement("div");
  failed.className = "diagram-failed";
  failed.textContent = "This diagram could not be drawn, so here is its text.";
  if (actions.fix) {
    const fix = actions.fix;
    const error = drawn.error ?? "";
    failed.appendChild(button("Ask AI to fix it", "Send the error to the AI", () => fix(drawCode, error)));
  }
  node.replaceChildren(failed, ...(source ? [source] : []));
}

/** The chat a diagram lives in: progress notes anywhere in it count. */
function scopeOf(root: ParentNode): ParentNode {
  // A reply painted before it is placed in the page (a chat reopened from
  // history) has no chat around it yet: its own diagrams are found inside it.
  // Looking in the page instead found nothing, and they stayed undrawn.
  if (root instanceof Element) return root.closest(".chat") ?? (root.isConnected ? document : root);
  return root;
}

/** The style a diagram is drawn in: the model of the reply it sits in. */
function flavorOf(node: HTMLElement): Flavor {
  const reply = node.closest<HTMLElement>(".msg");
  if (reply?.dataset["runLook"] === "star") return "fable";
  if (reply?.dataset["runGlow"] === "green") return "astra";
  return "plain";
}

/** How far beyond the visible part of the chat a diagram is drawn ahead of time. */
const NEAR_SCREEN = "1200px 0px";

/** One watcher per chat transcript, and the drawing each watched diagram waits on. */
const nearScreenWatchers = new WeakMap<Element, IntersectionObserver>();
const waitingToDraw = new WeakMap<Element, () => void>();

/**
 * Run `draw` once `node` is near the visible part of its chat. Drawing is the
 * costly part - Mermaid lays a diagram out on the page's own thread - and a
 * long chat holds many diagrams nobody is looking at: those are drawn when
 * they are scrolled to, not all at once when the chat opens. Outside a chat
 * transcript (the phone's copy) a diagram is drawn at once, as before.
 */
function whenNearScreen(node: HTMLElement, draw: () => void) {
  const scroller = node.closest<HTMLElement>(".transcript");
  if (!scroller || typeof IntersectionObserver === "undefined") {
    draw();
    return;
  }
  waitingToDraw.set(node, draw);
  let watcher = nearScreenWatchers.get(scroller);
  if (!watcher) {
    const created = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          // A placeholder a repaint cut out of its reply is let go of. One that
          // is off the page with its whole chat - a chat reopened from history
          // is painted before it is placed, and switching chats takes the
          // other one off the page - keeps waiting for the chat to come back.
          // Letting those go too left their diagrams as plain text for good.
          if (!entry.target.isConnected) {
            if (entry.target.closest(".chat")) continue;
            created.unobserve(entry.target);
            waitingToDraw.delete(entry.target);
            continue;
          }
          if (!entry.isIntersecting) continue;
          created.unobserve(entry.target);
          const job = waitingToDraw.get(entry.target);
          waitingToDraw.delete(entry.target);
          job?.();
        }
      },
      { root: scroller, rootMargin: NEAR_SCREEN }
    );
    nearScreenWatchers.set(scroller, created);
    watcher = created;
  }
  watcher.observe(node);
}

/** Draw every diagram near `root` that is not drawn as it should be yet. */
export function drawDiagrams(root: ParentNode = document) {
  const theme = currentTheme();
  const scope = scopeOf(root);
  const states = planStates(scope);
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>(".diagram[data-diagram]"))) {
    const code = node.dataset["diagram"] ?? "";
    if (!code.trim()) continue;
    const base = effectiveCode(code);
    const plan = planOf(base);
    const drawCode = withProgress(base, plan ? states.get(plan) : undefined, theme);
    const flavor = flavorOf(node);
    if (flavor === "plain") delete node.dataset["flavor"];
    else node.dataset["flavor"] = flavor;
    const key = `${theme}|${flavor}\n${drawCode}`;
    const drawnKey = `${theme}|${flavor}:${fingerprint(drawCode)}`;
    if (node.dataset["drawn"] === drawnKey) continue;
    const drawn = cache.get(key);
    if (!drawn) {
      // Drawn once, then every placeholder with the same text (a repaint may
      // have replaced this one meanwhile) is filled from the cache. Only a
      // diagram near the screen is drawn now; the rest wait to be scrolled to.
      whenNearScreen(node, () => void render(key, drawCode, theme, flavor).then(() => drawDiagrams(scope)));
      continue;
    }
    // Every drawing is shown the moment it is ready. A busy one used to wait
    // for the AI to send a simpler version - up to a minute, on the client's
    // usage - before anything appeared; "Change…" asks for a simpler one when
    // the reader wants it.
    fill(node, code, drawCode, drawn, drawnKey, flavor);
  }
  for (const note of Array.from(scope.querySelectorAll<HTMLElement>(".plan-progress[data-plan]"))) {
    fillProgress(note, scope);
  }
}

/** The look changed: draw everything again in the new theme. */
export function redrawDiagrams() {
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(".diagram[data-drawn]"))) {
    const code = node.dataset["diagram"] ?? "";
    delete node.dataset["drawn"];
    const source = document.createElement("pre");
    source.className = "diagram-source";
    const text = document.createElement("code");
    text.textContent = effectiveCode(code);
    source.appendChild(text);
    node.replaceChildren(source);
  }
  drawDiagrams(document);
}
