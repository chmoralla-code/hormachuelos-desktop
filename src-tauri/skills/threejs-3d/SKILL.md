---
name: threejs-3d
description: Use for anything 3D - games (Minecraft-style, racing, shooter, runner, platformer), models, characters, product viewers, scenes in three.js or WebGL. Realistic by default, checked on screen before done.
---

# 3D in the browser (three.js)

3D work rarely fails from too little effort. It fails from a handful of small
setup mistakes - a face wound the wrong way, a missing light, the wrong color
space, a camera inside the model - that turn a good build into a black screen,
see-through walls or a washed-out mess. Get the basics below right, then look
at the result before saying it is done.

Open the page that fits the job too (`use_skill` with `file`):

| Building | Open |
| --- | --- |
| Minecraft-style, voxel or blocky world | `references/voxel-games.md` (required - the verified block-face table plus the terrain, tree and not-a-toy-look recipes) |
| Any other game: shooter, racing, platformer, flying, top-down | `references/games.md`, then its parts: `references/physics.md`, `references/game-feel.md`, `references/game-audio.md`, `references/gameplay-ai.md` |
| 3D models: characters, cars, buildings, products, loaded `.glb`/`.gltf` files | `references/models.md` |
| Realistic look: real sky light, photo-scanned textures, soft shadows, grass, trees, effects, physics | `references/realistic.md`, then `references/lighting-materials.md` for deeper light and material craft |
| Maximum realism: the full PBR stack, procedural textures when none load, tiling breakers, contact shading, lens work | `references/photorealism.md` (required for any realistic build - alongside `realistic.md`, not instead) |
| A showpiece: a benchmark demo, a scene that has to be screenshot-worthy, a viral "one prompt" test | `references/pinnacle-bar.md` (required - art direction, depth, secondary motion, chrome, and the two-pass look) |
| One hero object, studio-lit: a lava lamp, a glass bottle, a watch, a sneaker, a phone, a neon sign | `references/product-shot.md` (required - the five layers, glass and metal done properly, metaball wax with a core and a bloom halo, and the HUD) |
| The lava lamp test itself, or anything that glows and flows | `references/lava-lamp.md` **and** `assets/lava-lamp-starter.html` - a working build to adapt: keep its structure, change its palette and copy |

**Realistic is the default.** Unless the user asks for cartoon, low-poly,
pixel or blocky style, open `references/realistic.md` too and use its real
sky, scanned textures and effects - flat colors and canvas-drawn textures look
like a prototype however much code is written. A blocky world keeps its
blocks but still takes the light, shadows, fog and effects from there.
Whatever the build, a first screenshot with no cast shadows, flat fill
colours or a plain-colour sky is not done - those three are the difference
between a prototype and a game.

## A realistic game is built in three checked phases

Reading `references/realistic.md` is not enough - its parts have to be in
the file. Build in phases and prove each one before the next:

1. **Start fresh.** A new game is a new file named for the request. Never
   build on an older game file in the folder (an earlier attempt is not a
   base) unless the user names it.
2. **Take the checker.** Open `assets/realism-check.mjs` (`use_skill` with
   `file`) and save it into the project as `.hormachuelos/realism-check.mjs`.
   It writes no code - it reads yours and lists what is missing:
   `node .hormachuelos/realism-check.mjs game.html` (add
   `--style stylized` only when the user asked for cartoon, low-poly or pixel
   art). No Node.js on the machine: read the checker's list (each `need(...)`
   line is one required item) and go through your file against it by hand -
   the check is skipped never.
3. **Phase 1 - the look, before any gameplay.** Sky (a Poly Haven HDR as
   environment and background), sun with shadows, fog in the sky's horizon
   colour, ground and main surfaces with photo textures (colour, normal,
   roughness/AO), the effects chain with ambient occlusion. Run the checker
   and fix every ❌. Screenshot and answer the critique below.
4. **Phase 2 - the world.** Terrain or blocks, trees, rocks, water, props -
   every one with real textures, nothing drawn on a canvas. Screenshots from
   two angles; critique again.
5. **Phase 3 - play.** Controls, rules, UI, sound. Play it. The checker must
   end with "all required items pass" - not done while it exits with 1.

**The critique - answer each in your step note; every "yes" is fixed before
the next phase:**
- Is any large surface one flat colour, or a pattern drawn in code?
- Is the sky a plain gradient, or the horizon a hard line?
- Does anything float, or stand without a shadow where it meets the ground?
- Is the light the same everywhere - no lit side and shadow side?
- Does anything look like plastic or a toy (too saturated, too shiny)?
- Is metal or glass black/grey - `scene.environment` missing?
- Is something a plain box that should not be (clouds, rocks, tree crowns)?
- Does one texture repeat in an obvious grid across the ground?

If a texture or sky cannot load (offline, a blocked address), say so in the
report instead of quietly drawing a substitute.

These rules hold for React Three Fiber, Babylon.js or plain WebGL too - the
names change, the mistakes do not.

To turn a scene into a video trailer, use the `motion-video` skill - its
`seek(t)` contract drives the camera from time instead of a clock.

## Setup that works

Use one three.js version for the core and its add-ons, through an import map:

```html
<script type="importmap">
{ "imports": {
  "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js",
  "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"
} }
</script>
<script type="module">
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
</script>
```

Mixing versions (core from one URL, add-ons from another) breaks loaders and
controls with confusing errors. With a bundler, import from `three` and
`three/addons/...` the same way.

