# three.js voxel games (Minecraft-style)

A voxel world fails two ways: geometry bugs (a face wound the wrong way,
terrain like floating slabs) and a missing art pass (correct blocks that still
read as a toy - flat tiles, no shade in the corners, a plain sky). Get the
geometry right with the table below, then give the world its look. Both are
on this page.

## Block faces - use this table as written

Each face: 4 corners in this order (two top corners first), triangles
`(0,1,2)` and `(0,2,3)`, counter-clockwise seen from outside, so the default
`FrontSide` material shows them. `(x,y,z)` is the block's minimum corner.

```js
// normal, then corners [v0, v1, v2, v3]
const FACES = [
  { n: [ 0, 1, 0], c: [[0,1,1],[1,1,1],[1,1,0],[0,1,0]] }, // top    (+Y)
  { n: [ 0,-1, 0], c: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]] }, // bottom (-Y)
  { n: [ 0, 0, 1], c: [[1,1,1],[0,1,1],[0,0,1],[1,0,1]] }, // south  (+Z)
  { n: [ 0, 0,-1], c: [[0,1,0],[1,1,0],[1,0,0],[0,0,0]] }, // north  (-Z)
  { n: [ 1, 0, 0], c: [[1,1,0],[1,1,1],[1,0,1],[1,0,0]] }, // east   (+X)
  { n: [-1, 0, 0], c: [[0,1,1],[0,1,0],[0,0,0],[0,0,1]] }, // west   (-X)
];
const FACE_UV = [[0,1],[1,1],[1,0],[0,0]]; // v0..v3 (top-left, top-right, bottom-right, bottom-left)

function addFace(out, x, y, z, face, tileUV) {
  const start = out.positions.length / 3;
  face.c.forEach(([cx, cy, cz], i) => {
    out.positions.push(x + cx, y + cy, z + cz);
    out.normals.push(...face.n);
    out.uvs.push(...tileUV(FACE_UV[i][0], FACE_UV[i][1]));
  });
  out.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
}

// Turning the arrays into a mesh - setIndex is not optional. Without it
// three.js reads the corners three at a time in plain order, so every square
// becomes one triangle plus slivers: terrain full of sky-colored triangles
// and spikes.
function buildMesh(out, material) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(out.positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(out.normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(out.uvs, 2));
  if (out.colors) geometry.setAttribute("color", new THREE.Float32BufferAttribute(out.colors, 3));
  geometry.setIndex(out.indices);       // 6 indices per face: (0,1,2) and (0,2,3)
  geometry.computeBoundingSphere();
  return new THREE.Mesh(geometry, material);
}
```

Every mesh you build from these arrays (opaque, water, glass, leaves) goes
through the same steps - a second hand-written builder is where `setIndex`
gets forgotten. Check once: `geometry.index.count === faces * 6`.

If you write your own table instead, prove it: for each face the cross product
of `(v1 - v0)` and `(v2 - v0)` must equal the face normal. Never "fix" missing
faces with `side: THREE.DoubleSide` on terrain - that hides the bug and halves
performance.

## Meshing

- One `isOpaque(x, y, z)` predicate drives everything below - face culling
  and ambient occlusion both use it. Leaves, glass and water are NOT opaque:
  they keep their neighbours' faces and cast no corner shade.
- Draw a face only when the neighbour in its direction is not opaque (air,
  water, glass, leaves). Treat outside-the-world as air on the top and sides.
- One `out` bucket per material, merged per chunk (e.g. 16x16 columns):
  opaque, water, leaves/glass - never one mesh per block.
- Water and glass get `transparent: true, depthWrite: false`. Drop water top
  faces to about 0.86 of a block so the surface sits inside the shore instead
  of flush with the bank.
- Rebuild only the chunk (and its neighbours on edges) when a block changes.

## Terrain that is not flat

