# Realistic look - real sky, real textures, soft shadows, effects

Flat colors and canvas-drawn textures always look like a prototype, no matter
how much code is written. Realistic scenes come from four things: real
lighting from a photo of the sky, photo-scanned textures, contact shading
(ambient occlusion) and a little post-processing. Everything below was tested
together in one page and loads in the browser with no build step.

Use it whenever the user asks for realistic, ultra, HD, AAA or "like a real
game".

**A realistic Minecraft-style world** keeps the blocks and combines the two
pages: mesher, corner shade (vertex AO), photo block faces, tree blobs, sky
and the fog rules from `references/voxel-games.md`; sun, shadows, the wind
shader and the effects from here. Skip GTAO there - flat block faces get the
same contact shade from the mesher's vertex AO at zero cost.

## Free assets that work from the browser

Poly Haven (polyhaven.com) - textures, skies (HDRIs) and models, all CC0:
free for any use, no credit required. Its files allow loading from any page.

Textures (`phMaterial(id, { repeat, tint })` below) - checked to exist:

| Use | ids |
| --- | --- |
| Grass, ground | `leafy_grass`, `aerial_grass_rock`, `forest_ground_04`, `brown_mud_leaves_01`, `rocky_terrain_02` |
| Sand, snow | `sand_01`, `coast_sand_rocks_02`, `snow_02` |
| Paths, roads | `cobblestone_floor_04`, `grassy_cobblestone`, `gravel_road`, `asphalt_02`, `road_damaged` |
| Walls, stone | `rustic_stone_wall_02`, `castle_brick_02_red`, `red_brick`, `stone_tiles_02`, `sandstone_blocks_05`, `mossy_rock` |
| Wood, metal, floors | `weathered_brown_planks`, `wood_floor`, `bark_brown_02`, `metal_plate`, `rusty_metal_02`, `concrete_floor_worn_001`, `floor_tiles_06` |

Skies (`phSky(id)`): day `kloofendal_48d_partly_cloudy_puresky`,
`noon_grass`, `meadow_2`, `autumn_field_puresky`; sunrise / sunset
`spruit_sunrise`, `belfast_sunset_puresky`, `the_sky_is_on_fire`; night
`moonless_golf`, `satara_night`, `dikhololo_night`; city `wide_street_01`,
`canary_wharf`; studio (product shots) `studio_small_09`,
`brown_photostudio_02`.

Models (`phModel(id)`) - only light ones belong in a game (size at 1k):
rocks `rock_moss_set_01` / `_02` (2 MB), `boulder_01` (6 MB),
`namaqualand_boulder_02` (5 MB); props `Barrel_01` (0.7 MB), `Lantern_01`
(1.4 MB), `treasure_chest` (5.5 MB), `wooden_table_02` (0.5 MB),
`CoffeeCart_01` (1.8 MB), `power_box_01` (2.7 MB), `horse_statue_01`
(1.3 MB); plants `fern_02` (1 MB), `shrub_sorrel_01` (1 MB),
`dead_tree_trunk_02` (5 MB).
**Never load Poly Haven trees in a game** - `tree_small_02` is 101 MB and
4.6 million triangles, the pines up to 958 MB. Build trees as below.
Models are measured in real size; scale them to the scene once on load.

Animated character, CC0 (Quaternius), with Idle, Walking, Running, Jump,
Dance and more:
`https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/models/gltf/RobotExpressive/RobotExpressive.glb`.
For other characters build them from shapes (see `references/models.md`).

Do not use other URLs without loading them once in the preview first.

## Renderer and the asset helpers