```js
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); // 3x screens melt GPUs
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05); // a hidden tab must not teleport things
  update(dt);
  renderer.render(scene, camera);
});
```

- Body and canvas: `margin: 0; overflow: hidden`, canvas `display: block`, or
  scrollbars appear and the picture is cut.
- Units are meters. A person is about 1.8, a car about 4.5 long, a door 2 high.
  Keep everything on that scale and physics, lights and cameras behave.

## Light and color - the usual "it looks bad"

- `MeshStandardMaterial` / `MeshPhysicalMaterial` with no light is black.
  Always give a scene light: a `HemisphereLight` (sky and ground color) plus a
  `DirectionalLight` sun, or an environment map.
- For models and products, an environment map makes metal and plastic look
  real:
  ```js
  import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  ```
- Color textures (`map`, `emissiveMap`) get `colorSpace = THREE.SRGBColorSpace`;
  data textures (normal, roughness, metalness, AO) stay linear. Wrong either
  way and colors go grey or neon.
- Shadows need all three: `light.castShadow`, `mesh.castShadow` on things,
  `mesh.receiveShadow` on the ground. Fit the light's shadow camera box tight
  around the play area (or make it follow the player), `shadow.mapSize` 2048,
  `shadow.bias` about -0.0005 and a small `normalBias` against striped "acne".
- Fog and background the same color as the sky gives depth and hides the far
  edge of the world.

## Geometry you build yourself

- Triangles are counter-clockwise seen from the outside. Check one face: the
  cross product of `(v1 - v0)` and `(v2 - v0)` must point out of the shape.
- Give normals: write them, or call `geometry.computeVertexNormals()`.
  Missing normals make lit surfaces black.
- Never "fix" missing faces with `side: THREE.DoubleSide` - it hides the
  winding bug, breaks lighting on the back and costs speed. Use it only for
  truly thin things (leaves, paper, flags).
- Two surfaces in the same place flicker (z-fighting). Move one a little,
  or use `polygonOffset` on decals. Keep camera `near` as large as you can
  (0.1 for a first-person view) and `far` no bigger than needed.

## Speed

- Many copies of one thing (trees, bullets, crates, grass): `InstancedMesh`,
  not thousands of meshes. Static scenery: merge with
  `BufferGeometryUtils.mergeGeometries`. Aim for a few hundred draw calls at most
  (`renderer.info.render.calls`).
- Reuse geometries and materials; do not create them every frame.
- Removing something for good: `geometry.dispose()`, `material.dispose()`,
  textures too.
- Transparent things (`transparent: true`) are sorted and slower; keep them
  few, and use `depthWrite: false` for glass, water and particles.

## Input

- Clicking things: raycast with mouse coordinates taken from the canvas rect,
  `x = ((e.clientX - rect.left) / rect.width) * 2 - 1`,
  `y = -((e.clientY - rect.top) / rect.height) * 2 + 1`.
- Viewers: `OrbitControls` with `enableDamping` - then `controls.update()`
  every frame, or damping does nothing. Set `minDistance` / `maxDistance`
  so the camera cannot go inside the model or far away.
- First-person: `PointerLockControls`, locked on a click, with a "click to
  play" overlay. Add touch controls when it may be played on a phone.
- Mouse look (first- or third-person): Chrome and Edge on Windows sometimes
  report one bogus jump of hundreds of pixels while the pointer is locked -
  right after locking, and on scaled screens - and the camera snaps to the sky
  or the floor. Drop a jump that comes out of nowhere; a real flick builds up
  over a few frames and stays:

  ```js
  let recent = [0, 0];
  document.addEventListener("pointerlockchange", () => { recent = [0, 0]; });
  function lookDelta(e) {                       // null = ignore this event
    const size = Math.max(Math.abs(e.movementX), Math.abs(e.movementY));
    if (size > 250 && size > Math.max(recent[0], recent[1], 20) * 6) return null;
    recent = [recent[1], size];
    return [e.movementX, e.movementY];
  }
  ```

  Clamp pitch to about +/-1.35 rad so the camera never flips over the top.
- Show controls on screen (a small help line) and a start screen for games.

## Before you say it is done - look at it

1. Open it in the preview (`browser_open`) and take a screenshot
   (`browser_screenshot`). Read the console: no errors, no 404s for models or
   textures, no "multiple instances of three" warning.
2. Check the picture:
   - Not black or blank, not washed out or neon.
   - The subject is in view and framed, at a sensible size.
   - No see-through walls, missing sides, flicker, floating or sunken parts.
   - No faces split by a diagonal with sky in one half, no spikes: that is
     a missing `geometry.setIndex(...)` on a mesh you built yourself.
   - Shadows exist and land where they should - no cast shadow under the
     subject means the pipeline is off (`shadowMap.enabled`, `castShadow`,
     `receiveShadow`), not subtle; and they must not be cut off either.
   - Textures upright and sharp, models facing the right way.
   - And the look: nothing visibly broken, but flat, plastic, washed out or
     toy-like is an art miss, not a geometry bug - the reference pages end in
     "what the picture means" tables that name each of those.
3. Change the view (drag, keys, or a small script in the page that moves the
   camera or player) and take a second screenshot from another angle. For a
   game, play a few seconds: move, jump, collide, win or lose once.
4. Fix what you saw, and look again. For a realistic build, the realism
   checker passes too - quote its last line in the report. Only then report
   - and say what you checked and what you could not.
