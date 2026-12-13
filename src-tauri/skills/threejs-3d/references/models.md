# 3D models - built from shapes or loaded from files

## Loading a .glb / .gltf

```js
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";

const draco = new DRACOLoader();
draco.setDecoderPath("https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/");
const loader = new GLTFLoader();
loader.setDRACOLoader(draco); // compressed models fail to load without it

loader.load("model.glb", (gltf) => {
  const model = gltf.scene;
  model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  scene.add(model);
  frameModel(model);
  if (gltf.animations.length) {
    mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(gltf.animations[0]).play();
  }
}, undefined, (err) => showError("Could not load the model: " + err.message));
// in the loop: mixer?.update(dt);
```

- Keep the Draco decoder path on the same three.js version as the import map.
- Always handle the error and show a message - a silent failure is a blank
  screen. Show a loading indicator while it downloads.
- Files open from `file://` cannot load models (the browser blocks it): serve
  the folder (`npx serve`, `python -m http.server`), or use the preview.
- Do not invent model URLs. Use a file the user has, one you create, or build
  the model from shapes (below). If you use a public sample model, check it
  loads in the preview.

### Fit the camera to any model

Models come in any size and offset. Measure, center and frame them:

```js
function frameModel(model) {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  model.position.sub(center);                 // center on the origin
  model.position.y += size.y / 2;             // stand it on the ground
  const radius = size.length() / 2;
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.set(dist * 0.6, dist * 0.45, dist * 0.8);
  camera.near = dist / 100; camera.far = dist * 100;
  camera.updateProjectionMatrix();
  controls.target.set(0, size.y / 2, 0);
  controls.minDistance = radius * 0.8; controls.maxDistance = dist * 3;
  controls.update();
}
```

glTF faces +Z as forward and +Y as up; a model that faces away needs
`model.rotation.y = Math.PI`, fixed once on load.

## Building a model from shapes

When there is no file, build it from primitives - this looks good when it is
done with care:

- One `THREE.Group` per object; parts are children placed in its local space,
  in meters (a car about 4.5 x 1.5 x 1.9, a person 1.8 tall).
- Put a pivot `Group` at every joint (shoulder, hip, wheel axle, door hinge)
  and the part inside it, offset from the pivot. Then animation is a single
  rotation on the pivot - an arm swings from the shoulder, not its middle.
- Shapes beyond boxes and spheres: `LatheGeometry` (bottles, vases, wheels),
  `ExtrudeGeometry` from a `Shape` (logos, car side profiles, with
  `bevelEnabled` for soft edges), `TubeGeometry` along a curve (pipes,
  cables, handles), `CapsuleGeometry` (limbs), `RoundedBoxGeometry` from the
  add-ons (product bodies, furniture).
- Low-poly style: `flatShading: true` and a small, chosen palette (4-6 colors).
  Realistic style: `MeshStandardMaterial` / `MeshPhysicalMaterial` with
  sensible `roughness` and `metalness` (metal 1, everything else 0), plus an
  environment map (see the main page). Glass: `MeshPhysicalMaterial` with
  `transmission: 1`, `roughness: 0.05`, `thickness`.
- Details sell it: bevels, a small gap between panels, a darker inside, wheels
  with a tire and a rim, eyes with a highlight. Avoid perfectly sharp edges
  on everything.
- Many parts that never move: merge them into one mesh per material for speed.

## Product viewers and configurators

- Soft studio look: environment map, a ground plane with a contact shadow
  (`ShadowMaterial` with opacity about 0.3, or a blurred shadow texture), a
  neutral gradient background.
- `OrbitControls` with damping, limited zoom and `maxPolarAngle` just under
  90 degrees so nobody looks under the floor. Optional slow `autoRotate`
  that stops when the user drags.
- Color / material options change `material.color` or swap materials on the
  named meshes; keep the camera where it was.

## Before you say it is done

Do the on-screen check in the skill's main page, and also check: the model
loaded (no 404, no error message), it is centred and fully in view, it
faces forward, its scale matches the scene, its animation plays, and it
looks right from the front, the side and above.
