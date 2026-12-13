// Leaves for the dark closing banner at the foot of the home page: the
// intro's sketched autumn leaves drift down behind its text, slowly,
// swaying as they fall. They come on their own - a few at a time per
// card, at uneven moments, so the section always has a little weather - and
// a card under the pointer fills with a few more. Leaving it lets the extra
// ones finish their way down and fade.
//
// The leaves are the intro's own (paintLeaf in intro-art.js), so the cards and
// the cover read as one hand. Nothing moves for visitors who ask for reduced
// motion, and nothing is painted or animated while the section is off screen
// or the tab is hidden.
//
// The same painter also draws the single leaf at the front of the users chip
// under the hero, for every visitor; clean.css sets it swaying.
import { paintLeaf, seeded } from "./intro-art.js?v=6";

const CHIP_SIZE = 30;

function paintChipLeaf(canvas) {
  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const len = 22;
  // Ember orange, from the middle of the intro's range.
  const leaf = paintLeaf(seeded(11), len, [18, 88, 58], dpr);
  canvas.width = CHIP_SIZE * dpr;
  canvas.height = CHIP_SIZE * dpr;
  const c = canvas.getContext("2d");
  c.translate((CHIP_SIZE / 2) * dpr, (CHIP_SIZE / 2) * dpr);
  // Tip up and to the right, the stem low on the left.
  c.rotate(-0.75);
  const x = -leaf.originX - (len * dpr) / 2;
  c.globalAlpha = 0.45;
  c.drawImage(leaf.shade, x + dpr, -leaf.originY + dpr);
  c.globalAlpha = 1;
  c.drawImage(leaf.sprite, x, -leaf.originY);
}

const chipLeaf = document.querySelector(".builders-leaf");
if (chipLeaf) paintChipLeaf(chipLeaf);

// The dark closing banner at the foot of the page.
const CARDS = ".closer";
const SPRITES = 14;

// On their own: up to four leaves in a card, a new one every second or two.
const IDLE = { max: 4, every: [1100, 2400] };
// Under the pointer: a fuller fall.
const HOVER = { max: 9, every: [380, 560] };

const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let sprites = null;

function paintSprites() {
  const rand = seeded(20261029);
  const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const list = [];
  for (let i = 0; i < SPRITES; i++) {
    // The intro's autumn range: amber to ember, a little lighter so the leaves
    // sit quietly behind the card's text.
    const color = [8 + rand() * 30, 78 + rand() * 18, 56 + rand() * 12];
    const len = 20 + rand() * 14;
    list.push({ len, ...paintLeaf(rand, len, color, scale) });
  }
  return list;
}

const between = ([low, high]) => low + Math.random() * (high - low);

function attach(card) {
  const canvas = document.createElement("canvas");
  canvas.className = "card-leaves";
  canvas.setAttribute("aria-hidden", "true");
  card.prepend(canvas);
  const c = canvas.getContext("2d");

  const leaves = [];
  let hovering = false;
  let running = false;
  let frame = 0;
  let last = 0;
  let nextSpawn = 0;
  let width = 0;
  let height = 0;
  let dpr = 1;

  function size() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    width = card.clientWidth;
    height = card.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  function spawn(now) {
    const sprite = sprites[Math.floor(Math.random() * sprites.length)];
    leaves.push({
      sprite,
      x: 16 + Math.random() * (width - 32),
      y: -30,
      speed: 26 + Math.random() * 18,
      swayReach: 10 + Math.random() * 18,
      swaySpeed: 0.6 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.9,
      born: now,
    });
    nextSpawn = now + between((hovering ? HOVER : IDLE).every);
  }

  function tick(now) {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    const pace = hovering ? HOVER : IDLE;
    if (running && leaves.length < pace.max && now >= nextSpawn) spawn(now);

    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i];
      leaf.y += leaf.speed * dt;
      leaf.angle += leaf.spin * dt;
      const age = (now - leaf.born) / 1000;
      const x = leaf.x + Math.sin(age * leaf.swaySpeed + leaf.phase) * leaf.swayReach;
      // Fade in at the top, out over the last stretch of the card.
      const fadeIn = Math.min(1, age / 0.8);
      const fadeOut = Math.min(1, Math.max(0, (height + 10 - leaf.y) / 70));
      const alpha = 0.55 * fadeIn * fadeOut;
      if (leaf.y > height + 30 || alpha <= 0 && age > 1) {
        leaves.splice(i, 1);
        continue;
      }
      const s = leaf.sprite;
      const scale = 1 / Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      c.save();
      c.globalAlpha = alpha;
      c.translate(x, leaf.y);
      c.rotate(leaf.angle);
      c.scale(scale, scale);
      c.drawImage(s.sprite, -s.originX - (s.len * 0.5) / scale, -s.originY);
      c.restore();
    }

    if (running || leaves.length) {
      frame = requestAnimationFrame(tick);
    } else {
      frame = 0;
      last = 0;
      c.clearRect(0, 0, width, height);
    }
  }

  function loop() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  if (fine) {
    card.addEventListener("pointerenter", () => {
      hovering = true;
      // The first extra leaf comes at once, so the hover answers straight away.
      nextSpawn = Math.min(nextSpawn, performance.now());
    });
    card.addEventListener("pointerleave", () => {
      hovering = false;
    });
  }

  return {
    start() {
      if (running) return;
      if (!sprites) sprites = paintSprites();
      running = true;
      size();
      // Each card begins at its own moment, so they never fall in step.
      nextSpawn = performance.now() + Math.random() * 1200;
      loop();
    },
    // Stops new leaves; those falling finish, then the loop ends by itself.
    stop() {
      running = false;
    },
    resize() {
      if (running) size();
    },
  };
}

const nodes = [...document.querySelectorAll(CARDS)];
if (nodes.length && !still) {
  const cards = nodes.map(attach);
  // Each card runs only while it is on screen.
  const onScreen = new Set();
  const update = () => {
    cards.forEach((card, i) => (onScreen.has(nodes[i]) && !document.hidden ? card.start() : card.stop()));
  };
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) onScreen.add(entry.target);
      else onScreen.delete(entry.target);
    }
    update();
  });
  for (const node of nodes) seen.observe(node);
  document.addEventListener("visibilitychange", update);
  window.addEventListener("resize", () => {
    for (const card of cards) card.resize();
  });
}
