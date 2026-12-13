// Leaves falling behind the whole home page.
//
// The intro's sketched autumn leaves (paintLeaf in intro-art.js), drifting
// down a fixed canvas inside the page's backdrop (.sky), so they pass behind
// every card and never over the words. A handful only, in three depths: far
// ones are small, pale and slow, near ones larger and quicker.
//
// What makes it feel like weather rather than a loop:
//   - each leaf sways, turns, and tumbles (it narrows as it flips over);
//   - a breeze drifts and now and then gusts, leaning them all one way;
//   - scrolling moves them against the page, near leaves more than far ones;
//   - the pointer brushes nearby leaves aside.
//
// Nothing runs for reduced motion or while the tab is hidden.
import { paintLeaf, seeded } from "./intro-art.js?v=6";

const sky = document.querySelector(".sky");
const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (sky && !still) start(sky);

function start(sky) {
  const canvas = document.createElement("canvas");
  canvas.className = "leaf-fall";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
  sky.appendChild(canvas);
  const c = canvas.getContext("2d");

  const rand = seeded(20261122);
  const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const sprites = [];
  for (let i = 0; i < 10; i++) {
    // The intro's autumn range, amber to ember.
    const color = [10 + rand() * 30, 76 + rand() * 18, 54 + rand() * 12];
    const len = 22 + rand() * 14;
    sprites.push({ len, ...paintLeaf(rand, len, color, scale) });
  }

  let width = 0;
  let height = 0;
  let dpr = 1;
  const leaves = [];

  function make() {
    const depth = Math.random(); // 0 far .. 1 near
    return {
      sprite: sprites[Math.floor(Math.random() * sprites.length)],
      depth,
      size: 0.7 + depth * 0.9,
      alpha: 0.3 + depth * 0.45,
      x: Math.random() * width,
      y: Math.random() * height,
      fall: 16 + depth * 26 + Math.random() * 8,
      sway: 14 + Math.random() * 26,
      swaySpeed: 0.4 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.8,
      flip: Math.random() * Math.PI * 2,
      flipSpeed: 0.5 + Math.random() * 0.9,
      vx: 0,
      vy: 0,
    };
  }

  function size() {
    // 1.5 is plenty for soft, moving leaves, and far fewer pixels to clear.
    dpr = Math.min(1.5, window.devicePixelRatio || 1);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    // A phone gets half as many.
    const want = width < 700 ? 6 : 13;
    while (leaves.length < want) leaves.push(make());
    leaves.length = want;
  }
  size();
  window.addEventListener("resize", size);

  // The breeze: eases toward a target that gusts now and then.
  let wind = 0;
  let windTo = 8;
  let nextGust = performance.now() + 4000;

  // Scrolling: leaves move against the page (parallax by depth).
  let lastScroll = window.scrollY;
  let scrollPush = 0;
  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    scrollPush += y - lastScroll;
    lastScroll = y;
  }, { passive: true });

  // The pointer brushes leaves aside.
  let px = -999;
  let py = -999;
  window.addEventListener("pointermove", (e) => {
    px = e.clientX;
    py = e.clientY;
  }, { passive: true });

  let frame = 0;
  let last = 0;
  function tick(now) {
    frame = 0;
    // Slow drifting leaves do not need every frame: about 30 a second.
    if (last && now - last < 30) return loop();
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    const t = now / 1000;

    if (now >= nextGust) {
      windTo = (Math.random() - 0.4) * 46;
      nextGust = now + 5000 + Math.random() * 7000;
    }
    wind += (windTo - wind) * Math.min(1, dt * 0.5);
    // A jump (a nav link, a flung scroll) must not sweep every leaf off the
    // screen at once: only so much push per frame, the rest is dropped.
    const push = Math.max(-60, Math.min(60, scrollPush));
    scrollPush = 0;

    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      // Brushed by the pointer: a soft shove away from it.
      const dx = leaf.x - px;
      const dy = leaf.y - py;
      const near = dx * dx + dy * dy;
      if (near < 12000 && near > 1) {
        const force = (1 - near / 12000) * 260 * dt;
        const d = Math.sqrt(near);
        leaf.vx += (dx / d) * force;
        leaf.vy += (dy / d) * force;
      }
      leaf.vx *= 1 - Math.min(1, dt * 2.2);
      leaf.vy *= 1 - Math.min(1, dt * 2.2);

      leaf.y += (leaf.fall + leaf.vy) * dt - push * (0.08 + leaf.depth * 0.3);
      leaf.x += (wind * (0.4 + leaf.depth * 0.8) + leaf.vx) * dt;
      leaf.angle += (leaf.spin + wind * 0.004) * dt;
      leaf.flip += leaf.flipSpeed * dt;

      // Off the bottom (or scrolled off the top): come round again.
      if (leaf.y > height + 50) {
        leaf.y -= height + 100;
        leaf.x = Math.random() * width;
      } else if (leaf.y < -50) {
        leaf.y += height + 100;
      }
      if (leaf.x > width + 50) leaf.x = -40;
      else if (leaf.x < -50) leaf.x = width + 40;

      const x = leaf.x + Math.sin(t * leaf.swaySpeed + leaf.phase) * leaf.sway;
      const s = leaf.sprite;
      // Smaller on a phone, where every leaf crosses the content.
      const k = (leaf.size * (width < 900 ? 0.7 : 1)) / scale;
      c.save();
      const off = Math.abs(x - width / 2) / (width / 2);
      const calm = width < 900 ? 0.5 : Math.min(1, Math.max(0.3, (off - 0.35) / 0.3));
      c.globalAlpha = (dark ? Math.min(1, 0.7 + leaf.depth * 0.3) : leaf.alpha) * calm;
      if (dark) {
        c.shadowColor = "rgba(251, 146, 60, 0.55)";
        c.shadowBlur = 10 + leaf.depth * 12;
      }
      c.translate(x, leaf.y);
      c.rotate(leaf.angle);
      // The tumble: the leaf narrows as it turns over, never quite edge-on.
      c.scale(k * (0.35 + 0.65 * Math.abs(Math.cos(leaf.flip))), k);
      c.drawImage(s.sprite, -s.originX - (s.len * scale) / 2, -s.originY);
      c.restore();
    }
    loop();
  }

  function loop() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", () => {
    last = 0;
    loop();
  });
  loop();
}
