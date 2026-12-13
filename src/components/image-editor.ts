import { api } from "../ipc";
import { icon } from "./icons";
import { showToast } from "./toast";

interface Point {
  x: number;
  y: number;
  keep: boolean;
}

/** A painted selection: its shape as an alpha-mask image, and its box (fractions). */
interface Selection {
  alpha: string;
  box: { left: number; top: number; width: number; height: number };
}

let openEditor: { close: () => void } | null = null;

const HINT = "Click an object to select it. Shift-click adds a part, Alt-click leaves one out.";

/** The ways to outline an object: the value the server knows, the name shown, its tooltip, and what to do next. */
const TOOLS: { id: string; name: string; icon: string; tip: string; hint: string }[] = [
  { id: "sam2", name: "Click", icon: "pointer", tip: "Click an object", hint: HINT },
  { id: "sam3", name: "Precise", icon: "zap", tip: "Click, more precise", hint: HINT },
  { id: "subject", name: "Subject", icon: "user", tip: "Select the main subject", hint: "Selecting the main subject..." },
  { id: "describe", name: "Describe", icon: "chat", tip: "Say what to select", hint: "Say what to select, e.g. the left wing, then press Find." },
  { id: "freehand", name: "Freehand", icon: "edit", tip: "Draw around it", hint: "Draw around the object and let go to close the shape. Hold Shift to add another." }
];
const SPARKLES = 16;

function button(label: string, iconName: string, className = "image-editor-btn"): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.appendChild(icon(iconName, 14));
  const text = document.createElement("span");
  text.textContent = label;
  element.appendChild(text);
  return element;
}

function layer(className: string): HTMLDivElement {
  const element = document.createElement("div");
  element.className = className;
  return element;
}

/**
 * The colour the selection glows in: the theme's accent, or white when the
 * accent is too dark to glow on a photo.
 */
function glowRgb(): [number, number, number] {
  const probe = document.createElement("span");
  probe.style.color = "var(--accent)";
  document.body.appendChild(probe);
  const match = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
  probe.remove();
  if (!match || match.length < 3) return [255, 255, 255];
  const [red, green, blue] = [Number(match[0]), Number(match[1]), Number(match[2])];
  const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return light < 70 ? [255, 255, 255] : [red, green, blue];
}

/**
 * Paint a selection mask (white = selected) as a white outline (its glow is
 * CSS), and hand back its shape for the effect layers. `edge` is the
 * outline's width in the mask's own pixels.
 */
function paintOutline(canvas: HTMLCanvasElement, mask: HTMLImageElement, edge: number): Selection | null {
  const width = mask.naturalWidth;
  const height = mask.naturalHeight;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(mask, 0, 0);
  const source = context.getImageData(0, 0, width, height).data;
  const on = new Uint8Array(width * height);
  for (let i = 0; i < on.length; i++) on[i] = source[i * 4] > 127 ? 1 : 0;
  const out = context.createImageData(width, height);
  const shape = context.createImageData(width, height);
  const at =(x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : on[y * width + x];
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!on[y * width + x]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      let border = false;
      for (let step = 1; step <= edge && !border; step++) {
        border = !at(x - step, y) || !at(x + step, y) || !at(x, y - step) || !at(x, y + step);
      }
      const index = (y * width + x) * 4;
      // Only the line: a see-through tint inside would let the glow's shadow
      // show through and muddy the object's own colours.
      if (border) out.data[index] = out.data[index + 1] = out.data[index + 2] = out.data[index + 3] = 255;
      shape.data[index] = shape.data[index + 1] = shape.data[index + 2] = shape.data[index + 3] = 255;
    }
  }
  context.putImageData(out, 0, 0);
  if (right < 0) return null;
  // The shape with a soft edge, so a shimmer or a dissolve has no hard rim.
  const sharp = document.createElement("canvas");
  sharp.width = width;
  sharp.height = height;
  sharp.getContext("2d")?.putImageData(shape, 0, 0);
  const soft = document.createElement("canvas");
  soft.width = width;
  soft.height = height;
  const softContext = soft.getContext("2d");
  if (!softContext) return null;
  softContext.filter = `blur(${Math.max(1, edge)}px)`;
  softContext.drawImage(sharp, 0, 0);
  return {
    alpha: soft.toDataURL("image/png"),
    box: { left: left / width, top: top / height, width: (right - left + 1) / width, height: (bottom - top + 1) / height }
  };
}

