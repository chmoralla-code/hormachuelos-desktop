# The kit, piece by piece

Every kit file, template, block shelf and reference, one bullet each. A run
looks one piece up with `use_skill {"name": "motion-video", "find":
"<words>"}` instead of reading this page; open it whole only to browse.

- `assets/motion.js` - the runtime. Easing (`M.ease.outExpo`, `outBack`,
  `outBounce`, `spring`), timing (`M.prog`, `M.tween`, `M.band`, `M.seq`,
  `M.stagger`, `M.pulse`), kinetic type (`M.split`, `M.charReveal`,
  `M.typewriter`, `M.counter`, `M.weightIn` for type that swells bolder,
  `M.beatPulse` for a kick on every beat, `M.type3d` for extruded words
  that swing flat as they land, `M.logoIn` for the end card's wipe and light
  sweep), camera pushes (`M.push`, `M.camLerp`), cuts
  (`M.dropCut` puts a cut on the drop, `M.endHold` keeps 2.8s for the end
  card, `M.cutBlur` blurs the moves around each cut, `M.sizeWhooshes` gives
  each whoosh a `size` from its move, `M.coverCut` crosses a cut with a
  panel - "wipe", "flash" or "iris" - so a template that shows one shot at a
  time can cross with a move: every template but library-film takes it as
  `FILM.cut` or a shot's `cut`), finishes (`M.grain`,
  `M.finish`) and device frames (`M.phone`, `M.browser`; and the device
  alternatives: `M.devicePool` + `M.devicePick` choose a seeded device for a
  screen - phone, tablet, monitor, browser, layers, callouts - so each film
  shows its screens in different devices and renders the same every time
  (`FILM.seed` rerolls, a shot's `device` forces one, `"none"` keeps the
  plain frame), `M.dress` draws it round the screen's box, `M.wall` and
  `M.ring` stage shots of several screens). Every template
  also grades its frames (`--grade`, `--vignette` on `#stage`; set
  `--grade:none` to skip). No dependencies - load with `<script src="motion.js">`.
  Text glow (`M.textGlow(stage, end)`, last in `ready`; every template calls
  it): light lines glow, fitted to their ground - a soft bloom in the line's
  own colour, the outer halo in the ground's hue (white on black stays white,
  on dark red the halo is red). One filter on each whole line, so the letters
  stay crisp and no halo lies over the next letter. Dark text, text on its
  own box (a pill, a button, a highlight), ghost text, fine print, 3D type and
  dot-matrix words stay plain. So does a line under a mask of its own (a
  wipe) or held tight in a clip with no ground of its own: a mask or clip
  runs after the filter, so the glow would end in a hard grey box. For a
  wipe that keeps the glow, use `M.logoIn` - it masks the letters inside
  the line, and the glow follows them. `data-fx="off"` keeps a line plain,
  and `glow: false` in the FILM block turns it off.
  Letter moves (`M.typeFx(stage, end, { seed, only })`, in `ready` after the
  shots are built and before `M.textGlow`; every template calls it): each
  time a headline shows, its letters land with one move dealt from a
  shuffled deck - rise, track, scramble, glitch, outline, flip, wave, split,
  stamp, punch, whip, tumble, type, squash - never the same move twice in a
  row. The deck is seeded by the brand, so a render is the same every time.
  Only the letters move: the line's layout, colour, ground and the
  template's own motion stay, and its move layers on top, so the glow still
  fits. Small print, text that changes while it shows (counters, typing),
  text on its own box, 3D type, masked or dot-matrix words and
  `data-fx="off"` lines stay as they are. `typefx: false` in the FILM block
  turns it off; `typefx: ["stamp", "scramble"]` deals only those moves.
  Backdrops (`M.backdrops`; kinetic, story, site and library call it): the
  user's own pictures and clips, copied into `$run/media/` and listed as
  `media: ["media/a.jpg", "media/b.mp4"]` in the FILM block, go behind every
  shot with no picture or clip of its own - the hooks, words, stats, lists
  and the end card - while the product's screens keep the frame. Each is
  blurred, toned away from the shot's ink (darker under light words,
  lighter under dark ones) and laid over the shot's ground at part strength,
  so the palette still tints it and the words keep their contrast; it
  drifts slowly, and a clip plays muted from its own point. The files go
  round in an order shuffled by their names (the same files make the same
  film), never one twice in a row. On a shot, `bg: "media/b.mp4"` pins a
  file there and `bg: false` keeps the plain ground. A picture that shows
  the product itself may also be a shot's own `img`. darklight-promo has
  no backdrops.
