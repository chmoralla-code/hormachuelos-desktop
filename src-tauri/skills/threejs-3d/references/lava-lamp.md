# The lava lamp test

One glowing object, studio-lit, on a dark backdrop: the benchmark everybody
posts. Read `product-shot.md` first - that page is the five layers and the
craft of glass, metal and wax. This page is the **build**, and it comes with a
working starter: `assets/lava-lamp-starter.html` (`use_skill` with `file`).

Open the starter, run it, look at it, then adapt it. Do not ship it unchanged:
rename the product, change the palette and the copy, and keep every structural
decision below - those are what make it read as a photograph.

## The layer stack (back to front)

| Layer | Technique | The numbers that matter |
| --- | --- | --- |
| Studio backdrop | radial + linear gradient | glow at 50% 48%, corners at 98% black |
| Wall glow | radial gradient, blurred | `blur(85px)`, opacity 0.32 |
| Caustics | radial gradient, screen blend | `blur(55px)`, opacity 0.22 |
| Table horizon | 1px gradient line | at ~21vh |
| Table surface | radial sheen + vertical gradient | sheen 6% white, floor to #06050b |
| Table spill | radial gradient, screen blend | `blur(38px)`, opacity 0.30 |
| Glass | inset box-shadows + two ribbon pseudo-elements | see below |
| Bulb glow | radial gradient, screen blend | `blur(8px)`, opacity 0.88 |
| Wax | WebGL metaballs, 2D gooey fallback | see below |
| Metal cap and base | multi-stop gradients + grooves | see below |
| Contact shadow | radial gradient, blurred | 280x34, `blur(10px)`, 78% black |
| Grain | SVG turbulence tile, overlay blend | opacity 0.05 |
| HUD | brand, hint pill, dock | never default type |

## Glass: the inset shadows *are* the glass

The single strongest cue is not transparency, it is the rim. On the cylinder:

```css
box-shadow:
  inset 7px 0 11px -2px rgba(255,255,255,0.28),   /* left rim  */
  inset -7px 0 11px -2px rgba(255,255,255,0.20),  /* right rim */
  inset 16px 0 26px -8px rgba(10,4,20,0.65),      /* inner wall, left  */
  inset -16px 0 26px -8px rgba(10,4,20,0.65),     /* inner wall, right */
  inset 0 16px 24px -6px rgba(5,2,12,0.72),       /* top air gap       */
  inset 0 -22px 32px -4px rgba(255,160,90,0.34);  /* warm light below  */
```

Then two ribbons, and nothing else: `::before` at `left: 11%`, 8% wide, a
five-stop white gradient (0.04 → 0.34 → 0.18 → 0.32 → 0.04), `blur(1px)`;
`::after` at `right: 9%`, 3.5% wide and softer. A meniscus ellipse at the top
(1.5px bottom border at 34% white) finishes it.

## Metal: alternating stops plus grooves

- **Cap:** one gradient with four stops from `#55505f` through the metal trio to
  `#191722`, a 1px inset white top edge, and a `repeating-linear-gradient` of
  1px light over 1px dark for the ring grooves.
- **Base:** a cone (`clip-path`), carrying *two* backgrounds - the brushed lines
  (1px light at 2.8% over 1px dark at 12%, 3px cycle) and the horizontal
  gradient that curves it - plus `inset 0 -16px 26px` for the shadow under it.
- **One warm jewel** on the switch, with its own glow. Cold metal, one warm
  accent: that is what makes the base look powered.

## The wax: metaballs in a shader

Field, threshold, temperature ramp, halo - four lines of GLSL do the work:

```glsl
float q = (r * r) / max(dot(d, d), 0.0004);   /* per blob, summed */
float mass = smoothstep(1.0, 1.3, field);     /* the merge threshold */
float hot  = heat / max(field, 0.0001);       /* temperature average */
vec3 wax = mix(waxCool, waxWarm, smoothstep(0.0, 0.62, hot));
wax = mix(wax, waxHot, smoothstep(0.55, 1.05, hot));
float halo = smoothstep(0.30, 1.0, field) * 0.34 * glow;   /* bloom */
```

Draw it on a canvas *inside* the glass, so the rim shadows and ribbons sit over
it. Keep a **2D fallback**: blobs drawn as radial-gradient circles into a canvas
with `filter: url(#lava-goo)`, where the filter is `feGaussianBlur
stdDeviation="14"` followed by an alpha-sharpening `feColorMatrix`
(`0 0 0 26 -12`). That is the classic gooey merge, and it looks close enough that
nobody notices the fallback.

## The physics that makes it alive

- **Heater at the base:** `temp += (0.26 + 0.34 * proximity²) * power * heat * dt`
  - blobs sitting low get hot, fast.
- **Cooling at the top**, so the cycle closes: `temp -= 0.5 * nearTop * dt`.
- **Buoyancy:** `vy += (temp - 0.62) * 0.55 * power * dt`, then drag
  (`v *= 1.7 * dt`) so it moves like syrup, not water.
- **Merge:** when two blobs are within `(r1 + r2) * 0.62 * fusion`, the smaller
  is absorbed - radius grows as `sqrt(r1² + r2²) * 0.94`, temperature averages.
- **Pinch-off:** a hot, fat blob (`temp > 0.95`, `r > 0.3`) sheds a daughter
  with a little upward velocity. This one rule is the whole rise-and-fall show.
- **Walls:** clamp to the cylinder's inner radius and bounce at 20-35% - never
  let a blob escape the glass.
- **Pointer stir:** within a radius of the cursor, push blobs away and let them
  drift back. Clamp `dt` to 50ms so a backgrounded tab does not explode.

## One palette drives everything

A single palette object per colourway feeds the CSS variables (`--glow-primary`,
`--liquid-bottom`, `--wax-hot`, ...) **and** the shader uniforms. That is why the
room, the glass, the wax and the dock agree - and why adding a colourway is one
entry, not twenty edits. Ship four: a crimson, a green/cyan, a violet and an
amber.

## The backlight follows the wax

Average the blobs' `y` weighted by radius, then shift the wall glow by it
(`translate(-50%, -50 - avgY * 4.5%)`) and the caustics by 0.82 of that. It is
two lines and it is the difference between a lamp in a room and a lamp pasted on
a gradient.

## The dock

- Wax swatches: real circles, a radial gradient each, a ring on the active one.
- Three sliders, all wired to something real: **Heat** (0.4-2.0, the heater
  rate), **Fusion** (0.55-1.45, the merge reach), **Glow** (0.25-1.4, bloom).
- One action button that does what it says: **Thermal Pulse** heats every blob
  and adds one.
- A hint pill top-right naming the two interactions, and the brand top-left.
- Everything uppercase micro-labels, tabular numerals, glassy dark surfaces.

## Adapting it to another object

Keep the stack and swap the middle: a neon sign (the glow is the object), a
glass bottle (same glass recipe, no wax), a watch or a phone (metal recipe, a
screen instead of a cylinder). The physics only applies to something that flows -
for a static object, put the motion in the light and the reflections instead.

## Before done

Render it, look at the picture, and check in this order: is there a glow behind
it, is there a floor with a contact shadow, does the glass have rim lines on both
sides, does the metal have more than one tone and a groove, does the wax have a
bright core and a halo, does the HUD look designed. Name the three weakest, fix
them, render again, look again. Two passes minimum.
