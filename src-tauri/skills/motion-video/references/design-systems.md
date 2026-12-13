# Design systems - named looks for motion scenes

One idea can be drawn in many design systems. That switch - the same mark or
sentence restyled into a completely different world - is the highest-value
move in motion ads (it is the whole trick behind "one idea, 150+ design
systems"). Pick a system per beat, or stay in one; never blend two systems
inside one beat.

Each entry gives palette (hex), type, motion signature, and finish. Write the
values into the scene's CSS and keyframes - these are recipes, not code.

## Dark / technical

**Blueprint** - `#08111a` bg, `#7fc3ff` hairlines, `#e2601d` accent, `#f4f8fd` ink.
Type: serif display (Fraunces/Playfair) + tracked uppercase mono labels.
Motion: slow camera pushes, thin rules drawing themselves, stamps landing.
Finish: faint square grid, corner brackets, sheet numbers, vignette.

**Neon dark** - `#05070d` bg, `#00e5ff`/`#ff2ea6` glow accents, white ink.
Type: geometric sans, tight tracking. Motion: fast scale-in with `outBack`,
flicker-on reveals, glow pulse (use `M.pulse`). Finish: bloom-ish text-shadow,
scanline grid, dark vignette.

**Terminal / CRT** - `#0a0f0a` bg, `#33ff66` phosphor green, amber `#ffb000`.
Type: monospace only. Motion: typewriter (`M.typewriter`), scan reveals, hard
cuts, occasional glitch jump. Finish: scanlines, slight barrel text-shadow,
phosphor bloom.

**HUD / sci-fi** - `#060b14` bg, cyan `#35d4ff`, orange `#ff7a2f` warnings.
Type: condensed sans + mono readouts. Motion: elements lock on with a
targeting snap, bracket corners slide in, reticles sweep. Finish: corner
ticks, thin callout lines, digit counters.

## Editorial / print

**Editorial serif** - `#f4f0e8` paper bg, `#14100c` ink, one accent `#c8451f`.
Type: big tight-tracked serif (Playfair/Fraunces), italic pull-quotes.
Motion: lines rise with `outCubic`, rules draw, drop-caps land.
Finish: paper grain, hairline rules, generous margins.

**Swiss / International** - `#ffffff` bg, `#000` ink, `#e30613` red.
Type: Helvetica/Akzidenz-style grotesque, flush left, strict grid.
Motion: hard-edge slides on the grid, no easing flourishes - `outExpo` stops.
Finish: nothing. The grid is the finish.

**Brutalist** - `#f2f2f2` or `#000` bg, ink `#111`, accent `#0038ff` or `#ffea00`.
Type: oversized bold grotesque, visible bounding boxes, raw borders.
Motion: slam-in `outBack`, no soft fades, overlaps collide.
Finish: exposed outlines, marquees, sticker rotations.

**Riso print** - `#f7f3ea` bg, ink `#1a1a1a`, riso inks `#ff6b6b`/`#0080ff`/`#ffd400`
always slightly misregistered. Type: rounded bold sans or slab.
Motion: layer-by-layer overprint reveals, slight per-layer offsets.
Finish: heavy grain, offset duplicate shadows (2px color ghosts).

**Halftone comic** - `#fdf6e3` bg, black ink, Ben-Day dots in `#ff3b30`/`#2b6cb0`.
Type: bold condensed + POW/BAM burst shapes. Motion: action lines burst,
panels slam, zoom punches. Finish: dot screen, ink outline, halftone shadows.

**Blueprint drafting** - like Blueprint but `#10273f` bg with `#9fd0ff` lines,
dimension marks, measurement arrows. Motion: lines measured out like a plan.

## Painted / organic

**Ink wash** - `#efe9dc` rice-paper bg, diluted blacks `#2b2b2b`→`#8a8a8a`,
one vermillion `#c93a2e` seal. Type: calligraphic serif, vertical text allowed.
Motion: strokes draw on (mask/clip-path reveal), ink pools, slow settles.
Finish: paper texture, brush edge irregularity, one red chop mark.

**Watercolor** - `#faf7f0` bg, washed primaries bleeding into each other.
Motion: soft blooms expand from a point (`outSine` scale + blur-out).
Finish: wet edges (irregular borders), paper tooth grain.

**Papercraft / collage** - `#f5efe0` bg, cut-paper colors, torn edges.
Motion: pieces drop in with `outBounce` and slight rotation, tape strips.
Finish: drop shadows per layer, torn-paper edges, staple/tape props.

## Screen-native

**Glassmorphism** - deep gradient bg `#1a1040`→`#0d0d1f`, frosted panels
`rgba(255,255,255,.08)` + blur, white ink. Motion: panels float in with soft
parallax drift, inner highlights sweep. Finish: 1px light borders, backdrop
blur, ambient color blobs behind.

**Retro platformer** - `#1d2b53` sky bg, saturated `#ff004d`/`#00e436`/`#ffcc27`,
chunky pixel type. Motion: stepped/quantized movement (round positions to
whole px), bounce `outBounce`, coin-pickup pops. Finish: 8px outlines, dither
patterns, parallax background stripes.

**Vaporwave / Y2K chrome** - `#ff71ce`/`#01cdfe`/`#fffb96` on `#2d1b4e`,
chrome gradients on type. Motion: slow rotation, grid-floor perspective pans,
VHS tracking wobble. Finish: chrome gradient text, palm/grid motifs, scanlines.

**Duotone photo** - any photo crushed to two inks, e.g. `#0b1723` + `#e2601d`.
Motion: photos slide and swap, ink plates print over them one at a time.
Finish: heavy grain, high contrast, photo fills the whole frame.

**Neumorphic / clay** - `#e8ecf1` bg, soft extruded shapes in `#fff`/`#d0d6e0`,
pastel accents. Motion: gentle presses in and out, `outBack` squish.
Finish: double soft shadows (light top-left, dark bottom-right).

## Loud / contemporary

**Maximalist gradient** - animated mesh gradients `#7c3aed`→`#ec4899`→`#f59e0b`,
white bold ink. Motion: blobs morph behind everything, type counters run.
Finish: mesh gradient, noise, oversized numbers.

**Sticker bomb** - white bg, many small labeled elements with heavy outlines
and `outBack` pops at `M.stagger` intervals. Finish: hard offset shadows,
outline borders, slight rotations.

**Neo-memphis** - `#fff` bg, primary blocks `#3066ff`/`#ffcf3f`/`#ff5a5f`, squiggles
and confetti shapes. Motion: shapes drift and bounce, squiggle draws itself.
Finish: scattered confetti dots, zigzag rules.

## Using the registry

- A beat can restyle the SAME content in a new system mid-film: keep the text,
  swap palette/type/finish over a 0.3s cut or wipe. The contrast is the point.
- Nobody named systems? Pick 3-5 for maximum contrast across families: one
  dark/technical (Blueprint, Neon dark, Terminal), one editorial/print
  (Editorial serif, Swiss), one painted or loud (Ink wash, Halftone comic,
  Retro platformer). End the reel on the product's own look.
- Keep one accent color per beat. Two accents fight.
- "Finish" layers (grain, vignette, scanlines) are the cheapest quality jump:
  `M.grain(stage)` + `M.finish(stage)` covers most of it.
- Type sizes on 1080×1920: headline 90-140px, caption 46-60px, labels 11-14px
  tracked uppercase. On 1920×1080: headline 72-100px.