- `assets/scene-starter.html` - a complete contract-correct scene: beat
  scheduler, caption block, progress rail, grain and vignette. Copy it and
  edit `BEATS` and `COPY` - faster and safer than a blank page.
- `assets/render-video.mjs` - the renderer (see Workflow). Verifies the MP4
  after every render: header, duration, a decoded frame, audible audio.
  Renders on up to 4 browser tabs side by side (`--workers N` to change),
  so a 26s film takes well under a minute; `--draft` is half size at 15 fps
  for a quick look and is never handed over. Motion blur is opt-in per
  scene: `window.motionBlur = { samples: 16, shutter: 0.5, speed: (t) =>
  0..1, cuts: [...] }` averages up to `samples` sub-frames per frame over
  the shutter, opened toward a full frame as `speed(t)` nears 1, never
  across a cut (the kinetic film sets it; drafts and stills stay sharp,
  and a blurred render takes a few times longer). Frames past 1080p are
  encoded at H.264 Level 5.2, the bitrate capped so the file stays under
  1 GB at any length; past 4K at 60 fps is refused.
- `assets/capture-site.mjs` - every picture of a website in one command
  (see "The fast path"). `assets/capture-apk.mjs` (a phone over adb) and
  `assets/capture-desktop.mjs` (a window on this PC, Windows) do the same
  for an APK and for desktop software.
- `assets/finish-film.mjs` - everything after the scene in one command
  (see "The fast path").
- `assets/site-promo.html` - the website ad as data: fill `FILM`, nothing
  else (see "The fast path").
- `assets/mix-audio.mjs` - the soundtrack builder. A music bed faded in/out
  plus synthesized UI effects (click, hover, key, whoosh, stamp,
  pencil, riser, chime) placed at cue times and stereo-panned, through a
  limiter. Reads `window.SFX = [{t, kind, pan}]` straight from the scene.
  It refuses a bed that is near-silent, so an ad cannot ship with effects
  and no music. The music stays the bed: it is set by its loudness, the
  effects are turned down until their loud moments sit at its level, and the
  voice sits about 6 dB over it; the log's `music: N%` line says how much of
  the sound between the voice lines is the music. Always mix through it - never hand-roll an ffmpeg audio
  graph in a custom render script (a raw `volume=` on an unmeasured track is
  how an ad ended up with inaudible music under loud clicks).
- `assets/make-voice.mjs` - the voiceover. Records every `vo` line in the
  scene (`window.VO`) with a free neural voice (edge-tts), trims it, checks
  it fits before the next line, and lays it on `vo.wav` at its shot's cut.
  `mix-audio.mjs --voice vo.wav` mixes it in with the music ducked under it.
  finish-film runs both when the brief has a voice (see "Voiceover").
- `music/*.mp3` - eight built-in tracks; `geometric-motion.mp3` is the
  default bed, and a film longer than its 45s gets one of the three 90s
  tracks at random; the four funk tracks play only when the user picks one
  (see "Music" below). Open one with `use_skill` + `file` and
  it is saved into `video/music/`.
- `assets/make-bed.mjs` - an original music bed composed in code (drums,
  bass, chords, riser; moods calm / drive / hype), cut to any length - for
  films longer than the built-in tracks or when the user wants other music:
  `node make-bed.mjs --len 23 --mood drive --out bed.wav`.
- `assets/detect-beats.mjs` - reads a music file and writes `beats.json`:
  bpm, the beats (librosa's beat_track, ported: a tempo from the onset
  tempogram, then each beat placed on a real hit, so the grid follows a
  track that drifts), onsets, a per-second energy curve and key
  surge/drop moments. Snapping cuts and cues to `beats_sec` is what makes
  a film groove instead of just being timed. `reliable: false` means calm
  music - pace by the energy curve instead.