Flat or coin-tossed ground is the first thing that makes a world feel
procedural. Height comes from a seeded fractal noise - smooth, repeatable,
and the same function later decides trees and shorelines.

```js
function makeNoise(seed = 1337) {
  const rand = (x, z) => {                    // stable value per lattice point
    const s = Math.sin(x * 127.1 + z * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const fade = (t) => t * t * (3 - 2 * t);
  const noise = (x, z) => {
    const xi = Math.floor(x), zi = Math.floor(z);
    const u = fade(x - xi), v = fade(z - zi);
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(rand(xi, zi), rand(xi + 1, zi), u),
      THREE.MathUtils.lerp(rand(xi, zi + 1), rand(xi + 1, zi + 1), u), v);
  };
  return (x, z, octaves = 4) => {             // fractal sum, result in [0,1]
    let amp = 1, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += noise(x * freq, z * freq) * amp;
      norm += amp; amp *= 0.5; freq *= 2;
    }
    return sum / norm;
  };
}
```

```js
const fbm = makeNoise(1337);
const WATER_Y = 7;
function heightAt(x, z) {
  // Wide swells plus one sharper layer for ridges - scale down x,z so hills
  // span tens of blocks, not one column each.
  const h = fbm(x / 56, z / 56) * 14 + fbm(x / 13, z / 13, 2) * 3;
  return Math.floor(4 + h);
}
// Column: top block grass, 3 dirt under it, stone to the bottom. Sand where
// heightAt <= WATER_Y + 1 (beaches), water filling up to WATER_Y where the
// ground dips below it. Dirt becomes grass only under open sky.
```

Trees come in groves, not evenly scattered - an even sprinkle at any density
reads as a canopy sea that swallows the terrain. Gate on a clump noise, then
scatter on the **lattice hash** (the `rand` inside `makeNoise` - the fbm
output hovers near 0.5 and never dips low enough to trigger):

```js
const grove = makeNoise(21);
const randHash = (x, z) => {                 // raw lattice hash, NOT fbm
  const s = Math.sin(x * 127.1 + z * 311.7 + 21 * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
// gate: grove(x/40, z/40, 2) > 0.62 - a clearing-heavy map
// inside a grove: randHash(x, z) < 0.012, >= 6 blocks from the last tree,
// above WATER_Y + 1, slope <= 1 between neighbours. ~13 trees per 112x112.
```

## The look: shade in the corners

The single biggest jump from "flat toy" to "solid world" is per-vertex
ambient occlusion - the same trick Minecraft uses. A face corner that has
solid blocks tucked against it darkens; an open corner stays bright. It costs
one vertex colour and runs in the mesher, so it is free at render time.

```js
// Level 0 (fully boxed in) to 3 (open). isOpaque from the meshing section.
function aoLevel(isOpaque, x, y, z, n, c) {
  const d = [0, 1, 2].filter((i) => n[i] === 0);   // the two axes the face spans
  const s1 = c[d[0]] ? 1 : -1, s2 = c[d[1]] ? 1 : -1;
  const at = (o1, o2) => {
    const p = [x + n[0], y + n[1], z + n[2]];      // one step out of the face
    p[d[0]] += o1; p[d[1]] += o2;
    return isOpaque(p[0], p[1], p[2]) ? 1 : 0;
  };
  const a = at(s1, 0), b = at(0, s2), corner = at(s1, s2);
  return a && b ? 0 : 3 - (a + b + corner);        // boxed in: darkest
}
const AO_SHADE = [0.55, 0.7, 0.86, 1.0];           // aoLevel -> brightness
const LEAF_AO = [0.8, 0.87, 0.93, 1.0];            // canopies: shaded, not black
// Leaf faces use LEAF_AO instead - a canopy's underside faces down into only
// the hemisphere's dark ground colour; multiplied by 0.55 the leaf speckle
// dies to a flat black void under every tree.
```

