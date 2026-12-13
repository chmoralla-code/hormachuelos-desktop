# Film grammar — how beats stitch into one film

Adapted from the HyperFrames house doctrine (`motion-doctrine`, `cut-the-curve`,
`oversized-cursor`, `seam-craft`), translated to this skill's single-scene
`seek(t)` model and the `M.*` runtime. Read before composing any multi-beat
scene; `motion-principles.md` covers atomic feel, this file covers the seams
and staging between beats. The failure it prevents: beats authored in
isolation — the eye's momentum dies at every cut and scenes sit still between
entry and exit.

Ease-name map (HyperFrames → `M.ease`): `power2 → inQuad/outQuad`,
`power3 → inCubic/outCubic`, `power4 → inQuart/outQuart`, `expo → inExpo/outExpo`,
`back.out → outBack`, `bounce.out → outBounce`, `elastic.out → outElastic`.

## The Vector Law

How a beat exits determines how the next enters: same axis, same direction,
matched speed, cut mid-motion on both sides.

1. **Axis** — x stays x, y stays y, z stays z. Never trade axes across a cut.
2. **Direction** — never mirror. On z, direction = the SIGN of scale change:
   growing = push forward, shrinking = pull back. A receding exit answered by a
   grow-from-small entry is a mirrored vector — the most common violation,
   because grow-from-small is the default element entrance.
3. **Speed** — entry initial velocity ≈ exit final velocity, via mirrored eases
   (exit `inQuart` + entry `outQuart`, same distance and duration).
4. **Phase** — the cut lands mid-motion on BOTH sides. Settling to rest before
   the cut, or starting from rest after it, is a dead beat.

## The current

Every film picks ONE dominant direction (default: LEFT). Every ordinary seam
rides it. Other vectors are reserved — spending one means something:

| Vector | Meaning |
| --- | --- |
| The current (LEFT) | "next beat" — neutral forward progress |
| Upward | elevation — a conclusion or reveal rises |
| z forward (zoom-through) | pushing deeper into the same thought |
| z backward (inverse zoom) | ARRIVAL — something bigger lands |
| Scale-burst | leaving a world — a surface blasts past camera |

Never run consecutive seams in opposing directions — ping-pong reads as an
error. A direction change needs a visible cause (click / impact) or a chapter
boundary.

## Carriers

The eye follows objects, not abstractions. The strongest seams hand a concrete
carrier across the cut at matched position AND velocity: the oversized cursor
mid-path, the browser frame docking into the next layout, the word group of a
waterfall cut, a `M.phone`/`M.browser` frame that keeps traveling. With no
natural carrier, the hero carries it (partial travel + early fade, entry
mid-flight). Never a plain crossfade — it has no carrier at all.

## Causal motion

Chain motion so each move is visibly launched by the last: cursor click →
squash → release spring → flight → impact → recoil → reveal.

- Effects start ON the causing frame — same `t`, never "shortly after."
- Reactions scale with implied mass: big elements rebound slower, small ones snap.
- A force is a license to change direction; an uncaused flip is a ping-pong.

## The seam catalog (parameters)

All beats are authored inside one `seek(t)`; a "cut" is a `t` where one layer
hands off to the next. Partial travel ≈ 12% of frame (~130px at 1080 wide)
— never full off-screen moves.

**Cut-the-curve — the default boundary.** Outgoing hero accelerates in the
current (`inQuart`, 0.2–0.4s, ~130px, opacity dying by ~25–30% of travel);
incoming continues the same direction (`outQuart`, entry ≥ exit duration,
igniting at ~0.35 opacity mid-path). Optional blur 8–10px on the WRAPPER, never
children. Time the last fading element to die right at the cut — a gap where
nothing moves is dead air.

**Zoom-through (text swap, push deeper).** Outgoing text `1 → 1.2` scale,
blur 0→10px, opacity 1→0.15 (`inCubic` scale + separate `linear` opacity,
0.2s); hard swap at peak blur; incoming `0.75 → 1` scale, blur 10→0,
opacity 0.15→1 (`outExpo`, 0.5s). Headlines only — never body text, never both
texts visible.

**Inverse zoom-through (ARRIVAL).** Mirror: outgoing recedes `1 → 0.8`,
incoming arrives oversized `1.25 → 1` and retracts into plane. Spend on payoff
beats only. The incoming scene arrives composed — no grow-from-small intro
inside the seam window.

**Waterfall cut (word-level seam).** Cut-the-curve per word: outgoing words
ramp out `inQuart` 0.34s with +0.022s reading-order stagger and early fade
(0.18s); incoming cascade `outQuart` 0.3s, igniting at 0.35 opacity, gaps
shrinking ×0.84 per word. A wave the eye rides across the seam.

**Rack-focus blur-cut (the one cut you want SEEN).** A defocus blur spike
(peak 8–12px) hides a single-frame hard swap — a DSLR focus pull for a state
swap of the SAME surface. Outgoing stays fully opaque until the cut;
`inQuad`/`outQuad` eases; subtle scale ~1.06 lens-breathing; ≤ once per ~8s.