- `assets/check-scene.mjs` - the pre-render gate. Static lint (contract
  presence, wall-clock APIs, the opaque stage ground, an SFX array) plus
  a headless pass that proves `seek(t)` is deterministic and flags
  dead-air spans where nothing moves, then a look check read from the page:
  words cut off by the frame edge for 0.5s or more fail; in a vertical film,
  words a quarter or more under a phone app's buttons for 0.5s fail (the top
  6%, the bottom 20%, the right 12% of the lower half); words too small to
  read on a phone, and (with `--brand`) no big brand name on the end card,
  warn. A scene that tells its story (`window.STORY`, set by
  library-film.html) must also open on a title or the product, close on an
  end card with a cta and the address, never repeat a title or a feature
  (two titles made mostly of the same words count as the same; a word in
  three titles warns), show the product at least once, hold every product
  shot 1.2s / its speed (never under 0.8s) and keep
  every picture at 10% of the frame or more (smaller is
  unreadable), and - with a voice - speak on shot 1 and never go over
  min(6s, a third of the film) without a new line. Runs
  before stills, after the scene builds - FAIL means fix before rendering.
- `assets/review-scene.mjs` - the look-back pass: one contact-sheet PNG of
  sampled frames so the whole film is judged in a single image. Run it
  after stills read clean, fix the weakest cell, re-shoot. `--grid story`
  on a library film draws the storyboard instead: one frame per shot, in
  `review/storyboard.png`.
- `assets/*-v2.html` - the v2 template of each of the five: the same
  layouts and FILM fields on pure white, colours and effects retuned for
  white. A fix to a template goes in both versions.
- `assets/library-film.html` - the scene library, the template for the
  user's own design (look `reference` or `custom`): ten scenes (title,
  product, device, gallery, split, stat, trio, terminal, price, end) styled
  by `FILM.style`. device and gallery are real 3D through `three.min.js`
  (three.js, saved with the kit beside `motion.js`): lit metal, bloom on a
  dark ground, depth of field in the gallery; with no WebGL they fall back
  to product and trio, so a film never breaks for it. Cuts are weighted
  by what each shot must say and snapped to the beat, sound only for what
  moves on screen. finish-film scores it with shots of
  0.8-3.2s.
- `assets/check-take.mjs` - the footage gate (see "The gates"): freshness
  against the run folder, a take that never finalized, frozen and black
  detection, near-silent audio, and an app-name confirmation.
- `assets/check-claims.mjs` - the honesty gate: every visible string in the
  scene must trace to a feature in `inventory.json`. This is what stops a
  confident, well-rendered, completely invented ad.
- `assets/inventory.mjs` - builds `inventory.json` from the product's own
  README, package.json, shortcuts, UI labels, APK strings or web headings,
  each feature with its source. Run it first.
- `assets/actions.schema.json` + `assets/run-actions.mjs` - one take as a
  script of clicks, typing, keys and waits, checked before it is performed.
- `assets/record-take.mjs` - records one take (desktop, web or phone) while
  the script runs, writes `take.json`, and runs the footage gate on it.
  `assets/desk-actions.py` is its desktop part.
- `assets/take-track.mjs` - turns a take's `actions.log` into `track.js`:
  each step on the take's clock, plus the auto camera (push in on clicks,
  pull out for scrolls and rests). The scene draws it with `M.pointer` and
  `M.zoomAt` (references/app-recording.md, section 7).
- `assets/retake-plan.mjs` - turns a failing score into the shots to record
  again (two rounds at most).
