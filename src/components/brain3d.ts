/**
 * The brain view's 3D brain (brain.ts): tens of thousands of glowing dots on
 * the surface of a brain - two hemispheres whose folds stand out in relief,
 * the ridged cerebellum, the stem - that the client can turn and zoom. The
 * project's files sit inside the hemispheres as its brightest neurons, and a
 * slowly drifting web of points fills the space behind.
 *
 * Space: x runs front (-1) to back (+1), y top (-) to bottom (+), z left to
 * right. The dots are plotted straight into a pixel buffer each frame, which
 * keeps 50,000 of them smooth without WebGL.
 */

export type Vec3 = [number, number, number];

/** A small seeded random source, so the brain is the same every time. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 3D value noise. */
function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w
  );
}

function fbm3(x: number, y: number, z: number): number {
  return noise3(x, y, z) * 0.55 + noise3(x * 2.1 + 17, y * 2.1 + 9, z * 2.1 + 3) * 0.3 + noise3(x * 4.3 + 41, y * 4.3 + 23, z * 4.3 + 7) * 0.15;
}

// ── the model ───────────────────────────────────────────────────────────────

/** Dot kinds, from dimmest to brightest. */
const GROOVE = 0, FILL = 1, CREST = 2;

type Rgb = [number, number, number];

/** Colour per dot kind, [front, back]: added per hit, cyan at the front
 *  turning violet towards the back. */
const TINT: Record<number, [Rgb, Rgb]> = {
  [GROOVE]: [[8, 40, 92], [34, 18, 96]],
  [FILL]: [[22, 112, 196], [92, 58, 205]],
  [CREST]: [[160, 236, 255], [218, 196, 255]],
};

/** The translucent body under the dots, [front, back]. */
const BODY: [Rgb, Rgb] = [[3, 14, 30], [11, 6, 32]];

export interface BrainModel {
  /** x, y, z per dot. */
  points: Float32Array;
  kinds: Uint8Array;
  /** 0..1 per dot, a little variation so the surface sparkles. */
  shine: Float32Array;
  /** r, g, b per dot: its kind's colour, cyan at the front turning violet at the back. */
  rgb: Float32Array;
  /** The faint body colour per dot (r, g, b), the same front-to-back blend. */
  bodyRgb: Float32Array;
  count: number;
}

/** Each hemisphere: an ellipsoid beside the midline, reshaped like a brain. */
const HEMI = { cz: 0.25, a: 1.0, b: 0.7, c: 0.5, inner: 0.42, cy: -0.06 };

/** The surface point of hemisphere `side` in direction `d` (unit vector). */
function hemispherePoint(side: number, d: Vec3): Vec3 {
  let x = d[0] * HEMI.a;
  let y = d[1] * HEMI.b;
  let z = d[2] * HEMI.c;
  // The inner face is flat, where the two halves meet.
  if (side * z < 0) z *= HEMI.inner;
  // The temporal lobe hangs down on the outer side, in the middle.
  if (d[1] > 0) {
    const temporal = Math.exp(-((x - 0.02) ** 2) / 0.12) * Math.pow(d[1], 1.4) * (side * d[2] > -0.2 ? 1 : 0.35);
    y += 0.24 * temporal;
    // The frontal lobe's underside is flatter.
    if (x < -0.35) y *= 0.78;
  }
  // Narrower towards the back, fuller at the front.
  z *= 1 - 0.14 * Math.max(0, x) + 0.04 * Math.max(0, -x);
  // A slightly flatter crown.
  if (d[1] < 0) y *= 0.94;
  return [x, y + HEMI.cy, z + side * HEMI.cz];
}

let model: BrainModel | null = null;