```js
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" }); // SMAA does the edges
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xb9cde0);          // until the real sky arrives
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 400);

const PH = "https://dl.polyhaven.org/file/ph-assets";
const texLoader = new THREE.TextureLoader();

// A Poly Haven texture set as one material. It starts as a plain color and
// gains the scanned maps as they arrive - offline it stays a plain color
// instead of turning black. tint multiplies the photo (greener grass, darker
// wood) without repainting it.
function phMaterial(id, { repeat = [1, 1], fallback = 0x8a8a7a, tint = 0xffffff, res = "1k" } = {}) {
  const material = new THREE.MeshStandardMaterial({ color: fallback, roughness: 0.9 });
  const load = (suffix, isColor, apply) => texLoader.load(
    `${PH}/Textures/jpg/${res}/${id}/${id}_${suffix}_${res}.jpg`,
    (texture) => {
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeat[0], repeat[1]);
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
      if (isColor) texture.colorSpace = THREE.SRGBColorSpace;
      apply(texture);
      material.needsUpdate = true;
    },
    undefined,
    () => console.warn(`texture ${id}_${suffix} did not load; keeping the plain color`),
  );
  load("diff", true, (t) => { material.map = t; material.color.set(tint); });
  load("nor_gl", false, (t) => { material.normalMap = t; });
  // arm = ambient occlusion (R), roughness (G), metalness (B) in one image
  load("arm", false, (t) => { material.aoMap = t; material.roughnessMap = t; material.metalnessMap = t; material.roughness = 1; });
  return material;
}

// A Poly Haven model. Its files live at other addresses than the .gltf
// expects, so the API's file list maps each one.
async function phModel(id, res = "1k") {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  const entry = files.gltf[res].gltf;
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const path = Object.keys(entry.include || {}).find((p) => url.endsWith(p));
    return path ? entry.include[path].url : url;
  });
  const gltf = await new GLTFLoader(manager).loadAsync(entry.url);
  gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return gltf.scene;
}

// A real sky: lights and reflects the whole scene, and is the background.
async function phSky(id, res = "1k") {
  const hdr = await new RGBELoader().loadAsync(`${PH}/HDRIs/hdr/${res}/${id}_${res}.hdr`);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = hdr;
  scene.background = hdr;
  return hdr;
}
```

`aoMap` reads the first UV set in three.js r151 and later, so no second UV
set is needed.

## Sun, shadows, fog

```js
const sun = new THREE.DirectionalLight(0xfff1dd, 2.2);  // warm, from where the sky's sun is
sun.position.set(-12, 18, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 60 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
// The sky's horizon color, so the ground melts into the sky instead of ending
// in a hard line. 0.015-0.03: thicker hides more, thinner shows further.
scene.fog = new THREE.FogExp2(0xc8d4de, 0.02);
```

In a big world move `sun.position` and `sun.target.position` with the player
every frame (same offset), so the 30 m shadow box always covers the player.

## Wind - one shader for grass and leaves

```js
const wind = { value: 0 };                              // add dt to wind.value every frame
function addWind(material, strength) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wind;
    shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       vec4 worldBase = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
       float bend = max(position.y, 0.0) * max(position.y, 0.0);
       transformed.x += sin(uTime * 1.7 + worldBase.x * 0.6 + worldBase.z * 0.4) * ${strength.toFixed(3)} * bend;
       transformed.z += cos(uTime * 1.3 + worldBase.z * 0.5 + worldBase.x * 0.2) * ${(strength * 0.5).toFixed(3)} * bend;`);
  };
  return material;
}
```

It is for `InstancedMesh` (it reads `instanceMatrix`). The higher a vertex is
above the mesh's own origin, the more it sways - roots stay put.

## Grass - thin tapered blades, one draw call

```js
const bladeGeo = new THREE.PlaneGeometry(0.035, 0.32, 1, 4);
{
  const p = bladeGeo.attributes.position, colors = [];
  for (let i = 0; i < p.count; i++) {
    const h = (p.getY(i) + 0.16) / 0.32;                // 0 at the root, 1 at the tip
    p.setX(i, p.getX(i) * (1 - h * 0.9));               // taper to a point
    p.setY(i, p.getY(i) + 0.16);                        // root on the ground
    const shade = 0.35 + h * 0.65;                      // dark root, light tip
    colors.push(shade, shade, shade);
  }
  bladeGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  bladeGeo.computeVertexNormals();
}
const grassMat = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }), 1.2);