In `addFace`, push the shade per corner into `out.colors` (already wired in
`buildMesh`), and put `vertexColors: true` on the material - vertex colour
multiplies the texture, so crevices darken without any extra light pass.

Multiply a small per-block jitter into the same colours:
`0.9 + rand(x * 31 + z * 17 + y) * 0.1` (a hash, so it is stable per block) -
two neighbours never match exactly, which kills the printed-carpet look. For
grass and leaves wobble the hue slightly instead of only brightness.

## Textures - grain, not flat colour

A flat solid fill per tile is the main reason a block world reads as a toy.
Give each tile per-pixel grain (cheap, keeps the blocky style) or a photo
face (realistic), never a single fillRect of colour.

### The canvas atlas, done right

Draw the atlas on a canvas; `texture.magFilter = texture.minFilter =
THREE.NearestFilter`, `texture.generateMipmaps = false`,
`texture.colorSpace = THREE.SRGBColorSpace` - crisp pixels, right colors.
Add half a texel of padding inside each tile's UVs so neighbouring tiles
never bleed in at a distance. Side textures stay upright: grass side has its
green edge at the top.

Grain is base colour times a per-pixel shade, not a noise overlay:

```js
function tilePixels(ctx, ox, oy, base, jitter = 0.12) {
  const c = new THREE.Color(base);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const s = 1 + (Math.random() - 0.5) * 2 * jitter;
    ctx.fillStyle = `#${c.clone().multiplyScalar(s).getHexString()}`;
    ctx.fillRect(ox + x, oy + y, 1, 1);
  }
}
// Grass side: paint dirt tiles first, then 3-4 px of grass-top colour along
// the top with a ragged lower edge (skip pixels at random). Stone: low jitter
// plus a few darker single pixels. Log top: concentric rings - lighter pixel
// bands alternating around the centre.
```

Jitter alone reads as TV static - the speckle has no structure, which is why
a jittered world still looks synthetic. Real tiles carry signature marks.
After the base jitter, paint them:

```js
// Short strokes and flecks on top of the jittered base.
function flecks(ctx, ox, oy, n, colour, { vertical = false, len = 2 } = {}) {
  ctx.fillStyle = colour;
  for (let i = 0; i < n; i++) {
    const x = (Math.random() * 16) | 0, y = (Math.random() * 16) | 0;
    ctx.fillRect(ox + x, oy + y, vertical ? 1 : len, vertical ? len : 1);
  }
}
// Grass top: ~40 strokes a shade darker, 1-2 px - they read as blades.
// Dirt: ~16 darker flecks and 3-4 pale ones (pebbles). Sand/snow: almost
// none - the smoothness IS the texture. Stone: ~20 mid-grey + ~6 dark specks.
// Keep marks within ~25% of the base shade; near-black dots read as dirt.
```

Bark and planks jitter per **column**, not per pixel - the streak is what
makes them read as wood:

```js
for (let x = 0; x < 16; x++) {                 // log side, planks
  const streak = 1 + (Math.random() - 0.5) * 0.3;
  for (let y = 0; y < 16; y++) {
    const s = streak * (1 + (Math.random() - 0.5) * 0.1);
    /* fill px (x, y) with base * s */
  }
}
// Brick: mortar grid first (1 px lines every 4 px), then jitter inside cells.
```

Palette that reads as Minecraft rather than neon (mid saturation, mid
lightness - pure primaries are what look toy):

| Block | Colour |
| --- | --- |
| grass top | `#6aa84f` |
| grass side / dirt | `#79553a` with green top band / `#866043` |
| stone | `#7f7f7f` low jitter, few darker specks |
| sand | `#ded29a` |
| water | `#3f76e4` at ~0.75 opacity |
| log side / top | `#6f5130` / `#b28e5a` rings |
| leaves | `#3f7a28` plus per-block jitter |

### Photo faces - the realistic path, not an option

