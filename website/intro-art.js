// The home page intro's artwork (intro.js): an "H" heaped from sketched autumn
// leaves on a full-window canvas. setProgress(0..1) scatters the leaves across
// the window at their own depths and leaves a blurred ghost of the H behind.
//
// Generated from the app's src/components/cover-art.ts (scroll version, Oct 19)
// with esbuild - the site has no build step, so this file is the source now.
const POST = 136;
const GAP = 200;
const TALL = 620;
const BAR = 112;
const SPAN = { w: 800, h: 860 };
const PHI = 0.6180339887;
const SQ2 = 0.4142135623;
const SQ3 = 0.7320508075;
const INK = "rgba(58,30,14,";
const SHADOW = { x: 0.6, y: 1 };
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeInOut = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = state * 1664525 + 1013904223 >>> 0;
    return state / 4294967296;
  };
}
const hsl = ([h, s, l], dl = 0, alpha = 1) => `hsla(${h.toFixed(1)},${s.toFixed(1)}%,${Math.max(4, Math.min(94, l + dl)).toFixed(1)}%,${alpha})`;
function hPath(c) {
  const left = -GAP / 2 - POST;
  const right = GAP / 2;
  const top = -TALL / 2;
  c.beginPath();
  c.roundRect(left, top, POST, TALL, POST / 2);
  c.roundRect(right, top, POST, TALL, POST / 2);
  c.rect(left + POST - 10, -BAR / 2, GAP + 20, BAR);
}
function mask(blur) {
  const canvas = document.createElement("canvas");
  canvas.width = SPAN.w;
  canvas.height = SPAN.h;
  const c = canvas.getContext("2d");
  c.translate(SPAN.w / 2, SPAN.h / 2);
  if (blur) c.filter = `blur(${blur}px)`;
  c.fillStyle = "#fff";
  hPath(c);
  c.fill();
  const data = c.getImageData(0, 0, SPAN.w, SPAN.h).data;
  return (x, y) => {
    const xi = Math.max(0, Math.min(SPAN.w - 1, Math.round(x + SPAN.w / 2)));
    const yi = Math.max(0, Math.min(SPAN.h - 1, Math.round(y + SPAN.h / 2)));
    return data[(yi * SPAN.w + xi) * 4 + 3] / 255;
  };
}
function outline(rand, len, kind, wobble) {
  const width = len * [0.34, 0.2, 0.42, 0.32][kind];
  const side = (sign, skew) => {
    const points = [];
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
function paintLeaf(rand, len, color, scale) {
  const kind = Math.floor(rand() * 4);
  const wobble = (rand() - 0.5) * len * 0.08;
  const points = outline(rand, len, kind, wobble);
  const tilt = 0.6 + rand() * 0.4;
  const jitter = Math.max(0.8, len * 0.03);
  const pad = len * 0.3;
  const sprite = document.createElement("canvas");
  sprite.width = Math.ceil((len + pad * 2) * scale);
  sprite.height = Math.ceil((len * 0.6 + pad * 2) * scale);
  const c = sprite.getContext("2d");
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
  const inkLine = (x0, y0, x1, y1, bend, width, alpha, shake) => {
    c.beginPath();
    for (let s2 = 0; s2 <= 6; s2++) {
      const u = s2 / 6;
      const x = x0 + (x1 - x0) * u + (rand() - 0.5) * shake;
      const y = y0 + (y1 - y0) * u + Math.sin(u * Math.PI) * bend + (rand() - 0.5) * shake;
      if (s2) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.lineWidth = width;
    c.strokeStyle = `${INK}${alpha})`;
    c.stroke();
  };
  trace(jitter * 0.6, len * 0.025, len * 0.02);
  const wash = c.createLinearGradient(0, 0, len, 0);
  wash.addColorStop(0, hsl(color, -8, 0.94));
  wash.addColorStop(1, hsl(color, 10, 0.86));
  c.fillStyle = wash;
  c.fill();
  c.save();
  trace();
  c.clip();
  const gap = Math.max(2.8, len * 0.075);
  const slant = len * 0.5;
  for (let x = -slant; x < len + slant; x += gap) {
    inkLine(x, 0, x + slant * 0.6, len * 0.5, 0, Math.max(0.5, len * 0.01), 0.28, 0.6);
  }
  c.restore();
  for (let pass = 0; pass < 2; pass++) {
    trace(jitter);
    c.lineWidth = Math.max(0.8, len * (pass ? 0.012 : 0.02));
    c.lineJoin = "round";
    c.strokeStyle = `${INK}${pass ? 0.42 : 0.85})`;
    c.stroke();
  }
  inkLine(-len * 0.18, len * 0.04, len * 0.94, wobble * 0.4, wobble * 0.4, Math.max(0.7, len * 0.018), 0.8, jitter * 0.5);
  const pairs = 3 + Math.floor(rand() * 4);
  for (let v = 1; v <= pairs; v++) {
    const u = v / (pairs + 1);
    const reach = Math.sin(Math.PI * Math.pow(u, 0.75)) * len * 0.28;
    for (const sign of [-1, 1]) {
      inkLine(len * u, wobble * u * 0.4, len * (u + 0.12), sign * reach, 0, Math.max(0.45, len * 9e-3), 0.5, jitter * 0.4);
    }
  }
  const shade = document.createElement("canvas");
  shade.width = sprite.width;
  shade.height = sprite.height;
  const s = shade.getContext("2d");
  s.filter = `blur(${Math.max(2, len * 0.08 * scale)}px)`;
  s.scale(scale, scale);
  s.translate(originX, originY);
  s.scale(1, tilt);
  s.beginPath();
  points.forEach(([x, y], i) => i ? s.lineTo(x, y) : s.moveTo(x, y));
  s.closePath();
  s.fillStyle = "rgba(70,32,12,.5)";
  s.fill();
  return { sprite, shade, originX: originX * scale, originY: originY * scale };
}
class CoverArt {
  /** `anchor` gives the box the H should fill, in window pixels. */
  constructor(anchor, stillMotion, count = 520) {
    this.count = count;
    this.leaves = [];
    this.frame = 0;
    this.lastPaint = 0;
    this.dpr = 1;
    /** How far the cover is scrolled, 0..1, and whether to repaint at once. */
    this.progress = 0;
    this.dirty = true;
    this.anchor = anchor;
    this.stillMotion = stillMotion;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "cover-canvas";
    this.ctx = this.canvas.getContext("2d");
    this.build();
    this.ghost = this.paintGhost();
  }
  /** The cover's scroll, 0 (the H whole) to 1 (scattered and settled). */
  setProgress(progress) {
    if (progress === this.progress) return;
    this.progress = progress;
    this.dirty = true;
  }
  paintGhost() {
    const pad = 120;
    const canvas = document.createElement("canvas");
    canvas.width = SPAN.w + pad * 2;
    canvas.height = SPAN.h + pad * 2;
    const c = canvas.getContext("2d");
    c.translate(canvas.width / 2, canvas.height / 2);
    c.filter = "blur(38px)";
    const fill = c.createLinearGradient(-SPAN.w / 2, -SPAN.h / 2, SPAN.w / 2, SPAN.h / 2);
    fill.addColorStop(0, "rgba(249,162,60,0.9)");
    fill.addColorStop(0.55, "rgba(238,106,28,0.9)");
    fill.addColorStop(1, "rgba(200,67,26,0.9)");
    c.fillStyle = fill;
    hPath(c);
    c.fill();
    return canvas;
  }
  /** Place the leaves and paint every sprite once. */
  build() {
    const rand = seeded(20261018);
    const hard = mask(0);
    const soft = mask(26);
    const scale = Math.min(2, Math.max(0.6, (window.devicePixelRatio || 1) * 0.75));
    const picked = [];
    let tries = 0;
    while (picked.length < this.count && tries < 3e5) {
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
    picked.forEach((spot, index) => {
      const i = index + 1;
      const t = (spot.x + 380) / 760 * 0.45 + (spot.y + 400) / 800 * 0.55;
      const color = [6 + i * PHI % 1 * 30, 78 + i * SQ2 % 1 * 20, 50 + i * SQ3 % 1 * 14 + (0.5 - t) * 14];
      const painted = paintLeaf(rand, spot.len, color, scale);
      this.leaves.push({
        ...spot,
        angle: rand() * Math.PI * 2,
        color,
        ...painted,
        sway: rand() < 0.34 ? 0.04 + rand() * 0.05 : 0,
        phase: rand() * Math.PI * 2,
        scatter: {
          angle: Math.atan2(spot.y, spot.x) + (rand() - 0.5) * 1.6,
          reach: 0.18 + Math.pow(rand(), 0.7) * 0.75,
          // Most leaves fall back and shrink; one in eight comes forward.
          depth: rand() < 0.12 ? 1.5 + rand() * 1.3 : 0.25 + rand() * 0.8,
          spin: (rand() - 0.5) * 3,
          driftAngle: rand() * Math.PI * 2,
          driftSpeed: 4 + rand() * 14,
          lag: rand() * 0.35
        }
      });
    });
  }
  start() {
    const loop = (now) => {
      this.frame = requestAnimationFrame(loop);
      if (!this.dirty && now - this.lastPaint < 33) return;
      this.dirty = false;
      this.lastPaint = now;
      this.paint(now / 1e3);
    };
    this.frame = requestAnimationFrame(loop);
  }
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(window.innerWidth * dpr);
    const h = Math.round(window.innerHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
  }
  paint(now) {
    this.resize();
    const c = this.ctx;
    const box = this.anchor();
    const unit = Math.min(box.width / SPAN.w, box.height / SPAN.h);
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const spriteScale = Math.min(2, Math.max(0.6, this.dpr * 0.75));
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const scattered = easeInOut(clamp01((this.progress - 0.03) / 0.5));
    const width = window.innerWidth;
    const height = window.innerHeight;
    const far = Math.max(width, height);
    if (scattered > 0) {
      const g = this.ghost;
      const gw = g.width * unit;
      const gh = g.height * unit;
      // The ghost leaves with the paper, so nothing blurred sits behind the
      // hero headline once the page takes over.
      const handOff = clamp01((this.progress - 0.72) / 0.28);
      c.globalAlpha = 0.3 * scattered * (1 - handOff);
      c.drawImage(g, cx - gw / 2, cy - gh / 2, gw, gh);
      c.globalAlpha = 1;
    }
    for (const pass of ["shade", "leaf"]) {
      for (const leaf of this.leaves) {
        const out = leaf.scatter;
        const t = scattered > 0 ? easeInOut(clamp01((scattered - out.lag) / (1 - out.lag))) : 0;
        if (pass === "shade" && t > 0.6) continue;
        const sway = this.stillMotion ? 0 : Math.sin(now * 1.6 + leaf.phase) * leaf.sway;
        let x = cx + leaf.x * unit;
        let y = cy + leaf.y * unit;
        if (t > 0) {
          const tx = cx + Math.cos(out.angle) * out.reach * far;
          const ty = cy + Math.sin(out.angle) * out.reach * far;
          const bob = this.stillMotion ? 0 : Math.sin(now * 0.4 + leaf.phase) * out.driftSpeed * t;
          x += (tx - x) * t + Math.cos(out.driftAngle) * bob;
          y += (ty - y) * t + Math.sin(out.driftAngle) * bob;
        }
        const depth = 1 + (out.depth - 1) * t;
        const k = unit / spriteScale * depth;
        c.save();
        if (pass === "shade") {
          const off = leaf.len * 0.17 * unit;
          c.translate(x + SHADOW.x * off, y + SHADOW.y * off);
          c.globalAlpha = 1 - t / 0.6;
        } else {
          c.translate(x, y);
          c.globalAlpha = out.depth < 1 ? 1 - t * (1 - out.depth) * 0.75 : 1;
        }
        c.rotate(leaf.angle + sway + out.spin * t);
        c.scale(k, k);
        const image = pass === "shade" ? leaf.shade : leaf.sprite;
        c.drawImage(image, -leaf.originX - leaf.len * spriteScale / 2, -leaf.originY);
        c.restore();
      }
    }
  }
}
export {
  CoverArt,
  paintLeaf,
  seeded
};
