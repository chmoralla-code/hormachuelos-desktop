---
name: object-scenes
description: Animated object or ambient scene in one HTML file (lava lamp, candle, snow globe, aquarium, hourglass, clock, fireplace). Draws the real object as a lit studio product shot, not an abstract effect.
---

# Animated objects as product shots

A short prompt like "a full-screen animated lava lamp" is asking for **the
object**, beautifully shot, with its motion inside it. The weak answer fills
the screen with the effect (blobs on black, flames everywhere). The strong
answer looks like a product photo that moves: the whole object, centred, on a
soft studio backdrop, lit, casting light and shadow on the floor.

"Full-screen" means the scene fills the window, not that the object is
stretched to the edges.

## The look, in order of impact

1. **The real silhouette.** Get the object's proportions right before any
   effect. Write them down as fractions of the object's height and draw every
   part from them, so it scales with the window. A lava lamp is a short cone
   cap, a tapered glass about 60% of the height, a cylinder base and a foot
   ring; a candle is a slightly uneven cylinder, a wick and a flame a quarter of
   its width. Size the object to about 60-70% of the window height, centred,
   standing a little below the middle.
2. **A studio backdrop.** A soft radial gradient on a light warm grey wall
   (`#e2dfdc` to `#a9a39e` at the corners), darkening into a floor below the
   object's foot. No pure black, no pure white, no busy patterns. Dark scenes
   (a fireplace at night) use the same structure in deep warm greys.
3. **Light that belongs to the object.** If it glows, the glow lands on the
   world: a warm elliptical pool on the floor around the foot (a radial
   gradient squashed to ~20% height, `screen` blend), a soft bloom around the
   lit part, and the colour picked up on nearby metal rims. Add a slow gentle
   flicker (a few percent) so it breathes.
4. **A contact shadow.** A thin dark ellipse right under the foot. Without it
   the object floats.
5. **Materials.**
   - Brushed metal: a horizontal gradient with dark edges and a bright band a
     little left of centre, e.g. stops 150, 205, 246, 252, 222, 196, 150 (grey
     levels). Cylinders get half-ellipse bottoms so they read as round.
   - Glass: draw what is behind and inside first, then a faint fill, darker
     edges (a horizontal gradient that is transparent in the middle), one
     bright thin vertical reflection on the left and a fainter one on the
     right, and a 1px light outline.
   - Liquids, wax, smoke, flame: soft edges, a brighter core, slightly
     translucent; lighter where the light source is nearer.
6. **The motion inside, slow.** Real objects move slowly: wax rises over
   20-30 s per loop, flames sway at 1-3 Hz with noise, fish drift. Ease every
   movement; nothing linear, nothing jittery. Several elements on different
   periods so it never visibly repeats.

## Techniques that work in plain canvas 2D

No libraries are needed, and canvas 2D keeps it reliable on every device.

```js
// Size with the device pixel ratio; recompute geometry on resize.
const dpr = Math.min(devicePixelRatio || 1, 2);
canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
const L = Math.min(innerHeight * 0.66, innerWidth * 1.5); // object height
```

- **Keep the contents inside the object**: build the vessel outline as a
  `Path2D` from the proportions, then `ctx.save(); ctx.clip(path)`, draw the
  liquid, blobs, bubbles or fish, then `restore()` and draw the glass surface
  on top.
- **Soft organic shapes (wax, goo, merging bubbles)**: metaballs on a small
  offscreen grid (about 90x200 cells for the vessel), summing `r*r / d*d` per
  ball, alpha ramping smoothly across the threshold (`(f - 0.75) / 0.9`,
  clamped) and a brighter core where the field is strong. `putImageData`, then
  `drawImage` it up to the vessel size with `imageSmoothingQuality = "high"`
  and a tiny `ctx.filter = "blur(...)"`. A resting pool on the bottom is a row
  of flattened balls; rising blobs stretch vertically mid-journey.
- **Light pools and bloom**: radial gradients drawn with
  `globalCompositeOperation = "screen"`; squash the floor pool with a scaled
  transform.
- **Flames**: layered teardrops (`bezierCurveTo`) from white-yellow core to
  orange to transparent red, each layer swayed by summed sines, with `screen`
  blend and a glow pool on whatever they light.

## Before saying it is done

Take a screenshot (wait a few seconds so the motion has started) and look at
it as a stranger would:

- Does it read as the object at a glance, with nothing else explained?
- Is the whole object in frame with breathing room, at desktop and phone
  width?
- Is there a floor, a contact shadow, and light from the object on the world?
- Do the moving parts stay inside the object and look soft, not like flat
  circles with hard edges?
- Is the motion slow and smooth? Take a second screenshot a few seconds later
  to confirm it moved.

Fix what fails and look again. Mention one or two touches in the reply (for
example "the base throws a warm pool of light on the floor") rather than
listing every function.