// count and area: 60000 blades cover about 30 x 30 m; keep grass near the
// player (move or rebuild the patch as they travel), not over the whole world
function makeGrass(count, sizeX, sizeZ, keepOut = () => false) {
  const grass = new THREE.InstancedMesh(bladeGeo, grassMat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    do { p.set((Math.random() - 0.5) * sizeX, 0, (Math.random() - 0.5) * sizeZ); } while (keepOut(p.x, p.z));
    q.setFromEuler(e.set((Math.random() - 0.5) * 0.4, Math.random() * Math.PI, (Math.random() - 0.5) * 0.4));
    s.set(1, 0.6 + Math.random() * 0.9, 1);
    grass.setMatrixAt(i, m.compose(p, q, s));
    grass.setColorAt(i, c.setHSL(0.2 + Math.random() * 0.06, 0.45, 0.32 + Math.random() * 0.12));
  }
  grass.receiveShadow = true;
  return grass;
}
```

Under the grass use a real ground texture, tinted rather than repainted, on
a 400 m plane:
`phMaterial("leafy_grass", { repeat: [130, 130], fallback: 0x6f8f4a, tint: 0x9db878 })`.

## Trees - bark trunk, canopy of scanned leaf cards

```js
const LEAVES = `${PH}/Models/jpg/1k/tree_small_02/tree_small_02_leaves`;
const leafMat = addWind(new THREE.MeshStandardMaterial({
  alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8, color: 0x4f7f3a,
}), 0.05);
texLoader.load(`${LEAVES}_diff_1k.jpg`, (t) => { t.colorSpace = THREE.SRGBColorSpace; leafMat.map = t; leafMat.color.set(0xffffff); leafMat.needsUpdate = true; });
texLoader.load(`${LEAVES}_alpha_1k.jpg`, (t) => { leafMat.alphaMap = t; leafMat.needsUpdate = true; });
const cardGeo = new THREE.PlaneGeometry(0.9, 1.3);
{ // the leaf sheet's strip with two leafy twigs, not the whole sheet
  const uv = cardGeo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.41 + uv.getX(i) * 0.43, 0.34 + uv.getY(i) * 0.62);
}
const barkMat = phMaterial("bark_brown_02", { repeat: [1, 3], fallback: 0x5a4632 });