/** The brain's dots, built once. */
export function brainModel(): BrainModel {
  if (model) return model;
  const rand = seeded(19);
  const pts: number[] = [];
  const kinds: number[] = [];
  const shine: number[] = [];
  const add = (p: Vec3, kind: number) => {
    pts.push(p[0], p[1], p[2]);
    kinds.push(kind);
    shine.push(rand());
  };
  const fib = (count: number, each: (d: Vec3, i: number) => void) => {
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
      const y = 1 - (2 * (i + 0.5)) / count;
      const t = i * golden + (rand() - 0.5) * 0.9;
      const yj = Math.max(-1, Math.min(1, y + (rand() - 0.5) * (2 / count) * 30));
      const rj = Math.sqrt(1 - yj * yj);
      each([Math.cos(t) * rj, yj, Math.sin(t) * rj], i);
    }
  };

  // Cerebrum: folds are contours of a warped noise field over the surface.
  // Crests stand out and shine, grooves sink in and stay dim.
  for (const side of [-1, 1]) {
    fib(34000, (d) => {
      const p = hemispherePoint(side, d);
      const f = 2.3;
      const wx = fbm3(p[0] * 1.4 + 5, p[1] * 1.4, p[2] * 1.4) * 1.6;
      const wy = fbm3(p[0] * 1.4 + 11, p[1] * 1.4 + 3, p[2] * 1.4 + 8) * 1.6;
      const band = fbm3(p[0] * f + wx, p[1] * f + wy, p[2] * f + side * 3) * 7.5;
      const frac = band - Math.floor(band);
      const crest = Math.min(frac, 1 - frac);
      // The inner face shows no folds from outside; keep it quiet.
      const inner = side * (p[2] - side * HEMI.cz) < -0.12;
      const len = Math.hypot(p[0], p[1] - HEMI.cy, p[2] - side * HEMI.cz) || 1;
      const out: Vec3 = [p[0] / len, (p[1] - HEMI.cy) / len, (p[2] - side * HEMI.cz) / len];
      if (crest < 0.2 && !inner) {
        const lift = 0.022 * (1 - crest / 0.2);
        add([p[0] + out[0] * lift, p[1] + out[1] * lift, p[2] + out[2] * lift], CREST);
      } else if (Math.abs(frac - 0.5) < 0.15 && !inner) {
        if (rand() < 0.5) add([p[0] - out[0] * 0.04, p[1] - out[1] * 0.04, p[2] - out[2] * 0.04], GROOVE);
      } else if (rand() < (inner ? 0.12 : 0.22)) {
        add(p, FILL);
      }
    });
  }

  // Cerebellum: two rounded lobes tucked under the back, each lined with
  // fine curved ridges (folia).
  for (const side of [-1, 1]) {
    const lobe = { x: 0.6, y: 0.42, z: side * 0.19, a: 0.3, b: 0.2, c: 0.27 };
    fib(8000, (d) => {
      const p: Vec3 = [lobe.x + d[0] * lobe.a, lobe.y + d[1] * lobe.b * (d[1] > 0 ? 0.85 : 1), lobe.z + d[2] * lobe.c];
      // The faces where the two lobes press together stay hidden.
      if (side * d[2] < -0.55) return;
      const band = (p[1] - lobe.y) * 28 + (p[0] - lobe.x) * 9 + Math.sin(p[2] * 9) * 0.5;
      const frac = band - Math.floor(band);
      const crest = Math.min(frac, 1 - frac);
      if (crest < 0.17) add(p, CREST);
      else if (rand() < 0.18) add(p, FILL);
    });
  }

  // Stem: a tapering stalk from under the middle, curving slightly forward,
  // with a rounder bulge (the pons) at the top. Scattered dots, a few bright.
  for (let i = 0; i < 1900; i++) {
    const t = rand();
    const cx = 0.3 + 0.05 * t - 0.04 * t * t, cy = 0.32 + 0.56 * t;
    const r = 0.1 - 0.035 * t + (t < 0.25 ? 0.035 * (1 - t / 0.25) : 0);
    const a = rand() * Math.PI * 2;
    const rr = r * (0.85 + 0.15 * rand());
    add([cx + Math.cos(a) * rr * 0.85, cy, Math.sin(a) * rr], rand() < 0.07 ? CREST : FILL);
  }

  // Colour each dot once: its kind's colour, blended front (cyan) to back (violet).
  const count = kinds.length;
  const rgb = new Float32Array(count * 3);
  const bodyRgb = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const back = Math.min(1, Math.max(0, (pts[i * 3] + 1) / 2));
    const [front, rear] = TINT[kinds[i]];
    for (let c = 0; c < 3; c++) {
      rgb[i * 3 + c] = front[c] + (rear[c] - front[c]) * back;
      bodyRgb[i * 3 + c] = BODY[0][c] + (BODY[1][c] - BODY[0][c]) * back;
    }
  }
  model = {
    points: Float32Array.from(pts),
    kinds: Uint8Array.from(kinds),
    shine: Float32Array.from(shine),
    rgb,
    bodyRgb,
    count,
  };
  return model;
}

