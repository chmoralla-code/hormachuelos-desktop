# Photorealism - the stack that makes a render read as a photo

`realistic.md` gets the sky, textures and effects in; `lighting-materials.md`
is the light craft. This page is the rest of the distance: the exact build
order, procedural surfaces when no texture can load, the tiling breakers, and
the autopsy questions that tell a photo from a render.

## The whole stack in one block

Every realistic build starts from this shape, then customises. Do not skip
lines - each one is on the "reads as fake" list when missing.

```js
import * as THREE from "three";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;                    // raise for dusk scenes, lower for noon
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 500);
// 40-50 deg fov reads as a real lens; 70+ reads as a game.

// 1. The environment is the light: a photographed sky does ambient, fill,
//    reflections and the backdrop at once.
const hdr = await new RGBELoader().loadAsync(
  "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloofendal_48d_partly_cloudy_puresky_1k.hdr");
hdr.mapping = THREE.EquirectangularReflectionMapping;
scene.environment = hdr;
scene.background = hdr;
scene.environmentIntensity = 0.55;                     // env = fill, the sun is the key
// scene.environmentRotation / scene.backgroundRotation aim the HDR's sun and
// horizon (r162+): rotate so the brightest part sits where your key light is.

// 2. One key light, casting the shadows that ground everything.
const sun = new THREE.DirectionalLight(0xfff1dd, 2.2);
sun.position.set(-12, 18, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 60 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);

// 3. A cool rim opposite the key's warm - the cheap "expensive" edge.
const rim = new THREE.DirectionalLight(0x9db8ff, 1.0);
rim.position.set(10, 12, -14);
scene.add(rim);

// 4. Fog in the horizon's colour - the world melts into the sky.
scene.fog = new THREE.FogExp2(0xc8d4de, 0.018);

// 5. Post: contact shade, selective glow, filmic grade, clean edges.
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
gtao.updateGtaoMaterial({ radius: 0.5, scale: 1.0 });
composer.addPass(gtao);
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.18, 0.4, 0.95));
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uSat: { value: 1.04 }, uLift: { value: 0.025 }, uVig: { value: 0.3 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uSat, uLift, uVig; varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uSat);
      c = c * (1.0 - uLift) + uLift;
      float d = distance(vUv, vec2(0.5));
      c *= smoothstep(0.95, 0.45, d * (1.0 + uVig));
      gl_FragColor = vec4(c, 1.0);
    }`,
}));
composer.addPass(new SMAAPass(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio()));
composer.addPass(new OutputPass());
```

## Per-surface materials - the 3D-printed look's cure

One material for a whole model is the single most common reason a build reads
as generated. Split by material family and give each its own numbers:

```js
// A car body: paint + clearcoat, separate wheels/trim/glass.
const paint = new THREE.MeshPhysicalMaterial({ color: 0x8a1f2d, metalness: 0.2, roughness: 0.3,
  clearcoat: 1.0, clearcoatRoughness: 0.08 });
const trim  = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 1.0, roughness: 0.35 });
const tire  = new THREE.MeshStandardMaterial({ color: 0x181818, metalness: 0.0, roughness: 0.9 });
const glass = new THREE.MeshPhysicalMaterial({ color: 0x202428, metalness: 0.0, roughness: 0.05,
  transmission: 1.0, thickness: 0.05, ior: 1.5, transparent: true });
