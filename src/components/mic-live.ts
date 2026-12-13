/**
 * Compact inline scrolling waveform ticker mounted inside the composer control
 * strip while the microphone is connecting or listening.
 *
 * Matches the minimalist ticker style: 16 vertically centered monochrome bars
 * that start as quiet 3px dots scrolling smoothly in from the right edge, rise
 * symmetrically around the midline as you speak, and disappear cleanly on stop.
 */
import "./mic-button.css";

/** Number of visible dot/bar slots across the ticker. */
const SLOTS = 16;
/** Width of each bar/dot in CSS pixels. */
const BAR_W = 3.5;
/** Distance between bar centers in CSS pixels (16 * 9.25 = 148 px). */
const PITCH = 9.25;
/** Canvas logical dimensions in CSS pixels. */
const WIDTH = Math.round(SLOTS * PITCH);
const HEIGHT = 20;
/** Quiet baseline dot height and peak speech bar height. */
const DOT_H = 3;
const MAX_H = 17;
/** Milliseconds for one bar pitch to glide right-to-left (~80 px/s). */
const STEP_MS = 115;

export interface MicWave {
  /** Begin scrolling baseline dots in from the right edge. */
  start(): void;
  /** Feed live input amplitude (0..1). */
  level(value: number): void;
  /** Hide and stop animation immediately. */
  stop(): void;
  dispose(): void;
}

export function createMicWave(host: HTMLElement, insertBefore?: Node | null): MicWave {
  const wrap = document.createElement("div");
  wrap.className = "mic-wave-inline";
  wrap.setAttribute("aria-hidden", "true");
  wrap.hidden = true;

  const canvas = document.createElement("canvas");
  canvas.className = "mic-wave-canvas";
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  wrap.appendChild(canvas);

  if (insertBefore && insertBefore.parentNode === host) {
    host.insertBefore(wrap, insertBefore);
  } else {
    host.appendChild(wrap);
  }

  const ctx = canvas.getContext("2d");
  const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  // Samples ordered oldest -> newest (newest enters at right edge).
  let samples: number[] = [];
  let active = false;
  let frame = 0;
  let lastNow = 0;
  let phase = 0;
  let incoming = 0;
  let smoothed = 0;
  let dpr = 1;

  const syncResolution = () => {
    const nextDpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    if (nextDpr === dpr && canvas.width === Math.round(WIDTH * nextDpr)) return;
    dpr = nextDpr;
    canvas.width = Math.round(WIDTH * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
  };

  const shapeLevel = (raw: number): number => {
    // Keep ambient room noise cleanly at 0 (crisp baseline dots), let speech pop crisply.
    const gated = Math.max(0, raw - 0.08) / 0.92;
    if (gated <= 0) return 0;
    return Math.min(1, Math.pow(gated, 0.72) * 1.15);
  };

  const drawPill = (c: CanvasRenderingContext2D, cx: number, cy: number, w: number, h: number) => {
    const x = cx - w * 0.5;
    const y = cy - h * 0.5;
    const r = Math.min(w, h) * 0.5;
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
    c.fill();
  };

  const render = () => {
    if (!ctx) return;
    syncResolution();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    if (!samples.length) return;

    const color = getComputedStyle(wrap).color || "#9a9a9a";
    ctx.fillStyle = color;

    const midY = HEIGHT * 0.5;
    const shift = reducedMotion() ? 0 : phase;
    const count = samples.length;

    for (let i = 0; i < count; i++) {
      const ageFromRight = count - 1 - i;
      const cx = WIDTH - (ageFromRight + shift) * PITCH - PITCH * 0.5;
      if (cx < -BAR_W || cx > WIDTH + BAR_W) continue;
      const amp = samples[i];
      const h = DOT_H + amp * (MAX_H - DOT_H);
      drawPill(ctx, cx, midY, BAR_W, h);
    }
  };

  const tick = (now: number) => {
    frame = 0;
    if (!active) return;

    const dt = lastNow ? Math.min(now - lastNow, 250) : 16;
    lastNow = now;

    // Fast rise on voice onset, smooth fall into baseline dots on pause.
    const target = shapeLevel(incoming);
    smoothed = target > smoothed ? smoothed + (target - smoothed) * 0.58 : smoothed * Math.pow(0.76, dt / 32);
    if (smoothed < 0.015) smoothed = 0;

    phase += dt / STEP_MS;
    while (phase >= 1) {
      phase -= 1;
      samples.push(smoothed);
      if (samples.length > SLOTS + 2) {
        samples.shift();
      }
    }

    render();
    frame = requestAnimationFrame(tick);
  };

  const stopLoop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  return {
    start() {
      if (active) return;
      active = true;
      samples = [];
      phase = 0;
      incoming = 0;
      smoothed = 0;
      lastNow = 0;
      wrap.hidden = false;
      render();
      frame = requestAnimationFrame(tick);
    },
    level(value) {
      incoming = Math.max(0, Math.min(1, value));
    },
    stop() {
      if (!active && wrap.hidden) return;
      active = false;
      stopLoop();
      samples = [];
      incoming = 0;
      smoothed = 0;
      wrap.hidden = true;
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    },
    dispose() {
      this.stop();
      wrap.remove();
    }
  };
}