When the ask says realistic, HD or "like a real game", canvas tiles are the
offline fallback, not the plan. Keep the blocks but give the buckets a photo
`map` from `references/realistic.md`'s `phMaterial` loader - `FACE_UV`
already spans 0..1 per face, so the whole photo lands on each block with no
atlas and no UV math.

Photos win where light hits, not everywhere - verified against renders:

| Bucket | Choice | Why |
| --- | --- | --- |
| grass top | `leafy_grass`, **tint `0x9db878`** | the raw scan is dry khaki; the tint greens it |
| stone | `rocky_terrain_02` | holds up on cliffs |
| log side / top | `bark_brown_02` | reads as real bark |
| grass side, dirt | **canvas tile** | Poly Haven ground scans are dark mulch - on vertical faces, AO + fill light crush them to black |
| sand | **canvas tile** | `sand_01` blows out to white under direct sun |
| leaves | **canvas speckle, no alphaTest** | the leaf-sheet strip is for thin-quad canopies; alpha holes in an opaque block just show its dark interior |

The photo path is only half the look - a realistic voxel world also needs
the shadowed sun and hemisphere fill from the light section below and the
fog and Sky rules, or scanned faces on flat-lit blocks still read flat. If
the downloads fail, fall back to the structured canvas tiles above and say
so in the report.

## Trees that are not balls

A single cube of leaves is the second-most-common toy look. A tree is a trunk
plus two or three overlapping leaf blobs, carved by noise so the canopy has
gaps and an uneven edge:

```js
function addTree(set, x, y, z, rand) {            // rand = seeded hash
  const h = 4 + Math.floor(rand() * 3);           // trunk height 4-6
  for (let i = 0; i < h; i++) set(x, y + i, z, "oak_log");
  const top = y + h;
  for (let b = 0; b < 3; b++) {                   // blobs, never one cube
    const bx = x + (b ? Math.floor(rand() * 3) - 1 : 0);
    const bz = z + (b ? Math.floor(rand() * 3) - 1 : 0);
    const by = top - 1 + Math.floor(rand() * 3);
    const r = 2.0 + rand() * 0.8;
    for (let dx = -3; dx <= 3; dx++)
      for (let dy = -3; dy <= 3; dy++)
        for (let dz = -3; dz <= 3; dz++) {
          const d = Math.sqrt(dx * dx + dy * dy * 1.4 + dz * dz); // gently squashed
          if (d < r && rand() > 0.32) set(bx + dx, by + dy, bz + dz, "leaves");
        }
  }
}
```

Rocks are 2-4 stone blocks sunk halfway in a cluster; bushes are a single
leaf blob on the ground. Tall grass and flowers are NOT blocks and not thin
strokes - two crossed quads with a cutout texture:

```js
// One 16x16 canvas tile: ~8 blades fanning from bottom centre (2-3 px wide
// at the root, 1 px tips, two greens), transparent elsewhere - alphaTest
// cuts them out. Two planes at 90 degrees share the tile.
const tuftMat = new THREE.MeshLambertMaterial({
  map: tuftTile, alphaTest: 0.5, side: THREE.DoubleSide,
});
const tuftGeo = THREE.BufferGeometryUtils.mergeGeometries([
  new THREE.PlaneGeometry(0.7, 0.5).translate(0, 0.25, 0),
  new THREE.PlaneGeometry(0.7, 0.5).translate(0, 0.25, 0).rotateY(Math.PI / 2),
]);
// One InstancedMesh: a tuft on ~6% of grass tops (15% reads as a stubble
// field), random yaw and 0.7-1.2 scale; flowers the same way at ~2%.
```

## Sky, water and the distance

A flat `scene.background` colour with a hard horizon is a third of the toy
look. The `Sky` add-on ships with three.js - a real atmosphere, no download:

