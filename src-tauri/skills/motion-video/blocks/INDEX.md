# Blocks - ready-made motion pieces

93 short, finished pieces of motion: lower thirds, transitions, carousels,
code on screen, charts, hand-drawn titles, effects. Each is one HTML file that
already follows the scene contract (`window.seek(t)`, `window.ready`), loads
only the kit's `gsap.min.js` (and `fonts.js`, if it uses web fonts), and passed
`check-scene.mjs` as shipped.

Every word in a block is a placeholder (names, numbers, product copy). Replace
all of it with the user's own; never ship a block's sample text.

Open one: `use_skill {"name": "motion-video", "file": "blocks/<name>.html",
"save": "video/run-<id>/scene.html"}`. See references/kit.md (the blocks bullet) for the two ways
to use it.

A block marked **pictures** shows the user's images: save them beside the scene as
`images/card-01.jpg`, `images/card-02.jpg` and so on (it shows the count). A
missing picture renders as an empty card.

## Lower thirds and name titles

- `lt-accent-underline` - 4.8s, 1920x1080 landscape. Cardless lower third for footage overlay: name rises, an accent rule draws left-to-right, role fades in; text-shadowed for legibility
- `lt-bold-block` - 4.8s, 1920x1080 landscape. High-energy podcast lower third: solid dark block wipes in, uppercase name slams up, accent tag pops
- `lt-clean-bar` - 4.8s, 1920x1080 landscape. Minimal white-card lower third for podcasts/interviews: accent tab, name + role, clip-wipe entrance
- `lt-color-block` - 4.8s, 1920x1080 landscape. High-energy lower third: bold accent-color block slides in with overshoot, condensed name + mono role
- `lt-dark-card` - 4.8s, 1920x1080 landscape. Charcoal card lower third for bright footage: name, drawn accent underline, role; slide-up entrance
- `lt-kicker-name` - 4.8s, 1920x1080 landscape. Cardless lower third with an accent eyebrow/kicker tag, heavy name, and a drawn baseline; for footage
- `lt-mask-reveal` - 4.8s, 1920x1080 landscape. Cardless lower third: an accent sweep crosses and clip-path-reveals a heavy name, role fades up; for footage
- `lt-neon-border` - 4.8s, 1920x1080 landscape. Two arcs of light travel the edge of a rounded panel and snap corner to corner, trailing a soft three-layer bloom. A lower third for a name and role.
- `lt-side-rule` - 4.8s, 1920x1080 landscape. Cardless lower third with a vertical accent bar; condensed display name + mono role, text-shadowed for footage
- `lt-soft-pill` - 4.8s, 1920x1080 landscape. Rounded white pill lower third for podcasts/interviews: status dot, name + role, scale-pop entrance
- `lt-stack-bars` - 4.8s, 1920x1080 landscape. Two stacked bars: a dark name bar wipes from the left, an accent role bar wipes from the right

## Transitions

