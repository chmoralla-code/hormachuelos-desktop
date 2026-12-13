import { listen } from "@tauri-apps/api/event";
import { api, type BrainBuild, type BrainFileDetail, type BrainGraph, type BrainStatus } from "../ipc";
import { motionOn } from "./effects";
import { BrainPainter, Plexus, brainSlots, projector, type Camera, type Projected } from "./brain3d";
import "./brain.css";

/**
 * The brain: the project's knowledge graph, built by graphify (brain.rs) and
 * drawn as neurons.
 *
 *   - The button sits at the start of the status line under the chat box. It
 *     breathes a soft glow while the AI works in that chat, pulses brighter
 *     while the graph is being built or the tools are still arriving, and
 *     rests quietly otherwise.
 *   - A click opens the view over the whole window: every file is a neuron,
 *     coloured by its cluster and sized by how much code it holds, linked to
 *     the files it calls and imports. Neurons the AI reads or edits light up
 *     live and send signals to their neighbours.
 *   - The graph refreshes after every run that changed files; only the changed
 *     files are read again.
 */

// ── shared state ────────────────────────────────────────────────────────────

let status: BrainStatus = { state: "missing" };
const builds = new Map<string, BrainBuild>();
const asked = new Set<string>();
const watchers = new Set<() => void>();
const working = new Map<string, number>();
let started = false;

/** One spelling per folder, whichever way a path was written. */
function keyOf(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function notify() {
  for (const watcher of watchers) watcher();
  view?.refresh();
}

function start() {
  if (started) return;
  started = true;
  void api.brainStatus().then((next) => {
    status = next;
    notify();
  }).catch(() => {});
  void listen<BrainStatus>("brain-status", (event) => {
    status = event.payload;
    notify();
  });
  void listen<BrainBuild>("brain-graph", (event) => {
    builds.set(keyOf(event.payload.project), event.payload);
    notify();
    view?.graphChanged(event.payload);
  });
}

function buildOf(project: string): BrainBuild | undefined {
  const key = keyOf(project);
  const known = builds.get(key);
  if (!known && !asked.has(key)) {
    asked.add(key);
    void api.brainGraphStatus(project).then((build) => {
      if (!builds.has(key) || builds.get(key)!.state !== "building") builds.set(key, build);
      notify();
    }).catch(() => asked.delete(key));
  }
  return known;
}

function buildNow(project: string) {
  if (status.state !== "ready") {
    if (status.state !== "preparing") void api.brainPrepare();
    return;
  }
  void api.brainBuild(project).catch((error) => {
    builds.set(keyOf(project), {
      project,
      state: "failed",
      nodes: 0,
      edges: 0,
      files: 0,
      builtAt: null,
      message: String(error),
      percent: null,
      step: null,
    });
    notify();
  });
}

/**
 * A run in this project ended. When it changed files and the project has a
 * graph, the graph catches up (graphify re-reads only what changed).
 */
export function brainRunEnded(project: string | null, changedFiles: boolean) {
  if (!project || !changedFiles || status.state !== "ready") return;
  if (buildOf(project)?.state === "ready") buildNow(project);
}

function setWorking(project: string | null, on: boolean, was: boolean) {
  if (!project || on === was) return;
  const key = keyOf(project);
  const count = (working.get(key) ?? 0) + (on ? 1 : -1);
  if (count > 0) working.set(key, count);
  else working.delete(key);
  notify();
}

/** The AI touched a file: its neuron fires in the open view. */
export function brainTouch(project: string | null, path: string, wrote: boolean) {
  if (!project || !path) return;
  view?.touch(project, path, wrote);
}

/** The file a tool call reaches, when it names one. */
export function touchedPath(name: string, args: unknown): { path: string; wrote: boolean } | null {
  if (!args || typeof args !== "object") return null;
  const record = args as Record<string, unknown>;
  const reads = name === "read_file" || name === "list_dir";
  const writes =
    name === "write_file" || name === "edit_file" || name === "delete_path" ||
    name === "move_path" || name === "copy_path";
  if (!reads && !writes) return null;
  const path = record.path ?? record.from ?? record.source;
  return typeof path === "string" && path.trim() ? { path: path.trim(), wrote: writes } : null;
}

// ── the button ──────────────────────────────────────────────────────────────

const SVG = "http://www.w3.org/2000/svg";

/** A brain seen from the side: two lobes, folds, and a stem. */
function brainGlyph(size: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("brain-glyph");
  const paths = [
    // left hemisphere
    "M11.5 4.2c-1-1.3-3.2-1.5-4.4-.3-1.4-.2-2.8.9-2.9 2.4-1.3.6-1.9 2.2-1.3 3.5-.9.9-1 2.5-.1 3.5-.3 1.5.6 2.9 2 3.3.3 1.5 1.8 2.5 3.3 2.2.8 1 2.3 1.2 3.4.6",
    // right hemisphere
    "M12.5 4.2c1-1.3 3.2-1.5 4.4-.3 1.4-.2 2.8.9 2.9 2.4 1.3.6 1.9 2.2 1.3 3.5.9.9 1 2.5.1 3.5.3 1.5-.6 2.9-2 3.3-.3 1.5-1.8 2.5-3.3 2.2-.8 1-2.3 1.2-3.4.6",
    // the fissure between them
    "M12 4.6v14.8",
    // folds
    "M7.4 7.6c1 .1 1.8.8 2 1.8M5.6 12.2c1.1-.5 2.4-.2 3.1.7M8 16.2c.3-1 1.2-1.6 2.2-1.6",
    "M16.6 7.6c-1 .1-1.8.8-2 1.8M18.4 12.2c-1.1-.5-2.4-.2-3.1.7M16 16.2c-.3-1-1.2-1.6-2.2-1.6",
  ];
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
  }
  return svg;
}

