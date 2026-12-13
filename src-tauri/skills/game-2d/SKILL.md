---
name: game-2d
description: Use for 2D browser games - canvas arcade, platformer, top-down, shooter, runner, puzzle. Fixed-step loop, sprites without assets, AABB collision, camera and juice, procedural sound; played on screen before done.
---

# 2D games on a canvas

A 2D game is one `<canvas>`, a fixed-step loop, sprites drawn without asset
files, box collision resolved one axis at a time, and enough juice that it
feels alive. The failure modes are always the same few - variable-timestep
physics (jittery, machine-dependent), both-axes collision (wall stick),
flat fills with no depth. Get these parts right, then play it.

If the ask is 3D, open the `threejs-3d` skill instead - this page is 2D only.

For a scene that has to be screenshot-worthy - an illustrated world, a character
with a story, a benchmark demo - open `threejs-3d`'s `references/pinnacle-bar.md`
(`use_skill` with `skill` and `file`) and work down it: palette and one light
first, three parallax planes, a subject with secondary motion, chrome that looks
designed, then render it and look twice. It applies to canvas work exactly as it
does to three.js.

## Setup that does not blur

```html
<canvas id="g"></canvas>
<script>
const cv = document.getElementById("g"), ctx = cv.getContext("2d");
function fit() {
  const dpr = Math.min(devicePixelRatio, 2);
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
  cv.style.width = innerWidth + "px"; cv.style.height = innerHeight + "px";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);          // work in CSS pixels
  ctx.imageSmoothingEnabled = false;               // crisp pixels
}
addEventListener("resize", fit); fit();
document.body.style.cssText = "margin:0;overflow:hidden;background:#0b0e14";
</script>
```

`imageSmoothingEnabled = false` and integer scales keep pixel art sharp;
`true` is the blurry-retro look nobody asks for.

## The loop - physics on a fixed step

```js
const STEP = 1 / 60;
let last = performance.now(), acc = 0;
function frame(now) {
  acc += Math.min((now - last) / 1000, 0.1);        // hidden tab must not teleport
  last = now;
  while (acc >= STEP) { update(STEP); acc -= STEP; }
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

Everything that moves multiplies by `dt` inside `update` - per second, never
per frame. Speeds that depend on the monitor's Hz are the most common bug
in hand-rolled games.

## Input

```js
const keys = {};
addEventListener("keydown", (e) => { keys[e.code] = true; if (e.code === "Space") e.preventDefault(); });
addEventListener("keyup", (e) => (keys[e.code] = false));
// phones: on-screen buttons that set the same keys - a touch d-pad and one
// action button covers most games. Gamepad: navigator.getGamepads() per frame.
```

## Sprites without asset files

Draw pixel art from strings, cache it once, scale on draw:

```js
function pixelArt(rows, palette) {
  const c = document.createElement("canvas");
  c.width = rows[0].length; c.height = rows.length;
  const x = c.getContext("2d");
  rows.forEach((row, y) => [...row].forEach((ch, i) => {
    if (palette[ch]) { x.fillStyle = palette[ch]; x.fillRect(i, y, 1, 1); }
  }));
  return c;
}
const hero = pixelArt(
  [".ooo.", "ooooo", ".o.o.", "o...o", "o...o"],
  { o: "#e63950" });
