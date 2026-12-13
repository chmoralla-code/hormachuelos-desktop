# Game feel - the juice layer

Working mechanics feel like homework; the same mechanics with feel feel like
a game. Juice is small, cheap and scheduled: a tween helper, a particle
burst, camera behaviour, and a rule that every action answers the player in
under a tenth of a second.

## Tween - 20 lines, no library

```js
const tweens = [];
const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const easeInOutQuad = (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);
const easeOutBack = (t) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;
const easeOutElastic = (t) =>
  t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1;

function tween(dur, ease, fn, done) {
  tweens.push({ t: 0, dur, ease, fn, done });
}
function updateTweens(dt) {                  // call once per frame
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    const k = Math.min(tw.t / tw.dur, 1);
    tw.fn(tw.ease(k));
    if (k === 1) { tweens.splice(i, 1); tw.done?.(); }
  }
}
// tween(0.25, easeOutBack, (k) => coin.scale.setScalar(1 + 0.5 * k));
```

Pick eases on purpose: `easeOutCubic` for arrivals and UI, `easeOutBack`
for pop-ins and pickups (overshoot is the juice), `easeInOutQuad` for
movement between two points, `easeOutElastic` rarely - only for gags.

## Particles - one burst covers most needs

```js
const particles = [];
function burst(pos, { n = 40, color = 0xffcc55, speed = 4, life = 0.5, size = 0.06, gravity = -9 } = {}) {
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(n * 3), v = [];
  for (let i = 0; i < n; i++) {
    p.set([pos.x, pos.y, pos.z], i * 3);
    v.push(new THREE.Vector3().randomDirection().multiplyScalar(speed * (0.3 + Math.random() * 0.7)));
  }
  geo.setAttribute("position", new THREE.BufferAttribute(p, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({
    color, size, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  pts.userData = { v, t: 0, life, gravity };
  scene.add(pts);
  particles.push(pts);
}
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const pts = particles[i], u = pts.userData, a = pts.geometry.attributes.position;
    u.t += dt;
    for (let j = 0; j < u.v.length; j++) {
      u.v[j].y += u.gravity * dt;
      a.setXYZ(j, a.getX(j) + u.v[j].x * dt, a.getY(j) + u.v[j].y * dt, a.getZ(j) + u.v[j].z * dt);
    }
    a.needsUpdate = true;
    pts.material.opacity = 1 - u.t / u.life;
    if (u.t >= u.life) { pts.geometry.dispose(); pts.material.dispose(); scene.remove(pts); particles.splice(i, 1); }
  }
}
```

Sparks and magic: `AdditiveBlending`. Dust, smoke and debris: normal
blending, darker colour, `gravity` positive-ish small. A trail is the same
thing emitted a few points per frame from a moving object.

## The camera has a personality

- **Head bob** when walking, grounded only:
  `camY = eyeHeight + Math.sin(bobT * 2) * 0.035`, `bobT += speed * dt`.
  Subtle - past 0.05 it is a carnival ride.
- **Shake** from trauma, not noise:
  ```js
  let trauma = 0;
  const shake = (a) => (trauma = Math.min(1, trauma + a)); // 0.2 hit, 0.5 blast
  // per frame, after the camera is placed:
  trauma = Math.max(0, trauma - dt * 1.4);
  const sh = trauma * trauma;                 // squared: tiny shakes vanish
  camera.rotation.x += (Math.random() * 2 - 1) * 0.15 * sh;
  camera.rotation.y += (Math.random() * 2 - 1) * 0.15 * sh;
  camera.rotation.z += (Math.random() * 2 - 1) * 0.05 * sh;
  ```
- **FOV kick**: `camera.fov = lerp(fov, base + (sprinting ? 8 : 0), 1 - Math.exp(-10 * dt))`
  then `updateProjectionMatrix()`. Speed you can see.
- **Hit-stop**: freeze the world for one beat on a big impact -
  `let hitStop = 0; const stop = (t) => (hitStop = Math.max(hitStop, t));`
  then in the loop, `if (hitStop > 0) { hitStop -= rawDt; render; skip update; }`.
  0.03 s for a hit, up to 0.08 for a kill. It reads as weight.
- Aim assist of framing: the camera leads where the player is heading
  (`target + velocity * 0.3`), not where they are.

## Bodies answer - squash, flash, pop

- Landing squash: `tween(0.18, easeOutBack, (k) => (body.scale.y = 0.8 + 0.2 * k))`
  - and the mirror, anticipation squash before a jump.
- Hit flash: set the material's `emissive` to white for 60-80 ms, or a red
  full-screen overlay at 0.25 opacity for player damage.
- Score pop where it happened:

```js
function pop(text, worldPos, color = "#ffd24a") {
  const el = document.createElement("div");
  el.textContent = text;
  el.style.cssText = `position:fixed;transform:translate(-50%,-50%);font:800 18px/1 sans-serif;color:${color};text-shadow:0 2px 0 #0008;pointer-events:none;z-index:9`;
  document.body.appendChild(el);
  const v = worldPos.clone();
  tween(0.7, easeOutCubic, (k) => {
    const p = v.clone().project(camera);
    el.style.left = `${(p.x * 0.5 + 0.5) * innerWidth}px`;
    el.style.top = `${(-p.y * 0.5 + 0.5) * innerHeight - k * 60}px`;
    el.style.opacity = `${1 - k * k}`;
  }, () => el.remove());
}
```

- Break/kill: hide the body, burst particles in its colours, pop the score,
  sound from `references/game-audio.md`. Four lines that read as polish.

## Housekeeping rules

- **Pool everything that repeats** - particles, projectiles, pop text:
  a stash of dormant objects, not `new` during play. Allocation mid-burst
  is the GC stutter you can feel.
- Juice never blocks input. Hit-stop pauses the world, not the player
  reading the next key.
- Everything here scales by importance: a coin gets a small ping, a boss
  death gets hit-stop, shake, particles and a slow camera push together.

## Before you say it is done - the feel pass

Play it once watching only for response: every input answered in <100 ms,
every hit has flash+particles+sound together, scores pop at the point of
the event, the camera leads movement and kicks at speed, big moments stop
time for a beat - and nothing stutters when three bursts overlap.