export class BrainButton {
  readonly node: HTMLButtonElement;
  private label: HTMLElement;
  private card: HTMLElement;
  private running = false;
  private lastProject: string | null = null;
  private poll: number;

  constructor(private project: () => string | null) {
    start();
    this.node = document.createElement("button");
    this.node.type = "button";
    this.node.className = "brain-btn";
    this.node.setAttribute("aria-label", "Knowledge graph");
    this.label = document.createElement("span");
    this.label.className = "brain-btn-label";
    this.card = document.createElement("span");
    this.card.className = "brain-card";
    this.card.setAttribute("role", "tooltip");
    this.node.append(brainGlyph(15), this.label, this.card);
    this.node.addEventListener("click", () => {
      const project = this.project();
      if (project) openBrain(project);
    });
    this.node.addEventListener("mouseenter", () => this.refresh());
    this.watchers = () => this.refresh();
    watchers.add(this.watchers);
    // The chat's project can change under the button (a new folder opened).
    this.poll = window.setInterval(() => {
      if (this.project() !== this.lastProject) this.refresh();
    }, 2000);
    this.unload = () => this.remove();
    window.addEventListener("beforeunload", this.unload);
    this.refresh();
  }

  private watchers: () => void;
  /** Kept so remove() can take it off again: each one holds its whole chat. */
  private unload: () => void;

  /** The chat that owned this button is gone: stop watching and stop the poll,
   *  or a session that opens many chats leaves a timer behind for each. */
  remove() {
    window.clearInterval(this.poll);
    watchers.delete(this.watchers);
    window.removeEventListener("beforeunload", this.unload);
  }

  get isWorking(): boolean {
    return this.running;
  }

  /** The chat started or finished a run. */
  setWorking(on: boolean) {
    setWorking(this.project(), on, this.running);
    this.running = on;
    this.refresh();
  }

  refresh() {
    const project = this.project();
    this.lastProject = project;
    const build = project ? buildOf(project) : undefined;
    let state: string;
    let card: string;
    let label = "";
    if (!project) {
      state = "off";
      card = "Knowledge graph - open a project to map it";
    } else if (status.state === "preparing") {
      state = "preparing";
      label = `${status.percent}%`;
      card = `Getting the brain ready… ${status.percent}% - ${status.step}`;
    } else if (status.state === "failed") {
      state = "idle";
      card = "Knowledge graph - setup didn't finish. Click to try again.";
    } else if (status.state === "missing") {
      state = "idle";
      card = "Knowledge graph - click to set it up";
    } else if (build?.state === "building") {
      state = "building";
      label = `${build.percent ?? 0}%`;
      card = `Mapping this project… ${build.percent ?? 0}%${build.step ? ` - ${build.step}` : ""}`;
    } else if (this.running) {
      state = "thinking";
      card = build?.state === "ready"
        ? `AI is working - ${build.files.toLocaleString()} files mapped. Click to watch it think.`
        : "AI is working - click to map this project";
    } else if (build?.state === "ready") {
      state = "ready";
      card = `Knowledge graph - ${build.files.toLocaleString()} files, ${build.edges.toLocaleString()} links`;
    } else {
      state = "idle";
      card = "Knowledge graph - click to map this project";
    }
    this.node.dataset.state = state;
    this.node.disabled = state === "off";
    this.label.textContent = label;
    this.label.hidden = !label;
    this.card.textContent = card;
  }
}

// ── the view ────────────────────────────────────────────────────────────────

let view: BrainView | null = null;