- `beat-freeze-cut` - 6s, 1920x1080 landscape. A beat-driven speed ramp, freeze-frame hit, and hard-cut sequence for music-led promos and montages.
- `chromatic-radial-split` - 4s, 1920x1080 landscape. Shader transition with chromatic aberration radial split
- `cinematic-zoom` - 4s, 1920x1080 landscape. Shader transition with dramatic zoom blur
- `cross-warp-morph` - 4s, 1920x1080 landscape. Shader transition with cross-warped morphing
- `domain-warp-dissolve` - 4s, 1920x1080 landscape. Shader transition with fractal noise domain warping
- `flash-through-white` - 4s, 1920x1080 landscape. Shader transition with white flash crossfade
- `glitch` - 4s, 1920x1080 landscape. Shader transition with digital glitch artifacts
- `gravitational-lens` - 4s, 1920x1080 landscape. Shader transition with gravitational lensing distortion
- `hw-scribble-transition` - 2.2s, 1920x1080 landscape. Overlay transition: scribble bands accumulate to cover the frame with a solid backstop, the host cuts beneath, and the scribble clears
- `light-leak` - 4s, 1920x1080 landscape. Shader transition with cinematic light leak overlay
- `ridged-burn` - 4s, 1920x1080 landscape. Shader transition with ridged turbulence burn effect
- `ripple-waves` - 4s, 1920x1080 landscape. Shader transition with concentric ripple wave distortion
- `sdf-iris` - 4s, 1920x1080 landscape. Shader transition with signed distance field iris reveal
- `swirl-vortex` - 4s, 1920x1080 landscape. Shader transition with swirling vortex distortion
- `thermal-distortion` - 4s, 1920x1080 landscape. Shader transition with heat haze thermal distortion
- `transitions-3d` - 11s, 1920x1080 landscape. Showcase of 3D perspective flip and rotate transitions
- `transitions-blur` - 20s, 1920x1080 landscape. Showcase of blur-based transitions between scenes
- `transitions-cover` - 21s, 1920x1080 landscape. Showcase of cover/uncover slide transitions
- `transitions-destruction` - 14s, 1920x1080 landscape. Showcase of destructive break-apart transitions
- `transitions-dissolve` - 24s, 1920x1080 landscape. Showcase of dissolve and fade transitions
- `transitions-distortion` - 21s, 1920x1080 landscape. Showcase of warp and distortion transitions
- `transitions-grid` - 11s, 1920x1080 landscape. Showcase of grid-based tile transitions
- `transitions-light` - 21s, 1920x1080 landscape. Showcase of light-based glow and flash transitions
- `transitions-mechanical` - 15s, 1920x1080 landscape. Showcase of mechanical shutter and iris transitions
- `transitions-other` - 20s, 1920x1080 landscape. Showcase of miscellaneous creative transitions
- `transitions-push` - 24s, 1920x1080 landscape. Showcase of push and slide transitions
- `transitions-radial` - 20s, 1920x1080 landscape. Showcase of radial wipe and reveal transitions
- `transitions-scale` - 15s, 1920x1080 landscape. Showcase of scale and zoom transitions
- `whip-pan` - 4s, 1920x1080 landscape. Shader transition simulating a fast camera whip pan

## Carousels and galleries