```js
import { Sky } from "three/addons/objects/Sky.js";
const sky = new Sky();
sky.scale.setScalar(camera.far);          // inside the far plane, past the world
scene.add(sky);
const u = sky.material.uniforms;
u.turbidity.value = 2.5; u.rayleigh.value = 3.8;  // deeper blue, less haze
u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8;
// ~42 deg up: high enough to light block tops, low enough for long shadows
const sunDir = new THREE.Vector3().setFromSphericalCoords(
  1, THREE.MathUtils.degToRad(48), THREE.MathUtils.degToRad(140));
u.sunPosition.value.copy(sunDir);
sun.position.copy(sunDir).multiplyScalar(80);    // the DirectionalLight agrees
```

Two things make `Sky` white out instead of blue: `toneMapping` without a
lower `toneMappingExposure` (about 0.8; bump sun and hemisphere ~25% to
compensate) and high `turbidity` (7+ is haze, 2-3 is clear day). Judge it by
pitching the camera UP in the check - the near-horizon band is always pale.

`Sky` is a picture, not a light - keep the `DirectionalLight` and
`HemisphereLight` from below and point the sun the same way. Under ACES the
fill has to be strong or every face away from the sun goes near-black:
`HemisphereLight(skyBlue, midGround e.g. 0x77664f, ~1.6-2.0)` - if sides
read black, raise the hemisphere before raising the sun. Clouds: a few flat
white slabs on a `MeshBasicMaterial` (unlit - a lit material reads dark at
altitude), low opacity, high, drifting on `dt`.

Water: its own bucket on `MeshLambertMaterial` (Standard's grazing-angle
Fresnel sheen turns shallow ribbons white), `transparent: true,
opacity: ~0.8, depthWrite: false`, deep blue like `0x2e63c8`. Drop water to
0.86 of a block on the top face AND the side faces - a 0.14 lip of side face
poking above the surface renders as pale slivers along every shoreline.

Fog hides the world's far edge instead of announcing it: linear fog ending
near the farthest visible ground - NOT `camera.far` (a 600-unit far plane on
a 120-block world means fog never engages and the far edge floats). e.g.
`new THREE.Fog(haze, 80, 190)` for a ~150-wide world. The colour is the
sky's horizon haze (about `#c9d6e4`), not the zenith blue and not white.
`FogExp2` above ~0.01 at this scale drowns everything past 60 blocks in
milk - the classic washed-out screenshot.

## World, camera, light

- Spawn the player on top of the highest solid block at the spawn column,
  plus 2 blocks, never inside terrain or a tree.
- Camera: `near = 0.1`, `far` about the view distance; fog as above.
- Sun: one `DirectionalLight` with shadows - and shadows are not optional,
  a world without them reads as toy no matter the textures. They need every
  step or nothing shows: `renderer.shadowMap.enabled = true`,
  `renderer.shadowMap.type = THREE.PCFSoftShadowMap`, `sun.castShadow = true`,
  and `castShadow = receiveShadow = true` on EVERY mesh including the merged
  chunk meshes and the tree/leaf instanced meshes (new geometry does not
  inherit flags). Keep the shadow camera a box of roughly 60-80 blocks that
  follows the player (move light and target together), `shadow.mapSize`
  2048, `shadow.bias` about -0.0005 and `normalBias` against acne. Sun
  intensity ~3 warm white with `toneMappingExposure` 0.8 (the Sky section),
  plus the hemisphere fill from there - side faces die without it.
