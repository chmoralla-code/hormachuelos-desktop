// The cover's artwork: an "H" heaped from sketched autumn leaves, drawn live on
// a full-window canvas so a third of the leaves can stir in an idle breeze.
//
// The look follows branding/logo-concept/logo-sketch.html (the still logo):
// each leaf its own orange, ink outline in two loose passes, pencil hatching,
// a watercolour wash a touch off the line, and a soft shadow down-right. Each
// leaf is painted once into its own small sprite; a frame only places sprites,
// so a few hundred leaves cost a few hundred image copies, not path work.

/** The H, in its own units: centred on (0,0), about 760 wide and 800 tall. */
const POST = 136;
const GAP = 200;
const TALL = 620;
const BAR = 112;
const SPAN = { w: 800, h: 860 };

const PHI = 0.6180339887;
const SQ2 = 0.4142135623;
const SQ3 = 0.7320508075;
const INK = "rgba(58,30,14,";
/** Where every shadow falls: down and to the right, in page space. */
const SHADOW = { x: 0.6, y: 1 };

type Color = [number, number, number];

interface Leaf {
  x: number;
  y: number;
  len: number;
  angle: number;
  color: Color;
  sprite: HTMLCanvasElement;
  /** Null when the engine had no canvas left for it: the leaf casts no shadow. */
  shade: HTMLCanvasElement | null;
  /** Sprite pixels per H unit, and where the stem sits in the sprite. */
  originX: number;
  originY: number;
  /** A third of the leaves stir in the idle breeze. */
  sway: number;
  phase: number;
}

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const hsl = ([h, s, l]: Color, dl = 0, alpha = 1) =>
  `hsla(${h.toFixed(1)},${s.toFixed(1)}%,${Math.max(4, Math.min(94, l + dl)).toFixed(1)}%,${alpha})`;

/**
 * Whether this engine paints canvas filters at all. WebKit did not for years;
 * setting `filter` there is a plain property write that changes nothing, so a
 * blur is only asked for where it will be seen.
 */
const CANVAS_FILTER =
  typeof CanvasRenderingContext2D !== "undefined" && "filter" in CanvasRenderingContext2D.prototype;

/**
 * A 2d context, or null. WebKit hands back null once the page's canvases pass
 * its memory cap (an older Mac reaches it with a few hundred sprites), and a
 * `!` there threw inside the cover's constructor - at the top of main.ts, so
 * the whole app died to a blank cream window (0.2.90 - 0.2.92 on Macs).
 */
function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext("2d");
  } catch {
    return null;
  }
}

function hPath(c: CanvasRenderingContext2D) {
  const left = -GAP / 2 - POST;
  const right = GAP / 2;
  const top = -TALL / 2;
  c.beginPath();
  c.roundRect(left, top, POST, TALL, POST / 2);
  c.roundRect(right, top, POST, TALL, POST / 2);
  c.rect(left + POST - 10, -BAR / 2, GAP + 20, BAR);
}

/** Inside the H by its geometry: the mask's answer when no canvas can be read. */
function inH(x: number, y: number): number {
  const left = -GAP / 2 - POST;
  const right = GAP / 2;
  const top = -TALL / 2;
  const post = (x0: number) => x >= x0 && x <= x0 + POST && y >= top && y <= top + TALL;
  const bar = x >= left + POST - 10 && x <= right + 10 && y >= -BAR / 2 && y <= BAR / 2;
  return post(left) || post(right) || bar ? 1 : 0;
}

/** Alpha of the H drawn into a canvas, optionally blurred: 0..1 by position. */
function mask(blur: number): (x: number, y: number) => number {
  const canvas = document.createElement("canvas");
  canvas.width = SPAN.w;
  canvas.height = SPAN.h;
  const c = context(canvas);
  if (!c) return inH;
  c.translate(SPAN.w / 2, SPAN.h / 2);
  if (blur && CANVAS_FILTER) c.filter = `blur(${blur}px)`;
  c.fillStyle = "#fff";
  hPath(c);
  c.fill();
  let data: Uint8ClampedArray;
  try {
    data = c.getImageData(0, 0, SPAN.w, SPAN.h).data;
  } catch {
    return inH;
  }
  return (x, y) => {
    const xi = Math.max(0, Math.min(SPAN.w - 1, Math.round(x + SPAN.w / 2)));
    const yi = Math.max(0, Math.min(SPAN.h - 1, Math.round(y + SPAN.h / 2)));
    return data[(yi * SPAN.w + xi) * 4 + 3] / 255;
  };
}