- `app-showcase` - 5.5s, 1920x1080 landscape. Fitness app product showcase with three floating smartphone screens
- `carousel-circle-1` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride a circle with a size gradient by depth angle, sweeping in fast-slow-fast swings (Circle style 1); 12 image slots.
- `carousel-circle-2` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride a circle with a size gradient by depth angle, sweeping in fast-slow-fast swings (Circle style 2); 12 image slots.
- `carousel-circle-3` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride a circle with a size gradient by depth angle, sweeping in fast-slow-fast swings (Circle style 3); 12 image slots.
- `carousel-circle-4` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride a circle with a size gradient by depth angle, sweeping in fast-slow-fast swings (Circle style 4); 12 image slots.
- `carousel-circle-5` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride a circle with a size gradient by depth angle, sweeping in fast-slow-fast swings (Circle style 5); 12 image slots.
- `carousel-orbit-1` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards on a spinning 3D Fibonacci sphere, billboarded to the camera, sized by camera distance (Orbit style 1); 24 image slots.
- `carousel-orbit-2` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards on a spinning 3D Fibonacci sphere, billboarded to the camera, sized by camera distance (Orbit style 2); 24 image slots.
- `carousel-orbit-3` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards on a spinning 3D Fibonacci sphere, billboarded to the camera, sized by camera distance (Orbit style 3); 24 image slots.
- `carousel-orbit-4` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards on a spinning 3D Fibonacci sphere, billboarded to the camera, sized by camera distance (Orbit style 4); 24 image slots.
- `carousel-orbit-5` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards on a spinning 3D Fibonacci sphere, billboarded to the camera, sized by camera distance (Orbit style 5); 24 image slots.
- `carousel-path-1` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards ride an open bezier path (arc, V, diagonal, wave, S-curve) with depth scaling and tangent rotation (Path style 1); 24 image slots.
- `carousel-path-2` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride an open bezier path (arc, V, diagonal, wave, S-curve) with depth scaling and tangent rotation (Path style 2); 12 image slots.
- `carousel-path-3` - 6s, 1920x1080 landscape. **pictures**: 12. Image cards ride an open bezier path (arc, V, diagonal, wave, S-curve) with depth scaling and tangent rotation (Path style 3); 12 image slots.
- `carousel-path-4` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards ride an open bezier path (arc, V, diagonal, wave, S-curve) with depth scaling and tangent rotation (Path style 4); 24 image slots.
- `carousel-path-5` - 6s, 1920x1080 landscape. **pictures**: 17. Image cards ride an open bezier path (arc, V, diagonal, wave, S-curve) with depth scaling and tangent rotation (Path style 5); 24 image slots.
- `carousel-text-circle-1` - 5s, 1920x1080 landscape. **pictures**: 12. A headline mask-reveals word by word while a circle carousel converges from off-frame and threads the line, collapses to centre, hard-cuts to a second line that arrives at 1.4× (Circle style 1).
- `carousel-text-circle-2` - 5s, 1920x1080 landscape. **pictures**: 12. A headline mask-reveals word by word while a circle carousel converges from off-frame and threads the line, collapses to centre, hard-cuts to a second line that arrives at 1.4× (Circle style 2).
- `carousel-text-circle-3` - 5s, 1920x1080 landscape. **pictures**: 12. A headline mask-reveals word by word while a circle carousel converges from off-frame and threads the line, collapses to centre, hard-cuts to a second line that arrives at 1.4× (Circle style 3).
- `carousel-text-circle-4` - 5s, 1920x1080 landscape. **pictures**: 12. A headline mask-reveals word by word while a circle carousel converges from off-frame and threads the line, collapses to centre, hard-cuts to a second line that arrives at 1.4× (Circle style 4).
- `carousel-text-circle-5` - 5s, 1920x1080 landscape. **pictures**: 12. A headline mask-reveals word by word while a circle carousel converges from off-frame and threads the line, collapses to centre, hard-cuts to a second line that arrives at 1.4× (Circle style 5).
- `carousel-vision-1` - 6s, 1920x1080 landscape. **pictures**: 12. A ring of large image cards tilted into a row under a 3D camera, each card turning toward the centre (Vision style 1); 12 image slots.
- `carousel-vision-2` - 6s, 1920x1080 landscape. **pictures**: 12. A ring of large image cards tilted into a row under a 3D camera, each card turning toward the centre (Vision style 2); 12 image slots.
- `carousel-vision-3` - 6s, 1920x1080 landscape. **pictures**: 12. A ring of large image cards tilted into a row under a 3D camera, each card turning toward the centre (Vision style 3); 12 image slots.
- `carousel-vision-4` - 6s, 1920x1080 landscape. **pictures**: 12. A ring of large image cards tilted into a row under a 3D camera, each card turning toward the centre (Vision style 4); 12 image slots.
- `carousel-vision-5` - 6s, 1920x1080 landscape. **pictures**: 12. A ring of large image cards tilted into a row under a 3D camera, each card turning toward the centre (Vision style 5); 12 image slots.

## Code on screen

- `code-diff` - 6s, 1920x1080 landscape. An edit shown as a colored diff — removed lines collapse in red, added lines expand in green.
- `code-highlight` - 5s, 1920x1080 landscape. A highlight band sweeps across a target line while the surrounding context dims — draws the eye to one line.
- `code-morph` - 7s, 1920x1080 landscape. One snippet transforms into another — tokens glide between positions, leavers fade out, enterers fade in. Shiki Magic Move re-driven as a paused GSAP timeline.
- `code-scroll` - 6s, 1920x1080 landscape. The camera scrolls a long file to bring a target line to center and spotlights it — for walking through real modules.
- `code-typing` - 5s, 1920x1080 landscape. Token-streamed typing reveal with a caret that tracks the frontier — deterministic, no CSS animation.

## Charts, maps and data

