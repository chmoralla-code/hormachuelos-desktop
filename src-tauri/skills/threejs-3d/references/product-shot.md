# The single-object hero shot

For the tests a model gets judged by: one object, studio-lit, on a dark backdrop
with a glow behind it - a lava lamp, a glass bottle, a watch, a sneaker, a phone,
a neon sign. It is the most-winnable kind of showpiece, because a real product
photo is mostly **light and material**, not geometry. Get those two right and a
flat drawing reads as a photograph.

Read this with `pinnacle-bar.md`: that page is composition and the two-pass look,
this one is the craft that makes the object believable.

## The five layers, in this order

Draw them back to front. Every one of them is a gradient - almost nothing in a
real product shot is a flat fill.

1. **Backdrop.** Near-black at the edges, one huge soft glow behind the object
   (radial gradient, 1.5-2x the object's width, the object's own colour family).
   A vignette on top. This one glow is most of the "expensive" look.
2. **Floor.** A horizon line a little below the object's middle, darker than the
   backdrop, with the glow's colour bleeding onto it. Under the object: a soft
   contact shadow (radial gradient, wide and weak) plus a faint vertical smear
   of the object's colour - that reflection is what grounds it.
3. **The object's body.** Its silhouette in three or four gradient bands: a dark
   edge, a mid tone, a lit face, a bright rim on the light side. Never one fill.
4. **Glass and metal.** The two materials that sell it - see below.
5. **Post.** Bloom on anything emissive, a whisper of grain, and the vignette
   again at 10-15% to seat it all.

## Glass, cheaply

- A **rim line** down each side: 1-3px wide, bright, slightly brighter on the
  light side, fading out near the top and bottom. This single detail does more
  than any amount of transparency.
- A **soft inner tint** (the fluid's colour at 10-20% alpha) inside the glass
  walls, plus a **broad diagonal highlight** across the upper third.
- Do **not** use flat `rgba(255,255,255,0.1)` fills: give the highlight a
  gradient along its length so it thins at both ends.
- In three.js: `MeshPhysicalMaterial` with `transmission: 1`, `roughness: 0.05`,
  `thickness`, `ior: 1.5`, and an environment (a gradient sphere or a small
  procedural cube) - transmission without an environment renders as grey mud.

## Metal, cheaply

- A **multi-stop** linear gradient across the form (dark, mid, bright, mid,
  dark) - the alternating stops are what read as a curved machined surface.
- **Fine horizontal lines** at 1-2px spacing and low alpha (a brushed finish),
  clipped to the metal shape.
- **Ring grooves** on a cap or base: 3-6 concentric arcs, each a 1px bright line
  over a 1px dark line. Instantly "machined" instead of "plastic".
- A small **indicator light** (amber or red) with its own tiny glow - one warm
  accent on cold metal is what makes the base feel powered.

## Molten wax, or anything glowing from inside

- Build it from **metaballs**: several circles, drawn into an offscreen canvas
  with `filter: blur(18px)`, then re-drawn with `globalCompositeOperation`
  `"lighter"` and a threshold pass (or just stack them at high alpha) so they
  merge into one organic mass instead of overlapping circles.
- Give the mass a **core**: the same shape drawn smaller, brighter and more
  saturated, so it looks lit from within rather than painted orange.
- Animate it as **thermal convection**: a slow rise from the pool at the bottom,
  a stretch as it climbs (scale Y up, X down), a pinch before it detaches, then a
  fall. Ease every leg; a linear rise reads as a screensaver.
- Bloom: redraw the wax layer with `filter: blur(28px)` in `"lighter"` mode at
  30-50% alpha. That halo is the difference between "orange blob" and "hot wax".

## Chrome and controls (the HUD)

- **Top left:** the product name in letterspaced caps, and one line under it
  naming what it is ("Thermal Convection & Metabol Wax Simulation"). Invented
  names are good; "Untitled" and "Product 1" are not.
- **Top right:** a hint pill - one dot, then the two or three interactions
  ("Click glass to pulse heat - Move cursor to stir fluid").
- **Bottom:** one glassy bar with everything: colour swatches (real circles with
  a ring on the active one), 2-4 labelled sliders with a filled track and a round
  knob, and one pill button. Uppercase micro-labels, tabular numerals.
- Everything in the HUD shares the object's palette. Nothing default.

## What makes it look cheap

| Tell | Fix |
|---|---|
| Light grey or muddy brown backdrop | Near-black corners, one big coloured glow behind the object |
| Object floats with no shadow | Wide weak contact shadow + colour smear on the floor |
| Glass is a flat white wash | Rim lines down both sides, gradient highlight, inner tint |
| Cap and base look like plastic | Multi-stop metal gradient, brushed lines, ring grooves |
| Wax is one flat orange blob | Metaball merge, bright core, bloom halo |
| Blobs merge into a vine or column | Fewer, larger balls, more blur, a slower convection path |
| No interaction at all | Click pulses heat, the pointer stirs, sliders move the glow |
| Title says "Untitled" / "Lava Lamp" | Invent the product: name, subtitle, swatch names |

## Before done

Render it, look at the picture, and check the five layers in order: is there a
glow behind it, is there a floor, does the body have more than one tone, do the
glass and metal read as glass and metal, is there bloom on the wax. Then name the
three weakest and fix those. Two passes minimum.
