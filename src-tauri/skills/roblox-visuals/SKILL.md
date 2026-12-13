---
name: roblox-visuals
description: Use to make a Roblox scene look good - lighting, Atmosphere, post effects, sky, terrain and water, materials, particles, lights, Highlight and sound, with the audio permission rules. Includes a lighting setup script.
---

# Roblox visuals: make it look designed

Default grey Parts under default light look like a prototype. Work in this order: mood and palette, light, ground, depth, detail, life, sound. Then look at screenshots and fix what you see. Property names below are from Roblox's API reference (checked 11 Nov 2026); numbers are starting points, so judge on screen.

## Mood and palette

Pick one mood in a phrase ("golden-hour meadow", "neon night city") and a palette: one dominant colour, one secondary, one accent. Warm light with cool shadows (or the reverse) reads as designed. Vary scale on purpose: big silhouettes far away, medium shapes in the middle, small detail near the player. Leave room to walk; clutter blocks play.

## Lighting

- `Lighting.LightingStyle` is `Enum.LightingStyle.Realistic` (the most advanced lighting and shadows) or `Enum.LightingStyle.Soft` (a flat, retro look with softer lights and shadows). `Lighting.PrioritizeLightingQuality` (boolean) chooses whether lighting quality or view distance scales down first. If a script cannot set either, tell the developer to set it in the Properties window.
- `Lighting.Technology` is deprecated and cannot be set from a script (Studio only). `Enum.Technology` has `Legacy`, `Voxel`, `Compatibility`, `ShadowMap`, `Future` and `Unified`; `Legacy`, `Compatibility` and `Unified` are deprecated and cannot be picked in Studio. Do not write `Lighting.Technology = ...`.
- Properties that exist: `Brightness`, `ClockTime`, `GeographicLatitude`, `ExposureCompensation` (0 by default, range -5 to 5), `Ambient` (default black), `OutdoorAmbient` (default 127, 127, 127), `EnvironmentDiffuseScale` and `EnvironmentSpecularScale` (default 0), `GlobalShadows`, `ShadowSoftness` (default 0.2; works only with `ShadowMap` or `Future` lighting).
- One light direction. A low sun (`ClockTime` near 6.5 or 17.5) gives long shadows and warm colour. Dark scenes still need a readable path.

## Atmosphere, post effects, sky

- `Atmosphere` (child of Lighting): `Color`, `Decay`, `Density`, `Glare`, `Haze`, `Offset`. Fog gives depth; with an Atmosphere present the old fog properties are hidden.
- `BloomEffect`: `Intensity`, `Size`, `Threshold`. Gentle: bloom only the brightest things.
- `ColorCorrectionEffect`: `Brightness`, `Contrast`, `Saturation`, `TintColor`. A touch of contrast and saturation is enough.
- `SunRaysEffect`: `Intensity`, `Spread`. `DepthOfFieldEffect`: `FarIntensity`, `FocusDistance`, `InFocusRadius`, `NearIntensity`; use lightly or leave it off for gameplay.
- `Sky`: `CelestialBodiesShown`, `SunAngularSize` (default 21), `MoonAngularSize` (default 11), `StarCount`, and the six skybox faces (`SkyboxBk`, `SkyboxDn`, `SkyboxFt`, `SkyboxLf`, `SkyboxRt`, `SkyboxUp`). A custom skybox needs real asset ids: search for one, never invent an id.

```lua
-- Run in Edit mode (execute_luau with datamodel_type Edit). Safe to run twice.
local Lighting = game:GetService("Lighting")

local function ensure(className: string, name: string): Instance
	local existing = Lighting:FindFirstChild(name)
	if existing and existing.ClassName == className then
		return existing
	end
	if existing then
		existing:Destroy()
	end
	local created = Instance.new(className)
	created.Name = name
	created.Parent = Lighting
	return created
end

Lighting.ClockTime = 17.3
Lighting.Brightness = 2
Lighting.ExposureCompensation = 0
Lighting.Ambient = Color3.fromRGB(60, 62, 80)
Lighting.OutdoorAmbient = Color3.fromRGB(110, 105, 120)
Lighting.EnvironmentDiffuseScale = 1
Lighting.EnvironmentSpecularScale = 1
Lighting.GlobalShadows = true
Lighting.ShadowSoftness = 0.2

local atmosphere = ensure("Atmosphere", "Atmosphere") :: Atmosphere
atmosphere.Density = 0.35
atmosphere.Offset = 0.25
atmosphere.Color = Color3.fromRGB(199, 170, 150)
atmosphere.Decay = Color3.fromRGB(106, 112, 125)
atmosphere.Glare = 0.3
atmosphere.Haze = 1.2

local bloom = ensure("BloomEffect", "Bloom") :: BloomEffect
bloom.Intensity = 0.4
bloom.Size = 24
bloom.Threshold = 1

local grade = ensure("ColorCorrectionEffect", "ColorGrade") :: ColorCorrectionEffect
grade.Contrast = 0.1
grade.Saturation = 0.15
grade.TintColor = Color3.fromRGB(255, 245, 235)
```

## Terrain and water

