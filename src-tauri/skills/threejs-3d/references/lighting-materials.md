# Lighting and materials - why scenes look cheap

`references/realistic.md` has the working setup. This page is the craft:
what actually makes a scene read as expensive instead of lit-by-default.
Nine times out of ten the answer is in the last table.

## The rig - three lights, three jobs

Every lit shot, film or game, is the same three roles:

```js
// KEY - the sun or the main lamp. Warm, casts the only sharp shadow,
// sits 30-60 deg off the camera axis. It shapes the subject.
const key = new THREE.DirectionalLight(0xfff1dd, 2.4);
key.position.set(-12, 18, 8);
key.castShadow = true;
scene.add(key, key.target);

// FILL - sky and ground bounce. Soft, no shadow, 0.3-0.6 of the key's
// strength. It lifts the shadows so they are dark, not black.
const fill = new THREE.HemisphereLight(0xbdd3ea, 0x54503f, 0.9);
scene.add(fill);

// RIM - from behind and above, opposite hue to the key (cool against warm).
// No shadow. It draws a bright edge that separates the subject from the
// background - the single cheapest "expensive" trick.
const rim = new THREE.DirectionalLight(0x9db8ff, 1.1);
rim.position.set(10, 12, -14);
scene.add(rim);
```

Rules: one shadow caster, not three. Key and rim oppose each other's hue
(warm/cool). If a scene looks flat the fill is usually too strong relative
to the key - drop it, don't add more lights.

Indoor or night: the same roles with `SpotLight`/`PointLight` pools - few,
each with `distance`/`decay` so they fall off and leave real darkness, plus
`emissive` materials on the fixtures so bloom makes them glow.

## Shadows that are soft, not hard

- `PCFSoftShadowMap` as in the main page; `mapSize` 2048.
- The shadow camera box must fit the lit area tight - a 500 m box on a 15 m
  scene is why shadows look blocky. Move the box with the camera/subject.
- `shadow.bias` about -0.0003 to -0.0008, `normalBias` 0.02-0.05: enough to
  kill acne, not enough to float shadows off the surface ("peter-panning").
- Shadows that are too hard for the mood: `VSMShadowMap` with
  `shadow.radius` 4-8 and `blurSamples` 8+. VSM blurs like real soft shadow
  but can leak through thin walls - switch per scene, keep PCFSoft default.
- A contact shadow under props sells them on the ground: `aoMap` from the
  texture set, a `ShadowMaterial` blob, or GTAO (realistic.md).

## Materials - the numbers people get wrong

`MeshStandardMaterial` (or `MeshPhysicalMaterial` when noted). The big one:
**metal without an environment map is black** - set `scene.environment`
(RoomEnvironment indoors, `phSky` outdoors) before touching `metalness`.

| Material | metalness | roughness | Notes |
| --- | --- | --- | --- |
| Painted metal, machinery | 1 | 0.3-0.45 | env map mandatory |
| Chrome, mirror | 1 | 0.05-0.15 | env map IS the material |
| Bare steel, worn metal | 1 | 0.4-0.6 | roughnessMap scratches sell it |
| Wood | 0 | 0.55-0.75 | end grain rougher; varnish = clearcoat 0.4 |
| Plastic | 0 | 0.3-0.5 | toys/glossy: Physical `clearcoat: 1, clearcoatRoughness: 0.15` |
| Glass | 0 | 0.03-0.08 | Physical `transmission: 1, thickness, ior: 1.5` |
| Car paint | 0.2 | 0.3 | Physical `clearcoat: 1, clearcoatRoughness: 0.08` |
| Cloth, fabric | 0 | 0.85-0.95 | Physical `sheen: 1, sheenRoughness: 0.5` for the fuzzy edge |
| Skin | 0 | 0.5-0.6 | `sheen` ~0.3 warm-tinted fakes subsurface light |
| Rubber, asphalt | 0 | 0.85-0.95 | flat, near-matte |
| Wet ground, puddle | 0 | 0.05-0.15 | `envMapIntensity` 1.5 - reflections do the wet |

Two discipline rules: `metalness` is 0 or 1 for almost everything (values
in between look wrong unless you know why), and vary `roughness` per part -
a uniform roughness over a whole model is what makes it look 3D-printed.

## Post - the grade, not just the glow

Composer chain from realistic.md, then:

- Bloom: `threshold` 0.9-1.0 so only genuinely bright things (emissive, sun,
  specular hits) glow. Threshold 0 makes the whole image foggy - the most
  common bloom mistake.
- The cheap cinematic look is one grade pass: slight desaturation, lifted
  shadows, a vignette. One `ShaderPass`:

```js
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uSat: { value: 1.06 }, uLift: { value: 0.03 }, uVig: { value: 0.32 } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uSat, uLift, uVig; varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uSat);   // saturation
      c = c * (1.0 - uLift) + uLift;                                  // lifted shadows
      float d = distance(vUv, vec2(0.5));
      c *= smoothstep(0.95, 0.45, d * (1.0 + uVig));                  // vignette
      gl_FragColor = vec4(c, 1.0);
    }`,
}));
```

## Why it looks cheap - the table

| On screen | Cause | Fix |
| --- | --- | --- |
| Flat, featureless, everything same brightness | fill/ambient near key strength | drop fill to ~0.4 of key; keep one directional shadow |
| Hard black shadow pools | no fill at all | hemisphere or env; shadows should be dark, never black |
| Whole scene near-black, a few props still saturated | sun too weak or aimed below the world, and the bright props are `MeshBasicMaterial` (unlit) so they ignore it | raise sun intensity/elevation and add hemisphere fill; every prop that should respond to light uses the same lit material family as the terrain |
| Everything looks 3D-printed | uniform roughness, no maps | roughness per part + normal/roughness maps |
| Metal parts black | no `scene.environment` | RoomEnvironment or phSky before judging materials |
| Subject melts into background | no rim light | cool rim from behind, ~half key strength |
| Props float on the ground | no contact shading | aoMap, blob shadow, or GTAO |
| Whole frame glows, milky | bloom threshold too low | threshold >= 0.9, strength <= 0.4 |
| Neon, toy colours | saturated materials + no grade | desaturate grade pass, pick a 4-6 colour palette |
| Harsh pin highlights | point lights on low roughness | raise roughness, fewer small lights, bigger spots |

## Before you say it is done

Screenshot, then ask: where is the key coming from (can I tell?), do shadows
have direction and soft edges, is there a rim edge on the subject, do two
different materials read as different materials, and does the grade pass
help rather than fog? If any answer is no, that is the fix, not more effort.