export function openBrain(project: string) {
  start();
  if (!view) view = new BrainView();
  view.open(project);
}

/** Cluster colours: shades of the brain's own blue and white, so the files
 *  read as part of it while neighbouring clusters still tell apart. */
const PALETTE = [
  "#9cc2ff", "#7fe3ff", "#c7b3ff", "#ffffff", "#8aa6ff", "#b5f1ff",
  "#a9b8ff", "#e0d4ff", "#74c8ff", "#d6e6ff",
];

function colorOf(group: number): string {
  return PALETTE[group % PALETTE.length];
}

interface Neuron {
  path: string;
  name: string;
  symbols: number;
  degree: number;
  group: number;
  /** Where it sits in the brain (brain3d.ts space). */
  x: number;
  y: number;
  z: number;
  r: number;
  /** When it last fired, for the flare. */
  firedAt: number;
  wrote: boolean;
}

interface Signal {
  from: number;
  to: number;
  born: number;
  life: number;
  color: string;
}

/** A three-quarter view from the left, a little from above. */
const HOME_VIEW: Camera = { yaw: 0.42, pitch: -0.22, zoom: 1, panX: 0, panY: 0 };
/** How fast the brain turns on its own, in radians per millisecond. */
const DRIFT = 0.00011;

class BrainView {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private title: HTMLElement;
  private stats: HTMLElement;
  private live: HTMLElement;
  private search: HTMLInputElement;
  private rebuild: HTMLButtonElement;
  private notice: HTMLElement;
  private noticeText: HTMLElement;
  private noticeAction: HTMLButtonElement;
  private panel: HTMLElement;
  private tip: HTMLElement;

  private project = "";
  private graph: BrainGraph | null = null;
  private neurons: Neuron[] = [];
  private links: [number, number, number][] = [];
  private adjacency: number[][] = [];
  private byPath = new Map<string, number>();
  private signals: Signal[] = [];
  private plexus = new Plexus();
  private lastFrame = 0;
  private frame = 0;
  private hover = -1;
  private selected = -1;
  private matches = new Set<number>();
  private camera: Camera = { ...HOME_VIEW };
  /** Each neuron's spot on screen, from the last frame drawn. */
  private projected: Projected[] = [];
  private painter = new BrainPainter();
  /** When the client last turned the brain; it turns itself after a rest. */
  private touchedAt = 0;
  private dragging: {
    x: number; y: number; yaw: number; pitch: number; panX: number; panY: number;
    pan: boolean; moved: boolean;
  } | null = null;
  /** The client panned or zoomed: the view stays where they put it. */
  private moved = false;
  private loading = false;
  /** Why reading the map failed, shown until the next try. */
  private loadError = "";
  private lastSignal = 0;
  private keydown: (event: KeyboardEvent) => void;
  private resized: () => void;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "brain-view";
    this.root.hidden = true;
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", "Knowledge graph");

