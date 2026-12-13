// realism-check.mjs - reads a three.js game you wrote and lists what keeps it
// from looking real. It writes no code and changes nothing: it only inspects.
//
//   node realism-check.mjs game.html [more files...] [--style realistic|stylized]
//
//   --style stylized   the user asked for cartoon / low-poly / pixel art: the
//                      photo-texture rules become advice instead of failures.
//
// Exit code 0 = every required item passes; 1 = something to fix.
// Fix every ❌, run it again, and only then take the screenshots.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const style = (args.includes("--style") ? args[args.indexOf("--style") + 1] : "realistic") || "realistic";
const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--style");
if (!files.length) {
  console.error("usage: node realism-check.mjs game.html [more.js ...] [--style realistic|stylized]");
  process.exit(2);
}

// Read the given files, plus local .js/.mjs files they load with <script src>.
let code = "";
const seen = new Set();
function take(file) {
  const full = path.resolve(file);
  if (seen.has(full) || !fs.existsSync(full)) return;
  seen.add(full);
  const text = fs.readFileSync(full, "utf8");
  code += "\n" + text;
  for (const m of text.matchAll(/<script[^>]+src=["']([^"':]+\.m?js)["']/g)) take(path.join(path.dirname(full), m[1]));
  for (const m of text.matchAll(/import\s[^'"]*["'](\.{1,2}\/[^"']+\.m?js)["']/g)) take(path.join(path.dirname(full), m[1]));
}
files.forEach(take);
if (!code.trim()) {
  console.error("nothing to read - check the file path");
  process.exit(2);
}

const has = (re) => re.test(code);
const count = (re) => (code.match(re) || []).length;
const strict = style !== "stylized";
const results = [];
const need = (ok, label, fix) => results.push({ level: ok ? "pass" : "fail", label, fix });
const advise = (ok, label, fix) => results.push({ level: ok ? "pass" : "warn", label, fix });
const photo = (ok, label, fix) => (strict ? need : advise)(ok, label, fix);

if (!has(/three(\.module)?(\.min)?\.js|from\s+["']three["']|THREE\./)) {
  console.log("This does not look like a three.js page - nothing to check.");
  process.exit(2);
}

// --- light and colour ---
const hdr = has(/(RGBELoader|HDRLoader|EXRLoader)/) && has(/\.hdr|\.exr/);
const env = has(/scene\.environment\s*=/);
const pmrem = has(/PMREMGenerator/) && has(/(RoomEnvironment|Sky\b|fromScene|fromEquirectangular)/);
need(env && (hdr || pmrem), "Real sky light (an environment map lights and reflects the scene)",
  "load an HDR sky (Poly Haven, references/realistic.md: phSky) and set scene.environment - or at least PMREM from Sky/RoomEnvironment");
photo(hdr, "A photographed sky (.hdr) rather than a generated one",
  "use a Poly Haven HDRI for scene.environment and scene.background (phSky in references/realistic.md)");
need(has(/toneMapping\s*=\s*THREE\.(ACESFilmic|AgX|Neutral)ToneMapping/), "Filmic tone mapping",
  "renderer.toneMapping = THREE.ACESFilmicToneMapping");
need(has(/outputColorSpace\s*=\s*THREE\.SRGBColorSpace/) || has(/OutputPass/), "Correct output colour (sRGB)",
  "renderer.outputColorSpace = THREE.SRGBColorSpace (or an OutputPass last in the composer)");

// --- shadows ---
need(has(/shadowMap\.enabled\s*=\s*true/) && has(/castShadow\s*=\s*true/) && has(/receiveShadow\s*=\s*true/),
  "Shadows on (renderer, a light that casts, things that cast and receive)",
  "renderer.shadowMap.enabled = true; sun.castShadow = true; meshes castShadow/receiveShadow");
photo(has(/new THREE\.(Directional|Spot)Light\(/), "A key light casting the grounding shadow",
  "an environment map alone gives ambient, never a grounding shadow - add a DirectionalLight sun (or SpotLight indoors) with castShadow");
advise(has(/shadow\.(bias|normalBias)/) && has(/shadow\.mapSize/), "Shadow quality tuned (map size, bias)",
  "sun.shadow.mapSize.set(2048, 2048); shadow.bias about -0.0003; shadow.normalBias 0.02");

// --- surfaces ---
const loads = count(/(TextureLoader\(\)|texLoader|textureLoader|loader)\.load(Async)?\(\s*[`'"][^`'"]*\.(jpe?g|png|webp|ktx2)/gi)
  + count(/\$\{PH\}\/Textures|dl\.polyhaven\.org\/file\/ph-assets\/Textures|phMaterial\(/g);
const canvasTex = has(/CanvasTexture|new THREE\.Texture\(\s*canvas|getContext\(\s*["']2d["']\)/);
photo(loads >= 3, `Photo-scanned textures loaded (found ${loads}, need 3+)`,
  "load real textures - Poly Haven ids in references/realistic.md (phMaterial) - for ground, stone, wood, leaves");
photo(!(canvasTex && loads < 3), "Surfaces are not mainly painted in code",
  "canvas-drawn textures read as cartoon: replace them with photo textures (keep canvas only for UI or tiny details)");
need(has(/MeshStandardMaterial|MeshPhysicalMaterial/), "Physically based materials (Standard/Physical)",
  "use MeshStandardMaterial / MeshPhysicalMaterial for the world, not Basic/Lambert/Phong");
photo(has(/normalMap/) && has(/roughnessMap|aoMap|arm/), "Surface detail maps (normal + roughness/AO)",
  "each photo texture set has _nor_gl and _arm maps - set normalMap, roughnessMap, aoMap");
advise(has(/anisotropy|getMaxAnisotropy/), "Texture anisotropy (ground stays sharp at grazing angles)",
  "texture.anisotropy = renderer.capabilities.getMaxAnisotropy() on every repeating texture");
advise(has(/environmentRotation|backgroundRotation/) || !hdr, "HDR aimed so its sun agrees with the key light",
  "scene.environmentRotation.y / backgroundRotation turn the photographed sun to match the DirectionalLight's direction");
advise(!has(/MeshBasicMaterial\(\s*\{[^}]*color[^}]*\}\s*\)[^;]*\b(ground|terrain|block|tree|wall)/i),
  "World surfaces are lit (no flat MeshBasicMaterial on the world)", "use MeshStandardMaterial for anything the sun should light");

// --- depth and air ---
need(has(/scene\.fog\s*=|new THREE\.Fog(Exp2)?\(/), "Fog that melts the horizon into the sky",
  "scene.fog = new THREE.FogExp2(<the sky's horizon colour>, 0.015-0.03)");
const composer = has(/EffectComposer/);
need(composer && has(/(GTAOPass|SSAOPass|SAOPass|N8AO)/), "Contact shading (ambient occlusion pass)",
  "EffectComposer + RenderPass + GTAOPass (references/realistic.md: Effects)");
advise(composer && has(/OutputPass/), "OutputPass last in the effects chain", "composer.addPass(new OutputPass()) last");
advise(!composer || has(/ShaderPass|vignette|BokehPass/), "A grade pass over the raw frame",
  "one ShaderPass - slight desaturate, lifted shadows, vignette - is the cinematic look (references/lighting-materials.md)");
advise(has(/(SMAAPass|FXAA|antialias\s*:\s*true)/), "Smooth edges (antialiasing)", "SMAAPass in the composer, or antialias: true");
const boxClouds = [...code.matchAll(/cloud/gi)].some((m) => /BoxGeometry/.test(code.slice(m.index, m.index + 500)));
advise(!boxClouds, "Clouds are not plain boxes",
  "use the HDR sky's own clouds, or soft sprites/planes with an alpha texture - boxes read as floating slabs");

// --- life ---
advise(has(/onBeforeCompile|ShaderMaterial/) || has(/wind|sway/i), "Something moves with the wind (grass, leaves, water)",
  "a small vertex shader sway on grass/leaves (references/realistic.md: Wind)");
advise(has(/InstancedMesh/), "Many copies drawn as one (InstancedMesh)", "grass, trees, rocks: InstancedMesh, not thousands of meshes");

// --- setup that breaks quietly ---
const versions = new Set((code.match(/three@[\d.]+/g) || []).map((v) => v.split("@")[1]));
need(versions.size <= 1, `One three.js version (found ${[...versions].join(", ") || "none pinned"})`,
  "core and addons from the same version in the import map");
advise(has(/Math\.min\(\s*(window\.)?devicePixelRatio\s*,\s*2\s*\)/), "Pixel ratio capped at 2", "renderer.setPixelRatio(Math.min(devicePixelRatio, 2))");
advise(has(/addEventListener\(\s*["']resize["']/), "Handles window resize", "update camera.aspect, renderer and composer on resize");

// --- report ---
const icon = { pass: "✅", fail: "❌", warn: "⚠️ " };
console.log(`realism check (${strict ? "realistic" : "stylized"}): ${[...seen].map((f) => path.basename(f)).join(", ")}\n`);
for (const r of results) console.log(`${icon[r.level]} ${r.label}${r.level === "pass" ? "" : `\n     -> ${r.fix}`}`);
const fails = results.filter((r) => r.level === "fail").length;
const warns = results.filter((r) => r.level === "warn").length;
console.log(`\n${fails ? `${fails} to fix` : "all required items pass"}${warns ? `, ${warns} suggestion${warns > 1 ? "s" : ""}` : ""}.`);
if (fails) console.log("Fix every ❌, run this again, then take the phase screenshots.");
process.exit(fails ? 1 : 0);