```

More recipes past `lighting-materials.md`'s table:

| Look | Recipe |
| --- | --- |
| Frosted glass | `transmission: 1, roughness: 0.4, thickness: 0.2` |
| Glossy plastic (a toy, a case) | Physical `clearcoat: 1, clearcoatRoughness: 0.12`, base roughness 0.4 |
| Skin, wax, leaves lit from behind | Physical `sheen: 0.4, sheenColor` warm; real translucency is `transmission` 0.2-0.5 with `thickness` |
| Anodized / pearl paint | Physical `iridescence: 0.6-1.0, iridescenceIOR: 1.3` - thin-film colour shift at grazing angles |
| Brushed metal | `metalness: 1`, anisotropic look comes free from `roughnessMap` streaks - a noise texture stretched on one axis |
| Water surface | `roughness: 0.02-0.1, envMapIntensity: 1.5`, `normalMap` ripples (two scrolled copies at different scales) |

`scene.environment` must exist before judging any of this - metalness 1 with
no environment is flat black, and the model will wrongly conclude "metal is
broken" and lower it.

## Procedural surfaces - when no photo texture fits or can load

Poly Haven covers ground, stone, wood and brick. For anything else - worn
paint, concrete with stains, sci-fi panelling, fabric weave - bake maps on a
canvas instead of leaving a flat colour:

```js
function noiseCanvas(size, base, spots, blotches) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d");
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  for (let i = 0; i < blotches; i++) {              // large low-alpha stains
    const r = size * (0.05 + Math.random() * 0.2);
    const grd = g.createRadialGradient(Math.random() * size, Math.random() * size, 0,
      Math.random() * size, Math.random() * size, r);
    grd.addColorStop(0, spots); grd.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grd; g.fillRect(0, 0, size, size);
  }
  const img = g.getImageData(0, 0, size, size);      // fine grain
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 18;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return c;
}
function canvasTexture(canvas, srgb) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
// Height -> normal map: sobel over the same noise canvas gives real relief.
function normalFromHeight(canvas, strength = 2.0) {
  const w = canvas.width, h = canvas.height;
  const src = canvas.getContext("2d").getImageData(0, 0, w, h).data;
  const out = document.createElement("canvas"); out.width = w; out.height = h;
  const g = out.getContext("2d"); const img = g.createImageData(w, h);
  const lum = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (lum(x + 1, y) - lum(x - 1, y)) * strength / 255;
    const dy = (lum(x, y + 1) - lum(x, y - 1)) * strength / 255;
    const inv = 1 / Math.hypot(dx, dy, 1);
    const i = (y * w + x) * 4;
    img.data[i] = (-dx * inv * 0.5 + 0.5) * 255;
    img.data[i + 1] = (dy * inv * 0.5 + 0.5) * 255;  // GL normal convention
    img.data[i + 2] = inv * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return canvasTexture(out, false);                  // data map: never sRGB
}
```

Use it as: `map` = the noisy colour canvas, `normalMap` = `normalFromHeight`
of a high-contrast noise canvas, `roughnessMap` = another noise canvas (dark
spots = smooth/wet, light = matte/dry). Three canvases turn one flat colour
into a surface with history.

## Tiling - the tell nobody fixes

One texture repeated in a grid reads as wallpaper, not ground. Three cheap
breakers, use at least one on any large surface:

1. **Blend a second scale.** The same texture at 8-12x the repeat, multiplied
   at low alpha, erases the grid: a second `MeshStandardMaterial` layer, or
   mix in `onBeforeCompile`.
2. **Jitter per tile or instance.** For `InstancedMesh` patches give each
   instance its own rotation and a colour tint (`setColorAt`) - grass and leaf
   cards need this or they read as clones.
3. **Vertex-colour splatting.** Tint terrain vertices by a noise function
   (dark damp lows, dry highs, edge wear on slopes) - `vertexColors: true` and
   push colours on the geometry.

## Geometry that photographs well

- **Real edges catch highlights.** Nothing manufactured is razor sharp: use
  `RoundedBoxGeometry` (addons) for boxes, `ExtrudeGeometry` with
  `bevelEnabled: true, bevelSize: 0.01-0.03` for profiles, `LatheGeometry` for
  anything turned, `TubeGeometry` for cables and handles.
- **Micro-silhouette** sells scale: screws, seams, panel gaps, a slightly
  darker cavity behind a grille - one extra ring of detail at the eye level
  the camera sits at beats ten polygons elsewhere.
- `flatShading: true` is a style choice for stylized builds; on a realistic
  one it reads as unfinished.

## Grounding - the thing the eye checks first

Every object touching a surface needs a contact shadow; floating is the
fastest way to lose the photo:

- Real scenes: GTAO in the composer (above) plus the directional key.
- Lightweight / fallback: a `ShadowMaterial` plane under the object
  (`opacity: 0.3`), or a blurred radial-gradient sprite - a blob shadow still
  beats no shadow.
- Env-only lighting (no directional) gives ambient but **no grounding
  shadow** - that is why every realistic scene still carries a sun.

## Depth and lens

- `camera.fov` 35-50 for products and portraits, 55-70 only for action; a wide
  lens on a hero object reads as a toy.
- Hero shots earn depth of field: `BokehPass` (`three/addons/postprocessing/BokehPass.js`)
  with `focus` on the subject, `aperture` ~0.0005-0.002 - blur the world, not
  the product.
- `scene.environmentRotation.y` (and `backgroundRotation`) aim the HDR: turn it
  until its sun and horizon sit behind your key light's direction - a sky whose
  sun disagrees with the shadows is a subtle fake.

## The screenshot autopsy

Judge the render like a photograph. Each line is a fail until fixed:

| In the picture | The cause | The fix |
| --- | --- | --- |
| Metal or glass black/grey | no `scene.environment` | HDR or `RoomEnvironment` PMREM first |
| Whole model same sheen | uniform roughness | per-part roughness + roughnessMap |
| Object floats | no contact shade | GTAO, blob shadow, tight shadow camera |
| Wallpaper ground | one tiled texture | second scale blended + per-instance jitter |
| Toy colours, neon | saturated materials, no grade | desaturate pass, 4-6 colour palette |
| Milky frame | bloom threshold < 0.9 | threshold 0.95, strength <= 0.2 |
| Razor-sharp CG edges | no bevels | RoundedBox / bevelled Extrude |
| Sky and shadows disagree | HDR sun aimed elsewhere | `environmentRotation`, or move the key to match |
| Still dead | no motion anywhere | wind shader, idle sway, dust particles |

## Before done

The two screenshots (375 and 1280) must show: an environment-lit scene, one
readable key light direction, contact shade under everything grounded,
materials you could name apart blindfolded, fog melting the far plane, and at
least one thing moving. Then `realism-check.mjs` reports no ❌.