// ctx.drawImage(hero, px, py, hero.width * S, hero.height * S) with integer S.
```

Flip with `ctx.save(); ctx.scale(-1, 1); drawImage(img, -x - w, y, w, h); ctx.restore()`.
Animate with a row of frames cycled by `Math.floor(t * fps) % frames`.
Shiny/rounded looks come from gradients and `roundRect` - a shape drawn
well beats a photo badly.

## Collision - one axis at a time

```js
const aabb = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
function move(e, dt, solids) {
  e.x += e.vx * dt;
  for (const s of solids) if (aabb(e, s)) {
    e.x = e.vx > 0 ? s.x - e.w : s.x + s.w; e.vx = 0;
  }
  e.y += e.vy * dt;
  e.onGround = false;
  for (const s of solids) if (aabb(e, s)) {
    e.y = e.vy > 0 ? s.y - e.h : s.y + s.h;
    if (e.vy > 0) e.onGround = true;
    e.vy = 0;
  }
}
```

Resolve X fully, then Y fully - that is what makes a player slide along a
wall instead of sticking to it or falling through the floor at speed.
Tile worlds: `solid = (tx, ty)` checks a 2D array and only tests the few
tiles overlapping the entity, never the whole map.

## Camera and depth

- Follow with easing and a lookahead, never hard-locked:
  `cam.x += (player.x + player.vx * 0.25 - cam.x) * (1 - Math.exp(-8 * dt))`,
  clamped to the level bounds.
- Draw `ctx.translate(-cam.x, -cam.y)` once per frame, restore after.
- Parallax sells depth for free: background layers drawn at
  `cam.x * 0.3` / `0.6` instead of `cam.x`. Two layers minimum - a 2D scene
  with no parallax reads as flat cardboard.
- Screen shake: a decaying `trauma` value, applied as a small random
  `translate` before drawing the world - the same trauma-squared trick as
  the 3D game-feel page.

## Platformer feel - the numbers people miss

- Gravity ~1800-2600 px/s2, jump impulse so peak is ~3 tiles, and gravity
  *heavier on the way down* (x1.4) - floaty jumps are the #1 cheap feel.
- **Coyote time**: jumping still allowed ~0.1 s after walking off a ledge.
- **Jump buffer**: a pressed jump still fires ~0.12 s before landing.
- **Variable jump height**: releasing jump early caps `vy` at ~40% - tap for
  a hop, hold for a leap.
- Apex hang: `vy` near zero gets a slight gravity reduction - the arc's top
  feels generous.
Top-down games swap this for: acceleration + friction (velocity lerps to
input * maxSpeed), diagonal speed normalized (`/ Math.SQRT2`).

## Juice - cheap and mandatory

- Particles: `{x, y, vx, vy, life, color}` pushed to one array, gravity on
  `vy`, `globalAlpha = 1 - life/maxLife`, spliced when dead. A burst of 20
  on every hit/coin/death.
- Squash on land, stretch on jump: draw the sprite scaled
  `(1.15, 0.85)` for 80 ms then ease back.
- Hit flash: `globalCompositeOperation = "source-atop"` over the sprite with
  white for 60 ms, or draw the entity twice - once tinted.
- Hit-stop: skip `update` for 0.03-0.06 s on big impacts (render still runs).
- Score popups: numbers that rise and fade where the event happened.

## Sound - two primitives, every effect

```js
const ac = new (window.AudioContext || window.webkitAudioContext)();
const master = ac.createGain(); master.gain.value = 0.7; master.connect(ac.destination);
addEventListener("pointerdown", () => ac.resume(), { once: true });
addEventListener("keydown", () => ac.resume(), { once: true });
function tone(f, dur, { type = "sine", vol = 0.15, slide = 0, delay = 0 } = {}) {
  const t0 = ac.currentTime + delay, o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t0 + dur);
  g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(master); o.start(t0); o.stop(t0 + dur + 0.02);
}
```

`jump`: `tone(220, 0.18, { type: "square", slide: 660 })`;
`coin`: `tone(988, 0.07)` then `tone(1319, 0.25, { delay: 0.07 })`;
`hit`: short white-noise buffer through a falling lowpass, or
`tone(160, 0.12, { type: "triangle", slide: 60 })`. Detune repeated sounds
+-10% or they machine-gun. Always a mute key (M).

## Structure

- States `title -> playing -> over` on one variable; a key press advances.
- `startGame()` builds everything from scratch - restart calls it again,
  never reload the page.
- HUD in HTML (score, hearts, timer) styled with CSS - sharper than canvas
  text, and a title screen + controls line is not optional.
- One file, everything in it - a game you ship is a page that opens.

## Before you say it is done - play it

Screenshot the page, then actually play: start, move every direction, jump
(off a ledge edge, for the coyote), hit a wall, collect once, lose once,
restart once. Then look at it again:

| On screen / in play | Cause | Fix |
| --- | --- | --- |
| Blurry, smeared pixels | smoothing on, or non-integer scale | `imageSmoothingEnabled = false`, integer S |
| Jittery speed, different on two PCs | variable timestep | the fixed-step loop above |
| Sticks to walls, catches on floors | both axes resolved together | X then Y, as written |
| Falls through the floor when fast | too-large dt or resolve order | clamp acc to 0.1 s; axis order |
| Flat cardboard look | no parallax, flat fills | two parallax layers, shaded sprites |
| Dead feel | no particles/flash/shake anywhere | the juice section - all of it |
| Silent | audio never unlocked | `ac.resume()` on first gesture |

To turn the game into a video trailer, use the `motion-video` skill - its
`seek(t)` contract drives the camera and actors from time instead of the
rAF loop.