- `assets/score-video.mjs` - the hand-over gate: rates the finished MP4
  out of 10 from its own pixels and sound (hook, motion, pacing, frame
  use, edges, variety, beat sync, loudness) and prints timestamped fixes.
  9.0 passes. Text sliced off at the frame edge (edges under 9), one layout
  on repeat (variety under 7) or a blank stretch (half a second or more with
  next to nothing on screen) fails the film however high the rest scores -
  fix the composition; more motion will not lift it. Frame use asks for one big thing to look at, not
  a full frame: empty space around a huge word, one phone or one screen is
  good design. Small things alone in a void are what it marks down - the fix
  is to make one thing big, never to add more small things.
  `--look kinetic` (finish-film passes it for the kinetic film) judges a
  film that must never park: pacing becomes 8-20 cuts per 10s, a ninth
  score counts still frames, and over 25% still or one hold longer than
  0.6s before the end card fails the film like the faults above. Every
  score.json reports `still_frame_share`, `longest_hold_sec` and
  `cuts_per_10s`; only the kinetic look gates on them.

  Never reverse-engineer the scorer. No probe scripts that measure
  screenshots, crops or backdrops against its metrics before a scene
  exists, and no re-reading the kit sources for contracts this file
  already states. Write the scene, render, score, and act on the printed
  fix lines - two rounds at most. A run that spends its steps measuring
  ends with no video.
- `assets/gl-transitions.js` + `references/transitions.md` - a curated set
  of MIT GLSL shader wipes (directional warps, page curls, film burns,
  glitch displaces) driven by `M.glWipe(canvas, name, from, to)`. A
  flourish tier above CSS seams - spend it where the cut itself is the
  statement, never as the default boundary.
- `blocks/INDEX.md` + `blocks/<name>.html` - ready-made pieces of motion:
  lower thirds, transitions, carousels, code on screen, charts and maps,
  hand-drawn titles, effects. Each is a finished scene already on the
  contract, passed by `check-scene.mjs`, and runs offline on
  `assets/gsap.min.js`, plus `assets/fonts.js` when it uses web fonts (both
  saved with the kit, found beside the scene or one folder up, like
  `motion.js`). Open `blocks/INDEX.md`, pick by what the beat
  needs, then either:
  - **use it whole** for a short piece (a title card, a lower third, a
    sting): use_skill with `file: "blocks/<name>.html"` and
    `save: "video/run-<id>/scene.html"`, replace every word and colour with
    the user's, then gate and render it like any scene; or
  - **lift it into a beat** of a longer scene: copy its markup, CSS and
    paused GSAP timeline into the scene, load `gsap.min.js` (and `fonts.js`,
    if the block loads it) next to `motion.js`, and in `seek(t)` set it with
    `tl.time(t - beatStart)` - its
    easing and staggers carry over as they are.
  Every word, name and number in a block is sample text - the film never
  ships any of it. Blocks are 1920x1080 unless INDEX says vertical or
  square; for a 1080x1920 film pick a vertical one or re-lay it out.
- `references/motion-principles.md` - easing, durations, staggers, safe
  areas: what makes frames *feel* right.
- `references/film-grammar.md` - the seam law: how one beat hands off to
  the next (the vector law, carriers, velocity-matched cuts, the
  oversized cursor, no-idle-wobble, stillness-before-climax). Read before
  composing any multi-beat scene - it is what keeps a film feeling like
  one continuous camera move instead of stacked slides.
- `references/design-systems.md` - ~20 named looks (blueprint, neon dark,
  ink wash, halftone comic, editorial serif, brutalist, riso, retro
  platformer, glassmorphism, vaporwave...) each with palette, type and
  motion signature. Restyling one idea across several systems mid-film is
  the signature move for "one idea, many worlds" ads.
- `references/site-tour.md` - filming the REAL product: record a real
  session (scripted cursor, timed beats logged to JSON), push the camera
  into each feature inside a device frame, sync synthesized sfx to the
  moments they really happened.
- `references/app-recording.md` - filming a real DESKTOP app or program
  with computer use: `desktop_windows`/`desktop_focus` to find and raise
  the window (never hand-rolled PowerShell, never relaunch a minimized
  app), live ffmpeg ddagrab recording, driving it one screenshot per
  action, the drawn pointer, and the failures that ruin a capture. Also
  the Android (APK) pass: record on the phone or emulator with adb
  `screenrecord` and drive it with `adb shell input`.
- `references/promo-recipe.md` - the default ad shape: cold open, real
  product push, proof beats, one-idea-many-worlds, stamp close - what to
  build when the request gives no choreography of its own, and how to
  fill its slots for a site, an app/APK, desktop software, a game, a CLI
  or a bare brand.
