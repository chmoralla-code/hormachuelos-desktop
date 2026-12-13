# The pinnacle bar

What separates a demo that gets screenshotted from one that gets scrolled past.
The list is the same for a 3D scene and a 2D illustrated one: a scene with
depth, a subject with personality, motion that has weight, chrome that looks
designed, and a last pass with your own eyes on the render. Work down it in
order - every item assumes the one above it is already true.

## 1. Art direction before code

- **One palette, written down first.** Four or five colours with roles (sky,
  ground, subject, accent, ink), as CSS variables or a constants block. A scene
  drawn colour by colour while coding reads as a patchwork.
- **One light source, named.** Sunset from the left, moon behind, neon overhead.
  Every highlight, shadow and gradient in the scene agrees with it.
- **One type choice.** A display face for the title and numbers, one quiet face
  for labels. Never the browser default on the chrome.
- **A reference in your head.** Say what it looks like in one line ("a Studio
  Ghibli coastal road at dusk") and check each choice against it.

## 2. Depth and composition

- **Three planes minimum:** far (sky, sun, hills), middle (the subject's stage,
  trees, buildings), near (road, fence, grass, a passing foreground element).
- **Parallax between them.** The far plane barely moves, the near plane sweeps.
  Even a static scene wants the layers offset so the eye reads depth.
- **A horizon line, placed off centre.** Thirds, not halves.
- **Scale cues:** something small and human-sized next to something large
  (a signpost, a bird, a lamp) so the scene has a real size.
- **Never a flat empty background.** A gradient sky with two or three silhouettes
  costs ten lines and carries the whole frame.

## 3. A subject with personality

- **A silhouette you could recognise filled in black.** If it reads as a blob,
  it is not a character yet.
- **A prop, and a reason for it.** A basket, a flag, a lantern, a parcel.
- **Secondary motion:** scarf, tail, hair, cape, antenna, exhaust - something
  that trails the subject and lags a frame behind it. This one item is most of
  the difference between "a shape moved" and "something alive".
- **Eyes with a direction.** Even two dots: they look where the subject is going.
- **A tell:** a wobble on landing, a lean into a turn, a blink every few seconds.

## 4. Motion with weight

- **Ease everything.** Nothing linear except a scroll. `ease-out` for arrivals,
  `ease-in-out` for cycles, springs or a hand-rolled curve for the hero move.
- **Anticipation and follow-through:** a crouch before a jump, a settle after a
  stop, wheels that keep spinning a moment when the bike halts.
- **Squash and stretch**, small: 0.9 to 1.1 on a body is plenty.
- **An idle animation always running** - breathing, bobbing, a swaying scarf -
  so the scene is never still even when the player does nothing.
- **Frame-rate independent:** drive motion from delta time, never a fixed
  per-frame step, and clamp the delta so a tab switch does not teleport anything.

## 5. Materials and light (3D) / shading (2D)

- **3D:** real material parameters - roughness and metalness per object, one
  environment light or an HDR-ish gradient, a directional key with shadows, a
  soft rim or fill so nothing is flat black. Contact shadows under every object
  that touches the ground. See `lighting-materials.md` and `realistic.md`.
- **2D:** a light and a dark version of each base colour, highlights on the light
  side, a shadow shape under the subject, and a gradient on the sky and ground
  rather than a fill.
- **Atmosphere:** a haze or colour-graded overlay on the far plane, bloom or a
  soft glow on the light source, subtle grain if it suits the reference.
- **Post, cheaply:** tone mapping and a vignette do more than a pile of extra
  geometry. Never ship raw linear colour.

## 6. Chrome and controls

- **A HUD that looks designed:** same palette, aligned to a grid, small caps or
  tabular numerals, generous spacing.
- **Keybinds written on screen** next to the action (`Space`, `Shift`, `W`) -
  the player should never guess.
- **Real controls:** sliders, buttons, toggles with hover, active and focus
  states; keyboard and pointer both work; touch targets at least 40px.
- **A start and an end:** a title card, a goal, a score or a finish, and a way to
  restart without reloading.
- **Nothing placeholder.** No "TODO", no "Label", no lorem, no default blue link.
  Invent the real words: a district name, a price, a speed, a distance.

## 7. The pass nobody skips

1. **Render it.** Take a screenshot at two widths (375 and 1280) with the
   headless look, or open the page and look at it.
2. **Read it against this file**, item by item, and write down the three things
   that fall shortest. Be specific: "the ground is flat", "the scarf does not
   move", "the HUD is default font".
3. **Fix those three.** Then render again and look again.
4. **Only then** call it done. Two passes is the minimum; the third is where it
   starts to look made rather than generated.

## Tells that it is still a first draft

| Tell | Fix |
|---|---|
| Flat single-colour sky and ground | Gradient sky, two silhouettes, gradient ground with a road or path |
| Subject slides without animation | Idle bob, easing, secondary motion on one accessory |
| Everything the same distance from the camera | Three planes with parallax and a scale cue |
| Default font, default button, default blue | Palette + one display face, styled controls with states |
| No shadows anywhere | Contact shadow under every grounded object, one key light |
| Colours picked while coding | Palette written first, every colour from it |
| Nothing moves when idle | A permanent idle loop at low amplitude |
| Empty background | Two or three cheap silhouettes (hills, palms, towers, birds) |
| HUD is bare text in a corner | Same palette, grid-aligned, keybinds beside each action |
| "Looks fine" with no screenshot | Render, look, list three faults, fix, look again |