/** A leaf's outline, stem at (0,0) and tip at (len,0). Four shapes. */
function outline(rand: () => number, len: number, kind: number, wobble: number): Array<[number, number]> {
  const width = len * [0.34, 0.2, 0.42, 0.32][kind];
  const side = (sign: number, skew: number) => {
    const points: Array<[number, number]> = [];
    for (let s = 0; s <= 22; s++) {
      const u = s / 22;
      let w = Math.pow(Math.sin(Math.PI * Math.pow(u, kind === 2 ? 0.9 : 0.75)), kind === 1 ? 1.1 : 0.85) * width * skew;
      if (kind === 3 && s > 1 && s < 21) w *= s % 2 ? 1.07 : 0.93;
      points.push([u * len, sign * w + Math.sin(u * Math.PI) * wobble]);
    }
    return points;
  };
  return [...side(-1, 1 + (rand() - 0.5) * 0.18), ...side(1, 1 + (rand() - 0.5) * 0.18).reverse()];
}

/** A painted leaf: its sprite, its shadow (if the engine had a canvas for one), and where its stem sits. */
interface Painted {
  sprite: HTMLCanvasElement;
  shade: HTMLCanvasElement | null;
  originX: number;
  originY: number;
}

/**
 * The shadow is painted at a fraction of the sprite's size: it is a soft blob,
 * so a quarter of the pixels read the same, and canvas memory - the one thing
 * WebKit runs out of on an older Mac - is what the leaves are rationed on.
 */
const SHADE_DOWN = 2;

/**
 * Paint one leaf into its own sprite (and a blurred silhouette for its shadow).
 * Null when the engine has no canvas left for it: that leaf is simply not there.
 */