`workspace.Terrain` has exactly five fill methods: `FillBall(center, radius, material)`, `FillBlock(cframe, size, material)`, `FillCylinder(cframe, height, radius, material)`, `FillWedge(cframe, size, material)` and `FillRegion(region, resolution, material)` (resolution must be 4 and the region aligned to the voxel grid). Terrain materials: WoodPlanks, Basalt, Slate, CrackedLava, Concrete, Limestone, Pavement, Brick, Cobblestone, Rock, Sandstone, Grass, LeafyGrass, Sand, Snow, Mud, Ground, Asphalt, Salt, Ice, Glacier, plus Water and Air (terrain only). Water properties: `WaterColor` (default 0.05, 0.33, 0.36), `WaterTransparency` (0.3), `WaterReflectance` (1), `WaterWaveSize` (0 to 1), `WaterWaveSpeed` (0 to 100).

```lua
local terrain = workspace.Terrain
terrain:FillBlock(CFrame.new(0, -8, 0), Vector3.new(400, 16, 400), Enum.Material.Grass)
terrain:FillBall(Vector3.new(60, 0, 40), 30, Enum.Material.Rock) -- a hill
terrain:FillBlock(CFrame.new(-80, -4, 0), Vector3.new(100, 8, 100), Enum.Material.Water) -- a pond
terrain.WaterTransparency = 0.3
```

Mix two or three ground materials, roll the hills, and put water where the eye wants to rest.

## Materials

A new Part is `Plastic`. For clean surfaces use `SmoothPlastic`; for character use `Concrete`, `Wood`, `Brick`, `Metal`; `Glass` and `Neon` sparingly (Neon glows). `MaterialService` holds `MaterialVariant` objects that restyle a built-in material (`BaseMaterial`, `ColorMap`, `NormalMap`, `RoughnessMap`, `MetalnessMap`, `StudsPerTile`); a part opts in by name with its `MaterialVariant` property. `SurfaceAppearance` styles one MeshPart (`ColorMap`, `NormalMap`, `RoughnessMap`, `MetalnessMap`, `AlphaMode`); the docs say most of its properties cannot be changed by scripts. Texture maps need real asset ids.

## Particles, lights, highlights

- `ParticleEmitter`: `Rate`, `Lifetime` (0 prevents emission), `Speed`, `SpreadAngle`, `Color` (ColorSequence), `Size` and `Transparency` (NumberSequence), `Texture`, `LightEmission` (0 normal, 1 additive), `Acceleration`, `Rotation`, `EmissionDirection`, `Enabled`; `Emit(count)` fires a burst (16 by default). `LightInfluence` defaults to 1 when inserted with Studio tools but 0 when made with `Instance.new`, so set it on purpose. Particles earn their place: fireflies, dust in a light shaft, a hit spark, a purchase burst.
- Lights (`PointLight`, `SpotLight`, `SurfaceLight`): `Brightness` (default 1), `Color`, `Enabled`, `Shadows`, `Range`; `SpotLight` and `SurfaceLight` also have `Angle` and `Face`. A warm point light by a window or a lamp sells a scene. Shadows cost frames on phones.
- `Highlight`: `Adornee`, `FillColor`, `OutlineColor`, `FillTransparency`, `OutlineTransparency`, `DepthMode` (`AlwaysOnTop` or `Occluded`). Good for "this is interactive". A client shows at most 255.

## Sound

- `Sound`: `SoundId`, `Volume` (0 to 10, default 0.5), `Looped`, `PlaybackSpeed`, `RollOffMode` (`Inverse`, `Linear`, `LinearSquare`, `InverseTapered`), `RollOffMinDistance`, `RollOffMaxDistance`. Put a looped, quiet ambient bed under everything; give every button and pickup a short sound.
- `SoundService:PlayLocalSound(sound)` plays a copy that only this client hears, wherever the original sits. The copy keeps `Volume`, `TimePosition`, `PlaybackSpeed`, spatialization and effects; it does not keep `Looped` or `AmbientReverb`. Use it for UI sounds from a LocalScript.
- Audio permissions: audio is private to its uploader at first, and the privacy system stops anyone without permission from using an audio id. A creator grants it to a friend or to a group (the group needs the Universe Editor permission), and to a game by its universe id; a grant to a game cannot be revoked. An imported file must be under 20 MB and under 7 minutes. Creator Store audio is described as free to use. So never paste an audio id from memory: find one with `search_asset`, or use the developer's own upload. A sound that plays nothing is often a permission problem; say so. Source: create.roblox.com/docs/audio/assets.

## A "beautiful scene" build order

1. Choose the mood and the palette; say them in one line.
2. Lay the ground with terrain (2-3 materials, hills, water).
3. Run the lighting script above, then adjust to the mood.
4. Add the hero (a building, a tree, a statue) and three scales around it.
5. Add detail by hand or with the connector (`search_asset` then `insert_asset`, or `generate_procedural_model` if present).
6. Add life: a few particles, a light, a sound bed.
7. Take `screen_capture` from three camera spots. Compare, change one thing, capture again.
8. Check the part count and the frame rate (`roblox-performance`).

Report what the screenshots show and what you would change. Do not call the scene beautiful without having looked at it; a person should judge the look.