// spots: [[x, z, scale], ...]. All trees' leaves are one InstancedMesh.
function makeTrees(spots, cardsPerTree = 420) {
  const group = new THREE.Group();
  const cards = new THREE.InstancedMesh(cardGeo, leafMat, spots.length * cardsPerTree);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
  let n = 0;
  for (const [x, z, k] of spots) {
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.1 * k, 0.2 * k, 3.2 * k, 10), barkMat);
    trunk.position.set(x, 1.6 * k, z);
    trunk.castShadow = trunk.receiveShadow = true;
    group.add(trunk);
    for (let b = 0; b < 4; b++) {                       // branches leaning out
      const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.04 * k, 0.08 * k, 1.4 * k, 6), barkMat);
      const a = b * Math.PI / 2 + x;
      branch.position.set(x + Math.cos(a) * 0.4 * k, (2.4 + b * 0.25) * k, z + Math.sin(a) * 0.4 * k);
      branch.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
      branch.castShadow = true;
      group.add(branch);
    }
    for (let i = 0; i < cardsPerTree; i++) {            // cards fill an egg-shaped crown
      const u = Math.random() * Math.PI * 2, v = Math.acos(2 * Math.random() - 1), r = Math.cbrt(Math.random());
      p.set(x + Math.sin(v) * Math.cos(u) * 1.6 * k * r, (3.6 + Math.cos(v) * 1.3 * r) * k, z + Math.sin(v) * Math.sin(u) * 1.6 * k * r);
      q.setFromEuler(e.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI));
      s.setScalar(k * (0.8 + Math.random() * 0.4));
      cards.setMatrixAt(n, m.compose(p, q, s));
      cards.setColorAt(n, c.setHSL(0.25 + Math.random() * 0.04, 0.35, 0.55 + Math.random() * 0.2));
      n++;
    }
  }
  cards.castShadow = cards.receiveShadow = true;
  group.add(cards);
  return group;
}
```

For hundreds of trees, merge the trunks and branches into one geometry
(`BufferGeometryUtils.mergeGeometries`) and lower `cardsPerTree` for far ones.

## Physics - Rapier

```js
// Rapier: real rigid bodies (falling, stacking, rolling, vehicles).
// Step it at a fixed 60 Hz and copy each body onto its mesh.
let world = null;
const bodies = [];                                      // { body, mesh }
async function startPhysics() {
  const { default: RAPIER } = await import("https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@0.14.0/rapier.es.js");
  await RAPIER.init();
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.1, 200).setTranslation(0, -0.1, 0)); // the ground
  return RAPIER;
}
function addBox(RAPIER, mesh, half, position) {         // half = [hx, hy, hz]
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...position));
  world.createCollider(RAPIER.ColliderDesc.cuboid(...half).setRestitution(0.1), body);
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh);
  bodies.push({ body, mesh });
}
let physicsTime = 0;
function stepPhysics(dt) {
  if (!world) return;
  physicsTime += dt;
  while (physicsTime >= 1 / 60) { world.step(); physicsTime -= 1 / 60; }
  for (const { body, mesh } of bodies) { mesh.position.copy(body.translation()); mesh.quaternion.copy(body.rotation()); }
}
```

A player walking on terrain usually does not need Rapier - the collision
rules in `references/games.md` are enough. Use Rapier for things that fall,
stack, roll, crash or ragdoll, and for cars (its `DynamicRayCastVehicleController`).

## Effects, quality fallback, the loop

```js
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);   // contact shadows in corners and under things
gtao.updateGtaoMaterial({ radius: 0.5, scale: 1.0 });
composer.addPass(gtao);
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.15, 0.4, 0.95)); // only bright things glow
composer.addPass(new SMAAPass(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio()));
composer.addPass(new OutputPass());                     // tone mapping and sRGB - always last

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

// A slow PC drops the expensive parts instead of stuttering.
let slowFrames = 0, lowQuality = false;
function watchSpeed(dt) {
  if (lowQuality) return;
  slowFrames = dt > 1 / 40 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
  if (slowFrames > 90) {                                // about 2 s under 40 fps
    lowQuality = true;
    gtao.enabled = false;
    renderer.setPixelRatio(1);
    composer.setPixelRatio(1);
  }
}

const clock = new THREE.Clock();
function frame(update) {
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    wind.value += dt;
    stepPhysics(dt);
    update(dt);                                         // the game's own logic, mixers, camera
    composer.render();                                  // not renderer.render - that skips the effects
    watchSpeed(dt);
  });
}
```

With post-processing, `OutputPass` does the tone mapping and color space, so
the renderer settings above still apply - do not add another gamma step.

## More realism, when there is room

- Water: `Water` from `three/addons/objects/Water.js` with the normals at
  `https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/textures/waternormals.jpg`
  (wrap: repeat), its `sunDirection` set to the sun's direction.
- Hills: displace a big `PlaneGeometry` (rotated flat) with layered noise
  before `computeVertexNormals()`, and use the same height function for the
  player's ground check.
- Night and lamps: a night sky, sun intensity near 0.1, `PointLight`s for
  lamps (only a few with `castShadow`), `emissive` on the bulbs so bloom
  makes them glow.
- Dust, sparks, rain: `Points` with a soft round sprite, `depthWrite: false`,
  `AdditiveBlending` for glows.
- Camera feel: slight head bob when walking, a short shake on hits, and a
  field of view that widens a little at speed.

## Before you say it is done

Do the on-screen check in the skill's main page, and also check here: the
real sky and textures arrived (no black or plain-grey surfaces, no 404 in
the console), shadows are soft and not cut off, the horizon fades into the
sky, grass and leaves move, and it still runs smoothly (watch the frame time;
on a slow PC the quality drop should kick in, not a stutter).