- `ai-answer-rank` - 9s, 1080x1080 square. Is your brand in the AI answer? A question types into a chat card, the assistant answers with a ranked list of three picks, then re-ranks: the promoted brand slides into its slot, the picks below step down, and the brand row lands with the one accent highlight and a check. For answer-engine and AI-visibility marketing
- `bar-chart-race` - 12s, 1920x1080 landscape. Ranked bars grow and overtake each other as a time series advances, with the axis rescaling as values climb and the accent handing over to whoever leads
- `cinemagraph` - 10s, 1920x1080 landscape. A still photograph with one living region: the frame is frozen while a single feathered window keeps moving - here, steam rising over a cup - drawn from the seek time alone with a period that divides the duration, so the render loops seamlessly. Swap the placeholder scene for a freeze-frame still masked over a looping video to cinemagraph real footage.
- `data-chart` - 15s, 1920x1080 landscape. Animated bar + line chart with staggered reveal, NYT-style typography, and value labels
- `mk-line-graph` - 7s, 1920x1080 landscape. One or two SVG series draw on with dots popping and value labels riding the draw front; dim baseline axis, x-labels, color-dot legend
- `mk-progress-stat` - 7s, 1920x1080 landscape. Big-numeral statistic with count-up, label, thin progress track filling to value/max, and caption; light and dark schemes
- `mk-specs-list` - 8s, 1920x1080 landscape. Left-aligned specs/traits checklist over footage or a board: rows slide in staggered with an accent underline sweep; light and dark schemes
- `news-ticker` - 7s, 1920x1080 landscape. Premium broadcast-style lower-third ticker with live label, headline ribbon, and scrolling news crawl.
- `oscilloscope-trace` - 6s, 1920x1080 landscape. CRT oscilloscope beam sweeping a waveform across a 10x8 graticule, with closed-form phosphor persistence: the tail decays as exp(-age/tau) and brightens where the beam slows
- `split-flap-board` - 3.5s, 1920x1080 landscape. Solari-style departure board: every cell walks its drum forward through the intervening characters of a fixed alphabet until it lands on its target, so the text resolves as a mechanical cascade instead of a fade.
- `us-map-hex` - 10s, 1920x1080 landscape. Animated hexagonal tile grid map — each state as an equal-weight hex with data fill and abbreviation label
- `week-in-merges` - 16s, 1080x1350 vertical. Each author's avatar bounces across their row at a speed set by how many pull requests they merged

## Effects and backgrounds

- `camera-dolly-zoom` - 4s, 1920x1080 landscape. Camera tracks toward or away from the subject while the field of view changes the opposite way, so the subject holds its frame size while the background collapses behind it or rushes in. Focal length is solved from dolly distance every frame against d * tan(FOV/2) = const, not keyframed beside it. Requires depth: the subject sits on the z = 0 plane and the content behind it must be layered or genuinely 3D (translateZ at two or more distinct depths) -- a flat element gains nothing from this move.
- `cosmic-orb` - 10s, 1920x1080 landscape. An iridescent soap-bubble planet: a slowly spinning sphere of nebula bands, dust lanes and twinkling stars wrapped in a refracting glass limb with chromatic aberration at the edge.
- `halftone-field` - 10s, 1920x1080 landscape. A full-bleed halftone light field: a grid of dots whose size and colour track a slow flowing simplex-noise field, so broad bands of light sweep across a mostly-black frame like a giant LED wall showing a plasma. Built to run under type.
- `mk-background` - 10s, 1920x1080 landscape. Procedural soft-blob gradient backdrop in a minimalist presentation style: two radial blobs drifting over a base color, with an animatable rounded-card bar mask and optional frosted-glass mode
- `mk-callout-highlight` - 8s, 1920x1080 landscape. A sentence whose word-by-word emphasis is driven by a single scalar — tween it to sync the highlight with a voiceover
- `mk-placeholder-grid` - 8s, 1920x1080 landscape. N-up rounded-corner media grid (2-up, 3-up, 4-up, 3x2, hero plus two): per-cell inside-scale framing, staggered box-in entrance, slow settle
- `rack-focus` - 6s, 1920x1080 landscape. A focus pull with real aperture bokeh: the focal plane travels from a near subject to a far one, so one resolves as the other blows into hard-edged polygon discs that clip to a cat's eye toward the corners. A focus pull only reads against content at two clearly separated depths, so this block carries its own depth-layered night exterior and puts both subject depths on variables.
- `snow` - 6s, 1920x1080 landscape. Seek-safe falling-snow overlay: sparse or dense flakes drift down with size, speed and opacity correlated per flake for depth, radial-masked so the frame center stays clear
- `starfield` - 6s, 1920x1080 landscape. Seek-safe night-sky overlay: sparse or dense stars in three size tiers that twinkle and drift in two parallax layers, radial-masked to keep the frame center clear
- `vfx-anamorphic-flare` - 10s, 1920x1080 landscape. A drifting field of bright points, each one throwing the long horizontal blue-violet streak a real anamorphic cinema lens produces. Built from the measured filter constants: a 0.3 high-pass, 80 horizontal taps at quarter resolution, a samples/3 gain and a 0x7a8aff tint.