function insideCerebrum(q: Vec3, margin = 0.82): boolean {
  for (const side of [-1, 1]) {
    const rx = q[0] / HEMI.a;
    const ry = (q[1] - HEMI.cy) / HEMI.b;
    const dz = q[2] - side * HEMI.cz;
    const rz = dz / (side * dz < 0 ? HEMI.c * HEMI.inner : HEMI.c);
    if (rx * rx + ry * ry + rz * rz < margin * margin) return true;
  }
  return false;
}

/** Interleave 10-bit coordinates: nearby points get nearby numbers. */
function morton(x: number, y: number, z: number): number {
  const spread = (v: number) => {
    let n = v & 1023;
    n = (n | (n << 16)) & 0x030000ff;
    n = (n | (n << 8)) & 0x0300f00f;
    n = (n | (n << 4)) & 0x030c30c3;
    n = (n | (n << 2)) & 0x09249249;
    return n;
  };
  return spread(x) | (spread(y) << 1) | (spread(z) << 2);
}

/**
 * `count` places spread through the cerebrum, ordered so that places next to
 * each other in the list sit together in the brain: files of one cluster,
 * given consecutive places, fill one region.
 */
export function brainSlots(count: number): Vec3[] {
  if (count <= 0) return [];
  const rand = seeded(count * 13 + 1);
  const candidate = (): Vec3 => {
    for (;;) {
      const q: Vec3 = [rand() * 2 - 1, rand() * 1.5 - 0.8, rand() * 1.5 - 0.75];
      if (insideCerebrum(q)) return q;
    }
  };
  // Best-candidate sampling: each new place is the farthest of a few tries
  // from those already taken, so places spread evenly. A grid of buckets keeps
  // the nearest-neighbour search cheap.
  const cell = Math.max(0.04, Math.cbrt(2.2 / count));
  const buckets = new Map<string, Vec3[]>();
  const key = (q: Vec3) => `${Math.floor(q[0] / cell)},${Math.floor(q[1] / cell)},${Math.floor(q[2] / cell)}`;
  const nearest = (q: Vec3) => {
    let best = Infinity;
    const bx = Math.floor(q[0] / cell), by = Math.floor(q[1] / cell), bz = Math.floor(q[2] / cell);
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) {
      for (const o of buckets.get(`${bx + dx},${by + dy},${bz + dz}`) ?? []) {
        best = Math.min(best, (o[0] - q[0]) ** 2 + (o[1] - q[1]) ** 2 + (o[2] - q[2]) ** 2);
      }
    }
    return best;
  };
  const places: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    let pick = candidate();
    let far = nearest(pick);
    for (let k = 0; k < 6; k++) {
      const q = candidate();
      const d = nearest(q);
      if (d > far) {
        pick = q;
        far = d;
      }
    }
    places.push(pick);
    const k = key(pick);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k)!.push(pick);
  }
  const code = (q: Vec3) => morton(Math.round((q[0] + 1) * 511), Math.round((q[1] + 1) * 511), Math.round((q[2] + 1) * 511));
  places.sort((a, b) => code(a) - code(b));
  return places;
}