/** Restart a one-shot CSS animation class; it comes off again after `ms`. */
const playing = new WeakMap<Element, Map<string, number>>();
function play(element: HTMLElement, className: string, ms: number) {
  const timers = playing.get(element) ?? new Map<string, number>();
  playing.set(element, timers);
  window.clearTimeout(timers.get(className));
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  timers.set(className, window.setTimeout(() => element.classList.remove(className), ms));
}

/**
 * Open the editor over the window for the picture at `path`. `onDone` gets the
 * last edited file when the editor closes with a change made.
 */
export function openImageEditor(path: string, onDone: (edited: string) => void) {
  openEditor?.close();
  const history: string[] = [path];
  const current = () => history[history.length - 1];
  let points: Point[] = [];
  let mask: string | null = null;
  let selection: Selection | null = null;
  let busy = false;
  /** How the next object is outlined (TOOLS). */
  let tool = "sam2";
  /** Freehand loops drawn so far for this selection (fractions of the picture), and the one being drawn. */
  let loops: { x: number; y: number }[][] = [];
  let drawing: { x: number; y: number }[] | null = null;
  /** Counts selections, so a slow answer for an older click is dropped. */
  let asked = 0;
  const glow = glowRgb();

  const overlay = document.createElement("div");
  overlay.className = "image-editor";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "Edit picture");

  const top = document.createElement("div");
  top.className = "image-editor-top";
  const title = document.createElement("div");
  title.className = "image-editor-title";
  title.textContent = "Edit picture";
  const undoBtn = button("Undo", "rewind", "image-editor-btn ghost");
  const doneBtn = button("Done", "check", "image-editor-btn primary");
  top.append(title, undoBtn, doneBtn);

  const stage = document.createElement("div");
  stage.className = "image-editor-stage";
  const frame = document.createElement("div");
  frame.className = "image-editor-frame";
  frame.style.setProperty("--glow", `${glow[0]}, ${glow[1]}, ${glow[2]}`);
  const picture = document.createElement("img");
  picture.className = "image-editor-picture";
  picture.alt = "Picture to edit";
  picture.draggable = false;
  // The picture as it was, laid over the new one and dissolved away.
  const before = document.createElement("img");
  before.className = "image-editor-before";
  before.alt = "";
  before.hidden = true;
  const dim = layer("image-editor-dim");
  const magic = layer("image-editor-magic");
  const outline = document.createElement("canvas");
  outline.className = "image-editor-outline";
  outline.hidden = true;
  const shine = layer("image-editor-shine");
  const dots = layer("image-editor-dots");
  const seek = layer("image-editor-seek");
  seek.append(layer("image-editor-spot"), layer("image-editor-ring"), layer("image-editor-ring"), layer("image-editor-ring"));
  // Freehand: the loop being drawn. It takes the pointer only in that mode.
  const lasso = document.createElement("canvas");
  lasso.className = "image-editor-lasso";
  frame.append(picture, before, dim, magic, outline, shine, dots, seek, lasso);
  stage.appendChild(frame);

  const bar = document.createElement("div");
  bar.className = "image-editor-bar";
  const status = document.createElement("div");
  status.className = "image-editor-status";
  status.setAttribute("aria-live", "polite");
  // How to select, with Clear at the end of the same line.
  const head = document.createElement("div");
  head.className = "image-editor-head";
  const tools = document.createElement("div");
  tools.className = "image-editor-tools";
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "Select with");
  const toolBtns = TOOLS.map((item) => {
    const choice = button(item.name, item.icon, "image-editor-chip");
    choice.title = item.tip;
    choice.dataset["tool"] = item.id;
    choice.setAttribute("aria-pressed", String(item.id === tool));
    return choice;
  });
  tools.append(...toolBtns);
  const pick = document.createElement("div");
  pick.className = "image-editor-row";
  pick.hidden = true;
  const describe = document.createElement("input");
  describe.className = "image-editor-prompt";
  describe.type = "text";
  describe.placeholder = "What to select? e.g. the dress";
  const findBtn = button("Find", "search", "image-editor-btn primary");
  // An input with its action inside the same box, like a search field.
  const field = (input: HTMLInputElement, action: HTMLButtonElement) => {
    const box = document.createElement("div");
    box.className = "image-editor-field";
    box.append(input, action);
    return box;
  };
  pick.append(field(describe, findBtn));
  const row = document.createElement("div");
  row.className = "image-editor-row";
  const prompt = document.createElement("input");
  prompt.className = "image-editor-prompt";
  prompt.type = "text";
  prompt.placeholder = "What should change? e.g. make it red velvet";
  const applyBtn = button("Apply", "spark", "image-editor-btn primary");
  const removeBtn = button("Remove", "trash", "image-editor-btn danger");
  removeBtn.title = "Erase the selected object";
  const clearBtn = button("Clear", "x", "image-editor-btn ghost");
  clearBtn.title = "Clear the selection";
  head.append(tools, clearBtn);
  row.append(field(prompt, applyBtn), removeBtn);
  bar.append(head, status, pick, row);

  overlay.append(top, stage, bar);
  document.body.appendChild(overlay);

  const say = (text: string, kind: "" | "busy" | "error" = "") => {
    status.textContent = text;
    status.dataset["kind"] = kind;
  };

  const sync = () => {
    const selected = mask !== null;
    applyBtn.disabled = busy || !selected || !prompt.value.trim();
    removeBtn.disabled = busy || !selected;
    clearBtn.disabled = busy || (!selected && points.length === 0);
    undoBtn.disabled = busy || history.length < 2;
    doneBtn.disabled = busy;
    prompt.disabled = busy;
    for (const choice of toolBtns) choice.disabled = busy;
    describe.disabled = busy;
    findBtn.disabled = busy || !describe.value.trim();
    overlay.classList.toggle("busy", busy);
    frame.classList.toggle("selected", selection !== null);
  };

  const paintDots = () => {
    dots.replaceChildren(
      ...points.map((point) => {
        const dot = document.createElement("span");
        dot.className = point.keep ? "image-editor-dot" : "image-editor-dot leave-out";
        dot.style.left = `${point.x * 100}%`;
        dot.style.top = `${point.y * 100}%`;
        return dot;
      })
    );
  };

  /** Scatter the sparkles that twinkle over the object while it changes. */
  const scatterSparkles = (box: Selection["box"]) => {
    magic.replaceChildren(
      ...Array.from({ length: SPARKLES }, () => {
        const sparkle = document.createElement("span");
        sparkle.className = "image-editor-sparkle";
        sparkle.style.left = `${(box.left + Math.random() * box.width) * 100}%`;
        sparkle.style.top = `${(box.top + Math.random() * box.height) * 100}%`;
        sparkle.style.animationDelay = `${(Math.random() * 2.2).toFixed(2)}s`;
        sparkle.style.animationDuration = `${(1.8 + Math.random() * 1.2).toFixed(2)}s`;
        sparkle.style.setProperty("--size", `${(7 + Math.random() * 8).toFixed(1)}px`);
        return sparkle;
      })
    );
  };

  const setSelection = (next: Selection | null) => {
    selection = next;
    frame.style.setProperty("--sel", next ? `url("${next.alpha}")` : "none");
    if (next) scatterSparkles(next.box);
    else magic.replaceChildren();
  };

  const paintLoops = () => {
    const width = picture.clientWidth;
    const height = picture.clientHeight;
    if (lasso.width !== width || lasso.height !== height) {
      lasso.width = width;
      lasso.height = height;
    }
    const context = lasso.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, width, height);
    context.lineJoin = "round";
    context.lineCap = "round";
    for (const loop of drawing ? [...loops, drawing] : loops) {
      if (loop.length < 2) continue;
      context.beginPath();
      loop.forEach((point, index) => (index ? context.lineTo(point.x * width, point.y * height) : context.moveTo(point.x * width, point.y * height)));
      context.setLineDash([7, 5]);
      context.lineWidth = 3.5;
      context.strokeStyle = "rgba(0, 0, 0, 0.55)";
      context.stroke();
      context.lineWidth = 2;
      context.strokeStyle = "#fff";
      context.stroke();
    }
  };

  const clearSelection = () => {
    asked += 1;
    loops = [];
    drawing = null;
    paintLoops();
    points = [];
    mask = null;
    setSelection(null);
    frame.classList.remove("finding");
    outline.getContext("2d")?.clearRect(0, 0, outline.width, outline.height);
    outline.hidden = true;
    paintDots();
  };

  const showMask = (dataUri: string, from: Point) => {
    const image = new Image();
    image.onload = () => {
      // About two screen pixels wide, whatever the picture's own size.
      const shown = picture.getBoundingClientRect().width || image.naturalWidth;
      const edge = Math.max(1, Math.round((image.naturalWidth / shown) * 2));
      setSelection(paintOutline(outline, image, edge));
      outline.hidden = false;
      // The outline grows out of the click, then a light runs across the object.
      outline.style.setProperty("--ox", `${from.x * 100}%`);
      outline.style.setProperty("--oy", `${from.y * 100}%`);
      play(outline, "reveal", 900);
      play(shine, "sweep", 1500);
      sync();
    };
    image.src = dataUri;
  };

  /**
   * Show `file`. With `area` (a selection's shape) the old picture dissolves
   * away inside it; with "all" the whole picture crossfades (Undo).
   */
  let shown = 0;
  const load = async (file: string, area: string | "all" | null = null) => {
    // Only the newest load paints: a held Ctrl+Z starts several, and an older
    // one finishing last showed a picture other than the one being edited.
    const ticket = ++shown;
    picture.classList.add("loading");
    try {
      const url = await api.imagePreview(file);
      if (ticket !== shown) return;
      if (area && picture.src) {
        before.src = picture.src;
        await before.decode().catch(() => undefined);
        const shape = area === "all" ? "none" : `url("${area}")`;
        before.style.setProperty("mask-image", shape);
        before.style.setProperty("-webkit-mask-image", shape);
        before.hidden = false;
      }
      picture.src = url;
      await picture.decode().catch(() => undefined);
      if (area) {
        play(before, "dissolve", 1100);
        play(shine, "sweep", 1500);
        window.setTimeout(() => {
          before.hidden = true;
          before.removeAttribute("src");
        }, 1100);
      }
    } catch (error) {
      say(`Could not open the picture: ${String(error)}`, "error");
    } finally {
      picture.classList.remove("loading");
    }
  };

  /** Outline what the clicks point at. With `lost`, a miss drops the clicks
   *  and says that instead of the error (used after a change). */
  const select = async (
    from: Point,
    finding = "Finding the object...",
    found = "Selected. Say what should change, or remove it.",
    lost?: string
  ) => {
    const ticket = ++asked;
    mask = null;
    setSelection(null);
    outline.hidden = true;
    seek.style.left = `${from.x * 100}%`;
    seek.style.top = `${from.y * 100}%`;
    frame.classList.add("finding");
    sync();
    say(finding, "busy");
    try {
      const shape = await api.imageSelect(current(), points, tool, describe.value.trim());
      if (ticket !== asked) return;
      mask = shape;
      showMask(shape, from);
      say(found);
      prompt.focus();
    } catch (error) {
      if (ticket !== asked) return;
      if (lost) {
        clearSelection();
        say(lost);
      } else {
        say(String(error), "error");
      }
    } finally {
      if (ticket === asked) frame.classList.remove("finding");
    }
    sync();
  };

  /** Outline without a click: the main subject, or what the words describe. */
  const selectWhole = () => {
    clearSelection();
    void select({ x: 0.5, y: 0.5, keep: true });
  };

  /** The loops drawn, filled in, become the selection. */
  const closeLoops = () => {
    const width = picture.naturalWidth;
    const height = picture.naturalHeight;
    const last = loops[loops.length - 1];
    if (!width || !height || !last) return;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = "#000";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#fff";
    for (const loop of loops) {
      context.beginPath();
      loop.forEach((point, index) => (index ? context.lineTo(point.x * width, point.y * height) : context.moveTo(point.x * width, point.y * height)));
      context.closePath();
      context.fill();
    }
    const xs = last.map((point) => point.x);
    const ys = last.map((point) => point.y);
    const from: Point = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2, keep: true };
    mask = canvas.toDataURL("image/png");
    showMask(mask, from);
    say("Selected. Say what should change, or remove it.");
    prompt.focus();
    paintLoops();
    sync();
  };

  lasso.addEventListener("pointerdown", (event) => {
    if (busy || tool !== "freehand" || event.button !== 0) return;
    event.preventDefault();
    try {
      lasso.setPointerCapture(event.pointerId);
    } catch {
      /* the loop still follows the pointer over the picture */
    }
    if (!event.shiftKey || !mask) {
      clearSelection();
      say(TOOLS.find((item) => item.id === "freehand")?.hint ?? HINT);
    }
    drawing = [];
    addToLoop(event);
  });
  const addToLoop = (event: PointerEvent) => {
    if (!drawing) return;
    const box = lasso.getBoundingClientRect();
    const point = {
      x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))
    };
    const previous = drawing[drawing.length - 1];
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) < 0.002) return;
    drawing.push(point);
    paintLoops();
  };
  lasso.addEventListener("pointermove", addToLoop);
  const endLoop = () => {
    const loop = drawing;
    drawing = null;
    if (!loop) return;
    // The loop's own area, not its bounding box: a stroke drawn out and back
    // along one line spans a box but encloses nothing to select.
    const twice = loop.reduce((sum, point, index) => {
      const next = loop[(index + 1) % loop.length];
      return sum + point.x * next.y - next.x * point.y;
    }, 0);
    const small = loop.length < 3 || Math.abs(twice) / 2 < 0.0004;
    if (small) {
      paintLoops();
      say("Draw a bigger loop around the object.");
      return;
    }
    loops.push(loop);
    closeLoops();
  };
  lasso.addEventListener("pointerup", endLoop);
  lasso.addEventListener("pointercancel", endLoop);

  tools.addEventListener("click", (event) => {
    const choice = (event.target as HTMLElement).closest<HTMLButtonElement>(".image-editor-chip");
    const next = choice?.dataset["tool"];
    // Picking the main subject again asks again; any other tool already on stays as it is.
    if (!next || busy || (next === tool && next !== "subject")) return;
    tool = next;
    for (const item of toolBtns) item.setAttribute("aria-pressed", String(item === choice));
    frame.classList.toggle("freehand", tool === "freehand");
    pick.hidden = tool !== "describe";
    clearSelection();
    say(TOOLS.find((item) => item.id === tool)?.hint ?? HINT);
    sync();
    if (tool === "subject") selectWhole();
    else if (tool === "describe") describe.focus();
  });
  findBtn.addEventListener("click", () => {
    if (!busy && describe.value.trim()) selectWhole();
  });
  describe.addEventListener("input", sync);
  describe.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !busy && describe.value.trim()) {
      event.preventDefault();
      selectWhole();
    }
  });

  picture.addEventListener("click", (event) => {
    if (busy || (tool !== "sam2" && tool !== "sam3")) return;
    const box = picture.getBoundingClientRect();
    const point: Point = {
      x: (event.clientX - box.left) / box.width,
      y: (event.clientY - box.top) / box.height,
      keep: !event.altKey
    };
    if (event.shiftKey || event.altKey) points.push(point);
    else points = [point];
    paintDots();
    void select(point);
  });

  /**
   * Run one change; on success the new file becomes the picture. A change
   * made inside the selection outlines the object again on the new picture,
   * since its shape may have changed; a removal, or a move made to the whole
   * picture, leaves nothing to outline where the clicks were.
   */
  const change = async (label: string, run: () => Promise<{ path: string; whole: boolean }>, refind: boolean) => {
    if (busy || !mask) return;
    const area = selection?.alpha ?? "all";
    busy = true;
    frame.classList.add("working");
    sync();
    say(label, "busy");
    let made: { path: string; whole: boolean } | null = null;
    try {
      made = await run();
      history.push(made.path);
      frame.classList.remove("working");
      await load(made.path, made.whole ? "all" : area);
    } catch (error) {
      say(String(error), "error");
    } finally {
      busy = false;
      frame.classList.remove("working");
      sync();
    }
    if (!made) return;
    const last = points.filter((point) => point.keep).pop();
    if (refind && !made.whole && last) {
      await select(
        last,
        "Done. Outlining the changed object...",
        "Done. Change it again, or click to pick something else.",
        "Done. Click the object to select it again."
      );
      return;
    }
    clearSelection();
    say(made.whole ? "Done. Things moved, so click to select again." : "Done.");
    sync();
  };

  const apply = () => {
    const instruction = prompt.value.trim();
    const selected = mask;
    if (!instruction || !selected) return;
    void change("Changing the selected object...", () => api.imageEdit(current(), selected, instruction), true);
  };

  applyBtn.addEventListener("click", apply);
  removeBtn.addEventListener("click", () => {
    const selected = mask;
    if (!selected) return;
    void change(
      "Removing the selected object...",
      async () => ({ path: await api.imageErase(current(), selected), whole: false }),
      false
    );
  });
  clearBtn.addEventListener("click", () => {
    clearSelection();
    say(HINT);
    sync();
  });
  undoBtn.addEventListener("click", () => {
    if (busy || history.length < 2) return;
    history.pop();
    clearSelection();
    void load(current(), "all");
    say("Back one step.");
    sync();
  });
  prompt.addEventListener("input", sync);
  prompt.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      apply();
    }
  });

  const close = () => {
    if (openEditor?.close !== close) return;
    openEditor = null;
    asked += 1;
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (current() !== path) onDone(current());
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !busy) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && document.activeElement !== prompt && document.activeElement !== describe) {
      event.preventDefault();
      undoBtn.click();
    }
  };
  doneBtn.addEventListener("click", () => {
    if (!busy) close();
  });
  document.addEventListener("keydown", onKey, true);
  openEditor = { close };

  say(HINT);
  sync();
  void load(path).then(() => {
    if (!picture.src) showToast("The picture could not be opened for editing", true);
  });
}