**Waterfall entry (in-scene arrival, not a seam).** Words/elements whip in
from below, each starting before the previous settles — an accelerating wave.
Binary opacity (no fade), `outQuart`, varied by weight: anchors 60–80px /
0.16–0.20s, normal words 40–50px / 0.13–0.16s, punctuation snaps. Split the
final word into fragments to extend the climax.

**Nudge curve (in-scene group slide).** Slow-fast-slow repositioning: ramp
`inCubic` ~10% distance / ~20% time → burst `linear` ~65% / ~18% → tail
`outQuart` ~25% / ~62%. Reveal new content DURING the burst — it masks the
appearance.

## The oversized cursor (eye-carrier)

A deliberately oversized macOS-style pointer (~7% of frame width — never real
size, it disappears at video scale) that enters from off-screen, walks the eye
to the next point of interest, clicks to CAUSE the next thing, and leaves.
When the subject product has a recognizable cursor identity (multiplayer arrow
with name tag, distinctive pointer), use THAT instead — instant brand language.

- Enters from off-screen (canonical: below) on ONE continuous decelerating
  vector (`outCubic`, 0.4–0.9s). Never opacity-fade in at rest — reads as a glitch.
- The hot-spot is the arrow TIP: land the tip on the target center; press
  scale pivots on the tip.
- Click = asymmetric tap: scale →0.84 in 0.1s (`inQuad`), back in 0.22s (`outQuad`),
  with the target's reaction as a parallel change at the same `t` — the click
  IGNITES the next beat.
- During beats it doesn't own, the cursor drifts aside (0.5–0.9s, `outQuad`) —
  never sits frozen on the action, never wobbles.
- Exits physically: off the nearest edge (`inQuad`, 0.5–0.7s), or hands off
  across a cut — accelerating toward the next scene's first click point in the
  last ~0.3s, so it IS the carrier stitching the seam.

## No idle wobble — the performance rule

Idle sine loops (breathe, float, drift, glow pulse) are BANNED as sustained
motion — they read as "the video is waiting." A beat that finishes entering
with seconds left is a planning bug: add story, not wobble. Every span between
entry and exit is owned by a route:

| Route | What it is |
| --- | --- |
| Staged reveals | Hold content back; pay it off on beats — the frame keeps gaining information |
| Camera with intent | A mapped `M.push`/`M.camLerp` path: establish wide → travel → arrive |
| Sequenced UI life | The product behaves: progress advances, counts tick, highlights step |
| Animated sequence | Elements act out a beat: a card files into a stack, a result assembles |
| Cursor-led action | The oversized cursor walks the eye to a trigger; its click ignites the next beat |

Test: pause at any second — something meaningful must be mid-flight.
`check-scene.mjs` enforces this: dead-air stretches > ~1s get flagged.

## Stillness before climax

Schedule a 0.3–0.75s pause between the major action and its result — the
dramatic comma. A scene that jumps straight from action to result loses it.

## Timing intents

- Single entry ≤ ~0.8s; longer buildup = a stagger, not one slow element.
- Exit ≈ 75% of entry duration.
- Total stagger ≤ 0.5s; with 8+ elements tighten per-item delay.
- Forbidden eases for render-critical motion: `outBounce`, `outElastic`.
  `outBack` overshoot on entries is fine.
- Similar elements share one ease+duration intent — never a unique pair each.
- Use only 2–3 transition types per film and repeat them; the default boundary
  is cut-the-curve in the current's direction.

## The stage-ground guard (white-flash prevention)

`html, body, #stage` must have an OPAQUE background
(`background: <the film's base color>`). A mid-window cut where two layers sum
to <1 opacity flashes the default white canvas otherwise — the classic seam
bug on dark films. `check-scene.mjs` warns when no opaque ground is declared.

## Audio is the clock

When a music bed exists, run `detect-beats.mjs` first and place cuts, wipes,
slams and stamps ON `beats_sec` — never arbitrary timestamps. If the analyzer
reports `reliable: false` (calm music), pace by `energy` phrases instead and
never hard-cut to the imposed grid.

## Anti-patterns

| Don't | Instead |
| --- | --- |
| Author each beat's entrance in isolation | Vector ledger first: one line per cut — direction, carrier, technique |
| Crossfade between beats | Cut-the-curve in the current |
| Exit completes, THEN the scene changes | Cut mid-motion on both sides |
| Entry from rest after a cut | Enter ≥50% through the notional path |
| Receding exit → grow-from-small entry | Match the scale-velocity sign |
| Idle wobble to fill time | A sustained-motion route, or more story |
| Direction flip without a cause | Spend a force (click/impact), or keep the current |
| Reaction frames after its cause | Same-frame ignition |
| Action jumps straight to result | Stillness-before-climax (0.3–0.75s) |
| Full off-screen exits/entries | Partial travel (~12%) + early fade |
| `.inOut` eases across a cut | Mirrored `inQuart` / `outQuart` |
| Reserved vectors as variety | Default to the current; spend them on meaning |
| Unpainted stage behind a mid-window cut | Opaque `body/#stage` ground |
| 20px blur on text | 10px text-scale; 18–20px only full-frame surfaces |