// ── the camera ──────────────────────────────────────────────────────────────

export interface Camera {
  yaw: number;
  pitch: number;
  zoom: number;
  panX: number;
  panY: number;
}

export interface Projected {
  x: number;
  y: number;
  /** Perspective scale: above 1 nearer than the middle, below 1 farther. */
  scale: number;
  /** -1 front .. 1 back. */
  depth: number;
}

const DISTANCE = 3.4;

/** Turns `camera` into a projector for points in brain space. */
export function projector(camera: Camera, w: number, h: number) {
  const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
  const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
  const size = Math.min(w * 0.3, h * 0.4) * camera.zoom;
  const ox = w / 2 + camera.panX, oy = h / 2 + 24 + camera.panY;
  return (x: number, y: number, z: number, out: Projected) => {
    // Centre the brain (it reaches lower than it reaches up), then turn it.
    y -= 0.12;
    const x1 = x * cy - z * sy;
    const z1 = x * sy + z * cy;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    const f = DISTANCE / (DISTANCE + z2);
    out.x = ox + x1 * f * size;
    out.y = oy + y2 * f * size;
    out.scale = f;
    out.depth = z2;
    return out;
  };
}

// ── drawing the dots ────────────────────────────────────────────────────────


/**
 * Plots the brain in two passes. The body: every dot added, faintly and in
 * blue, into a quarter-size buffer that is then blurred - a translucent blue
 * volume, denser (so brighter) where more of the brain lies behind the eye.
 * The surface: the fold crests, and a few dots between them, added sharply at
 * full size on top, nearer dots brighter. A blurred copy of the surface gives
 * the ridges their glow.
 */
export class BrainPainter {
  private canvas = document.createElement("canvas");
  private ctx = this.canvas.getContext("2d")!;
  private image: ImageData | null = null;
  private body = document.createElement("canvas");
  private bodyCtx = this.body.getContext("2d")!;
  private bodyImage: ImageData | null = null;
  private glow = document.createElement("canvas");
  private glowCtx = this.glow.getContext("2d")!;
  private p: Projected = { x: 0, y: 0, scale: 1, depth: 0 };

