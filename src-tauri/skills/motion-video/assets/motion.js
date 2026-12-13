/* motion.js - the motion-video runtime. Load with <script src="motion.js">.
 * Everything here is a pure function of time or a DOM builder: it drives a
 * scene through window.seek(t) and never reads the wall clock itself.
 * Global name: M. */
(function () {
  "use strict";

  // ---------- progress ----------
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const prog = (t, a, b) => (b === a ? (t >= b ? 1 : 0) : clamp((t - a) / (b - a)));
  const lerp = (a, b, p) => a + (b - a) * p;
  const smoothstep = (p) => p * p * (3 - 2 * p);

  // ---------- easing ----------
  const e = {
    linear: (p) => p,
    inQuad: (p) => p * p,
    outQuad: (p) => 1 - (1 - p) * (1 - p),
    inOutQuad: (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2),
    inCubic: (p) => p * p * p,
    outCubic: (p) => 1 - Math.pow(1 - p, 3),
    inOutCubic: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    inQuart: (p) => p * p * p * p,
    outQuart: (p) => 1 - Math.pow(1 - p, 4),
    inExpo: (p) => (p <= 0 ? 0 : Math.pow(2, 10 * p - 10)),
    outExpo: (p) => (p >= 1 ? 1 : 1 - Math.pow(2, -10 * p)),
    inOutExpo: (p) =>
      p <= 0 ? 0 : p >= 1 ? 1 : p < 0.5 ? Math.pow(2, 20 * p - 10) / 2 : (2 - Math.pow(2, -20 * p + 10)) / 2,
    inSine: (p) => 1 - Math.cos((p * Math.PI) / 2),
    outSine: (p) => Math.sin((p * Math.PI) / 2),
    inOutSine: (p) => -(Math.cos(Math.PI * p) - 1) / 2,
    outBack: (p) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2),
    outElastic: (p) =>
      p <= 0 ? 0 : p >= 1 ? 1 : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
    outBounce: (p) => {
      const n = 7.5625, d = 2.75;
      if (p < 1 / d) return n * p * p;
      if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
      if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
      return n * (p -= 2.625 / d) * p + 0.984375;
    },
  };

  // A spring: overshoots then settles. mass/stiffness/damping feel knobs.
  const spring = (p, stiffness = 170, damping = 18) =>
    1 - Math.exp(-damping * p) * Math.cos(Math.sqrt(stiffness) * p * Math.PI * 0.5);

  // ---------- timing helpers ----------
  // tween(t, a, b, from, to, easeFn): eased value for t inside [a, b].
  const tween = (t, a, b, from, to, ease = e.outCubic) => lerp(from, to, ease(prog(t, a, b)));
  // Presence envelope: eases in at a, eases out at b. fin/fout = fade lengths.
  const band = (t, a, b, fin = 0.4, fout = 0.35) =>
    Math.min(e.outCubic(prog(t, a, a + fin)), 1 - e.outCubic(prog(t, b - fout, b)));
  // Which of N slots t lands in, with each item's local 0..1 progress:
  // seq(t, [1.0, 2.5, 4.0]) -> { i, p } where p is progress into beat i.
  const seq = (t, starts) => {
    let i = 0;
    for (let k = 0; k < starts.length; k++) if (t >= starts[k]) i = k;
    const next = i + 1 < starts.length ? starts[i + 1] : starts[i] + 1;
    return { i, p: prog(t, starts[i], next) };
  };
  // Staggered progress for item i of n: heads starts first by default.
  const stagger = (t, i, start, gap = 0.08, dur = 0.5) => prog(t, start + i * gap, start + i * gap + dur);
  // ---------- speed ----------
  // FILM.speed: one number for everything, or { text, elements, transitions,
  // typing } (a missing part is 1). 1 is the pace the templates were written
  // at; 2 is everything twice as fast. Held to 0.5..3 so a typo cannot freeze
  // or strobe a film. A scene multiplies its time inside a shot by the part's
  // speed, and divides a transition's length by it.
  const SPEED_PARTS = ["text", "elements", "transitions", "typing"];
  const speedOf = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? clamp(Number(v), 0.5, 3) : 1);
  const speeds = (v) => Object.fromEntries(SPEED_PARTS.map((k) => [k, speedOf(v && typeof v === "object" ? v[k] : v)]));
  // A repeating pulse 0..1..0 with a given period.
  const pulse = (t, period = 1.6) => (Math.sin((t / period) * Math.PI * 2 - Math.PI / 2) + 1) / 2;

  // ---------- kinetic type ----------
  // Split a node's text into per-char or per-word spans you can animate one
  // by one: M.split(el, "chars") -> [span...]. Runs once at build time.
  function split(el, mode = "chars") {
    const text = el.textContent;
    el.textContent = "";
    const parts = mode === "words" ? text.split(/(\s+)/) : [...text];
    const spans = [];
    for (const part of parts) {
      if (mode === "words" && /^\s+$/.test(part)) {
        el.appendChild(document.createTextNode(" "));
        continue;
      }
      const span = document.createElement("span");
      span.style.display = "inline-block";
      span.textContent = mode === "words" ? part : part === " " ? " " : part;
      el.appendChild(span);
      spans.push(span);
    }
    return spans;
  }
  // Per-char reveal: chars rise in one by one, then hold.
  function charReveal(spans, t, start, gap = 0.03, dur = 0.5) {
    spans.forEach((s, i) => {
      const p = e.outCubic(stagger(t, i, start, gap, dur));
      s.style.opacity = p;
      s.style.transform = `translateY(${lerp(0.9, 0, p)}em)`;
    });
  }
  // Typewriter: the element gains text one char at a time; caret optional.
  function typewriter(el, t, text, start = 0, cps = 28, caret = true) {
    const n = Math.floor(Math.max(0, t - start) * cps);
    el.textContent = text.slice(0, Math.min(n, text.length)) + (caret && n < text.length ? "▍" : "");
    return n >= text.length;
  }
  // Animated number: counter(el, t, a, b, from, to, fmt).
  function counter(el, t, a, b, from, to, fmt = (v) => Math.round(v).toLocaleString()) {
    el.textContent = fmt(tween(t, a, b, from, to, e.outQuart));
  }

  // ---------- camera ----------
  // The tour pattern: a recording (recW × recH px) sits inside a viewport
  // (viewW × viewH). push() returns the transform that parks `focus` (a point
  // or {x,y,w,h} box in recording pixels) at the viewport centre at `zoom`,
  // clamped so the viewport never shows outside the recording.
  function push(focus, zoom, recW, recH, viewW, viewH) {
    const cx = focus.w !== undefined ? focus.x + focus.w / 2 : focus.x;
    const cy = focus.h !== undefined ? focus.y + focus.h / 2 : focus.y;
    const scale = (viewW / recW) * zoom;
    const halfW = viewW / (2 * scale), halfH = viewH / (2 * scale);
    const x = Math.max(Math.min(cx, recW - halfW), halfW);
    const y = Math.max(Math.min(cy, recH - halfH), halfH);
    return { x, y, scale, transform: `translate(${viewW / 2 - x * scale}px, ${viewH / 2 - y * scale}px) scale(${scale})` };
  }
  // Blend two camera targets through p.
  const camLerp = (a, b, p) => ({
    x: lerp(a.x, b.x, p),
    y: lerp(a.y, b.y, p),
    scale: lerp(a.scale ?? a.s, b.scale ?? b.s, p),
  });

  // ---------- cuts ----------
  // The film turns on the music's drop (detect-beats.mjs drop_sec, made with
  // --start <music start>): the cut nearest it moves onto it, if that keeps every shot
  // at least `gap` long and the move is under `reach` seconds. Templates run
  // their planned cuts through this.
  function dropCut(cuts, drop, gap = 0.6, reach = 1.5) {
    if (!Number.isFinite(drop) || cuts.length < 2) return cuts;
    let i = 1;
    for (let k = 1; k < cuts.length; k++) if (Math.abs(cuts[k] - drop) < Math.abs(cuts[i] - drop)) i = k;
    const lo = cuts[i - 1] + gap, hi = (cuts[i + 1] ?? Infinity) - gap;
    if (Math.abs(cuts[i] - drop) > reach || drop < lo || drop > hi) return cuts;
    const out = cuts.slice();
    out[i] = drop;
    return out;
  }
  // Motion blur for the moves around each cut, where transitions whip, slide
  // and zoom; held frames get one sample, so a render costs little more.
  //   window.motionBlur = M.cutBlur(CUTS);  (render-video.mjs reads it)
  const cutBlur = (cuts, win = 0.22) => ({
    samples: 12, shutter: 0, cuts: cuts.slice(1),
    speed: (t) => Math.max(0, ...cuts.slice(1).map((c) => (1 - Math.abs(t - c) / win) ** 2 * (Math.abs(t - c) < win ? 1 : 0))),
  });
  // The end card gets at least `hold` seconds (its reveal plus 2s with the
  // address readable): the last cut moves earlier when the plan left less,
  // but never leaves the shot before it under `gap` seconds.
  function endHold(cuts, end, hold = 2.8, gap = 1.2) {
    const n = cuts.length;
    if (n < 2 || end - cuts[n - 1] >= hold) return cuts;
    const out = cuts.slice();
    out[n - 1] = Math.min(cuts[n - 1], Math.max(cuts[n - 2] + gap, end - hold));
    return out;
  }
  const COVER_KINDS = ["wipe", "flash", "iris", "cut"];
  function coverCut(stage, cuts, kinds, opts = {}) {
    const list = [opts.cut ?? []].flat();
    for (const kind of [...list, ...kinds]) {
      if (kind != null && !COVER_KINDS.includes(kind)) throw new Error(`unknown cut "${kind}" - use ${COVER_KINDS.join(", ")}`);
    }
    const plan = cuts.map((_, i) => (i === 0 ? "cut" : kinds[i] ?? list[(i - 1) % Math.max(1, list.length)] ?? "cut"));
    const len = opts.length ?? 0.32;
    const layer = document.createElement("div");
    layer.className = "cover-cut";
    layer.style.cssText = `position:absolute;inset:0;overflow:hidden;pointer-events:none;display:none;z-index:${opts.z ?? 5}`;
    const panel = document.createElement("div"), bar = document.createElement("div");
    panel.style.cssText = `position:absolute;top:0;bottom:0;width:100%;background:${opts.accent ?? "var(--accent)"}`;
    bar.style.cssText = `position:absolute;top:0;bottom:0;width:6%;background:${opts.ink ?? "var(--ink, #111)"}`;
    layer.append(panel, bar);
    // Under the grain, when the stage has one, so the panel is filmed like the shots.
    stage.insertBefore(layer, [...stage.children].find((c) => c.id === "grain") ?? null);
    const seek = (t) => {
      let i = 0;
      for (let k = 1; k < cuts.length; k++) if (plan[k] !== "cut" && Math.abs(t - cuts[k]) < len / 2) i = k;
      layer.style.display = i ? "block" : "none";
      if (!i) return;
      const p = clamp((t - (cuts[i] - len / 2)) / len), kind = plan[i];
      Object.assign(panel.style, { left: "0", opacity: "1", clipPath: "", maskImage: "", webkitMaskImage: "" });
      bar.style.display = kind === "wipe" ? "block" : "none";
      if (kind === "wipe") {
        panel.style.left = `${((e.inOutCubic(p) * 2 - 1) * 100).toFixed(2)}%`;
        // The bar runs a little further than the panel, so it has left the frame on the transition's last frame.
        bar.style.left = `${((e.inOutCubic(Math.max(0, p - 0.08) / 0.92) * 2 - 1) * 106 - 6).toFixed(2)}%`;
      } else if (kind === "flash") {
        panel.style.opacity = (1 - Math.abs(p - 0.5) * 2).toFixed(3);
      } else {
        const reach = Math.hypot(stage.clientWidth, stage.clientHeight) / 2 + 2;
        if (p < 0.5) panel.style.clipPath = `circle(${(e.inCubic(p * 2) * reach).toFixed(1)}px at 50% 50%)`;
        else panel.style.maskImage = panel.style.webkitMaskImage = `radial-gradient(circle at 50% 50%, transparent ${(e.outCubic(p * 2 - 1) * reach).toFixed(1)}px, #000 ${(e.outCubic(p * 2 - 1) * reach + 1).toFixed(1)}px)`;
      }
    };
    seek.kinds = plan;
    return seek;
  }

  // Each whoosh sized to its move: `size` 0.6 for a snap cut into a short
  // shot, up to 1.4 for a long one (mix-audio stretches and lifts it).
  function sizeWhooshes(sfx, cuts, end) {
    for (const cue of sfx) {
      if (cue.kind !== "whoosh" || cue.size !== undefined) continue;
      const i = cuts.findIndex((c) => Math.abs(c - cue.t) < 0.06);
      if (i < 0) continue;
      const span = (cuts[i + 1] ?? end) - cuts[i];
      cue.size = Number(clamp(span / 1.6, 0.6, 1.4).toFixed(2));
    }
    return sfx;
  }

  // ---------- cutouts ----------
  // A product photo on a flat backdrop (a white or grey studio sweep) made
  // transparent: the backdrop is flooded in from the border, so white parts
  // inside the product stay, and the pixels touching it fade by how close to
  // the backdrop they are. knockout works on raw RGBA ({ data, width, height })
  // and returns the share cleared; cutout runs it on a decoded <img> and
  // returns a PNG data URL - or the image's own src when it already has
  // transparency, has no flat backdrop, or the browser will not read it.
  function knockout(img, tol = 38) {
    const { data, width: w, height: h } = img, n = w * h;
    const border = [];
    for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
    const med = (c) => { const v = border.map((k) => data[k * 4 + c]).sort((a, b) => a - b); return v[v.length >> 1]; };
    const bg = [med(0), med(1), med(2)];
    const dist = (k) => Math.hypot(data[k * 4] - bg[0], data[k * 4 + 1] - bg[1], data[k * 4 + 2] - bg[2]);
    const out = new Uint8Array(n);
    const stack = border.filter((k) => dist(k) < tol);
    while (stack.length) {
      const k = stack.pop();
      if (out[k]) continue;
      out[k] = 1;
      const x = k % w;
      if (x > 0 && !out[k - 1] && dist(k - 1) < tol) stack.push(k - 1);
      if (x < w - 1 && !out[k + 1] && dist(k + 1) < tol) stack.push(k + 1);
      if (k >= w && !out[k - w] && dist(k - w) < tol) stack.push(k - w);
      if (k < n - w && !out[k + w] && dist(k + w) < tol) stack.push(k + w);
    }
    let cleared = 0;
    for (let k = 0; k < n; k++) {
      if (out[k]) { data[k * 4 + 3] = 0; cleared++; continue; }
      const x = k % w;
      const edge = (x > 0 && out[k - 1]) || (x < w - 1 && out[k + 1]) || (k >= w && out[k - w]) || (k < n - w && out[k + w]);
      if (edge) data[k * 4 + 3] = Math.round(data[k * 4 + 3] * clamp((dist(k) - tol) / (tol * 1.5) + 0.35, 0.35, 1));
    }
    return cleared / n;
  }
  function cutout(img, tol = 38) {
    const s = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * s));
    c.height = Math.max(1, Math.round(img.naturalHeight * s));
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, c.width, c.height);
    let px;
    try { px = g.getImageData(0, 0, c.width, c.height); } catch { return img.src; } // a file:// page outside the renderer: keep the photo
    const corners = [0, c.width - 1, (c.height - 1) * c.width, c.height * c.width - 1];
    if (corners.some((k) => px.data[k * 4 + 3] < 250)) return img.src; // already a cutout
    if (knockout(px, tol) < 0.05) return img.src; // no flat backdrop to take away
    g.putImageData(px, 0, 0);
    // Cropped to the product, so it is sized by itself and not by the empty backdrop.
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      if (px.data[(y * c.width + x) * 4 + 3] < 10) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < x0) return img.src;
    const pad = Math.round(0.02 * Math.max(x1 - x0, y1 - y0));
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
    x1 = Math.min(c.width - 1, x1 + pad); y1 = Math.min(c.height - 1, y1 + pad);
    const crop = document.createElement("canvas");
    crop.width = x1 - x0 + 1; crop.height = y1 - y0 + 1;
    crop.getContext("2d").drawImage(c, x0, y0, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return crop.toDataURL("image/png");
  }

  // ---------- type ----------
  // 3D words: an extrusion drawn in the text's own colour, darkened, and a
  // tilt that swings flat over p. Returns the tilt; the caller puts it first
  // in its own transform: el.style.transform = `${M.type3d(el, p)} scale(2)`.
  function type3d(el, p, depth = 10, tilt = 38) {
    const q = e.outCubic(clamp(p));
    const layers = [];
    for (let k = 1; k <= depth; k++) layers.push(`${(k * 0.6).toFixed(1)}px ${k}px 0 color-mix(in srgb, currentColor ${Math.round(55 - (k / depth) * 30)}%, #000)`);
    layers.push(`0 ${depth + 6}px ${depth * 2}px rgba(0,0,0,.35)`);
    el.style.textShadow = layers.join(", ");
    return `perspective(1200px) rotateX(${(tilt * (1 - q)).toFixed(2)}deg) rotateY(${(-tilt * 0.35 * (1 - q)).toFixed(2)}deg)`;
  }
  // A kick on each beat that dies off within `decay` seconds: 1 + amount on
  // the beat, 1 between. Multiply a headline's or the camera's scale by it.
  function beatPulse(t, beats, amount = 0.025, decay = 0.18) {
    let last = -Infinity;
    for (const b of beats ?? []) { if (b > t) break; last = b; }
    const d = t - last;
    return d >= 0 && d < decay ? 1 + amount * (1 - d / decay) ** 2 : 1;
  }
  // Type that lands by getting bolder and wider: weight `from` -> `to` and
  // width 75% -> 100% over p. Variable fonts glide; others step through
  // their weights.
  function weightIn(el, p, from = 300, to = 900) {
    const q = e.outCubic(clamp(p));
    const w = lerp(from, to, q);
    el.style.fontVariationSettings = `"wght" ${w.toFixed(0)}, "wdth" ${lerp(75, 100, q).toFixed(1)}`;
    el.style.fontWeight = String(Math.round(w / 100) * 100);
  }
  // Logo reveal: a soft-edged wipe uncovers el left to right while a band of
  // light crosses it. Call with p 0..1 over the reveal; p >= 1 clears it.
  // Not yet uncovered is dimmed, never gone: a card that opens on an empty
  // frame makes the cut land late.
  function logoIn(el, p) {
    p = clamp(p);
    const x = lerp(-30, 130, e.outCubic(p));
    // A name's wipe masks its letters, not the element: a glow on the element
    // (M.textGlow) then follows the wipe instead of being cut at the box.
    let wipe = el;
    if (el instanceof HTMLElement && !(el instanceof HTMLImageElement) && el.childNodes.length) {
      if (el._wipe?.parentNode !== el) {
        el._wipe = document.createElement("span");
        el._wipe.style.display = "inline-block";
        el._wipe.append(...el.childNodes);
        el.appendChild(el._wipe);
      }
      wipe = el._wipe;
    }
    wipe.style.webkitMaskImage = wipe.style.maskImage = p >= 1 ? "" : `linear-gradient(100deg, #000 ${(x - 30).toFixed(1)}%, rgba(0,0,0,.35) ${x.toFixed(1)}%)`;
    const glow = clamp(1 - Math.abs(p - 0.6) / 0.4);
    el.style.filter = glow > 0 ? `brightness(${(1 + 0.5 * glow).toFixed(3)}) drop-shadow(0 0 ${(16 * glow).toFixed(1)}px rgba(255,255,255,${(0.45 * glow).toFixed(2)}))` : "";
  }

  // ---------- transforms ----------
  const t2 = {
    xy: (x, y) => `translate(${x}px, ${y}px)`,
    scale: (s) => `scale(${s})`,
    rot: (deg) => `rotate(${deg}deg)`,
    join: (...parts) => parts.filter(Boolean).join(" "),
  };

  // ---------- finishes: overlays that make flat scenes read as film ----------
  // Film grain: an animated-noise overlay. Cheap and huge for perceived craft.
  function grain(layer, opacity = 0.07) {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;inset:-100px;pointer-events:none;opacity:${opacity};mix-blend-mode:overlay;
      background-image:url("data:image/svg+xml,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2"/></filter><rect width="240" height="240" filter="url(#n)"/></svg>'
      )}")`;
    layer.appendChild(el);
    return el;
  }
  // Vignette + a soft top light - the two gradients behind most "expensive" looks.
  function finish(layer, vignette = 0.5) {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;inset:0;pointer-events:none;
      background:radial-gradient(120% 90% at 50% 50%, transparent 55%, rgba(0,0,0,${vignette}) 100%),
                 linear-gradient(180deg, rgba(255,255,255,0.05), transparent 18%)`;
    layer.appendChild(el);
    return el;
  }

  // ---------- pointer ----------
  // A drawn mouse pointer, for footage recorded without one (screen capture
  // drops the real cursor). Append it to the layer that holds the recording.
  // `p` is {x,y} in that layer's pixels: call cursorAt(pointer, p) from
  // seek(t) so the pointer is a pure function of t like everything else.
  function cursor(layer, css = {}) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", css.size ?? 28);
    svg.setAttribute("height", css.size ?? 28);
    svg.style.cssText = `position:absolute;left:0;top:0;pointer-events:none;z-index:9;transform-origin:2px 2px;
      filter:drop-shadow(0 2px 4px rgba(0,0,0,0.45))`;
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", "M2 2 L2 19 L7 14.5 L10.5 21.5 L13.5 20 L10 13 L17 13 Z");
    path.setAttribute("fill", css.fill ?? "#fff");
    path.setAttribute("stroke", css.stroke ?? "#111");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    layer.appendChild(svg);
    return svg;
  }
  // Park the pointer at {x,y} (layer pixels), optionally at a scale, and hide
  // it when x is null.
  function cursorAt(svg, p, scale = 1) {
    if (!p || p.x == null) { svg.style.opacity = "0"; return; }
    svg.style.opacity = String(p.opacity ?? 1);
    svg.style.transform = `translate(${p.x}px, ${p.y}px) scale(${p.scale ?? scale})`;
  }

  // ---------- a recorded take: its pointer and its camera ----------
  // take-track.mjs turns a take's actions.log into track.js (window.TRACK):
  //   { rec: [w, h], device, events: [{ t, do, x, y, ... }], zoom: [{ t, x, y, zoom }] }
  // Times are take seconds, positions recording pixels. zoomAt and pointerState
  // are pure functions of (track, t), so the drawn pointer and the camera seek
  // like the rest of the scene. pointer() draws the state.

  // The camera at take time t: eased between the track's keys, the zoom in log
  // space so pushing in and pulling out read at the same speed.
  function zoomAt(track, t) {
    const k = track.zoom ?? [];
    if (!k.length) return { x: track.rec[0] / 2, y: track.rec[1] / 2, zoom: 1 };
    let i = 0;
    while (i < k.length - 1 && t >= k[i + 1].t) i++;
    const a = k[i], b = k[i + 1];
    if (!b || t <= a.t) return { x: a.x, y: a.y, zoom: a.zoom };
    const p = e.inOutCubic(prog(t, a.t, b.t));
    return { x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p), zoom: Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), p)) };
  }

  const AIM = new Set(["click", "dclick", "hover", "scroll", "drag"]);
  const PRESS = new Set(["click", "dclick"]);
  const DRAG_S = 0.6; // a logged drag ends at its t; the press began this long before
  const KEY_NAMES = { ctrl: "Ctrl", control: "Ctrl", shift: "Shift", alt: "Alt", cmd: "⌘", meta: "⌘", win: "Win", enter: "Enter", esc: "Esc", tab: "Tab", space: "Space", back: "Back", home: "Home" };
  const plans = new WeakMap();

  // The hand's plan, worked out once per track: the moves between targets, the
  // presses, the typing and the shortcuts, and when the pointer is on screen.
  function pointerPlan(track) {
    if (plans.has(track)) return plans.get(track);
    const [w, h] = track.rec;
    const touch = track.device === "adb";
    const legs = [], presses = [], typing = [], keys = [], spans = [];
    let at = null, free = -Infinity;
    for (const ev of track.events ?? []) {
      if (ev.do === "type") {
        typing.push({ a: ev.start ?? ev.t - (ev.text?.length ?? 0) * 0.07, b: ev.end ?? ev.t, x: at?.x, y: at?.y });
        if (!touch) spans.push([typing.at(-1).a, typing.at(-1).b + 0.4]);
        free = Math.max(free, ev.t);
        continue;
      }
      if (ev.do === "key") {
        const k = String(ev.keys ?? ev.k ?? "");
        keys.push({ t: ev.t, caps: k.split(/[+ ]+/).filter(Boolean).map((s) => KEY_NAMES[s.toLowerCase()] ?? (s.length === 1 ? s.toUpperCase() : s)) });
        continue;
      }
      if (!AIM.has(ev.do)) continue;
      const drag = ev.do === "drag";
      const to = drag ? { x: ev.x1, y: ev.y1 } : { x: ev.x, y: ev.y };
      const arrive = (drag ? ev.t - DRAG_S : ev.t) - 0.08;
      const from = at ?? { x: clamp(to.x + 0.08 * w, 0, w), y: clamp(to.y + 0.1 * h, 0, h) };
      const dist = Math.hypot(to.x - from.x, to.y - from.y) * (1920 / w);
      let a = Math.max(free, arrive - clamp(0.28 + dist / 1800, 0.3, 0.75));
      if (arrive - a < 0.12) a = arrive - 0.12;
      // A finger lands where it taps; only a mouse travels between targets.
      if (!touch) legs.push({ a, b: arrive, from, to, glide: true });
      else legs.push({ a: arrive, b: arrive, from: to, to });
      const hand = ev.do !== "scroll";
      if (drag) {
        legs.push({ a: ev.t - DRAG_S, b: ev.t, from: to, to: { x: ev.x2, y: ev.y2 }, drag: true });
        presses.push({ t: ev.t - DRAG_S, x: to.x, y: to.y, hold: ev.t });
        at = { x: ev.x2, y: ev.y2 };
      } else {
        if (ev.do === "dclick") presses.push({ t: ev.t - 0.12, x: to.x, y: to.y });
        if (PRESS.has(ev.do)) presses.push({ t: ev.t, x: to.x, y: to.y, second: ev.do === "dclick" });
        at = to;
      }
      spans.push([touch ? arrive - 0.06 : a, ev.t + 0.4, hand ? arrive - 0.15 : null]);
      free = ev.t + 0.05;
    }
    // On screen from the first move to two idle seconds after the last thing it
    // did; a longer pause hides it, and it fades back in where it stopped.
    const shows = [];
    const idle = touch ? 0 : 2;
    for (const [a, b] of spans.slice().sort((p, q) => p[0] - q[0])) {
      const last = shows.at(-1);
      if (last && a - 0.2 < last[1] + idle + 0.3) last[1] = Math.max(last[1], b);
      else shows.push([a, b]);
    }
    const plan = { legs, presses, typing, keys, shows, spans, idle, touch };
    plans.set(track, plan);
    return plan;
  }

  // Where the hand is at t: a slight arc with a small overshoot that settles,
  // the way a real pointer lands on a button.
  function handAt(plan, t) {
    const { legs } = plan;
    if (!legs.length) return null;
    let leg = legs[0];
    for (const l of legs) if (t >= l.a) leg = l;
    if (t <= leg.a) return { ...leg.from };
    if (t >= leg.b || leg.b === leg.a) return { ...leg.to };
    const p = prog(t, leg.a, leg.b);
    if (!leg.glide) return { x: lerp(leg.from.x, leg.to.x, e.inOutSine(p)), y: lerp(leg.from.y, leg.to.y, e.inOutSine(p)) };
    const dx = leg.to.x - leg.from.x, dy = leg.to.y - leg.from.y;
    const d = Math.hypot(dx, dy) || 1;
    const over = Math.min(10, d * 0.04);
    const end = { x: leg.to.x + (dx / d) * over, y: leg.to.y + (dy / d) * over };
    if (p >= 0.85) {
      const q = e.outCubic((p - 0.85) / 0.15);
      return { x: lerp(end.x, leg.to.x, q), y: lerp(end.y, leg.to.y, q) };
    }
    const q = e.inOutCubic(p / 0.85);
    const arc = Math.sin(q * Math.PI) * Math.min(40, d * 0.08); // bow to one side of the straight line
    return { x: lerp(leg.from.x, end.x, q) - (dy / d) * arc, y: lerp(leg.from.y, end.y, q) + (dx / d) * arc };
  }

  // Everything the drawn pointer shows at take time t, as plain numbers:
  // { x, y, opacity, shape: arrow|hand|ibeam|touch, scale, hover, rings, trail, keys, glow }
  function pointerState(track, t) {
    const plan = pointerPlan(track);
    const pos = handAt(plan, t);
    const s = { x: pos?.x ?? null, y: pos?.y ?? null, opacity: 0, shape: plan.touch ? "touch" : "arrow", scale: 1, hover: 0, rings: [], trail: [], keys: null, glow: null };
    for (const [a, b] of plan.shows) s.opacity = Math.max(s.opacity, band(t, a - 0.2, b + plan.idle + 0.3, 0.2, 0.3));
    // Over a target: the hand shape, a little larger, with a halo.
    for (const [a, b, hand] of plan.spans) {
      if (hand == null || t < hand || t > b) continue;
      s.hover = Math.max(s.hover, Math.min(e.outCubic(prog(t, hand, hand + 0.15)), 1 - prog(t, b - 0.15, b)));
      if (!plan.touch && t >= hand) s.shape = "hand";
    }
    for (const ty of plan.typing) if (t >= ty.a - 0.1 && t <= ty.b + 0.4) {
      if (!plan.touch) s.shape = "ibeam";
      s.glow = { x: ty.x ?? s.x, y: ty.y ?? s.y, opacity: band(t, ty.a - 0.1, ty.b + 0.5, 0.2, 0.3) };
    }
    // A press squashes the pointer and sends out a ring; a held press is a drag
    // and leaves a short trail behind it.
    for (const pr of plan.presses) {
      const d = t - pr.t;
      if (pr.hold != null && t >= pr.t && t <= pr.hold) {
        s.scale = Math.min(s.scale, 0.92);
        for (let k = 0; k <= 10; k++) {
          const tk = t - k * 0.025;
          if (tk < pr.t) break;
          const q = handAt(plan, tk);
          s.trail.push([q.x, q.y]);
        }
      }
      if (d >= 0 && d < 0.2) s.scale = Math.min(s.scale, 1 - 0.12 * (d < 0.06 ? d / 0.06 : 1 - (d - 0.06) / 0.14));
      if (d >= 0 && d < 0.4) s.rings.push({ x: pr.x, y: pr.y, p: d / 0.4, second: !!pr.second });
    }
    for (const k of plan.keys) {
      const o = band(t, k.t - 0.05, k.t + 1.1, 0.15, 0.3);
      if (o > 0) s.keys = { caps: k.caps, opacity: o };
    }
    s.scale *= 1 + 0.08 * s.hover;
    return s;
  }

  // Sticker pointers: flat fills under a dark outline, each a 24-unit drawing
  // with its tip (the hot spot) at the top left, and a ring colour of its own.
  // Over a target a sticker keeps its shape (it grows and gets the halo); only
  // typing swaps it for the I-beam.
  const INK = "#2b2b2b";
  const tilt = (body) => `<g transform="rotate(-45 12 12)" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round">${body}</g>`;
  const SKINS = {
    watermelon: { spot: [3, 3], color: "#ec4d4d", svg:
      `<path d="M3 3 L21 13.5 A12 12 0 0 1 13.5 21 Z" fill="#3c9a3f"/>
       <path d="M3 3 L19 12.35 A10.7 10.7 0 0 1 12.35 19 Z" fill="#ec4d4d"/>
       <path d="M19 12.35 A10.7 10.7 0 0 1 12.35 19" fill="none" stroke="#c9eeb0" stroke-width="0.9"/>
       <g fill="${INK}"><ellipse cx="10" cy="10" rx="0.7" ry="1.1" transform="rotate(-45 10 10)"/><ellipse cx="13.4" cy="11.6" rx="0.7" ry="1.1" transform="rotate(-45 13.4 11.6)"/><ellipse cx="11.6" cy="13.4" rx="0.7" ry="1.1" transform="rotate(-45 11.6 13.4)"/><ellipse cx="15.4" cy="15.4" rx="0.7" ry="1.1" transform="rotate(-45 15.4 15.4)"/></g>
       <path d="M3 3 L21 13.5 A12 12 0 0 1 13.5 21 Z" fill="none" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>` },
    plane: { spot: [2.5, 2.5], color: "#3fb6d9", svg:
      `<path d="M2.5 2.5 L21.5 10 L13 13 Z" fill="#a9e4f2"/>
       <path d="M2.5 2.5 L13 13 L10 21.5 Z" fill="#d4f3fa"/>
       <path d="M2.5 2.5 L13 13 L11.2 16.4 Z" fill="#6cbfd8"/>
       <path d="M2.5 2.5 L21.5 10 L13 13 L10 21.5 Z M2.5 2.5 L13 13 L11.2 16.4 Z" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linejoin="round"/>` },
    red: { spot: [3, 2.5], color: "#e53935", svg:
      `<path d="M3 2.5 L20.5 12.5 L12 13 Z" fill="#f26464"/>
       <path d="M3 2.5 L12 13 L8.5 20.5 Z" fill="#d93636"/>
       <path d="M3 2.5 L20.5 12.5 L12 13 L8.5 20.5 Z" fill="none" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>` },
    cheese: { spot: [3, 3], color: "#f2b705", svg:
      `<path d="M18 8.5 L21 10 L15.5 21.5 L12.5 20 Z" fill="#e6b52c"/>
       <path d="M3 3 L18 8.5 L12.5 20 Z" fill="#f9d84a"/>
       <g fill="#d9a521" stroke="${INK}" stroke-width="0.7"><circle cx="11" cy="10.5" r="1.6"/><circle cx="13.5" cy="14.5" r="1.2"/><circle cx="8" cy="8" r="0.9"/><circle cx="14.8" cy="10.2" r="0.7"/><ellipse cx="17" cy="15.2" rx="0.6" ry="1.1" transform="rotate(25 17 15.2)"/></g>
       <path d="M3 3 L18 8.5 L21 10 L15.5 21.5 L12.5 20 Z M18 8.5 L12.5 20" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linejoin="round"/>` },
    pixel: { spot: [8.5, 2], color: "#3fb6d9", svg:
      `<path d="M7 2 H10 V9 H13 V10 H16 V11 H18 V18 H17 V20 H16 V22 H8 V20 H7 V18 H5 V16 H4 V12 H6 V13 H7 Z" fill="#f4fbff"/>
       <path d="M8 20 H16 V22 H8 Z" fill="#d6ecf5"/>
       <path d="M13 10 V12.5 M16 11 V13.5" stroke="${INK}" stroke-width="1"/>
       <path d="M9 19.3 H15.5" stroke="${INK}" stroke-width="1" stroke-dasharray="1.6 1"/>
       <path d="M7 2 H10 V9 H13 V10 H16 V11 H18 V18 H17 V20 H16 V22 H8 V20 H7 V18 H5 V16 H4 V12 H6 V13 H7 Z" fill="none" stroke="${INK}" stroke-width="1.3"/>` },
    wand: { spot: [4.5, 4.5], color: "#ffb300", svg:
      `<path d="M10.92 9.08 L21.42 19.58 L19.58 21.42 L9.08 10.92 Z" fill="#7a3d1c" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>
       <path d="M6.92 5.08 L10.92 9.08 L9.08 10.92 L5.08 6.92 Z" fill="#f2cfa8" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>
       <path d="M4.5 2.6 V0.9 M2.6 4.5 H0.9 M3.2 3.2 L2 2 M6.2 2.9 L7.3 1.6 M2.9 6.2 L1.6 7.3" stroke="${INK}" stroke-width="1" stroke-linecap="round"/>
       <circle cx="4.5" cy="4.5" r="1" fill="#ffd54a"/>` },
    dart: { spot: [3, 3], color: "#e53935", svg:
      `<g fill="#fff" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"><path d="M14 14 L17.2 12.9 L21.2 17 L18.5 18.5 Z"/><path d="M14 14 L12.9 17.2 L17 21.2 L18.5 18.5 Z"/></g>
       <path d="M7.5 7.5 L19.5 19.5" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>
       <path d="M7.5 7.5 L19.5 19.5" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/>
       <path d="M3 3 L11 6.5 L8.6 8.6 L6.5 11 Z" fill="#e53935" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>` },
    rocket: { spot: [3.9, 3.9], color: "#ff6d3a", svg: tilt(
      `<path d="M9.8 15.4 Q12 22.8 14.2 15.4 Z" fill="#ffb02e"/>
       <path d="M10.9 15.4 Q12 19.6 13.1 15.4 Z" fill="#ff5a36" stroke="none"/>
       <path d="M8.6 10.5 L5.4 15.6 L8.6 15 Z M15.4 10.5 L18.6 15.6 L15.4 15 Z" fill="#e53935"/>
       <path d="M12 0.5 C15.6 3.4 16 8.5 15.4 15.2 H8.6 C8 8.5 8.4 3.4 12 0.5 Z" fill="#f5f6f8"/>
       <path d="M12 0.5 C14 2.1 15 4 15.3 5.6 H8.7 C9 4 10 2.1 12 0.5 Z" fill="#e53935"/>
       <circle cx="12" cy="9.2" r="2.1" fill="#fff"/><circle cx="12" cy="9.2" r="1.2" fill="#3d8fd6" stroke="none"/>`) },
    pen: { spot: [4.2, 4.2], color: "#2fa8c8", svg: tilt(
      `<rect x="9.6" y="19" width="4.8" height="3.2" rx="1.2" fill="#5d6873"/>
       <rect x="9.4" y="8" width="5.2" height="11.4" rx="0.8" fill="#7fd6ea"/>
       <rect x="9.4" y="8" width="5.2" height="3" fill="#3b4650"/>
       <path d="M14.6 9 V15" stroke="#3b4650" stroke-width="1.2"/>
       <path d="M10.2 8 L11.2 4.6 H12.8 L13.8 8 Z" fill="#b8c2ca"/>
       <path d="M11.2 4.6 L12 1 L12.8 4.6 Z" fill="${INK}"/>`) },
  };

  // The drawn pointer for a recorded take. Append it to the layer holding the
  // recording (the one the camera transforms); shortcut keycaps go on `hud`,
  // the unzoomed frame. Styles: mac, windows, dot, brand (filled in `color`),
  // and the stickers watermelon, plane, red, cheese, pixel, wand, dart, rocket,
  // pen. Call .at(t, zoom) from seek(t) with take seconds and the camera's
  // zoom: the pointer keeps one size on screen however far the camera pushes in.
  //   const ptr = M.pointer(rec, TRACK, { style: "brand", color: "#7c5cff", hud: view });
  function pointer(layer, track, opts = {}) {
    const NS = "http://www.w3.org/2000/svg";
    const style = opts.style ?? "mac";
    const color = opts.color ?? SKINS[style]?.color ?? "#7c5cff";
    // Recording px at zoom 1: ~42px on a 1080p film, a sticker ~54px so its detail reads.
    const size = opts.size ?? Math.round(track.rec[0] * (SKINS[style] ? 0.028 : 0.022));
    const box = (css) => { const d = document.createElement("div"); d.style.cssText = `position:absolute;left:0;top:0;pointer-events:none;${css}`; return d; };
    const root = box("width:0;height:0;z-index:9");
    const glow = box(`width:${size * 4}px;height:${size * 4}px;border-radius:50%;background:radial-gradient(circle, ${color}38, ${color}00 70%);opacity:0`);
    const trail = document.createElementNS(NS, "svg");
    trail.setAttribute("width", track.rec[0]);
    trail.setAttribute("height", track.rec[1]);
    trail.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none";
    const segs = Array.from({ length: 10 }, (_, k) => {
      const l = document.createElementNS(NS, "line");
      l.setAttribute("stroke", color);
      l.setAttribute("stroke-linecap", "butt"); // round caps overlap into beads at every joint
      l.setAttribute("stroke-opacity", String(0.55 * (1 - k / 10)));
      trail.appendChild(l);
      return l;
    });
    const rings = [0, 1, 2].map(() => box(`width:${size}px;height:${size}px;border-radius:50%;border:${Math.max(2, size * 0.09)}px solid ${color};opacity:0;transform-origin:0 0`));
    const hand = box(`transform-origin:0 0`);
    const halo = box(`width:${size * 1.6}px;height:${size * 1.6}px;margin:${-size * 0.8}px 0 0 ${-size * 0.8}px;border-radius:50%;background:${color};filter:blur(${size * 0.25}px);opacity:0`);
    // Each shape is a 24-unit drawing with its hot spot (the pixel that clicks).
    const fill = style === "brand" ? color : "#fff";
    const ink = style === "brand" ? "#fff" : "#111";
    const shapes = {
      arrow: style === "dot"
        ? { spot: [12, 12], svg: `<circle cx="12" cy="12" r="7" fill="${color}" stroke="#fff" stroke-width="2"/>` }
        : style === "windows"
          ? { spot: [2, 2], svg: `<path d="M2 2 L2 20 L6.5 15.8 L9.6 22.4 L12.4 21.1 L9.3 14.6 L15.2 14.6 Z" fill="${fill}" stroke="${ink}" stroke-width="1.3" stroke-linejoin="miter"/>` }
          : { spot: [2, 2], svg: `<path d="M2 2 L2 19 L7 14.5 L10.5 21.5 L13.5 20 L10 13 L17 13 Z" fill="${fill}" stroke="${ink}" stroke-width="1.4" stroke-linejoin="round"/>` },
      hand: { spot: [9, 2.5], svg: `<path d="M9 2.5c.8 0 1.5.7 1.5 1.5V10h.6V8.6c0-.8.7-1.4 1.5-1.4s1.4.6 1.4 1.4V10h.5v-.7c0-.8.7-1.4 1.5-1.4s1.5.6 1.5 1.4V11h.3c.8 0 1.4.6 1.4 1.4v4.1c0 3-2.4 5.5-5.5 5.5h-1.4c-1.8 0-3.4-.9-4.4-2.4L4.6 15c-.5-.7-.3-1.6.4-2 .6-.4 1.4-.3 1.9.2L7.5 14V4c0-.8.7-1.5 1.5-1.5z" fill="${fill}" stroke="${ink}" stroke-width="1.2" stroke-linejoin="round"/>` },
      ibeam: { spot: [12, 12], svg: `<path d="M8 3h3l1 1 1-1h3M12 4v16M8 21h3l1-1 1 1h3" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><path d="M8 3h3l1 1 1-1h3M12 4v16M8 21h3l1-1 1 1h3" fill="none" stroke="#111" stroke-width="1.4" stroke-linecap="round"/>` },
      touch: { spot: [12, 12], svg: `<circle cx="12" cy="12" r="9" fill="rgba(255,255,255,0.55)" stroke="rgba(0,0,0,0.3)" stroke-width="1"/>` },
    };
    if (style === "dot") shapes.hand = shapes.ibeam = shapes.arrow;
    if (SKINS[style]) shapes.hand = shapes.arrow = SKINS[style];
    const drawn = {};
    for (const [name, sh] of Object.entries(shapes)) {
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", size);
      svg.setAttribute("height", size);
      svg.innerHTML = sh.svg;
      svg.style.cssText = `position:absolute;left:${(-sh.spot[0] / 24) * size}px;top:${(-sh.spot[1] / 24) * size}px;display:none;
        filter:drop-shadow(0 ${size * 0.06}px ${size * 0.12}px rgba(0,0,0,0.45))`;
      hand.appendChild(svg);
      drawn[name] = svg;
    }
    hand.prepend(halo);
    root.append(glow, trail, ...rings, hand);
    layer.appendChild(root);
    // Shortcut keycaps sit low and centred on the unzoomed frame.
    const hud = opts.hud ?? layer.parentElement ?? layer;
    const capsEl = box(`left:50%;top:auto;bottom:7%;display:flex;gap:0.4em;opacity:0;z-index:10;
      font:600 ${Math.round((hud.clientWidth || 1920) * 0.016)}px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff`);
    hud.appendChild(capsEl);
    let capsText = "";
    let shown = null;
    return {
      el: root,
      at(t, zoom = 1) {
        const s = pointerState(track, t);
        const k = 1 / zoom;
        root.style.opacity = String(s.x == null ? 0 : 1);
        if (s.x == null) return s;
        hand.style.opacity = String(s.opacity);
        hand.style.transform = `translate(${s.x}px, ${s.y}px) scale(${s.scale * k})`;
        halo.style.opacity = String(0.3 * s.hover);
        if (shown !== s.shape) {
          if (shown) drawn[shown].style.display = "none";
          drawn[s.shape].style.display = "block";
          shown = s.shape;
        }
        rings.forEach((r, i) => {
          const ring = s.rings[i];
          if (!ring) { r.style.opacity = "0"; return; }
          const d = lerp(0.35, ring.second ? 2.2 : 1.8, e.outCubic(ring.p)) * k;
          r.style.opacity = String(0.9 * (1 - ring.p) * s.opacity);
          r.style.transform = `translate(${ring.x - (size * d) / 2}px, ${ring.y - (size * d) / 2}px) scale(${d})`;
        });
        segs.forEach((l, i) => {
          const a = s.trail[i], b = s.trail[i + 1];
          l.style.display = a && b ? "" : "none";
          if (!a || !b) return;
          l.setAttribute("stroke-width", String(size * 0.24 * k * (1 - i / 11)));
          l.setAttribute("x1", a[0]); l.setAttribute("y1", a[1]); l.setAttribute("x2", b[0]); l.setAttribute("y2", b[1]);
        });
        glow.style.opacity = String(s.glow ? s.glow.opacity * 0.9 : 0);
        if (s.glow) glow.style.transform = `translate(${s.glow.x - size * 2}px, ${s.glow.y - size * 2}px)`;
        const text = s.keys ? s.keys.caps.join("+") : "";
        if (text !== capsText) {
          capsEl.innerHTML = "";
          for (const cap of s.keys?.caps ?? []) {
            const kbd = document.createElement("span");
            kbd.textContent = cap;
            kbd.style.cssText = `padding:0.42em 0.75em;border-radius:0.45em;background:rgba(18,18,22,0.84);border:1px solid rgba(255,255,255,0.16);
              box-shadow:0 0.12em 0 rgba(255,255,255,0.08) inset,0 0.5em 1.4em rgba(0,0,0,0.35)`;
            capsEl.appendChild(kbd);
          }
          capsText = text;
        }
        const o = s.keys?.opacity ?? 0;
        capsEl.style.opacity = String(o);
        capsEl.style.transform = `translate(-50%, ${(1 - o) * 0.6}em)`;
        return s;
      },
    };
  }

  // ---------- device frames ----------
  // A phone frame wrapping whatever content you put in `inner`.
  function phone(inner, css = {}) {
    const frame = document.createElement("div");
    frame.style.cssText = `position:relative;border-radius:${css.radius ?? 54}px;overflow:hidden;background:${css.bg ?? "#050c13"};
      box-shadow:0 40px 90px rgba(0,0,0,.6), 0 0 0 2px ${css.ring ?? "rgba(127,195,255,.3)"}, 0 0 0 10px ${css.band ?? "rgba(9,20,30,.9)"};
      width:${css.w ?? 700}px;height:${css.h ?? 1244}px`;
    const screen = document.createElement("div");
    screen.style.cssText = "position:absolute;inset:0;overflow:hidden";
    screen.appendChild(inner);
    const notch = document.createElement("div");
    notch.style.cssText = `position:absolute;left:50%;top:12px;width:104px;height:22px;margin-left:-52px;border-radius:12px;background:${css.bg ?? "#050c13"}`;
    const sheen = document.createElement("div");
    sheen.style.cssText = `position:absolute;inset:0;pointer-events:none;border-radius:inherit;
      background:linear-gradient(150deg, rgba(255,255,255,.10) 0%, rgba(255,255,255,0) 34%)`;
    frame.append(screen, notch, sheen);
    return frame;
  }
  // A browser window: traffic lights + an address pill over the content.
  function browser(inner, css = {}) {
    const frame = document.createElement("div");
    frame.style.cssText = `position:relative;border-radius:${css.radius ?? 14}px;overflow:hidden;background:${css.bg ?? "#0b1723"};
      box-shadow:0 30px 80px rgba(0,0,0,.55), 0 0 0 1px ${css.ring ?? "rgba(255,255,255,.12)"};width:${css.w ?? 1280}px;height:${css.h ?? 800}px`;
    const bar = document.createElement("div");
    bar.style.cssText = `position:relative;height:38px;display:flex;align-items:center;gap:7px;padding:0 14px;background:${css.chrome ?? "#12283c"}`;
    for (const c of ["#ff5f57", "#febc2e", "#28c840"]) {
      const dot = document.createElement("span");
      dot.style.cssText = `width:11px;height:11px;border-radius:50%;background:${c}`;
      bar.appendChild(dot);
    }
    const pill = document.createElement("div");
    pill.style.cssText = `flex:1;margin-left:10px;height:22px;border-radius:11px;background:${css.pill ?? "rgba(255,255,255,.09)"}`;
    bar.appendChild(pill);
    const body = document.createElement("div");
    body.style.cssText = `position:absolute;left:0;right:0;top:38px;bottom:0;overflow:hidden`;
    body.appendChild(inner);
    frame.append(bar, body);
    return frame;
  }

  const DEVICES = ["phone", "tablet", "monitor", "browser", "layers", "callouts"];
  function hash32(s) {
    let h = 2166136261;
    for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
    return h >>> 0;
  }
  // Tall screens go in a phone or a tablet; wide ones in a tablet, monitor or
  // browser, pulled apart in layers (a still picture only: a clip's copies
  // would not be seeked) or with callouts (only when the shot has notes).
  function devicePool(w, h, o = {}) {
    if (h > w * 1.1) return ["phone", "tablet"];
    return ["tablet", "monitor", "browser", ...(o.still ? ["layers"] : []), ...(o.notes?.length ? ["callouts"] : []), ...(o.extra ?? [])];
  }
  function devicePick(seed, key, pool, avoid) {
    const list = pool.filter((k) => k !== avoid);
    const from = list.length ? list : pool;
    return from[hash32(`${seed}|${key}`) % from.length];
  }

  // Dresses a positioned, sized box that already holds the screen (an img, a
  // video, the drawn pointer...) as one device. The box keeps its size and
  // place: its children move into a clipped screen, and the bezel, bar or
  // stand is drawn around it. Call fit(w, h) whenever the box is resized and
  // set(p) every frame with the shot's progress 0..1 (layers and callouts move).
  function dress(frame, kind, o = {}) {
    if (!DEVICES.includes(kind)) throw new Error(`unknown device "${kind}" - one of ${DEVICES.join(", ")}`);
    const div = (css, parent = frame) => { const d = document.createElement("div"); d.style.cssText = `position:absolute;pointer-events:none;${css}`; parent.appendChild(d); return d; };
    const screen = document.createElement("div");
    screen.style.cssText = "position:absolute;inset:0;overflow:hidden;border-radius:inherit";
    screen.append(...frame.childNodes);
    frame.appendChild(screen);
    frame.style.overflow = "visible";
    frame.dataset.device = kind;
    const parts = {};
    if (kind === "phone") {
      parts.island = div("left:50%;transform:translateX(-50%);background:#030304;box-shadow:inset 0 0 0 1px #26262b;border-radius:99px;z-index:2");
      parts.btn = div("background:#2b2b2f;border-radius:2px");
    } else if (kind === "tablet") {
      parts.cam = div("left:50%;border-radius:50%;background:#2a2c30");
    } else if (kind === "monitor") {
      parts.chin = div("background:linear-gradient(#232326,#18181a);display:flex;align-items:center;justify-content:center");
      parts.led = div("position:relative;border-radius:50%;background:var(--accent,#f0642a)", parts.chin);
      parts.neck = div("background:linear-gradient(90deg,#9a9ca0,#d8d9dc 45%,#a4a6aa);clip-path:polygon(18% 0,82% 0,100% 100%,0 100%);z-index:-1");
      parts.base = div("background:linear-gradient(#e2e3e6,#a9abaf);border-radius:50%/40%;z-index:-1");
    } else if (kind === "browser") {
      parts.bar = div("left:0;right:0;background:#1d1d20;display:flex;align-items:center;box-sizing:border-box");
      parts.dots = ["#ff5f57", "#febc2e", "#28c840"].map((c) => div(`position:relative;border-radius:50%;background:${c};flex:none`, parts.bar));
      parts.url = div("position:relative;flex:1;border-radius:99px;background:rgba(255,255,255,.08);color:#9a9aa2;font:500 1px/1 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;white-space:nowrap;overflow:hidden", parts.bar);
      parts.url.textContent = o.url ?? "";
    } else if (kind === "layers") {
      const src = frame.querySelector("img")?.currentSrc || frame.querySelector("img")?.src;
      if (!src) throw new Error("the layers device needs a still picture (an img) in the frame");
      // Two crops of the same screen lift off it: the top right and the bottom left.
      parts.cuts = [[0.5, 0, 0.5, 0.5, 1], [0, 0.5, 0.5, 0.5, -1]].map(([x, y, cw, ch, dir]) => ({ x, y, cw, ch, dir,
        el: div(`background-image:url("${src}");background-repeat:no-repeat;border-radius:inherit;box-shadow:0 30px 70px rgba(0,0,0,.45),0 0 0 2px var(--accent,#f0642a);opacity:0;z-index:3`) }));
    } else if (kind === "callouts") {
      parts.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      parts.svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none;z-index:3";
      frame.appendChild(parts.svg);
      parts.notes = (o.notes ?? []).map((n) => {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("stroke", "var(--accent,#f0642a)");
        const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        dot.setAttribute("fill", "var(--accent,#f0642a)");
        parts.svg.append(line, dot);
        const chip = div("background:var(--paper,#fafaf8);color:var(--ink,#1d1d1f);font-family:inherit;font-weight:600;white-space:nowrap;box-shadow:0 14px 40px rgba(0,0,0,.3);z-index:4");
        chip.textContent = n.text;
        return { ...n, line, dot, chip };
      });
    }
    let w = 0, h = 0;
    const px = (v) => `${v.toFixed(1)}px`;
    function fit(W, H) {
      w = W; h = H;
      const m = Math.min(w, h);
      if (kind === "phone") {
        const b = m * 0.045;
        frame.style.borderRadius = px(m * 0.13);
        frame.style.boxShadow = `0 0 0 ${px(b)} #0e0e10, 0 0 0 ${px(b + 2)} #3c3c40, 0 ${px(h * 0.06)} ${px(h * 0.12)} rgba(0,0,0,.45)`;
        // The island sits in the top bezel: app captures have no status bar, so on the screen it covered their title.
        Object.assign(parts.island.style, { top: px(-b * 0.82), width: px(m * 0.2), height: px(b * 0.64) });
        Object.assign(parts.btn.style, { left: px(w + b + 1), top: px(h * 0.2), width: px(Math.max(3, b * 0.22)), height: px(h * 0.09) });
      } else if (kind === "tablet") {
        const b = m * 0.05;
        frame.style.borderRadius = px(m * 0.035);
        frame.style.boxShadow = `0 0 0 ${px(b)} #dcdde0, 0 0 0 ${px(b + 1.5)} #b5b7bb, 0 ${px(h * 0.06)} ${px(h * 0.14)} rgba(0,0,0,.4)`;
        const c = Math.max(4, b * 0.22);
        Object.assign(parts.cam.style, { top: px(-b / 2 - c / 2), width: px(c), height: px(c), marginLeft: px(-c / 2) });
      } else if (kind === "monitor") {
        const b = w * 0.016, chin = w * 0.04;
        frame.style.borderRadius = px(w * 0.008);
        frame.style.boxShadow = `0 0 0 ${px(b)} #111113, 0 ${px(h * 0.08)} ${px(h * 0.16)} rgba(0,0,0,.4)`;
        Object.assign(parts.chin.style, { left: px(-b), top: px(h + b), width: px(w + 2 * b), height: px(chin), borderRadius: `0 0 ${px(w * 0.008)} ${px(w * 0.008)}` });
        Object.assign(parts.led.style, { width: px(chin * 0.12), height: px(chin * 0.12) });
        Object.assign(parts.neck.style, { left: px(w * 0.44), top: px(h + b + chin), width: px(w * 0.12), height: px(h * 0.14) });
        Object.assign(parts.base.style, { left: px(w * 0.33), top: px(h + b + chin + h * 0.13), width: px(w * 0.34), height: px(h * 0.035) });
      } else if (kind === "browser") {
        const bar = Math.max(22, w * 0.042), r = Math.max(8, w * 0.012), d = bar * 0.3;
        frame.style.borderRadius = `0 0 ${px(r)} ${px(r)}`;
        frame.style.boxShadow = `0 ${px(h * 0.06)} ${px(h * 0.14)} rgba(0,0,0,.42), 0 0 0 1px rgba(255,255,255,.08)`;
        Object.assign(parts.bar.style, { top: px(-bar), height: px(bar), borderRadius: `${px(r)} ${px(r)} 0 0`, padding: `0 ${px(bar * 0.45)}`, gap: px(d * 0.7) });
        for (const dot of parts.dots) Object.assign(dot.style, { width: px(d), height: px(d) });
        Object.assign(parts.url.style, { height: px(bar * 0.6), margin: `0 ${px(w * 0.12)} 0 ${px(bar * 0.4)}`, fontSize: px(bar * 0.32) });
      } else if (kind === "layers") {
        frame.style.boxShadow = `0 ${px(h * 0.06)} ${px(h * 0.14)} rgba(0,0,0,.4)`;
        for (const c of parts.cuts) Object.assign(c.el.style, { left: px(c.x * w), top: px(c.y * h), width: px(c.cw * w), height: px(c.ch * h), backgroundSize: `${px(w)} ${px(h)}`, backgroundPosition: `${px(-c.x * w)} ${px(-c.y * h)}` });
      } else if (kind === "callouts") {
        frame.style.boxShadow = `0 ${px(h * 0.06)} ${px(h * 0.14)} rgba(0,0,0,.4)`;
        const fs = Math.max(14, w * 0.026);
        for (const n of parts.notes) {
          const ax = n.fx * w, ay = n.fy * h;
          // The chip sits outside the screen on the side its point is nearest.
          const side = n.fx < 0.5 ? -1 : 1;
          const cx = side < 0 ? -w * 0.06 : w * 1.06, cy = Math.min(h * 0.95, Math.max(h * 0.05, ay));
          Object.assign(n.chip.style, { fontSize: px(fs), padding: `${px(fs * 0.55)} ${px(fs * 0.9)}`, borderRadius: px(fs), top: px(cy - fs), [side < 0 ? "right" : "left"]: px(side < 0 ? w + w * 0.06 : w * 1.06) });
          for (const [k, v] of [["x1", ax], ["y1", ay], ["x2", cx], ["y2", cy]]) n.line.setAttribute(k, v.toFixed(1));
          n.line.setAttribute("stroke-width", (fs * 0.14).toFixed(1));
          n.dot.setAttribute("cx", ax.toFixed(1)); n.dot.setAttribute("cy", ay.toFixed(1));
          n.ax = ax; n.ay = ay; n.r = fs * 0.4;
        }
      }
    }
    function set(p) {
      if (!w) fit(frame.offsetWidth, frame.offsetHeight);
      if (kind === "layers") {
        // Out between 15% and 35% of the shot, back between 75% and 92%.
        const k = smoothstep(prog(p, 0.15, 0.35)) * (1 - smoothstep(prog(p, 0.75, 0.92)));
        screen.style.filter = k > 0 ? `brightness(${(1 - 0.3 * k).toFixed(3)})` : "";
        for (const c of parts.cuts) {
          c.el.style.opacity = k > 0 ? "1" : "0";
          c.el.style.transform = `translate(${(c.dir * k * w * 0.05).toFixed(1)}px, ${(-c.dir * k * h * 0.07).toFixed(1)}px) scale(${(1 + 0.08 * k).toFixed(4)})`;
        }
      } else if (kind === "callouts") {
        const n = parts.notes.length;
        parts.notes.forEach((note, j) => {
          const a = e.outCubic(prog(p, 0.15 + (0.5 * j) / Math.max(1, n), 0.3 + (0.5 * j) / Math.max(1, n)));
          note.chip.style.opacity = a.toFixed(3);
          note.chip.style.transform = `translateY(${((1 - a) * 18).toFixed(1)}px)`;
          note.line.setAttribute("stroke-dasharray", "1000");
          note.line.setAttribute("stroke-dashoffset", ((1 - a) * 1000).toFixed(1));
          note.dot.setAttribute("r", (note.r * a).toFixed(2));
        });
      }
    }
    return { kind, screen, fit, set };
  }

  // Several screens: a wall flips them in one after another on their own grid;
  // a ring stands them round a turning carousel (the front one sharp, the back
  // ones dim). Both place nothing but transforms, so the template's layout holds.
  function wall(items, o = {}) {
    const gap = o.stagger ?? 0.06;
    return {
      set(p) {
        items.forEach((it, j) => {
          const k = prog(p, gap * j, gap * j + 0.22);
          it.style.transform = `perspective(1200px) rotateX(${((1 - e.outCubic(k)) * 75).toFixed(2)}deg) scale(${(0.88 + 0.12 * e.outBack(k)).toFixed(4)})`;
          it.style.opacity = clamp(k * 3).toFixed(3);
        });
      },
    };
  }
  function ring(items, o = {}) {
    const n = items.length, R = o.R ?? 600, turns = o.turns ?? 1;
    for (const it of items) Object.assign(it.style, { position: "absolute", left: "50%", top: "50%", backfaceVisibility: "hidden" });
    return {
      set(p) {
        // It turns in steps that ease into place, one screen to the front at a time.
        const steps = Math.max(1, Math.round(n * turns)), q = p * steps, s = Math.floor(q);
        const turn = (s + e.inOutCubic(clamp((q - s) * 2.2))) / n;
        items.forEach((it, j) => {
          const a = (j / n - turn) * 360, c = Math.cos((a * Math.PI) / 180);
          it.style.transform = `translate(-50%,-50%) perspective(${o.persp ?? 2200}px) rotateY(${a.toFixed(2)}deg) translateZ(${R}px)`;
          it.style.zIndex = String(Math.round(100 + c * 100));
          it.style.opacity = clamp(0.25 + 0.75 * (c + 1) / 2).toFixed(3);
          it.style.filter = c < 0.6 ? `blur(${((0.6 - c) * 4).toFixed(2)}px) brightness(${(0.55 + 0.45 * Math.max(0, c)).toFixed(3)})` : "";
        });
      },
    };
  }

  // ---------- shader transitions (gl-transitions, MIT) ----------
  // M.glWipe(canvas, name, from, to, params?) - compile a GPU transition
  // between two texture sources once, then draw(progress) every seek frame.
  // Sources: HTMLImageElement / HTMLCanvasElement / HTMLVideoElement.
  // Videos are re-uploaded each draw (film-in-film transitions); images and
  // canvases upload once. Needs gl-transitions.js loaded before motion.js.
  const VERT = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  function glWipe(canvas, name, from, to, params = {}) {
    const entry = window.GL_TRANSITIONS && window.GL_TRANSITIONS[name];
    if (!entry) throw new Error(`unknown gl-transition "${name}" - see references/transitions.md for the catalog`);
    const gl = canvas.getContext("webgl", { premultipliedAlpha: false });
    if (!gl) throw new Error("WebGL unavailable - cannot run a shader transition");
    const frag = `precision highp float;
uniform sampler2D u_from, u_to;
uniform float progress; uniform vec2 u_res; uniform float ratio;
vec4 getFromColor(vec2 uv){ return texture2D(u_from, uv); }
vec4 getToColor(vec2 uv){ return texture2D(u_to, uv); }
${entry.glsl}
void main(){ gl_FragColor = transition(gl_FragCoord.xy / u_res); }`;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`gl-transition "${name}" failed to compile: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const prog0 = gl.createProgram();
    gl.attachShader(prog0, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog0, compile(gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(prog0);
    if (!gl.getProgramParameter(prog0, gl.LINK_STATUS)) throw new Error(`gl-transition "${name}" failed to link`);
    gl.useProgram(prog0);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog0, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = (unit) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      return t;
    };
    tex(0); tex(1);
    gl.uniform1i(gl.getUniformLocation(prog0, "u_from"), 0);
    gl.uniform1i(gl.getUniformLocation(prog0, "u_to"), 1);
    gl.uniform2f(gl.getUniformLocation(prog0, "u_res"), canvas.width, canvas.height);
    gl.uniform1f(gl.getUniformLocation(prog0, "ratio"), canvas.width / canvas.height);
    // Each uniform is set by its declared type: an int/ivec uniform given a
    // float setter is refused without an error and stays 0 - GridFlip's
    // `ivec2 size` did, and it rendered as a solid black frame.
    const declared = {};
    for (const match of entry.glsl.matchAll(/uniform\s+(\w+)\s+(\w+)/g)) declared[match[2]] = match[1];
    for (const [key, value] of Object.entries({ ...(entry.params || {}), ...params })) {
      const u = gl.getUniformLocation(prog0, key);
      if (!u) continue;
      const type = declared[key] || "";
      const isInt = type === "int" || type === "bool" || type.startsWith("ivec") || type.startsWith("bvec");
      const list = Array.isArray(value) ? value : [value];
      if (typeof list[0] !== "number" && typeof list[0] !== "boolean") continue;
      const fns = isInt
        ? [0, gl.uniform1iv, gl.uniform2iv, gl.uniform3iv, gl.uniform4iv]
        : [0, gl.uniform1fv, gl.uniform2fv, gl.uniform3fv, gl.uniform4fv];
      const data = isInt ? new Int32Array(list.map(Number)) : new Float32Array(list.map(Number));
      fns[list.length]?.call(gl, u, data);
    }
    const upload = (unit, source) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    };
    upload(0, from); upload(1, to);
    const dynamic = (s) => s instanceof HTMLVideoElement;
    const uProgress = gl.getUniformLocation(prog0, "progress");
    return (progress) => {
      if (dynamic(from)) upload(0, from);
      if (dynamic(to)) upload(1, to);
      gl.uniform1f(uProgress, Math.max(0, Math.min(1, progress)));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }

  // ---------- voiceover captions ----------
  // The vo lines (window.VO: [{ t, text }]) as captions, four words at a time,
  // each word lit the moment the narrator says it. make-voice.mjs writes vo.js
  // beside the scene (window.VO_WORDS: each line's words, timed off the
  // recording); until it has run, the words are spread at a speaking pace.
  // opts: { accent, ink, font, size (px), y (the line's middle, 0..1 down the
  // frame) }. Returns paint(t).
  function captions(layer, lines, opts = {}) {
    const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
    // The accent may be a CSS variable; the lit word's ink is whichever of dark and white reads on it.
    const accent = /^var\((--[\w-]+)\)$/.test(opts.accent ?? "") ? getComputedStyle(layer).getPropertyValue(opts.accent.slice(4, -1)).trim() : opts.accent ?? "#ff3b30";
    const hex = /^#([0-9a-f]{6})$/i.exec(accent)?.[1];
    const light = hex ? [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16)).reduce((sum, c, k) => sum + c * [0.299, 0.587, 0.114][k], 0) > 150 : false;
    const recorded = Array.isArray(window.VO_WORDS) ? window.VO_WORDS : [];
    const chunks = [];
    for (const line of lines ?? []) {
      const tokens = norm(line.text).split(" ").filter(Boolean);
      const rec = recorded.find((r) => norm(r.text) === norm(line.text) && r.words?.length);
      let words;
      if (rec && rec.words.length === tokens.length) words = tokens.map((w, k) => ({ w, t: rec.words[k].t, d: rec.words[k].d }));
      else if (rec) {
        // The voice split a word ("98%" said as two): the line's own words, spread over the speech.
        const a = rec.words[0].t, b = rec.words.at(-1).t + rec.words.at(-1).d;
        words = tokens.map((w, k) => ({ w, t: a + ((b - a) * k) / tokens.length, d: (b - a) / tokens.length }));
      } else words = tokens.map((w, k) => ({ w, t: line.t + 0.12 + k / 2.6, d: 1 / 2.6 }));
      // Even groups of four at most: six words read as three and three, not four and two.
      const size = Math.ceil(words.length / Math.ceil(words.length / 4));
      for (let k = 0; k < words.length; k += size) chunks.push({ words: words.slice(k, k + size) });
    }
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "absolute", left: "6%", right: "6%", top: `${((opts.y ?? 0.8) * 100).toFixed(2)}%`, transform: "translateY(-50%)",
      textAlign: "center", zIndex: "20", pointerEvents: "none", fontFamily: opts.font ?? "system-ui, sans-serif",
      fontWeight: "800", fontSize: `${opts.size ?? 44}px`, lineHeight: "1.3", color: opts.ink ?? "#fff",
    });
    layer.appendChild(box);
    chunks.forEach((c, k) => {
      // Each group stays until its last word is said, and a beat longer when the next is not due yet.
      const last = c.words.at(-1), next = chunks[k + 1], said = last.t + last.d;
      c.from = k && chunks[k - 1].to > c.words[0].t - 0.1 ? chunks[k - 1].to : c.words[0].t - 0.1;
      c.to = next ? Math.max(said, Math.min(next.words[0].t - 0.1, said + 0.6)) : said + 0.6;
      c.el = document.createElement("div");
      Object.assign(c.el.style, { display: "none", padding: ".12em .35em", borderRadius: ".3em", background: "rgba(0,0,0,.55)" });
      c.spans = c.words.map((w, j) => {
        if (j) c.el.appendChild(document.createTextNode(" "));
        const s = document.createElement("span");
        Object.assign(s.style, { display: "inline-block", padding: "0 .12em", borderRadius: ".18em" });
        s.textContent = w.w;
        c.el.appendChild(s);
        return s;
      });
      box.appendChild(c.el);
    });
    return (t) => {
      for (const c of chunks) {
        const on = t >= c.from && t < c.to;
        c.el.style.display = on ? "inline-block" : "none";
        if (!on) continue;
        const a = e.outCubic(prog(t, c.from, c.from + 0.14));
        c.el.style.opacity = a.toFixed(3);
        c.el.style.transform = `translateY(${((1 - a) * 0.3).toFixed(3)}em)`;
        c.words.forEach((w, j) => {
          const s = c.spans[j].style, now = t >= w.t && t < w.t + w.d;
          // Dimmed by colour, not opacity: a word's own opacity layer painted differently on a second visit.
          s.color = now ? (light ? "#0b0c0d" : "") : t < w.t ? "color-mix(in srgb, currentColor 45%, transparent)" : "";
          s.background = now ? accent : "transparent";
          s.transform = now ? `scale(${(1.12 - 0.08 * prog(t, w.t, w.t + 0.12)).toFixed(4)})` : "";
        });
      }
    };
  }

  // ---------- backdrops ----------
  // The user's own pictures and clips (FILM.media) behind the words: each shot
  // with no picture of its own gets one, blurred, toned away from the shot's
  // ink (darker under light words, lighter under dark ones) and laid over its
  // ground at part strength, so the ground's colour still tints it and the
  // words keep their contrast. It drifts slowly; a clip plays muted. The files
  // go round in an order shuffled by their names (the same files make the same
  // film), never one twice in a row. A shot's `bg` wins: a file of its own, or
  // false for its plain ground.
  //   const backdrops = M.backdrops(FILM.shots, shotEls, FILM.media, [W, H]);
  //   in ready: await backdrops.ready;  per frame, after the shots: backdrops.seek(t)
  //   backdrops.layers[i] is shot i's layer (or undefined).
  const MEDIA = /\.(png|jpe?g|webp|gif|avif|bmp|mp4|webm|mov|m4v)$/i;
  const CLIP = /\.(mp4|webm|mov|m4v)$/i;
  function backdrops(shots, roots, media, [w, h], { opacity = 0.6 } = {}) {
    const files = (Array.isArray(media) ? media : []).map((f) => String(f ?? "").trim()).filter((f) => MEDIA.test(f));
    let r = [...files.join("|")].reduce((n, ch) => (Math.imul(n, 31) + ch.charCodeAt(0)) | 0, 7) >>> 0;
    const rand = () => (r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const order = files.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    // A shot that already shows a picture or a clip (img, imgs, items[].img...) keeps the product in front.
    const pictured = (s) => /\.(png|jpe?g|webp|gif|avif|bmp|svg|mp4|webm|mov|m4v)\b/i.test(JSON.stringify(s, (k, v) => (k === "bg" || k.startsWith("_") ? undefined : v)));
    const blur = Math.min(w, h) * 0.02, lo = 3; // the picture is drawn at a third of the frame: blurred, nothing is lost
    const TONE = { light: "contrast(.85) brightness(.5)", dark: "contrast(.7) brightness(1.25)" };
    const layers = [], live = [];
    let k = 0, last = null;
    shots.forEach((s, i) => {
      let src = typeof s.bg === "string" && MEDIA.test(s.bg.trim()) ? s.bg.trim() : null;
      if (!src && s.bg !== false && order.length && !pictured(s)) {
        src = order[k++ % order.length];
        if (src === last && order.length > 1) src = order[k++ % order.length];
      }
      if (!src || !roots[i]) return;
      last = src;
      const wrap = document.createElement("div");
      Object.assign(wrap.style, { position: "absolute", inset: "0", overflow: "hidden", pointerEvents: "none", opacity: String(opacity) });
      wrap.dataset.media = src;
      const clip = CLIP.test(src), pic = document.createElement(clip ? "video" : "canvas");
      // 6% past every edge, so neither the drift nor the blur's soft rim shows.
      Object.assign(pic.style, { position: "absolute", left: "-6%", top: "-6%", width: "112%", height: "112%", objectFit: "cover" });
      if (clip) {
        Object.assign(pic, { src, muted: true, preload: "auto", playsInline: true });
        pic.style.filter = `blur(${blur.toFixed(1)}px) saturate(.9)`;
      }
      wrap.appendChild(pic);
      roots[i].prepend(wrap);
      layers[i] = wrap;
      live.push({ root: roots[i], wrap, pic, src, clip, tone: "", phase: rand() * 6.283, offset: rand() * 60 });
    });
    const ready = Promise.all(live.map((b) => {
      if (b.clip) {
        return b.pic.readyState >= 1 ? null : new Promise((ok, no) => {
          b.pic.addEventListener("loadedmetadata", ok, { once: true });
          b.pic.addEventListener("error", () => no(new Error(`clip not found: ${b.src}`)), { once: true });
        });
      }
      const img = new Image();
      img.src = b.src;
      return img.decode().catch(() => { throw new Error(`picture not found: ${b.src}`); }).then(() => {
        const cw = (b.pic.width = Math.round((w * 1.12) / lo)), ch = (b.pic.height = Math.round((h * 1.12) / lo));
        const g = b.pic.getContext("2d"), z = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
        g.filter = `blur(${(blur / lo).toFixed(2)}px) saturate(.9)`;
        g.drawImage(img, (cw - img.naturalWidth * z) / 2, (ch - img.naturalHeight * z) / 2, img.naturalWidth * z, img.naturalHeight * z);
      });
    }));
    const seek = (t) => {
      for (const b of live) {
        if (!b.wrap.offsetParent) continue; // its shot is not on: a clip there is left unseeked
        // The ink is read each frame: a template may set the shot's colours as it cuts to it.
        const ink = rgba(getComputedStyle(b.root).color), tone = TONE[ink && luma(ink) < 0.5 ? "dark" : "light"];
        if (b.tone !== tone) b.wrap.style.filter = b.tone = tone;
        const x = 1.6 * Math.sin(t * 0.13 + b.phase * 2), y = 1.2 * Math.cos(t * 0.11 + b.phase), z = 1.04 + 0.03 * Math.sin(t * 0.21 + b.phase);
        b.pic.style.transform = `translate(${x.toFixed(3)}%, ${y.toFixed(3)}%) scale(${z.toFixed(4)})`;
        if (b.clip && b.pic.duration) {
          const at = (t + b.offset) % b.pic.duration;
          if (Math.abs(b.pic.currentTime - at) > 0.004) b.pic.currentTime = at;
        }
      }
    };
    return { ready, seek, layers };
  }

  // ---------- text glow ----------
  // Light lines glow, fitted to what they sit on: a soft bloom in the line's
  // own colour, its outer halo in the ground's hue (white on black stays white,
  // on dark red or navy the halo takes that hue). Clean by construction: one
  // filter on the whole line, so no letter's halo lies over the next letter,
  // and no tight layer that fattens the strokes. Dark text, text on its own box
  // (a pill, a button, a highlight), fine print, 3D type and a line whose ground
  // turns light under it stay plain. data-fx="off" keeps a line plain.
  //   M.textGlow(stage, end) - last in ready: it plays the film once to read
  //   each line's ground, then wraps window.seek to keep the glow on (added to
  //   any filter the template animates) and leaves the page at t = 0.
  const rgba = (c) => {
    const v = (String(c).match(/[\d.]+/g) ?? []).map(Number), k = String(c).startsWith("color(") ? 255 : 1;
    return v.length < 3 ? null : [v[0] * k, v[1] * k, v[2] * k, v[3] ?? 1];
  };
  const luma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const PICTURE = "img,video,picture,iframe";
  // One element's paint as one colour: its fill, else its gradients' average;
  // a picture counts as mid grey.
  function paintOf(a) {
    const s = getComputedStyle(a);
    if (a.matches(PICTURE) || /url\(/.test(s.backgroundImage)) return [128, 128, 128, 1];
    const fill = rgba(s.backgroundColor);
    if (fill && fill[3] > 0) return fill;
    const stops = (s.backgroundImage.match(/(rgba?|color)\([^)]*\)/g) ?? []).map(rgba).filter(Boolean);
    const w = stops.reduce((n, c) => n + c[3], 0);
    return w > 0 ? [0, 1, 2].map((i) => stops.reduce((n, c) => n + c[i] * c[3], 0) / w).concat(w / stops.length) : null;
  }
  // A box of its own: a glow on it would light the box, not the letters.
  function boxed(a) {
    if (!(a instanceof HTMLElement) || a.matches(`${PICTURE},canvas`)) return true;
    const s = getComputedStyle(a);
    if ((rgba(s.backgroundColor)?.[3] ?? 0) > 0.02 || s.boxShadow !== "none" || s.transformStyle === "preserve-3d") return true;
    if (s.backgroundImage !== "none" && !/text/.test(`${s.backgroundClip} ${s.webkitBackgroundClip}`)) return true;
    return ["Top", "Right", "Bottom", "Left"].some((k) => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== "none" && (rgba(s[`border${k}Color`])?.[3] ?? 0) > 0.02);
  }
  function textGlow(root, end, { step = 0.25 } = {}) {
    const short = Math.min(root.clientWidth, root.clientHeight) || 1080;
    const own = (n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    // A filter also holds a static element's absolute children: only where none would move.
    const clean = (a) => {
      const fixed = getComputedStyle(a).position === "static";
      return !boxed(a) && ![...a.querySelectorAll("*")].some((d) => boxed(d) || (fixed && /absolute|fixed/.test(getComputedStyle(d).position)));
    };
    // 3D type (an extruded name, words in depth) is many layers of one word: it stays plain.
    const in3d = (n) => { for (let a = n.parentElement; a && a !== root; a = a.parentElement) if (getComputedStyle(a).transformStyle === "preserve-3d") return true; return false; };
    // The line a piece of text belongs to: up through the inline pieces of it
    // (words, letters) to its block, while nothing on the way is a box.
    const lineOf = (n) => {
      if (n.closest('[data-fx="off"]') || in3d(n) || !clean(n)) return null;
      let b = n;
      while (b.parentElement && b.parentElement !== root && /^inline/.test(getComputedStyle(b).display) && clean(b.parentElement)) b = b.parentElement;
      return b;
    };
    const seen = (a) => { let o = 1; for (let b = a; b && b !== root.parentElement; b = b.parentElement) o *= parseFloat(getComputedStyle(b).opacity); return o; };
    const shown = (n) => {
      for (let a = n; a && a !== root; a = a.parentElement) { const s = getComputedStyle(a); if (s.display === "none" || s.visibility === "hidden") return false; }
      const r = n.getBoundingClientRect(), f = root.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      return r.width > 0 && x > f.left && x < f.right && y > f.top && y < f.bottom && seen(n) >= 0.9;
    };
    // What is painted under the line's middle: the layers below it in the hit
    // order, each at the opacity it shows with, over black.
    const groundOf = (n) => {
      const r = n.getBoundingClientRect(), hits = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const at = hits.indexOf(n), layers = [];
      for (const a of at >= 0 ? hits.slice(at + 1) : hits.filter((h) => !n.contains(h))) {
        if (!(root.contains(a) || a.contains(root)) || getComputedStyle(a).mixBlendMode !== "normal") continue;
        const c = paintOf(a), al = c ? c[3] * seen(a) : 0;
        if (al <= 0.01) continue;
        layers.push([c[0], c[1], c[2], al]);
        if (al > 0.98) break;
      }
      return layers.reduceRight((under, [r0, g0, b0, al]) => [r0, g0, b0].map((v, i) => under[i] * (1 - al) + v * al), [0, 0, 0]);
    };
    // The room between the line and the nearest clip around it whose edge does
    // not show (no fill of its own, not the frame): a glow wider than that ends
    // in a hard box. A clip with its own ground ends that ground there too.
    const roomOf = (n) => {
      const r = n.getBoundingClientRect(), f = root.getBoundingClientRect();
      let room = Infinity;
      for (let a = n.parentElement; a && a !== root; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.overflow === "visible" && s.maskImage === "none" && s.clipPath === "none") continue;
        if ((paintOf(a)?.[3] ?? 0) > 0.5) continue;
        const c = a.getBoundingClientRect();
        if (c.left <= f.left + 1 && c.top <= f.top + 1 && c.right >= f.right - 1 && c.bottom >= f.bottom - 1) continue;
        room = Math.min(room, r.left - c.left, r.top - c.top, c.right - r.right, c.bottom - r.bottom);
      }
      return room;
    };
    const lineAt = new Map(), lines = new Map();
    // Hit-test every layer while reading, even the ones a template keeps out of the pointer's way.
    const probe = document.createElement("style");
    probe.textContent = "*{pointer-events:auto!important}";
    document.head.appendChild(probe);
    for (let k = 0; k * step < end; k++) {
      window.seek(k * step);
      for (const n of root.querySelectorAll("*")) {
        if (!own(n)) continue;
        if (!lineAt.has(n)) lineAt.set(n, lineOf(n));
        const line = lineAt.get(n);
        if (!line || !shown(line)) continue;
        if (!lines.has(line)) lines.set(line, { inks: [], grounds: [], size: 0 });
        const rec = lines.get(line), s = getComputedStyle(n), ink = rgba(s.color);
        // A mask on the line itself (dot-matrix type) would cut its glow into the same dots, boxed.
        if (getComputedStyle(line).maskImage !== "none") rec.masked = true;
        if (!ink) continue;
        rec.size = Math.max(rec.size, parseFloat(s.fontSize) || 0);
        // The line's ink is its longest piece's colour; every piece must clear the ground.
        if (!rec.at || rec.at.k !== k) {
          rec.at = { k, ground: groundOf(line), long: 0 };
          rec.grounds.push(rec.at.ground);
          rec.room = Math.min(rec.room ?? Infinity, roomOf(line));
        }
        rec.inks.push({ ink, ground: rec.at.ground });
        const len = n.textContent.trim().length;
        if (len > rec.at.long) { rec.at.long = len; rec.ink = ink; }
      }
    }
    probe.remove();
    const glows = [];
    for (const [el, rec] of lines) {
      if (rec.masked || rec.size < short * 0.017 || !rec.inks.length) continue; // and fine print: a glow would blur it
      // Ghost text (a faint watermark row) is texture, not a line.
      if (!rec.inks.every(({ ink, ground }) => ink[3] >= 0.5 && luma(ink) - luma(ground) >= 0.22)) continue;
      // The ground's hue when every frame of it agrees on one, else none: a grey or changing ground lends no hue.
      const hsl = rec.grounds.map(([r, g, b]) => {
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 510;
        const h = !d ? 0 : mx === r ? 60 * (((g - b) / d + 6) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
        return { h, d: d / 255, s: d ? d / 255 / (1 - Math.abs(2 * l - 1)) : 0 };
      });
      const gap = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
      const tinted = hsl.every((c) => c.d > 0.06 && gap(c.h, hsl[0].h) < 30);
      const [r, g, b] = rec.ink.map(Math.round), S = rec.size;
      const halo = (a) => (tinted ? `hsl(${hsl[0].h.toFixed(0)} ${(Math.min(0.95, Math.max(0.55, hsl[0].s)) * 100).toFixed(0)}% 62% / ${a})` : `rgb(${r} ${g} ${b} / ${a})`);
      // A blur reaches about 1.5x its radius: it is held inside the room it has, and with none the line stays plain.
      const fit = Math.max(0, rec.room) / 1.5;
      if (fit < 1) continue;
      const blur = (k, cap) => `${Math.min(S * k, short * cap, fit).toFixed(1)}px`;
      glows.push({ el, glow:`drop-shadow(0 0 ${blur(0.06, 0.012)} rgb(${r} ${g} ${b} / .5)) drop-shadow(0 0 ${blur(0.28, 0.045)} ${halo(0.4)}) drop-shadow(0 0 ${blur(0.7, 0.11)} ${halo(0.2)})` });
    }
    // Added to whatever filter the template set this frame (a blur-in), never in
    // place of it. The filter reads back normalised, so it is compared with what
    // was last written, not with the glow's own text. A frame that puts a mask
    // on the line goes without the glow: the mask would cut it at the box.
    const keep = () => {
      for (const g of glows) {
        const f = g.el.style.filter, cut = getComputedStyle(g.el).maskImage !== "none";
        if (f === g.wrote && cut === g.cut) continue;
        if (f !== g.wrote) g.base = f;
        g.el.style.filter = cut ? g.base : g.base && g.base !== "none" ? `${g.base} ${g.glow}` : g.glow;
        g.wrote = g.el.style.filter;
        g.cut = cut;
      }
    };
    const seekShots = window.seek;
    window.seek = (t) => { seekShots(t); keep(); };
    window.seek(0);
    return glows.length;
  }

  // ---------- type effects: letter moves for every headline ----------
  // The letter moves of the text-effects reel and the kinetic film, one per
  // appearance. The effects are:
  //   rise    - each letter rises out of its own slot
  //   track   - spread letters pull together
  //   scramble - glyphs cycle and lock in from left to right
  //   glitch  - letters jump with a red and cyan split
  //   outline - the outline wipes on, then the fill comes in
  //   flip    - letters fall forward into place
  //   wave    - letters pop in on a wave that settles
  //   split   - letters come from above and below in turn
  //   stamp   - the word slams in and shakes off
  //   punch   - letters punch out of depth from the middle
  //   whip    - letters whip in with a trail
  //   tumble  - letters fall in turning
  //   type    - letters type on, each with a bump
  //   squash  - letters spring up from the baseline
  // Each line of headline size gets a fresh effect every time it comes on
  // screen, dealt in turn from a shuffled deck so every effect is used before
  // one repeats; the seed sets the order, so the same film plays the same
  // effects. Only the letters move: each is a span inside the template's own
  // element, and its moves are added to whatever the template sets on it, so
  // layouts, grounds and the template's own element moves stay as they are.
  // Text that changes (a typed line, a counter), fine print, 3D type, masked
  // or gradient type (a logo wipe), and lines marked data-fx="off" stay as
  // the template has them.
  //   M.typeFx(stage, end, { seed, only }) - in ready, after the shots are
  //   built and before M.textGlow, so the glow is read over the moving
  //   letters. `only` limits the deck to some of the effects (names above).
  function typeFx(root, end, { seed = 0, only = null, min = 0.026, step = 0.05 } = {}) {
    const FX = Object.keys(TYPE_FX).filter((k) => !only || only.includes(k));
    if (!FX.length || !window.seek) return 0;
    const short = Math.min(root.clientWidth, root.clientHeight) || 1080;
    const seedN = typeof seed === "number" ? seed : [...String(seed)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1e6, 7);
    const own = (n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    // The line a piece of text belongs to: up through its inline pieces to its block.
    const lineFor = (n) => {
      let b = n;
      while (b.parentElement && b.parentElement !== root && /^inline/.test(getComputedStyle(b).display)) b = b.parentElement;
      return b === root ? null : b;
    };
    const plain = (line) => {
      if (line.closest('[data-fx="off"],svg,button,input,textarea,select,pre,code')) return true;
      for (let a = line; a && a !== root; a = a.parentElement) if (getComputedStyle(a).transformStyle === "preserve-3d") return true;
      if (boxed(line) || line.querySelector(`${PICTURE},canvas,svg,input`)) return true;
      if ((parseFloat(getComputedStyle(line).fontSize) || 0) < short * min) return true;
      return [line, ...line.querySelectorAll("*")].some((a) => {
        const s = getComputedStyle(a);
        return s.maskImage !== "none" || (s.webkitMaskImage && s.webkitMaskImage !== "none") || /text/.test(`${s.backgroundClip} ${s.webkitBackgroundClip}`);
      });
    };
    // 1) find the lines, reading the film at a few frames a second: text that changes between frames is left alone
    const texts = new Map();
    for (let k = 0; k * 0.25 < end; k++) {
      window.seek(k * 0.25);
      for (const n of root.querySelectorAll("*")) {
        if (!own(n)) continue;
        const line = lineFor(n);
        if (!line) continue;
        if (!texts.has(line)) texts.set(line, new Set());
        texts.get(line).add(line.textContent);
      }
    }
    const lines = [...texts].filter(([line, seen]) => seen.size === 1 && line.textContent.trim().length <= 80 && !plain(line))
      .map(([line]) => line).filter((line, _, all) => !all.some((o) => o !== line && line.contains(o)));
    // 2) one span per letter; a line the template split already keeps its own spans
    const sets = lines.map((line) => {
      const nodes = [];
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) if (t.textContent.trim() && lineFor(t.parentElement) === line) nodes.push(t);
      if (nodes.every((t) => t.parentElement !== line && t.textContent.trim().length === 1 && t.parentElement.childNodes.length === 1)) {
        return nodes.map((t) => Object.assign(t.parentElement, { __ch: t.parentElement.textContent }));
      }
      const out = [];
      for (const t of nodes) {
        const frag = document.createDocumentFragment();
        for (const part of t.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
          const word = document.createElement("span");
          word.style.cssText = "display:inline-block;white-space:nowrap";
          for (const ch of part) {
            const s = document.createElement("span");
            s.style.display = "inline-block";
            s.textContent = ch;
            s.__ch = ch;
            word.appendChild(s);
            out.push(s);
          }
          frag.appendChild(word);
        }
        t.replaceWith(frag);
      }
      return out;
    });
    // 3) when each line comes on screen, read finely; a line the template rewrites drops out here
    const shown = (line) => {
      let o = 1;
      for (let a = line; a && a !== root.parentElement; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.display === "none" || s.visibility === "hidden") return false;
        o *= parseFloat(s.opacity);
      }
      const r = line.getBoundingClientRect(), f = root.getBoundingClientRect();
      return o >= 0.04 && r.width > 0 && r.right > f.left && r.left < f.right && r.bottom > f.top && r.top < f.bottom;
    };
    const on = lines.map(() => []), was = lines.map(() => false);
    for (let k = 0; k * step < end; k++) {
      const t = k * step;
      window.seek(t);
      lines.forEach((line, i) => {
        const v = shown(line);
        if (v && !was[i]) on[i].push({ s: t, e: end });
        if (!v && was[i]) on[i].at(-1).e = t;
        was[i] = v;
      });
    }
    const live = lines.map((line, i) => sets[i].length && sets[i].every((s) => s.isConnected && line.contains(s)));
    // 4) deal the effects in the order the lines come on, from a shuffled deck
    const all = [];
    on.forEach((list, i) => { if (live[i]) for (const a of list) all.push(Object.assign(a, { i })); });
    all.sort((a, b) => a.s - b.s || a.i - b.i);
    let deck = [];
    all.forEach((a, k) => {
      if (!deck.length) {
        deck = FX.map((name, j) => [name, typeHash(seedN, k, j)]).sort((x, y) => x[1] - y[1]).map(([name]) => name);
        if (FX.length > 1 && deck[0] === all[k - 1]?.fx) deck.push(deck.shift());
      }
      const n = sets[a.i].length;
      a.fx = deck.shift();
      a.dur = Math.min(clamp(0.45 + n * (a.fx === "type" || a.fx === "scramble" ? 0.05 : 0.025), 0.5, 1.2), Math.max(0.25, (a.e - a.s) * 0.7));
      a.dir = typeHash(seedN, k, 99) < 0.5 ? -1 : 1;
    });
    // what was dealt, for a check to read: when each line comes on, its words and its effect
    root.__typeFx = all.map((a) => ({ at: +a.s.toFixed(2), fx: a.fx, text: lines[a.i].textContent.trim() }));
    const idle = lines.map(() => false);
    const seekShots = window.seek;
    window.seek = (t) => {
      seekShots(t);
      lines.forEach((line, i) => {
        if (!live[i]) return;
        const a = on[i].filter((x) => x.s <= t + 1e-6).at(-1);
        const act = a && t < a.s + a.dur;
        if (!act && idle[i]) return;
        const n = sets[i].length;
        sets[i].forEach((s, j) => typeWrite(s, act ? TYPE_FX[a.fx]({ q: (t - a.s) / a.dur, lt: t - a.s, j, n, s, dir: a.dir, h: typeHash(seedN, i, j) }) : null));
        idle[i] = !act;
      });
    };
    window.seek(0);
    return all.length;
  }
  const typeHash = (a, b = 0, c = 0) => { const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return x - Math.floor(x); };
  // A letter's moves on top of what the template set on it this frame: the
  // template's own value is kept as the base whenever it differs from what was
  // written last, and comes back whole when the effect is over.
  const TYPE_ADD = { transform: 1, filter: 1 };
  const TYPE_PROPS = ["transform", "filter", "opacity", "clipPath", "textShadow", "webkitTextFillColor", "webkitTextStroke", "transformOrigin"];
  function typeWrite(s, fx) {
    const st = s.style, r = s.__fx || (s.__fx = {});
    for (const prop of TYPE_PROPS) {
      const cur = st[prop];
      if (cur !== r[prop]) r["_" + prop] = cur;
      const base = r["_" + prop] ?? "";
      const ours = fx?.[prop];
      let v = base;
      if (ours != null) {
        if (TYPE_ADD[prop]) v = !ours.trim() || ours === "none" ? base : base && base !== "none" ? `${base} ${ours}` : ours;
        else if (prop === "opacity") v = String(+((base === "" ? 1 : parseFloat(base)) * ours).toFixed(4));
        else v = ours;
      }
      if (st[prop] !== v) st[prop] = v;
      r[prop] = st[prop];
    }
    const ch = fx?.text ?? s.__ch;
    if (s.textContent !== ch) {
      // a scrambled letter keeps its own width, so the line neither jitters nor grows
      if (fx?.text != null && !s.style.width && s.offsetWidth) { s.style.width = `${s.offsetWidth}px`; s.style.textAlign = "center"; }
      s.textContent = ch;
    }
  }
  // A scale that has all but landed is written as none: Chrome paints text under
  // a scale a shade differently from one paint to the next, so a letter that has
  // settled must carry no scale at all.
  const typeScale = (x, y = x) => (Math.abs(x - 1) < 0.01 && Math.abs(y - 1) < 0.01 ? "" : x === y ? `scale(${x.toFixed(3)})` : `scale(${x.toFixed(3)}, ${y.toFixed(3)})`);
  // Scrambled glyphs of the letter's own kind, so a lowercase word scrambles in lowercase.
  const TYPE_GLYPHS = ["ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz", "0123456789", "#%&@$*+="];
  const glyphsFor = (c) => TYPE_GLYPHS[/[A-Z]/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : /[0-9]/.test(c) ? 2 : 3];
  // A letter's own progress: the line's progress q, held back by its place in the line.
  const typeAt = (q, j, n, spread = 0.45) => clamp((q - (spread * j) / Math.max(1, n - 1)) / (1 - spread));
  const TYPE_FX = {
    rise: ({ q, j, n }) => {
      const d = (1 - e.outExpo(typeAt(q, j, n))) * 0.9;
      return { transform: `translateY(${d.toFixed(3)}em)`, clipPath: d > 0.001 ? `inset(-0.5em -0.3em ${d.toFixed(3)}em -0.3em)` : null };
    },
    track: ({ q, j, n }) => {
      const k = 1 - e.outExpo(q);
      return { transform: `translateX(${((j - (n - 1) / 2) * k * 0.55).toFixed(3)}em)`, filter: `blur(${(k * 0.12).toFixed(3)}em)`, opacity: prog(q, 0, 0.2) };
    },
    scramble: ({ q, lt, j, n, s }) => {
      const lock = 0.2 + (0.75 * j) / Math.max(1, n - 1);
      if (q >= lock) return { opacity: 1 };
      const pool = glyphsFor(s.__ch);
      return { text: pool[Math.floor(typeHash(j, Math.floor(lt * 20)) * pool.length)], opacity: q >= (0.3 * j) / Math.max(1, n - 1) ? 0.75 : 0 };
    },
    glitch: ({ q, lt, j, h }) => {
      const hits = [0, 0.18, 0.4, 0.62].filter((x) => x <= q);
      const g = hits.reduce((sum, x) => sum + Math.exp(-(q - x) * 9), 0) * (1 - prog(q, 0.85, 1));
      const tick = Math.floor(lt * 16);
      const jump = typeHash(j, tick, 3) > 0.6 ? (typeHash(j, tick, 5) - 0.5) * 0.4 * g : 0;
      const x = (0.07 * g).toFixed(3);
      return {
        transform: `translateX(${jump.toFixed(3)}em) skewX(${((typeHash(tick, 1) - 0.5) * 16 * Math.min(1, g)).toFixed(2)}deg)`,
        textShadow: g > 0.02 ? `-${x}em 0 rgb(255 40 85 / .85), ${x}em 0 rgb(30 220 255 / .85)` : null,
        opacity: q < h * 0.25 ? 0 : 1,
      };
    },
    outline: ({ q, j, n }) => {
      const wipe = typeAt(prog(q, 0, 0.6), j, n, 0.5), fill = typeAt(prog(q, 0.45, 1), j, n, 0.5);
      if (fill >= 1) return {};
      return {
        webkitTextFillColor: `color-mix(in srgb, currentColor ${(fill * 100).toFixed(1)}%, transparent)`,
        webkitTextStroke: "0.025em currentColor",
        clipPath: wipe < 1 ? `inset(-0.5em ${((1 - wipe) * 100).toFixed(2)}% -0.5em -0.3em)` : null,
      };
    },
    flip: ({ q, j, n }) => {
      const a = typeAt(q, j, n, 0.5);
      return { transform: `perspective(4em) rotateX(${((1 - e.outBack(a)) * -100).toFixed(2)}deg)`, opacity: clamp(a * 4) };
    },
    wave: ({ q, lt, j, n }) => {
      const a = typeAt(q, j, n, 0.4);
      const y = Math.sin(lt * 11 - j * 0.7) * 0.32 * Math.pow(1 - q, 1.5);
      return { transform: `translateY(${y.toFixed(3)}em) ${typeScale(e.outBack(a))}`, opacity: clamp(a * 3) };
    },
    split: ({ q, j, n }) => {
      const a = e.outExpo(typeAt(q, j, n, 0.3)), side = j % 2 ? 1 : -1;
      return { transform: `translateY(${(side * (1 - a) * 0.8).toFixed(3)}em)`, filter: `blur(${((1 - a) * 0.1).toFixed(3)}em)`, opacity: clamp(a * 2.5) };
    },
    stamp: ({ q, lt }) => {
      const a = e.outExpo(prog(q, 0, 0.45));
      const after = Math.max(0, q - 0.45), shake = q > 0.45 ? Math.exp(-after * 12) : 0;
      return {
        transform: `translate(${(Math.sin(lt * 95) * 0.05 * shake).toFixed(3)}em, ${(Math.cos(lt * 77) * 0.03 * shake).toFixed(3)}em) ${typeScale(lerp(1.8, 1, a))}`,
        filter: `blur(${((1 - a) * 0.14).toFixed(3)}em)`, opacity: prog(q, 0, 0.1),
      };
    },
    punch: ({ q, j, n }) => {
      const c = (n - 1) / 2, order = c ? Math.abs(j - c) / c : 0;
      const a = e.outExpo(clamp((q - 0.35 * order) / 0.65));
      return { transform: typeScale(lerp(3.2, 1, a)), filter: `blur(${((1 - a) * 0.18).toFixed(3)}em)`, opacity: clamp(a * 3) };
    },
    whip: ({ q, j, n, dir }) => {
      const k = 1 - e.outExpo(typeAt(q, dir > 0 ? n - 1 - j : j, n, 0.25));
      const trail = (-dir * k * 0.35).toFixed(3);
      return {
        transform: `translateX(${(dir * k * 2.5).toFixed(3)}em) skewX(${(-dir * k * 18).toFixed(2)}deg)`,
        textShadow: k > 0.01 ? `${trail}em 0 color-mix(in srgb, currentColor 45%, transparent), ${(trail * 2).toFixed(3)}em 0 color-mix(in srgb, currentColor 20%, transparent)` : null,
        opacity: clamp((1 - k) * 4),
      };
    },
    tumble: ({ q, h }) => {
      const a = clamp((q - h * 0.45) / 0.55), b = e.outBack(a);
      return { transform: `translateY(${(-(1 - b) * 1.1).toFixed(3)}em) rotate(${((h - 0.5) * 80 * (1 - b)).toFixed(2)}deg)`, opacity: clamp(a * 3) };
    },
    type: ({ q, j, n }) => {
      const k = clamp((q - (0.9 * j) / n) / 0.08);
      return { transform: typeScale(lerp(1.35, 1, e.outCubic(k))), opacity: k > 0 ? 1 : 0 };
    },
    squash: ({ q, j, n }) => {
      const a = typeAt(q, j, n, 0.4);
      return { transformOrigin: "50% 100%", transform: typeScale(lerp(1.3, 1, e.outCubic(a)), e.outElastic(a)), opacity: clamp(a * 4) };
    },
  };

  window.M = {
    clamp, prog, lerp, smoothstep, ease: e, spring,
    tween, band, seq, stagger, pulse, speeds,
    split, charReveal, typewriter, counter,
    push, camLerp, t2,
    grain, finish, phone, browser, glWipe, cursor, cursorAt,
    devicePool, devicePick, dress, wall, ring,
    zoomAt, pointerState, pointer, dropCut, cutBlur, endHold,
    beatPulse, weightIn, logoIn, sizeWhooshes, coverCut, type3d, knockout, cutout, captions, backdrops, textGlow, typeFx,
  };
})();