- Day/night: move the sun (and `sky`'s `sunPosition`), fade the light
  intensities and the fog colour toward dusk; never let ambient reach zero
  (night must stay readable).

## Player, mobs and physics

- Pointer lock on click, with the bogus-jump guard from the skill's Input
  section on mouse look; WASD relative to where the camera looks; delta time
  clamped to at most 0.05 s per frame.
- Collide with an axis-aligned box (about 0.6 x 1.8 x 0.6): move and resolve
  one axis at a time against the voxel grid, so the player slides along walls
  and never falls through the floor.
- Raycast for the targeted block with a voxel DDA (step through cells), not
  against every mesh; outline the hit block; left click breaks, right click
  places on the hit face's side, never inside the player.
- A visible character or animal is boxes on pivots, limbs swinging by walk
  time - not one block with a face texture:

```js
function limb(x, y, z, w, h, d, mat) {      // pivot at the joint, hangs down
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.y = -h / 2;
  m.castShadow = true;
  pivot.add(m);
  return pivot;
}
// Torso and head are plain boxes. Person-sized: torso 0.5x0.7x0.25 centred at
// y 1.05, head 0.45 cubed on a pivot at the neck (y 1.55), arms 0.2 wide at
// (+-0.35, 1.4, 0), legs at (+-0.13, 0.7, 0). A pig or sheep is one wide body
// box, a head in front and four short legs - same limb().
// Walk: armL.rotation.x = sin(t * 9) * 0.7, armR the opposite sign, legs in
// the same opposing pairs; lerp to 0 when still. Head pitches with the camera.
```

## Before you say it is done

Do the on-screen check in the skill's main page, and for a voxel world also
look for: holes or see-through terrain, block sides missing, floating slabs,
upside-down or blurry textures, the camera inside a block, shadows cut off
near the player - and then judge the *look*, not just the geometry.

What a broken picture means:

- Every block face shows a diagonal - half the square solid, half sky - or
  thin spikes stick out of the ground: the index is missing
  (`geometry.setIndex`), not the spawn or the camera.
- Whole sides missing, terrain see-through from one direction: a face is
  wound the wrong way - use the table above as written.
- Blocks look like floating slabs: faces on the wrong plane - same table.

What a toy picture means - working geometry, missing art pass:

| On screen | Missing | Where |
| --- | --- | --- |
| No shadows anywhere - trees and props sit on flat-lit ground | shadow pipeline half-done | `shadowMap.enabled`, `sun.castShadow`, cast/receive on the merged meshes |
| Tiles read as speckle or static; "realistic" still looks synthetic | uniform jitter, or the photo path skipped for a realistic ask | flecks/column streaks; photo-face buckets when downloads work |
| Canopy undersides are flat black voids | full-strength AO on leaf faces | the LEAF_AO table in the shade section |
| Sky flat white at every angle | `toneMappingExposure` still 1 with the Sky add-on | ~0.8, then raise sun/hemisphere to compensate |
| Dirt sides near-black while tops are fine | Poly Haven mulch photo on vertical faces, or weak fill | canvas for sides; hemisphere ~1.6-2.0 mid ground colour |
| Pale slivers along every shoreline | water's side lip pokes above the 0.86 surface | lower side-face top vertices to 0.86 too |
| Channels read as white ribbons | `MeshStandardMaterial` water (grazing Fresnel) | `MeshLambertMaterial` water |
| Trees evenly sprinkled, canopy sea | scatter on fbm output (never triggers) | lattice hash + grove gate + 6-block spacing |
| Far edge floats, no fade into sky | fog end sized on `camera.far`, not the world | fog ends just past the farthest visible ground |
| Flat, plastic, every block the same tone | no corner shade, flat tiles | aoLevel + `out.colors`; tilePixels grain |
| Neighbouring blocks form one printed carpet | no per-block jitter | the tint jitter in the AO section |
| Distance drowned in milk | `FogExp2` too strong or fog the sky's zenith colour | linear fog `0.55x -> 1x` view distance, horizon haze |
| Solid dark cubes for trees | single-cube canopy | addTree blobs, carved edges |
| Flat pale background, hard horizon line | plain `scene.background` | `Sky` add-on + matching fog colour |
| Neon, oversaturated blocks | primaries | the palette table - mid saturation |
| Ground flat or randomly jagged | no height noise | the `heightAt` recipe |
| Water flush, static, opaque | opaque bucket, no motion | 0.86 surface, `depthWrite: false`, scroll offset |