function paintLeaf(rand: () => number, len: number, color: Color, scale: number, withShade = true): Painted | null {
  const kind = Math.floor(rand() * 4);
  const wobble = (rand() - 0.5) * len * 0.08;
  const points = outline(rand, len, kind, wobble);
  const tilt = 0.6 + rand() * 0.4;
  const jitter = Math.max(0.8, len * 0.03);
  const pad = len * 0.3;
  const sprite = document.createElement("canvas");
  sprite.width = Math.ceil((len + pad * 2) * scale);
  sprite.height = Math.ceil((len * 0.6 + pad * 2) * scale);
  const c = context(sprite);
  if (!c) return null;
  const originX = pad;
  const originY = (len * 0.6 + pad * 2) / 2;
  c.scale(scale, scale);
  c.translate(originX, originY);
  c.scale(1, tilt);

  const trace = (shake = 0, dx = 0, dy = 0) => {
    c.beginPath();
    points.forEach(([x, y], i) => {
      const px = x + dx + (rand() - 0.5) * shake;
      const py = y + dy + (rand() - 0.5) * shake;
      if (i) c.lineTo(px, py);
      else c.moveTo(px, py);
    });
    c.closePath();
  };
  const inkLine = (x0: number, y0: number, x1: number, y1: number, bend: number, width: number, alpha: number, shake: number) => {
    c.beginPath();
    for (let s = 0; s <= 6; s++) {
      const u = s / 6;
      const x = x0 + (x1 - x0) * u + (rand() - 0.5) * shake;
      const y = y0 + (y1 - y0) * u + Math.sin(u * Math.PI) * bend + (rand() - 0.5) * shake;
      if (s) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.lineWidth = width;
    c.strokeStyle = `${INK}${alpha})`;
    c.stroke();
  };

  // Watercolour wash, a touch off the line like quick hand colouring.
  trace(jitter * 0.6, len * 0.025, len * 0.02);
  const wash = c.createLinearGradient(0, 0, len, 0);
  wash.addColorStop(0, hsl(color, -8, 0.94));
  wash.addColorStop(1, hsl(color, 10, 0.86));
  c.fillStyle = wash;
  c.fill();

  // Pencil hatching on the shadow half.
  c.save();
  trace();
  c.clip();
  const gap = Math.max(2.8, len * 0.075);
  const slant = len * 0.5;
  for (let x = -slant; x < len + slant; x += gap) {
    inkLine(x, 0, x + slant * 0.6, len * 0.5, 0, Math.max(0.5, len * 0.01), 0.28, 0.6);
  }
  c.restore();

  // Ink outline: two loose passes that never quite agree.
  for (let pass = 0; pass < 2; pass++) {
    trace(jitter);
    c.lineWidth = Math.max(0.8, len * (pass ? 0.012 : 0.02));
    c.lineJoin = "round";
    c.strokeStyle = `${INK}${pass ? 0.42 : 0.85})`;
    c.stroke();
  }

  // Midrib and stem, then paired side veins.
  inkLine(-len * 0.18, len * 0.04, len * 0.94, wobble * 0.4, wobble * 0.4, Math.max(0.7, len * 0.018), 0.8, jitter * 0.5);
  const pairs = 3 + Math.floor(rand() * 4);
  for (let v = 1; v <= pairs; v++) {
    const u = v / (pairs + 1);
    const reach = Math.sin(Math.PI * Math.pow(u, 0.75)) * len * 0.28;
    for (const sign of [-1, 1]) {
      inkLine(len * u, wobble * u * 0.4, len * (u + 0.12), sign * reach, 0, Math.max(0.45, len * 0.009), 0.5, jitter * 0.4);
    }
  }

  // The shadow: the same silhouette, dark and soft. (A still picture casts
  // all its leaves' shadows in one pass instead; see paintLeafWord.)
  if (!withShade) return { sprite, shade: null, originX: originX * scale, originY: originY * scale };
  const shade = document.createElement("canvas");
  shade.width = Math.ceil(sprite.width / SHADE_DOWN);
  shade.height = Math.ceil(sprite.height / SHADE_DOWN);
  const s = context(shade);
  if (!s) return { sprite, shade: null, originX: originX * scale, originY: originY * scale };
  const shadeScale = scale / SHADE_DOWN;
  if (CANVAS_FILTER) s.filter = `blur(${Math.max(1, len * 0.08 * shadeScale)}px)`;
  s.scale(shadeScale, shadeScale);
  s.translate(originX, originY);
  s.scale(1, tilt);
  s.beginPath();
  points.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  s.fillStyle = "rgba(70,32,12,.5)";
  s.fill();

  return { sprite, shade, originX: originX * scale, originY: originY * scale };
}

/** The leaf word's letters: a heavy face, in its own units. */
const WORD_FONT = 300;
const WORD_CAP = WORD_FONT * 0.72;
const WORD_TRACK = WORD_FONT * 0.12;
const WORD_PAD = 46;
const WORD_FACE = `900 ${WORD_FONT}px "Arial Black", "Segoe UI Black", "Helvetica Neue", Arial, sans-serif`;

/** Draw the word's letters, tracked, into a context already in word units. */
function wordLetters(c: CanvasRenderingContext2D, word: string, widths: number[]) {
  c.font = WORD_FACE;
  c.textBaseline = "alphabetic";
  let x = WORD_PAD;
  [...word].forEach((letter, i) => {
    c.fillText(letter, x, WORD_PAD + WORD_CAP);
    x += widths[i] + WORD_TRACK;
  });
}

/**
 * A word heaped from the same sketched leaves as the H - each letter its own
 * pile - with every leaf's shadow and a soft shadow under the whole word.
 * Painted once, still, into a canvas `cssHeight` pixels tall. `shadows: false`
 * leaves every shadow out, for dark backgrounds where they read as a brown slab.
 */
export function paintLeafWord(word: string, cssHeight: number, shadows = true): HTMLCanvasElement {
  // No canvas to be had: throw, and leafWordInto keeps the plain text.
  const ctx = (canvas: HTMLCanvasElement) => {
    const c = context(canvas);
    if (!c) throw new Error("no 2d context for the leaf word");
    return c;
  };
  const measure = ctx(document.createElement("canvas"));
  measure.font = WORD_FACE;
  const widths = [...word].map((letter) => measure.measureText(letter).width);
  const w = Math.ceil(widths.reduce((sum, width) => sum + width, 0) + WORD_TRACK * (word.length - 1) + WORD_PAD * 2);
  const h = Math.ceil(WORD_CAP + WORD_PAD * 2);

  // The letters as a mask, sharp and soft, read back by position.
  const maskOf = (blur: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const c = ctx(canvas);
    if (blur && CANVAS_FILTER) c.filter = `blur(${blur}px)`;
    c.fillStyle = "#fff";
    wordLetters(c, word, widths);
    const data = c.getImageData(0, 0, w, h).data;
    return (x: number, y: number) => {
      const xi = Math.max(0, Math.min(w - 1, Math.round(x)));
      const yi = Math.max(0, Math.min(h - 1, Math.round(y)));
      return data[(yi * w + xi) * 4 + 3] / 255;
    };
  };
  const hard = maskOf(0);
  const soft = maskOf(7);
  let ink = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (hard(x, y) > 0.5) ink += 4;

  const dpr = window.devicePixelRatio || 1;
  const scale = (cssHeight * dpr) / h;
  const out = document.createElement("canvas");
  out.width = Math.ceil(w * scale);
  out.height = Math.ceil(h * scale);
  const c = ctx(out);

  // The shadow behind the whole word, down and to the right like every leaf's.
  if (shadows) {
    c.save();
    c.setTransform(scale, 0, 0, scale, 0, 0);
    if (CANVAS_FILTER) c.filter = `blur(${Math.max(2, 9 * scale)}px)`;
    c.translate(SHADOW.x * 14, SHADOW.y * 14);
    c.fillStyle = "rgba(80,38,14,.3)";
    wordLetters(c, word, widths);
    c.restore();
  }

  // Leaves: enough to cover every letter about twice over, big ones first.
  // Sprites hold spriteScale pixels per word unit.
  const spriteScale = Math.max(0.35, scale);
  const rand = seeded(20261019);
  const target = Math.round((ink * 2) / 330);
  const picked: Array<{ x: number; y: number; len: number }> = [];
  for (let tries = 0; picked.length < target && tries < target * 60; tries++) {
    const x = rand() * w;
    const y = rand() * h;
    const d = soft(x, y);
    if (rand() > Math.pow(d, 1.7)) continue;
    const len = hard(x, y) > 0.5 ? 22 + Math.pow(rand(), 1.4) * 26 : 10 + rand() * 12 * d;
    picked.push({ x, y, len });
  }
  picked.sort((a, b) => b.len - a.len);

  // Every leaf onto one layer; its shadow is that layer, darkened and soft,
  // laid down-right underneath - one blur for the lot instead of one a leaf.
  const layer = document.createElement("canvas");
  layer.width = out.width;
  layer.height = out.height;
  const l = ctx(layer);
  picked.forEach((spot, index) => {
    const i = index + 1;
    const t = (spot.x / w) * 0.45 + (spot.y / h) * 0.55;
    const color: Color = [6 + ((i * PHI) % 1) * 30, 78 + ((i * SQ2) % 1) * 20, 50 + ((i * SQ3) % 1) * 14 + (0.5 - t) * 14];
    const angle = rand() * Math.PI * 2;
    const leaf = paintLeaf(rand, spot.len, color, spriteScale, false);
    if (!leaf) return;
    l.setTransform(scale, 0, 0, scale, 0, 0);
    l.translate(spot.x, spot.y);
    l.rotate(angle);
    l.scale(1 / spriteScale, 1 / spriteScale);
    l.drawImage(leaf.sprite, -leaf.originX - (spot.len * spriteScale) / 2, -leaf.originY);
  });
  const lift = 4 * scale;
  if (!shadows) {
    // No shadows: the leaves alone.
  } else if (CANVAS_FILTER) {
    c.filter = `brightness(0.25) sepia(1) blur(${Math.max(1, 2.2 * scale)}px) opacity(0.55)`;
    c.drawImage(layer, SHADOW.x * lift, SHADOW.y * lift);
    c.filter = "none";
  } else {
    // No filters: a faint copy of the leaves, offset, stands in for the shadow.
    c.globalAlpha = 0.25;
    c.drawImage(layer, SHADOW.x * lift, SHADOW.y * lift);
    c.globalAlpha = 1;
  }
  c.drawImage(layer, 0, 0);
  return out;
}

/**
 * Swap the text of `holders` for the leaf word, `em` of their font size tall
 * and never wider than the window. The text shows until the picture is ready;
 * the picture is kept in local storage per size, since painting it takes about
 * half a second and only the first use at a size should pay for that.
 */
export function leafWordInto(holders: HTMLElement[], word: string, em: number) {
  const first = holders[0];
  if (!first) return;
  const fontSize = parseFloat(getComputedStyle(first).fontSize) || 26;
  const key = `horma.leafWord.v1.${word}.${Math.round(fontSize * em * (window.devicePixelRatio || 1))}`;
  let url: string | null = null;
  try {
    url = localStorage.getItem(key);
  } catch {
    /* no storage: paint every time */
  }
  if (!url) {
    try {
      url = paintLeafWord(word, fontSize * em).toDataURL("image/png");
      localStorage.setItem(key, url);
    } catch {
      if (!url) return; // No canvas: the plain text stays.
    }
  }
  const image = new Image();
  image.onload = () => {
    const width = `min(${((image.naturalWidth / image.naturalHeight) * em).toFixed(2)}em, 92vw)`;
    holders.forEach((holder, i) => {
      const picture = i ? (image.cloneNode() as HTMLImageElement) : image;
      picture.className = "leaf-word";
      picture.alt = "";
      picture.style.width = width;
      holder.setAttribute("aria-label", word);
      // Only the plain-text name goes: anything else in the holder (the mascot) stays.
      for (const node of [...holder.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
      holder.classList.add("is-leaves");
      holder.prepend(picture);
    });
  };
  image.src = url;
}

/**
 * How many leaves heap the H. Fewer on a small machine: each sprite is two
 * canvases, and a four-core Mac both paints them slower and runs into WebKit's
 * canvas memory sooner.
 */
const LEAF_COUNT = (navigator.hardwareConcurrency ?? 8) <= 4 ? 300 : 520;

/**
 * The longest one frame spends painting sprites before it yields. The H fills
 * in over a few frames instead of being painted whole before the first one,
 * so the page keeps answering (and beating for the watchdog) while it does.
 */
const BUILD_BUDGET_MS = 8;

/** A leaf with its place chosen and its sprite still to paint. */
interface Spot {
  x: number;
  y: number;
  len: number;
  /** Its rank by size, 1 first: what the leaf's colour is drawn from. */
  index: number;
}

export class CoverArt {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private leaves: Leaf[] = [];
  /** Leaves placed but not yet painted; `buildSome` works through them. */
  private pending: Spot[] = [];
  private rand = seeded(20261018);
  /** Sprite pixels per H unit: the size they will be seen at, a little over
   *  for high-density screens. */
  private spriteScale = Math.min(2, Math.max(0.6, (window.devicePixelRatio || 1) * 0.75));
  private anchor: () => DOMRect;
  private frame = 0;
  private lastPaint = 0;
  private stillMotion: boolean;
  private dpr = 1;

  /** `anchor` gives the box the H should fill, in window pixels. */
  constructor(anchor: () => DOMRect, stillMotion: boolean) {
    this.anchor = anchor;
    this.stillMotion = stillMotion;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "cover-canvas";
    this.ctx = context(this.canvas);
    this.pending = this.place();
  }

  /**
   * Choose where every leaf goes. Cheap - two masks and some arithmetic - so
   * the cover is on screen at once; the sprites are painted a few per frame.
   */
  private place(): Spot[] {
    const rand = this.rand;
    const hard = mask(0);
    const soft = mask(26);
    const picked: Array<{ x: number; y: number; len: number }> = [];
    let tries = 0;
    while (picked.length < LEAF_COUNT && tries < 300000) {
      tries++;
      const x = (rand() - 0.5) * 760;
      const y = (rand() - 0.5) * 800;
      const d = soft(x, y);
      if (rand() > Math.pow(d, 1.7)) continue;
      const inside = hard(x, y) > 0.5;
      const len = inside ? 38 + Math.pow(rand(), 1.4) * 50 : 16 + rand() * 22 * d;
      picked.push({ x, y, len });
    }
    picked.sort((a, b) => b.len - a.len);
    return picked.map((spot, index) => ({ ...spot, index: index + 1 }));
  }

  /** Paint the next sprites, big ones first, inside one frame's budget. */
  private buildSome() {
    const started = performance.now();
    while (this.pending.length && performance.now() - started < BUILD_BUDGET_MS) {
      const spot = this.pending.shift()!;
      const i = spot.index;
      // The overall shading: lighter top-left, deeper bottom-right.
      const t = ((spot.x + 380) / 760) * 0.45 + ((spot.y + 400) / 800) * 0.55;
      const color: Color = [6 + ((i * PHI) % 1) * 30, 78 + ((i * SQ2) % 1) * 20, 50 + ((i * SQ3) % 1) * 14 + (0.5 - t) * 14];
      const painted = paintLeaf(this.rand, spot.len, color, this.spriteScale);
      const angle = this.rand() * Math.PI * 2;
      const sway = this.rand() < 0.34 ? 0.04 + this.rand() * 0.05 : 0;
      const phase = this.rand() * Math.PI * 2;
      // No canvas left for this one: the H is a leaf thinner, and still an H.
      if (!painted) continue;
      this.leaves.push({ x: spot.x, y: spot.y, len: spot.len, angle, color, ...painted, sway, phase });
    }
  }

  start() {
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop);
      if (this.pending.length) this.buildSome();
      // The idle breeze needs no more than 30 frames a second.
      if (now - this.lastPaint < 33) return;
      this.lastPaint = now;
      this.paint(now / 1000);
    };
    this.frame = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(window.innerWidth * dpr);
    const h = Math.round(window.innerHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
  }

  private paint(now: number) {
    this.resize();
    const c = this.ctx;
    if (!c) return;
    const box = this.anchor();
    const unit = Math.min(box.width / SPAN.w, box.height / SPAN.h);
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const spriteScale = Math.min(2, Math.max(0.6, this.dpr * 0.75));
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Shadows first, so no leaf's shadow falls on a leaf above it.
    for (const pass of ["shade", "leaf"] as const) {
      for (const leaf of this.leaves) {
        const image = pass === "shade" ? leaf.shade : leaf.sprite;
        if (!image) continue;
        const sway = this.stillMotion ? 0 : Math.sin(now * 1.6 + leaf.phase) * leaf.sway;
        const x = cx + leaf.x * unit;
        const y = cy + leaf.y * unit;
        // The shadow sprite holds fewer pixels per unit; it is drawn larger.
        const down = pass === "shade" ? SHADE_DOWN : 1;
        const k = (unit / spriteScale) * down;
        c.save();
        if (pass === "shade") {
          const off = leaf.len * 0.17 * unit;
          c.translate(x + SHADOW.x * off, y + SHADOW.y * off);
        } else {
          c.translate(x, y);
        }
        c.rotate(leaf.angle + sway);
        c.scale(k, k);
        c.drawImage(image, (-leaf.originX - (leaf.len * spriteScale) / 2) / down, -leaf.originY / down);
        c.restore();
      }
    }
  }
}