  paint(target: CanvasRenderingContext2D, camera: Camera, w: number, h: number) {
    const m = brainModel();
    const W = Math.max(1, Math.round(w)), H = Math.max(1, Math.round(h));
    const BW = Math.max(1, Math.round(W / 4)), BH = Math.max(1, Math.round(H / 4));
    if (!this.image || this.image.width !== W || this.image.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.image = this.ctx.createImageData(W, H);
      this.body.width = BW;
      this.body.height = BH;
      this.bodyImage = this.bodyCtx.createImageData(BW, BH);
      this.glow.width = BW;
      this.glow.height = BH;
    }
    const data = this.image.data;
    const bodyData = this.bodyImage!.data;
    data.fill(0);
    bodyData.fill(0);
    const project = projector(camera, W, H);
    const p = this.p;
    const pts = m.points;
    // Zoomed in, crests grow so the folds stay solid rather than sparse.
    const big = camera.zoom > 1.6;
    for (let i = 0; i < m.count; i++) {
      project(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], p);
      const x = p.x | 0, y = p.y | 0;
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
      const kind = m.kinds[i];
      // Front of the brain bright, the far side faint behind it.
      const near = Math.min(1.25, Math.max(0.18, 0.72 - p.depth * 0.55));
      const q = ((y >> 2) * BW + (x >> 2)) * 4;
      if (q < bodyData.length) {
        bodyData[q] += m.bodyRgb[i * 3] * near; bodyData[q + 1] += m.bodyRgb[i * 3 + 1] * near; bodyData[q + 2] += m.bodyRgb[i * 3 + 2] * near; bodyData[q + 3] = 255;
      }
      if (kind !== CREST && m.shine[i] > 0.35) continue;
      const glint = kind === CREST ? 0.65 + 0.6 * m.shine[i] : 0.8 + 0.4 * m.shine[i];
      const k = near * glint;
      const r = m.rgb[i * 3] * k, g = m.rgb[i * 3 + 1] * k, b = m.rgb[i * 3 + 2] * k;
      let o = (y * W + x) * 4;
      data[o] += r; data[o + 1] += g; data[o + 2] += b; data[o + 3] = 255;
      if (kind === CREST && (p.scale > 1.02 || big)) {
        // A second pixel beside it: a fatter, brighter ridge up front.
        o += 4;
        data[o] += r * 0.6; data[o + 1] += g * 0.6; data[o + 2] += b * 0.6; data[o + 3] = 255;
        if (big) {
          o += W * 4;
          data[o] += r * 0.5; data[o + 1] += g * 0.5; data[o + 2] += b * 0.5; data[o + 3] = 255;
        }
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
    this.bodyCtx.putImageData(this.bodyImage!, 0, 0);
    target.save();
    target.globalCompositeOperation = "lighter";
    // The blue volume, softened.
    this.glowCtx.clearRect(0, 0, BW, BH);
    this.glowCtx.filter = "blur(2px)";
    this.glowCtx.drawImage(this.body, 0, 0);
    this.glowCtx.filter = "none";
    target.drawImage(this.glow, 0, 0, w, h);
    // The ridges' glow, then the ridges.
    this.glowCtx.clearRect(0, 0, BW, BH);
    this.glowCtx.filter = "blur(3px)";
    this.glowCtx.drawImage(this.canvas, 0, 0, BW, BH);
    this.glowCtx.filter = "none";
    target.globalAlpha = 0.7;
    target.drawImage(this.glow, 0, 0, w, h);
    target.globalAlpha = 1;
    target.drawImage(this.canvas, 0, 0, w, h);
    target.restore();
  }
}

// ── the web behind ──────────────────────────────────────────────────────────

interface WebNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

/** Points drifting across the screen, joined by lines when they come close. */
export class Plexus {
  private nodes: WebNode[] = [];

  constructor(count = 72) {
    const rand = seeded(11);
    for (let i = 0; i < count; i++) {
      this.nodes.push({
        x: rand(),
        y: rand(),
        vx: (rand() - 0.5) * 0.00003,
        vy: (rand() - 0.5) * 0.00003,
        r: 0.5 + rand() * rand() * 1.6,
      });
    }
  }

  /** `shift` slides the web a little as the brain turns, for depth. */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, dt: number, shift = 0) {
    for (const n of this.nodes) {
      n.x += n.vx * dt;
      n.y += n.vy * dt;
    }
    const wrap = (v: number) => ((v % 1.1) + 1.1) % 1.1 - 0.05;
    const reach = Math.max(150, Math.min(w, h) * 0.22);
    const at = this.nodes.map((n) => [wrap(n.x + shift) * w, wrap(n.y) * h]);
    ctx.lineWidth = 0.7;
    for (let i = 0; i < at.length; i++) {
      const [ax, ay] = at[i];
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[j][0] - ax, dy = at[j][1] - ay;
        const d = Math.hypot(dx, dy);
        if (d > reach) continue;
        ctx.strokeStyle = `rgba(130, 160, 255, ${(1 - d / reach) * 0.2})`;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + dx, ay + dy);
        ctx.stroke();
      }
    }
    this.nodes.forEach((n, i) => {
      const [x, y] = at[i];
      const halo = ctx.createRadialGradient(x, y, 0, x, y, n.r * 4);
      halo.addColorStop(0, "rgba(170, 200, 255, 0.22)");
      halo.addColorStop(1, "rgba(170, 200, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, n.r * 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(225, 235, 255, 0.8)";
      ctx.beginPath();
      ctx.arc(x, y, n.r, 0, Math.PI * 2);
      ctx.fill();
    });
  }
}