    const bar = document.createElement("div");
    bar.className = "brain-bar";
    const heading = document.createElement("div");
    heading.className = "brain-heading";
    heading.appendChild(brainGlyph(18));
    this.title = document.createElement("span");
    this.title.className = "brain-title";
    this.stats = document.createElement("span");
    this.stats.className = "brain-stats";
    this.live = document.createElement("span");
    this.live.className = "brain-live";
    this.live.textContent = "AI is working";
    this.live.hidden = true;
    heading.append(this.title, this.stats, this.live);
    this.search = document.createElement("input");
    this.search.className = "brain-search";
    this.search.type = "search";
    this.search.placeholder = "Find a file…";
    this.search.addEventListener("input", () => this.find(this.search.value));
    this.search.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const first = [...this.matches][0];
        if (first !== undefined) this.select(first, true);
      }
    });
    this.rebuild = document.createElement("button");
    this.rebuild.type = "button";
    this.rebuild.className = "brain-rebuild";
    this.rebuild.textContent = "Rebuild";
    this.rebuild.title = "Read the project again (only changed files)";
    this.rebuild.addEventListener("click", () => buildNow(this.project));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "brain-close";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    close.addEventListener("click", () => this.close());
    bar.append(heading, this.search, this.rebuild, close);

    this.canvas = document.createElement("canvas");
    this.canvas.className = "brain-canvas";
    this.ctx = this.canvas.getContext("2d")!;

    this.notice = document.createElement("div");
    this.notice.className = "brain-notice";
    const noticeGlyph = brainGlyph(64);
    this.noticeText = document.createElement("p");
    this.noticeAction = document.createElement("button");
    this.noticeAction.type = "button";
    this.noticeAction.className = "brain-notice-action";
    this.notice.append(noticeGlyph, this.noticeText, this.noticeAction);

    this.panel = document.createElement("aside");
    this.panel.className = "brain-panel";
    this.panel.hidden = true;

    this.tip = document.createElement("div");
    this.tip.className = "brain-tip";
    this.tip.hidden = true;

    this.root.append(this.canvas, bar, this.notice, this.panel, this.tip);
    document.body.appendChild(this.root);

    this.canvas.addEventListener("pointerdown", (event) => this.pointerDown(event));
    this.canvas.addEventListener("pointermove", (event) => this.pointerMove(event));
    this.canvas.addEventListener("pointerup", (event) => this.pointerUp(event));
    this.canvas.addEventListener("pointerleave", () => {
      this.hover = -1;
      this.tip.hidden = true;
    });
    this.canvas.addEventListener("wheel", (event) => this.wheel(event), { passive: false });
    this.canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    this.canvas.addEventListener("dblclick", () => {
      this.camera = { ...HOME_VIEW };
      this.moved = false;
      this.redraw();
    });
    this.keydown = (event) => {
      if (!this.root.hidden && event.key === "Escape") {
        if (this.selected >= 0) this.select(-1);
        else this.close();
      }
    };
    document.addEventListener("keydown", this.keydown);
    this.resized = () => this.resize();
    window.addEventListener("resize", this.resized);
    // A window closed with the view open must leave nothing listening.
    window.addEventListener("beforeunload", () => this.remove());
  }

  open(project: string) {
    const changed = keyOf(project) !== keyOf(this.project);
    this.project = project;
    this.root.hidden = false;
    const name = project.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || project;
    this.title.textContent = name;
    this.resize();
    if (changed) {
      this.graph = null;
      this.neurons = [];
      this.selected = -1;
      this.panel.hidden = true;
      this.search.value = "";
      this.matches.clear();
      this.moved = false;
    }
    this.refresh();
    if (!this.graph) void this.load();
    // A click on the brain of an unmapped project is the ask to map it.
    const build = buildOf(project);
    if (status.state === "ready" && build && build.state === "none") buildNow(project);
    if (status.state === "missing" || status.state === "failed") void api.brainPrepare();
    this.loop();
  }

  close() {
    this.root.hidden = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** The page is going away: unhook everything this view added to the window. */
  remove() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    document.removeEventListener("keydown", this.keydown);
    window.removeEventListener("resize", this.resized);
    this.root.remove();
  }

  /** The tools or this project's graph changed state. */
  refresh() {
    if (this.root.hidden) return;
    const build = buildOf(this.project);
    const key = keyOf(this.project);
    this.live.hidden = !working.has(key);
    this.rebuild.disabled = status.state !== "ready" || build?.state === "building";
    this.rebuild.textContent = build?.state === "building" ? `Mapping… ${build.percent ?? 0}%` : "Rebuild";
    let text = "";
    let action = "";
    let run: (() => void) | null = null;
    if (status.state === "preparing") {
      text = `Getting the brain ready… ${status.percent}%\n${status.step}. This happens once.`;
    } else if (status.state === "missing") {
      text = "The brain needs a one-time setup (about 100 MB).";
      action = "Set it up";
      run = () => void api.brainPrepare();
    } else if (status.state === "failed") {
      text = `The setup didn't finish.\n${status.message}`;
      action = "Try again";
      run = () => void api.brainPrepare();
    } else if (!this.graph && build?.state === "building") {
      text = `Mapping this project… ${build.percent ?? 0}%\n${build.step ?? "Reading the code"} · on this PC, no AI, no tokens`;
    } else if (!this.graph && build?.state === "failed") {
      text = build.message || "The map couldn't be made.";
      action = "Try again";
      run = () => buildNow(this.project);
    } else if (!this.graph && (!build || build.state === "none")) {
      text = "This project has no map yet.\nIt's made on this PC from your code - no AI, no tokens.";
      action = "Map this project";
      run = () => buildNow(this.project);
    } else if (!this.graph && this.loading) {
      text = "Loading the map…";
    } else if (!this.graph && this.loadError) {
      text = this.loadError;
      action = "Try again";
      run = () => {
        this.loadError = "";
        void this.load();
      };
    }
    this.noticeText.textContent = text;
    this.noticeAction.textContent = action;
    this.noticeAction.hidden = !action;
    this.noticeAction.onclick = run;
    this.notice.hidden = !text;
    this.notice.dataset.busy = String(status.state === "preparing" || build?.state === "building");
    if (this.graph) {
      const g = this.graph;
      const shown = `${g.nodes.length.toLocaleString()} files`;
      this.stats.textContent = `${shown} · ${g.totalNodes.toLocaleString()} symbols · ${g.totalEdges.toLocaleString()} links · ${g.groups} clusters · mapped by graphify`;
    } else {
      this.stats.textContent = "";
    }
  }

  graphChanged(build: BrainBuild) {
    if (keyOf(build.project) !== keyOf(this.project)) return;
    this.refresh();
    if (build.state === "ready" && !this.root.hidden) void this.load();
    else if (!this.root.hidden) this.redraw();
  }

  private async load() {
    const build = buildOf(this.project);
    if (status.state !== "ready" || build?.state === "none" || build?.state === "failed" || !build) {
      this.refresh();
      return;
    }
    if (build.state === "building" && !build.builtAt) {
      this.refresh();
      return;
    }
    this.loading = true;
    this.loadError = "";
    this.refresh();
    try {
      const graph = await api.brainView(this.project);
      this.setGraph(graph);
    } catch (error) {
      this.loadError = String(error);
    } finally {
      this.loading = false;
      this.refresh();
    }
  }

  private setGraph(graph: BrainGraph) {
    const previous = new Map(this.neurons.map((n) => [n.path, n]));
    this.graph = graph;
    // Each file gets a place inside the cerebrum. Places come in an order that
    // keeps neighbours together, and files are handed out cluster by cluster,
    // so every cluster fills one region of the brain - busiest files first.
    const order = graph.nodes
      .map((node, index) => ({ node, index }))
      .sort((a, b) => a.node.group - b.node.group || b.node.degree - a.node.degree);
    const slots = brainSlots(order.length);
    const placed: [number, number, number][] = new Array(graph.nodes.length);
    order.forEach(({ index }, k) => {
      placed[index] = slots[k];
    });
    // Smaller neurons when the brain has to hold more of them.
    const crowd = Math.min(1, Math.sqrt(400 / Math.max(1, graph.nodes.length)) * 1.2);
    this.neurons = graph.nodes.map((node, index) => {
      const old = previous.get(node.path);
      return {
        ...node,
        x: placed[index][0],
        y: placed[index][1],
        z: placed[index][2],
        r: Math.min(4.5, 1.2 + Math.sqrt(node.symbols) * 0.28) * Math.max(0.55, crowd),
        firedAt: old?.firedAt ?? -1e9,
        wrote: old?.wrote ?? false,
      };
    });
    this.links = graph.links;
    this.adjacency = this.neurons.map(() => []);
    for (const [a, b] of this.links) {
      this.adjacency[a]?.push(b);
      this.adjacency[b]?.push(a);
    }
    this.byPath = new Map(this.neurons.map((n, i) => [n.path.toLowerCase(), i]));
    if (!previous.size || !this.moved) this.fit();
    if (this.search.value) this.find(this.search.value);
    this.redraw();
  }

  /** The whole brain on screen, from the home view. */
  private fit() {
    this.camera = { ...HOME_VIEW };
  }

  /** Somas grow a little as you zoom in, and never vanish zoomed out. */
  private somaScale(): number {
    return Math.max(0.8, Math.min(1.6, this.camera.zoom));
  }

  private resize() {
    const ratio = window.devicePixelRatio || 1;
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  // ── drawing ──

  private loop() {
    if (this.frame || this.root.hidden) return;
    const step = () => {
      this.frame = 0;
      if (this.root.hidden) return;
      this.draw(performance.now());
      if (motionOn() || this.dragging) {
        this.frame = requestAnimationFrame(step);
      }
    };
    this.frame = requestAnimationFrame(step);
  }

  /** Draw once more when nothing animates (Animations off). */
  private redraw() {
    if (!this.frame) this.loop();
  }

  private draw(now: number) {
    const ctx = this.ctx;
    const ratio = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#02030a";
    ctx.fillRect(0, 0, w, h);
    // A cool glow behind the brain, cyan at its heart fading through violet.
    const glow = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
    glow.addColorStop(0, "rgba(30, 90, 170, 0.26)");
    glow.addColorStop(0.45, "rgba(70, 40, 150, 0.1)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    const moving = motionOn();
    // Long gaps (a stalled window, a background tab) must not spin the brain.
    const dt = this.lastFrame ? Math.min(64, now - this.lastFrame) : 16;
    this.lastFrame = now;
    // At rest the brain turns slowly by itself; never while held, and never
    // with a file open in the panel, which would carry it out of view.
    if (moving && !this.dragging && this.selected < 0 && now - this.touchedAt > 2500) {
      this.camera.yaw += DRIFT * dt;
    }
    this.plexus.draw(ctx, w, h, moving ? dt : 0, this.camera.yaw * 0.02);
    // Darker edges keep the eye on the brain.
    const vignette = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
    vignette.addColorStop(1, "rgba(0, 0, 0, 0.6)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);
    this.painter.paint(ctx, this.camera, w, h);
    if (!this.neurons.length) return;

    const nodes = this.neurons;
    const project = projector(this.camera, w, h);
    this.projected = nodes.map((n) => project(n.x, n.y, n.z, { x: 0, y: 0, scale: 1, depth: 0 }));
    const pos = this.projected.map((p) => [p.x, p.y] as [number, number]);
    const focus = this.selected >= 0 ? this.selected : this.hover;
    const near = new Set<number>(focus >= 0 ? [focus, ...(this.adjacency[focus] ?? [])] : []);
    const dimOthers = near.size > 0 || this.matches.size > 0;

    // Dendrites: one faint stroke for the whole web, curved like fibres.
    ctx.lineWidth = Math.max(0.4, 0.7 * Math.min(1.4, this.camera.zoom));
    ctx.strokeStyle = dimOthers ? "rgba(190, 210, 255, 0.05)" : "rgba(190, 210, 255, 0.16)";
    ctx.beginPath();
    for (const [a, b] of this.links) {
      const [x1, y1] = pos[a], [x2, y2] = pos[b];
      if ((x1 < 0 && x2 < 0) || (x1 > w && x2 > w) || (y1 < 0 && y2 < 0) || (y1 > h && y2 > h)) continue;
      const mx = (x1 + x2) / 2 + (y2 - y1) * 0.12;
      const my = (y1 + y2) / 2 - (x2 - x1) * 0.12;
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(mx, my, x2, y2);
    }
    ctx.stroke();

    if (focus >= 0) {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = colorOf(nodes[focus].group);
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      for (const other of this.adjacency[focus] ?? []) {
        const [x1, y1] = pos[focus], [x2, y2] = pos[other];
        const mx = (x1 + x2) / 2 + (y2 - y1) * 0.12;
        const my = (y1 + y2) / 2 - (x2 - x1) * 0.12;
        ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo(mx, my, x2, y2);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Signals travelling along the fibres.
    if (moving) {
      this.spawnSignals(now);
      ctx.globalCompositeOperation = "lighter";
      this.signals = this.signals.filter((s) => now - s.born < s.life);
      for (const s of this.signals) {
        const t = (now - s.born) / s.life;
        const [x1, y1] = pos[s.from], [x2, y2] = pos[s.to];
        const mx = (x1 + x2) / 2 + (y2 - y1) * 0.12;
        const my = (y1 + y2) / 2 - (x2 - x1) * 0.12;
        const u = 1 - t;
        const x = u * u * x1 + 2 * u * t * mx + t * t * x2;
        const y = u * u * y1 + 2 * u * t * my + t * t * y2;
        const fade = Math.sin(Math.PI * t);
        ctx.fillStyle = s.color;
        ctx.globalAlpha = 0.9 * fade;
        ctx.beginPath();
        ctx.arc(x, y, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.25 * fade;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Somas: a glow, then a bright core.
    ctx.globalCompositeOperation = "lighter";
    const breathe = moving ? 0.5 + 0.5 * Math.sin(now / 900) : 0.5;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const [x, y] = pos[i];
      const depth = this.projected[i];
      const r = n.r * this.somaScale() * depth.scale;
      if (x < -40 || x > w + 40 || y < -40 || y > h + 40) continue;
      // Neurons on the far side of the brain glow through it, dimmer.
      const faded = dimOthers && !near.has(i) && !this.matches.has(i);
      // Neurons on the far side glow through the brain, dimmer.
      const through = Math.min(1, Math.max(0.35, 0.8 - depth.depth * 0.6));
      const color = colorOf(n.group);
      const since = now - n.firedAt;
      const firing = since < 3200;
      ctx.globalAlpha = (faded ? 0.04 : 0.16 + 0.1 * breathe) * through;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = (faded ? 0.25 : 1) * through;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.globalAlpha = (faded ? 0.15 : 0.85) * through;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.8, r * 0.38), 0, Math.PI * 2);
      ctx.fill();
      if (firing) {
        const t = since / 3200;
        ctx.globalAlpha = (1 - t) * 0.9;
        ctx.strokeStyle = n.wrote ? "#ffcf5c" : "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r + 4 + t * 30, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = (1 - t) * 0.6;
        ctx.fillStyle = n.wrote ? "#ffcf5c" : "#ffffff";
        ctx.beginPath();
        ctx.arc(x, y, r * 3.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    // Names: the focused neuron's circle, search hits, and the biggest hubs
    // once zoomed in far enough to read them.
    ctx.font = "12px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    // Search hits are named only while there are few enough to read.
    const labelled = new Set<number>([...near, ...(this.matches.size <= 30 ? this.matches : [])]);
    if (this.camera.zoom > 1.3) {
      for (let i = 0; i < nodes.length; i++) if (nodes[i].r > 4.2) labelled.add(i);
    }
    // The focused neuron's name first; any name that would cover one already
    // written is left out, so neighbours in a cluster stay readable.
    const written: [number, number, number, number][] = [];
    const ordered = [...labelled].sort((a, b) => (a === focus ? -1 : b === focus ? 1 : 0));
    for (const i of ordered) {
      const [x, y] = pos[i];
      if (x < 0 || x > w || y < 0 || y > h) continue;
      const ty = y - nodes[i].r * this.somaScale() * this.projected[i].scale - 6;
      const half = ctx.measureText(nodes[i].name).width / 2 + 3;
      const box: [number, number, number, number] = [x - half, ty - 12, x + half, ty + 3];
      if (written.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) continue;
      written.push(box);
      const strong = i === focus || this.matches.has(i);
      ctx.fillStyle = strong ? "rgba(255,255,255,0.95)" : "rgba(220,220,255,0.6)";
      ctx.fillText(nodes[i].name, x, ty);
    }
  }

  private spawnSignals(now: number) {
    if (!this.links.length || now - this.lastSignal < 70 || this.signals.length > 90) return;
    this.lastSignal = now;
    const [a, b] = this.links[Math.floor(Math.random() * this.links.length)];
    const forward = Math.random() < 0.5;
    this.signals.push({
      from: forward ? a : b,
      to: forward ? b : a,
      born: now,
      life: 900 + Math.random() * 900,
      color: colorOf(this.neurons[forward ? a : b].group),
    });
  }

  /** The AI read or wrote a file: its neuron flares and signals go out. */
  touch(project: string, path: string, wrote: boolean) {
    if (this.root.hidden || keyOf(project) !== keyOf(this.project) || !this.neurons.length) return;
    let rel = path.replace(/\\/g, "/");
    const base = this.project.replace(/\\/g, "/").replace(/\/+$/, "");
    if (rel.toLowerCase().startsWith(base.toLowerCase() + "/")) rel = rel.slice(base.length + 1);
    rel = rel.replace(/^\.\//, "").toLowerCase();
    let index = this.byPath.get(rel);
    if (index === undefined) {
      for (const [key, i] of this.byPath) {
        if (key.endsWith("/" + rel) || rel.endsWith("/" + key)) {
          index = i;
          break;
        }
      }
    }
    if (index === undefined) return;
    const now = performance.now();
    const neuron = this.neurons[index];
    neuron.firedAt = now;
    neuron.wrote = wrote;
    for (const other of (this.adjacency[index] ?? []).slice(0, 14)) {
      this.signals.push({
        from: index,
        to: other,
        born: now + Math.random() * 300,
        life: 700 + Math.random() * 500,
        color: wrote ? "#ffcf5c" : "#ffffff",
      });
    }
    this.redraw();
  }

  // ── pointer ──

  private at(clientX: number, clientY: number): number {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < this.neurons.length; i++) {
      const spot = this.projected[i];
      if (!spot) continue;
      const nx = spot.x, ny = spot.y;
      const r = Math.max(6, this.neurons[i].r * this.somaScale() * spot.scale + 3);
      const d = (nx - x) ** 2 + (ny - y) ** 2;
      if (d < r * r && d < bestDist) {
        best = i;
        bestDist = d;
      }
    }
    return best;
  }

  private pointerDown(event: PointerEvent) {
    this.canvas.setPointerCapture(event.pointerId);
    const c = this.camera;
    this.dragging = {
      x: event.clientX, y: event.clientY, yaw: c.yaw, pitch: c.pitch, panX: c.panX, panY: c.panY,
      // Right button or Shift slides the brain; a plain drag turns it.
      pan: event.button === 2 || event.shiftKey,
      moved: false,
    };
    this.touchedAt = performance.now();
    this.loop();
  }

  private pointerMove(event: PointerEvent) {
    if (this.dragging) {
      const drag = this.dragging;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) this.moved = true;
      if (drag.pan) {
        this.camera.panX = drag.panX + dx;
        this.camera.panY = drag.panY + dy;
      } else {
        this.camera.yaw = drag.yaw + dx * 0.007;
        this.camera.pitch = Math.max(-1.35, Math.min(1.35, drag.pitch - dy * 0.007));
      }
      this.touchedAt = performance.now();
      this.tip.hidden = true;
      this.redraw();
      return;
    }
    const hit = this.at(event.clientX, event.clientY);
    if (hit !== this.hover) {
      this.hover = hit;
      this.redraw();
    }
    if (hit >= 0) {
      const n = this.neurons[hit];
      this.tip.textContent = `${n.path} · ${n.symbols} symbols · ${this.adjacency[hit]?.length ?? 0} connected files`;
      this.tip.style.left = `${event.clientX + 14}px`;
      this.tip.style.top = `${event.clientY + 14}px`;
      this.tip.hidden = false;
      this.canvas.style.cursor = "pointer";
    } else {
      this.tip.hidden = true;
      this.canvas.style.cursor = "grab";
    }
  }

  private pointerUp(event: PointerEvent) {
    const drag = this.dragging;
    this.dragging = null;
    if (drag && !drag.moved) this.select(this.at(event.clientX, event.clientY));
  }

  private wheel(event: WheelEvent) {
    event.preventDefault();
    this.moved = true;
    this.touchedAt = performance.now();
    this.camera.zoom = Math.min(5, Math.max(0.35, this.camera.zoom * Math.exp(-event.deltaY * 0.0015)));
    this.redraw();
  }

  // ── search and detail ──

  private find(text: string) {
    this.matches.clear();
    const query = text.trim().toLowerCase();
    if (query) {
      this.neurons.forEach((n, i) => {
        if ((query.includes("/") ? n.path : n.name).toLowerCase().includes(query)) this.matches.add(i);
      });
    }
    this.redraw();
  }

  private select(index: number, center = false) {
    this.selected = index;
    if (index < 0) {
      this.panel.hidden = true;
      this.redraw();
      return;
    }
    const n = this.neurons[index];
    if (center) {
      // Turn the brain until this neuron faces the viewer.
      this.camera.yaw = -Math.PI / 2 - Math.atan2(n.z, n.x);
      this.camera.panX = 0;
      this.camera.panY = 0;
      this.camera.zoom = Math.max(this.camera.zoom, 1.3);
      this.touchedAt = performance.now();
    }
    this.panel.hidden = false;
    this.panel.replaceChildren();
    const head = document.createElement("div");
    head.className = "brain-panel-head";
    const dot = document.createElement("span");
    dot.className = "brain-dot";
    dot.style.background = colorOf(n.group);
    const name = document.createElement("strong");
    name.textContent = n.name;
    const shut = document.createElement("button");
    shut.type = "button";
    shut.className = "brain-close";
    shut.textContent = "×";
    shut.setAttribute("aria-label", "Close details");
    shut.addEventListener("click", () => this.select(-1));
    head.append(dot, name, shut);
    const path = document.createElement("div");
    path.className = "brain-panel-path";
    path.textContent = n.path;
    const reveal = document.createElement("button");
    reveal.type = "button";
    reveal.className = "brain-panel-reveal";
    reveal.textContent = "Show in folder";
    reveal.addEventListener("click", () => {
      const sep = this.project.includes("\\") ? "\\" : "/";
      void api.revealPath(this.project.replace(/[\\/]+$/, "") + sep + n.path.replace(/\//g, sep));
    });
    const body = document.createElement("div");
    body.className = "brain-panel-body";
    body.textContent = "Loading…";
    this.panel.append(head, path, reveal, body);
    this.redraw();
    void api.brainFile(this.project, n.path).then((detail) => {
      if (this.selected === index) this.fillDetail(body, detail);
    }).catch(() => {
      body.textContent = "";
    });
  }

  private fillDetail(body: HTMLElement, detail: BrainFileDetail) {
    body.replaceChildren();
    const section = (title: string, items: HTMLElement[]) => {
      if (!items.length) return;
      const h = document.createElement("h4");
      h.textContent = title;
      const list = document.createElement("ul");
      list.append(...items.map((item) => {
        const li = document.createElement("li");
        li.appendChild(item);
        return li;
      }));
      body.append(h, list);
    };
    const fileLink = (path: string, links: number) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "brain-file-link";
      button.textContent = path.split("/").pop() || path;
      button.title = `${path} · ${links} link${links === 1 ? "" : "s"}`;
      button.addEventListener("click", () => {
        const index = this.byPath.get(path.toLowerCase());
        if (index !== undefined) this.select(index, true);
      });
      return button;
    };
    section(`Uses (${detail.uses.length})`, detail.uses.map((f) => fileLink(f.path, f.links)));
    section(`Used by (${detail.usedBy.length})`, detail.usedBy.map((f) => fileLink(f.path, f.links)));
    section(
      `Defines (${detail.defines.length})`,
      detail.defines.map((d) => {
        const span = document.createElement("span");
        span.className = "brain-symbol";
        span.textContent = d.name;
        const line = document.createElement("small");
        line.textContent = d.line;
        span.appendChild(line);
        return span;
      })
    );
    if (!body.childElementCount) body.textContent = "Nothing links here yet.";
  }
}
