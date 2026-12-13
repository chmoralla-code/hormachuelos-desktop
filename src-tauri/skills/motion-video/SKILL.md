---
name: motion-video
description: Load first for any motion video, ad or promo of a site, phone app or desktop app - ready-made templates, captures, score-video and render in one fast path. Also logo reveals, trailers. AI clips: video-direction.
---

# Motion video - videos built in code

To edit footage that already exists (trim, join, captions, reels, sound,
color) use `video-editing` and the skills it links.

The failure mode to avoid is screen-recording a live page: capture drops
frames, comes out the wrong size, and every CSS transition or
`requestAnimationFrame` is timed by the wall clock so a slow machine renders
a different video. The pattern that works is a scene computed purely from a
time value, rendered frame by frame - frame N is the same pixels on any
machine.

## The fast path - a website ad in six commands

Most of a slow run is steps, not rendering: re-opening this skill, reading
kit sources, listing folders, and hand-written probe, capture and render
scripts. The kit already does each of those. For a website, run exactly this
(`$run` = `video/run-<id>`: the run folder the video details name, else a new
one, e.g. `video/run-<date and time>` - never a folder that exists, since
another chat may be filming in it and its brief would swap this film's music),
and write only one file yourself - the scene:

```
1  use_skill {"name": "motion-video", "file": "assets/", "save": "video/"}     the whole kit, one call
   use_skill {"name": "motion-video", "file": "music/<track>"}                  the brief's track
2  node video/inventory.mjs <project or url> --out $run/inventory.json --brand "<site>" --kind web
   node video/make-brief.mjs --run $run --prompt "<the user's whole message>" --inventory $run/inventory.json --kind web
     add --refs <file> for each picture or video the user pasted as the look to copy
3  node video/capture-site.mjs --url <address> --run $run --inventory $run/inventory.json
   (again with --phone --prefix app for the phone view, --find "<words>" for anything else)
4  the BEATS line make-brief printed: node video/detect-beats.mjs video/music/<track> --start <music_start> -o $run/beats.json
   copy the file make-brief printed as TEMPLATE (video/kinetic-promo.html,
   video/story-promo.html, video/site-promo.html, video/darklight-promo.html,
   or video/library-film.html
   for the user's own design - the brief's "look"; with version v2 it is the
   same name ending -v2.html) to
   $run/scene.html and fill its FILM block only - never another template,
   never a scene of your own; its layouts are listed at the top of the file:
   the shots (layout + a picture from $run/shots/ + the site's own words),
   the palette from the site, beats = beats_sec and drop = drop_sec from
   that beats.json as they stand: --start puts them on the film's clock
   (the brief's music_start; finish-film plays the song from there too),
   and a built-in track starts on its first hit, so the film's first frame
   is a downbeat and every cut snaps to a beat. On the drop a cut, a riser
   and a hit land, and the music dips for half a second before it (a
   "breath" cue); null means the drop falls outside the film
   (shots/manifest.json lists each picture and the words it was found by)
5  node video/finish-film.mjs --run $run --draft        then watch_video the draft
6  node video/finish-film.mjs --run $run                gates, mix, render, score, report
```

Add `--fps 60` to step 6 for smoother motion (screen tours, fast whips) at
1080p; 4K stays at 30.

- `capture-site.mjs` loads the page, presses the visitor's way past gates
  ("Got it", "Close", cookie "Reject" - never "Accept"), hides chat bubbles
  and other floaters, and writes the hero, the full page and one crop per
  feature, found by the feature's own words. A phrase not on the page is
  listed as missing, never guessed. Never write your own capture or probe
  script for a site - if a crop is wrong, pass a better `--find` phrase.
- `site-promo.html` is a finished film with the content left out: eight
  layouts (hook, browser, scroll, card, phone, stat, marquee, cta), the cuts
  snapped to the beat, sound cues on every cut, big words shrunk to fit and
  pictures sized so the frame edge never slices one. Rebuilt from the same
  shots, a 10/10 film scored 9.9 vertical and 9.3 landscape with no other
  code. Change layouts every shot; write custom scene code only for a beat
  no layout can carry. Give it one shot per ~2 seconds (ten for a 20s film):
  seven shots in 20s held 3s each and scored 7.6 on pacing; ten scored 9.2.
  Open on the shot that moves most (a phone sliding in), not a still number.
  Extras, all optional: `badge: { big, caption }` on a card or phone pops a
  price over the picture; `fan: [img, img]` on a phone fans two more screens
  out behind it; every shot gets its own colour wash (`wash`, or
  `palette.washes`) and huge drifting ghost words (`ghost`, else the brand;
  `ghost: false` for none); the cta shows the brand big (`brand: false` drops it).
- Two versions of every template. v1 templates are the originals on their
  own grounds (dark, paper, washes). The v2 template is the same file with
  `-v2` before `.html`: the same layouts and FILM fields on a pure white
  ground, every colour, shadow, glow and texture retuned to read on white.
  make-brief picks v2 when the user asks for white or light (or
  `--set version=v2`), else v1; finish-film checks the scene against the
  version the brief names.
- Three looks, one per film:
  - `site-promo.html` - the product tour: screens and crops in frames and
    on plates, dense and fast, colour washes and ghost words behind. For a
    feature-rich site or app shown off as it is.
  - `story-promo.html` - the story ad: one idea per shot, big, with room
    around it - a sentence arriving word by word on warm paper under window
    light, a dark "turn", the brand on its colour, the screen in a phone,
    one crop with a highlighter, a ticked list, a dark close. Tell it as a
    story: the problem, the turn, the product as the answer, the proof, the
    brand. Pick it when the product solves one clear pain, or the user asks
    for something premium, calm or story-led. Same FILM idea, same gates;
    its layouts are listed at the top of the file. Scored 9.8 on a phone
    app's own screens with no other code (Oct 19).
  - `kinetic-promo.html` - the launch film: fast and dark, on the beat. Huge
    words slam in one beat at a time (some as a dot-matrix sign), the
    address types into a glass bar, screens fly through 3D, fan out, and a
    wall of them rushes past; a big number; the brand closes. One shot per
    ~1.2s (sixteen for 20s). Pick it for a launch, a site or a tool with
    punchy short lines. Scored 9.8 on a website's own captures (Oct 19).
    Showreel blocks: `cutout` (a product photo, its backdrop taken away,
    over rows of its name), `stat` with `flap: true` (a split-flap board),
    `reel` (a grid of playing clips, e.g. earlier films), `compose` (a reply
    box typing a request, a pointer clicking send; when the cut after it is
    the drop, the press lands on the drop) and `in: "circle"` on any shot (a
    circle wipe instead of a cut). Film blocks: `strike` ("No <thing>.",
    struck out), `graph` (a line drawing itself through the product's own
    figures), `progress` (a line rendering itself as a bar runs to done),
    `chain` (steps the camera hops between), `notes` (notes typed into a
    panel and ticked), `hero` (the name in solid 3D under a moving light),
    `fly` (the camera flies through words in depth), `rewind` (the film
    so far, backwards, in a tilting window) and `window` (the product's
    screen or clip seen through the letters of one word, then the camera
    pushes into the word until the screen fills the frame; needs `img`);
    fields at the top of the file. `tilt`, `window` and `fan` stand their
    screens in a device (or a wall or ring) picked from `FILM.seed`; a
    shot's `device` names one.
  - The kinetic film (look `film`) - the same `kinetic-promo.html` with
    `pace: "film"` in its FILM block: faster, and never parked. Every cut is
    a whip pan (across, then up, then back, then down) or, out of a word
    with a hole in a letter (o, a, e, R), a zoom through that hole into the
    next shot; each new phrase flips the ground (dark, the ink, the accent);
    every shot keeps a slow push and drift; the render adds motion blur.
    One shot per ~0.8s (twenty-five for 20s), mostly one-word `word` shots.
    It is scored as a kinetic film: 8-20 cuts per 10s instead of the
    promo's 0.6-2.2s shots, under 25% still frames, and no hold over 0.6s
    before the end card. Picked by "kinetic film", "whip pans", "motion
    blur" or "never still"; make-brief's TEMPLATE line reminds you of the
    pace line, and finish-film refuses the scene without it.
  - `darklight-promo.html` - dark to light: a dark wall of floating windows
    brings each feature forward in turn (the caption always names the one in
    focus), a glowing ring, a flash into soft lavender, each feature on its
    own card (and a stat shot when it has a price or number), the app, a calm
    close. FILM is a list of features, not shots - the plan, the cuts on the
    beat and the sound come from the length. The look picker's "Dark to
    light" and any request for "dark to light" use it.
  - Transitions on every look: `FILM.cut` (one name, or a list used cut by
    cut) or a shot's `cut` crosses a cut with a panel - `"wipe"` (the accent
    sweeps across), `"flash"` (it flares) or `"iris"` (a circle closes and
    opens on the new shot); `"cut"` keeps it plain. Left out, each look cuts
    as before. Darklight takes `FILM.cut` in its light half only;
    library-film keeps its own `style.cut`. A name it does not know fails the
    scene gate.
  - The brief picks the look, not you: kinetic by default, story for a
    phone app, or whatever the user's words ask for ("story ad", "calm",
    "launch", "kinetic film", "product tour", "dark to light"). To change it, `make-brief.mjs --set
    look=story|kinetic|film|tour|darklight`, then copy the TEMPLATE it prints.
    "4K" in the request (or `--set resolution=4k`) doubles every side of the
    shape: set FILM's width and height to the brief's size (finish-film
    refuses any other size - the template lays out at FILM's size, so a
    1080p FILM in a 4K film fills only its top-left quarter). Set FILM's
    `end:` to the brief's length too: the render stops at the brief's
    length, so a longer `end` cuts off the end card (finish-film refuses it).
    finish-film refuses a scene that is not that template with only its
    FILM block changed, and the app will not let a video run end without a
    passing finish-film.
  - Speed: every template reads `speed:` in its FILM block (1 is the pace it
    was written at; the brief defaults to 1.25, because 1 reads slow). A
    number speeds up everything; `{ text, elements, transitions, typing }`
    sets each part on its own (0.5 to 3). The brief takes it from the words
    ("2x faster", "much faster") or `--set speed=2` /
    `--set speed=text=1,elements=1.5,transitions=2,typing=1.25`. The TEMPLATE
    line names the speed and the shot length to use instead of the per-look
    numbers above: base shot / elements speed (2x is twice the shots),
    never under 0.5s.
    finish-film refuses a FILM whose speed is not the brief's, and the score
    widens its shot bands by the same square root.
  - The user's own design: pictures or videos they pasted as the look to
    copy (`--refs`; the message's "[Attached files]" lines count too), or a
    message that describes the design in detail (colours, type,
    transitions, scene by scene). Then the brief's look is "reference" or
    "custom" and TEMPLATE is `video/library-film.html`, the scene library -
    look at every reference first, then fill its FILM block like any
    template. `FILM.style` carries their design (ground, paper, accent and
    ink colours; type condensed|grotesk|serif|mono; words
    rise|slam|streak|type; cut wipe|slide|zoom|iris|flash|cut or a list;
    texture none|grid|dots|truchet|rays|halftone|scan; hud), and each shot
    is one scene from the library: title, product (a real screen with a
    cursor that clicks), device (the screen on a real 3D laptop, or a phone
    for a tall capture), gallery (two to four screens floating in 3D depth),
    split, stat, trio, terminal, price, end. Its rules
    are at the top of the file: open on what the product is, one new thing
    per shot, a real product shot, close on the brand, cta and address.
    `check-scene.mjs` fails a story that breaks them, and
    `review-scene.mjs scene.html --duration S --grid story` draws the
    storyboard (one frame per shot) - read it as the story before any
    render. Screenshots the user calls their own app's screens are shots
    for a template, not a design. `--set look=custom` or `reference`
    without that is refused.
  - A look the user picked in the app's Improve picker names one of the
    bundled reference looks (`looks/glow-launch.jpg`, `bold-editorial`,
    `dark-showcase`, `graphic-poster`, `soft-3d`, `red-glow`,
    `dark-to-light` - frames of a reference video each, in order). Open it with use_skill (`file: "looks/<id>.jpg"`
    saves it into the project), view it, and pass the saved path as
    `--refs`: it is the user's chosen design. Copy its style, never its
    words, logos or brands. `dark-to-light` has its own template: make-brief
    turns that reference into look `darklight` and prints its TEMPLATE -
    fill it like the others, never a scene of your own.
  - Eighteen more designs sit on the same shelf - `looks/chrome-future.jpg`,
    `type-ring-poster`, `word-palette`, `morph-ui`, `engraved-tessellation`,
    `silhouette-calm`, `animator-notes`, `beat-cut-reel`, `halftone-pitch`,
    `paper-story`, `cursor-team`, `orbit-swarm`, `retro-desktop`,
    `highlighter-type`, `ember-cards`, `sketch-explainer`, `gallery-morph`,
    `studio-preview-reel`. Same rule as the seven above: eight frames each,
    opened with use_skill, viewed, then passed as `--refs`. Each card in the
    picker carries its own blurb - use that, and pick the one whose movement
    fits the product:
    - loud technical launch: `chrome-future`, `type-ring-poster`,
      `beat-cut-reel`, `orbit-swarm`
    - software and app UI: `morph-ui`, `gallery-morph`, `cursor-team`,
      `studio-preview-reel`
    - a product pitch with a mascot or price cards: `halftone-pitch`,
      `highlighter-type`
    - social or creator growth, numbers rolling up: `ember-cards`
    - teaching or explaining: `sketch-explainer`, `paper-story`,
      `animator-notes`
    - type and colour: `word-palette`; crafted or print feel:
      `engraved-tessellation`; playful nostalgia: `retro-desktop`; quiet and
      emotional: `silhouette-calm`
    Wherever a sheet shows "YOUR BRAND", "yourapp.com", "YOUR NAME" or a
    plain placeholder mark, that is the slot for the user's own product, name
    and logo.
    These eighteen are style references only: make-brief sets look
    `reference` for them and TEMPLATE is `video/library-film.html`, styled
    to the sheet through `FILM.style`. Copy the design, never any words you
    can read in the frames, and never name a company from a sheet - the film
    is about the user's product.
  - A website's fresh take IS the capture-site pass: fresh captures of the
    live site, filled into the template. Do not script a screen recording
    for a website ad - that path is for showing software being used.
- `finish-film.mjs` runs the scene gate, the claims gate, beats, the sound
  mix, the render, the level check (H.264 at Level 5.2 or lower, so a 4K
  film plays on phones, TVs and browsers), the size check (under 1 GB), the
  hardware decode check (the film plays on this PC's own video decoder,
  skipped when the PC has none for that size), the brief check, the score
  and the report, and stops at
  the first gate that refuses with that gate's own words. Its last line,
  `NEXT STEP (<gate>): ...`, is the one fix to make first, with the shot and
  the FILM entry it falls in (`FILM.shots[3]`) - also kept in
  `$run/next-step.json`. Make exactly that change and run it again - two
  score rounds at most.
- This skill's text does not change during a run: open it once. Open a
  reference only when a step needs it; never read the kit's `.mjs` sources -
  every flag you need is in this file, or one `find` away (below).

An APK goes the same way with `capture-apk.mjs` in place of step 3 (screens
and cards found by their words over adb - `references/recipe-apk.md`). An
installed app whose source is not on this PC: capture its screens first,
then `node video/inventory.mjs $run/shots --out $run/inventory.json --brand "<app>" --kind apk`
builds the inventory from the words those screens showed.
Desktop software goes the same way with `capture-desktop.mjs` in place of
step 3: `desktop_focus` the program (`maximize: true`), then
`node video/capture-desktop.mjs --window "<title>" --run $run --name main --find "<words>"`
writes the window and one crop per panel, found by the program's own control
names through UI Automation (`--click "<exact name>"` opens a tab or page
first; `shots/<name>.words.json` lists every name it can find). Fill
`site-promo.html` the same way (`browser` and `card` layouts carry a window
well) and finish with `finish-film.mjs`. Record a live take
(`references/recipe-desktop.md`) only when the film must show the program
being used - typing, dragging, a result appearing.

## The scene contract

One HTML file owns the whole frame and exposes two globals:

```html
<script>
window.ready = (async () => {
  await document.fonts.ready;   // fonts, images, anything async
  build();                      // create the DOM/canvas once
})();

window.seek = (t) => {          // t in seconds: set the ENTIRE frame
  title.style.opacity = M.prog(t, 0, 0.5);
  hero.style.transform = `translateX(${M.tween(t, 0.5, 1.5, -80, 0)}px)`;
  draw(t);                      // canvas scenes draw from t the same way
};
</script>
```

`seek(t)` must make the frame correct for any t called once - deterministic,
no state carried between calls. `setTimeout`, `setInterval`,
`requestAnimationFrame` and `Date.now()` may not drive the visible result
(they may still run for a live preview, but `seek` alone decides what frame
t looks like). Canvas or DOM + CSS transforms both work.

## What's in the kit

Save the whole kit in one call - `{"name": "motion-video", "file":
"assets/", "save": "video/"}` - or one file with its own path (e.g.
`"file": "assets/motion.js"`); either writes the files whole and returns
their paths. Never retype a kit file with
`write_file`: it is hundreds of lines, and a hand copy drifts. Never edit a kit
tool either: before each kit command the app puts `video/` back to its own
copy, so a changed mixer or gate is undone - fix the scene's FILM block. Look at
every still, contact sheet and frame with `view_image` (`watch_video` for an
MP4) - `take_screenshot` and `browser_open` render web pages, not image
files, and pointed at a PNG they fail or show nothing.

Look a piece up instead of reading for it: `use_skill {"name":
"motion-video", "find": "<words>"}` answers with the one kit function
(`M.backdrops`), template or layout (`kinetic-promo`, `fan`), block
(`carousel`), kit tool (`check-scene.mjs`) or section of this file you name -
its signature, fields and how to use it - and `"find": ""` lists every
piece in one line each, your own saved blocks too. The whole catalogue, one
bullet per kit file, is `references/kit.md`.

### Your own blocks - a beat kept for every later film

When a film has a beat worth using again - a title move, a transition, a
chart - and the user asks to keep it (or says yes when you offer, once, after
the film is done), make it a block: the one shot in its own scene file on the
contract, its words left as sample text, then

```
node video/save-block.mjs video/run-<id>/block.html --name split-title --about "A title split in two by a wipe, for a chapter card" --duration 4
```

It refuses a block that loads from the network, inlines a font or uses files
a later film will not have, runs the scene gate on it and draws a contact
sheet. Show the user that sheet with `view_image`, then keep it with
`use_skill {"name": "motion-video", "save_block": "<the folder it printed>"}`
- the app asks the user first. A kept block sits on the last shelf of
blocks/INDEX.md, opens with `"file": "blocks/<name>.html"` like a built-in
one and comes up in `find`; `"remove_block": "<name>"` lets one go. Never
keep a block unasked, and never stop a film to offer one.

## Software on this PC - record it, never pretend

When the product is a program running on this PC (desktop software, a
native app, a game, a CLI), the ad films it LIVE with computer use. This is
the single most important rule in this skill, because it is the one that
gets ignored. "Make it cooler", "remake it", "build it from scratch" and "it
looked bad" are all requests for a better film of the REAL product: a fresh
recording, sharper camera work, better sound. None of them means redrawing
the app's screens in HTML or canvas - that is a mock-up of a product the
user already has, and it is the one thing this skill never ships:

**Never find, raise, move or inspect a window with a shell command.** No
`Get-Process`, no `Get-CimInstance Win32_Process`, no `PrintWindow`, no
`SetWindowPos`, no `taskkill`, no `GetWindowRect`, no reading `.manifest`
to work out an "integrity level". The app already has computer use, and a
window is two tools away (`capture-desktop.mjs` is the kit's reader for a
window you have already raised - it never finds, raises or moves one, and it
refuses a window that is minimized or covered):

```
desktop_windows                      -> every window: title, app, x/y/w/h,
                                        minimized, maximized, focused, covered
desktop_focus {"window": "<app>", "maximize": true}
take_screenshot {"target": "screen"}
```

`desktop_focus` restores a minimized window (`ShowWindow SW_RESTORE`) and
raises it. That is the whole job. If you find yourself writing PowerShell
to reach a window, stop - you have taken the path this paragraph exists to
prevent.

Read `references/app-recording.md` for the full pass: the recording
command, driving the app, the pointer, and what each capture failure means.
Its "Gates a recording must pass" list is pass/fail - record with ddagrab, never a killed capture, one final encode, about -14 LUFS, no app
error on screen, no beat frozen past ~2s, nothing personal in frame, no
speed ramps. Editing cannot rescue a take that fails one: record it again.
Launch fails with `os error 740`? The app demands admin - film a non-admin
copy (see the reference), never an old recording from an earlier run. The
`desktop_launch` result says so in those words, and says what to do next;
read it and take that step rather than retrying the launch.

### When the window will not cooperate

Work down this ladder and **stop at the first rung that works**. Do not
skip ahead, and do not improvise a shell script at any rung:

1. **Not visible? `desktop_windows`.** It may be minimized, on another
   screen, or behind a wrapper/helper window. Pick by app and by the
   largest area that is not the software's own frame. Each row says
   `minimized`, `focused` and `covered_by_other` - a window that is up but
   `covered_by_other: true` will be filmed as whatever is on top of it, so
   that one is not settled yet.
2. **Minimized or behind? `desktop_focus` with `maximize: true`.** Its
   result reports `covered_by_other` again: `false` there is the
   confirmation that a look will show the app. If it is still `true`,
   something is over the middle of it - minimize that, or film a screen the
   user is not working on. Then `take_screenshot` and actually read it -
   "visible" can still mean "behind something".
3. **Focus says "Windows refused to restore that window"?** The app runs
   as administrator and this software does not - Windows will not let any
   tool touch it. Go straight to rung 5 and ask; nothing on rungs 3-4 can
   work. **Focus refuses for another reason** (no foreground)? `desktop_launch`
   with the same target - it brings the existing window forward rather than
   starting a second copy. Look again.
4. **Two copies running and fighting?** `desktop_launch` still owns the
   decision - do not `taskkill` the user's app; you would destroy the very
   state the ad is meant to show.
5. **Still nothing usable?** Stop and ask the user to open the app and get
   it to the screen you want filmed. One question beats five minutes of
   guessing.

Say what you saw at each rung ("minimized: true", "covered_by_other: true")
instead of narrating a theory about permissions. A capture you did not
take is not a limitation of the tool; it is a step that has not been run.

## The gates - four checks that refuse bad work

These are scripts, not advice. Each exits non-zero, so a run that ignores one
cannot claim it finished. Run them in this order; each one is cheap and each
one has caught a real, shipped defect.

| Gate | Command | Refuses |
|---|---|---|
| Footage | `node check-take.mjs take.mp4 --run video/run-<id> --app "<the product>"` | an old take, a take that never finalized, a frozen or black stretch, near-silent audio, an unconfirmed app |
| Scene | `node check-scene.mjs scene.html --duration S [--brand "<name>"]` | a non-deterministic `seek`, dead air, a scene longer than 60s, words cut off by the frame edge; on a library film also a title said twice or nearly twice, a product shot held under 1.2s, a picture under 10% of the frame, an end card with no cta or address |
| Claims | `node check-claims.mjs scene.html --inventory inventory.json` | any card or caption the product does not actually back |
| Score | `node score-video.mjs promo.mp4 --require 9 [--look kinetic]` | anything under 9.0 - exit 2, with the seconds to fix; for the kinetic film also a hold over 0.6s or over 25% still frames |

**One run, one folder.** Every run writes into a fresh `video/run-<id>/`:
the inventory, the script, the take, the scene, the render. `render-video.mjs
--run <that folder>` refuses a scene from anywhere else, so "never reuse an
old recording" is a property of the tool rather than a rule to remember. A
shared asset (the app's icon, a logo) is the one case for `--allow-outside`.

**The inventory comes first.** `inventory.json` lists the product's real
features - name, the UI label, a quote of its own copy, and a source
(`file:line` or a screenshot). The claims gate has nothing to check against
without it, and the shot list is built from its entries rather than from
memory. Three features minimum, each with a source.

## The pipeline - pick the recipe, fill the slots, run the gates

Any product - desktop software, a phone app, a website - is filmed the same
way. Pick the recipe for its kind and follow its order:

- `references/recipe-desktop.md` - a program on this PC.
- `references/recipe-apk.md` - an Android app, over adb.
- `references/recipe-web.md` - a site, recorded in the browser.

The order in every recipe: a new `video/run-<id>/` folder; the inventory;
the brief (below); the script (`actions.json`), checked with `run-actions.mjs --dry`; the take,
recorded by `record-take.mjs`, which runs the footage gate itself; the
scene; `check-claims.mjs`; the render; `score-video.mjs --require 9`; and,
below 9, `retake-plan.mjs` for the shots the score names, at most two rounds.

### The brief - the user's words, kept; the gaps, filled

Never rewrite the user's request. Read it into a brief instead:

`node make-brief.mjs --run video/run-<id> --prompt "<the user's message, verbatim>" --inventory video/run-<id>/inventory.json --kind <desktop|apk|web>`

- Every slot the user filled (length, shape, music, sound effects,
  voiceover, features, a fresh take) is kept exactly, marked "From you".
- Every empty slot gets the preset default or the inventory's features,
  marked "Filled by default". Nothing is invented: features come only from
  the inventory.
- Paste the table it prints into your reply, so the user sees what was
  chosen for them, and **keep working** - do not wait for approval.
- `QUESTIONS:` lists at most two questions, only for what cannot be guessed
  safely (which product, what kind, and the shape when nothing hints at it).
  If it says `none`, ask nothing. Otherwise pass them to `ask_user` as they
  are - each has a recommended option. Skip means: keep the default.
- Answers and later corrections ("make it 15s") go back in with
  `--set slot=value` (`shape`, `resolution`, `duration`, `speed`, `music`, `sfx`, `voice`, `narrator`,
  `product`, `kind`, `look`). They count as the user's own and outlive re-runs.
- After rendering, `node check-brief.mjs <film>.mp4 --brief video/run-<id>/brief.json`
  must pass before the score: right shape, about the right length, sound
  when the brief has it, and a recorded, mixed voiceover when it asks for one.
- **The answer ends with the measured report**, every detail passed or
  failed: `node report-brief.mjs --run video/run-<id>`. Paste its list as it
  is. A detail it shows as "not checked" was not measured - say so; never
  mark it passed. A prompt with a "Video details (each one is checked...)"
  block came from the chatbox's Improve button: each line there is one of
  these checks, so the report answers it line by line.

The `done` gate is in the app, not in this text: a run that rendered a film
and never scored it is sent back before it can finish. A film below 9 that is
handed over says so, with its measured score.

## The footage gate - look before you build

The ad can only be as good as the capture, and a bad capture cannot be fixed
in the scene. So after every recording, before any scene work, do this and
say the answers out loud:

1. `watch_video` the take (or read three frames: first, middle, last).
2. **Name the app in frame.** The window title must be the product being
   advertised. If it shows a different program, a helper window, a desktop,
   or the taskbar with the product hidden behind something - the take is
   wrong. Record again.
3. **Look for a failure state.** An error dialog, a red toast, "not found",
   a login gate, a splash, a blank or black frame: that frame may not appear
   in the film. Dismiss it, get the app to the state the ad is about, and
   record that.
4. **Look for other people's windows.** Other apps, a chat panel, an editor
   or a file manager in the background all say "screen recording", not
   "ad". Maximise the product or crop to its own rectangle.
5. **Check the audio is real.** If the take carries sound, its mean volume
   must be well above silence; a near-silent track (peak under about -30 dB)
   is a broken mix, not a quiet one.

Only then build the scene. Building around a capture that shows the wrong app
or an error dialog is the most expensive mistake in this skill: the render
succeeds, the score can even pass, and the ad still misrepresents the product.

## Showing a real website or app

When the request is to record, walk through, demo or advertise a site or app
that already exists - "make an ad of my website", "walk through this page" -
the scene must contain the REAL product. Never rebuild the client's UI as a
CSS/HTML mockup inside the scene: a fabricated site with invented screens,
prices, stats and order numbers is the worst possible ad. Read
`references/site-tour.md` for the full recording→camera→sound pass.

- **Capture the real thing.** Load the live URL (or run the project's own
  dev server when the source is in the workspace) in the browser. Record the
  session or take per-beat screenshots; a `fullPage` PNG translated with
  `translateY` inside a device frame in `seek(t)` plays as a scroll of the
  actual site - real pixels, still fully deterministic.
- **Get past the gates first.** Splash screens, onboarding redirects,
  announcement modals and cookie banners sit between you and the page. Click
  through them like a visitor (dismiss buttons), or set the site's own
  dismissal flag (e.g. a `localStorage` key) before navigating. Check the
  captured output - if it still shows a gate, fix the capture, do not work
  around it by drawing your own version.
- **Every claim comes from the real product.** Headlines, prices, stats,
  feature names, the brand name and its colours: take them from the site's
  own copy and screenshots. If the site does not say it, the video does not
  say it.
- **If the real thing cannot be captured** - login wall you cannot pass,
  site down, account suspended - tell the user and ask how to proceed.
  Do not silently substitute a fabricated stand-in.

## When the request carries no choreography

"Make me a motion video for this website / app / APK / software" names a
subject, not a structure. The default is `references/promo-recipe.md`:
cold open, real product push, proof, one idea restyled across design
systems, stamp close. Fill its slots with what the subject actually is -
real captures, real copy, real claims - rather than inventing an arc; the
recipe's subject table maps website, desktop software, APK/mobile app,
game, CLI and bare brand onto the same shape. Anything the user did
specify (a feature, a mood, a duration) overrides the matching slot; the
rest of the recipe stands.

## Workflow

0. **Real product first, if there is one.** When the subject is a site, app,
   game or program that already exists, the footage comes BEFORE the scene -
   there is nothing to design until you have seen the real thing. For
   software on this PC: `desktop_windows` -> `desktop_focus` ->
   `take_screenshot` -> record with ffmpeg (`draw_mouse=0`) -> `watch_video`
   the take. For a
   website: load the real URL and capture it (`references/site-tour.md`).
   If the product cannot be captured, say so and ask - never build a
   look-alike and never fall back to shell commands to reach the window.
   **Then pass "The footage gate" below before touching the scene.** Only a
   video with no existing product to film (a logo reveal, a pure
   kinetic-type piece) skips this step.
1. **Write the beat sheet first.** A table of what is on screen at which
   times - one idea per beat, each with an in-time and an out-time. A beat
   that takes two lines to describe is two beats.
2. **Build `scene.html` to the contract** above - fastest from
   `assets/scene-starter.html` + `motion.js`. Open
   `references/motion-principles.md` for easing, durations, staggers and
   safe areas, and `references/design-systems.md` when a beat needs a
   distinct look.
3. **Fetch the tools into a `video/` folder.** Work in `video/` inside the
   project, never its root: save the kit files there, give it its own
   `package.json` (`npm init -y` inside `video/`) and only then
   `npm i playwright-core` there. Without its own package.json, npm walks
   up and adds the package to whatever package.json sits above - the
   client's app, or their home folder. Check the tools once (see
   Requirements) before the first render.
4. **Check the scene before rendering anything:**
   `node check-scene.mjs scene.html --duration 23 --width 1080 --height 1920`
   It lints the contract, proves `seek(t)` is deterministic, and flags
   dead-air spans where nothing moves - FAIL means fix the scene, not
   render around it.
5. **Render key beats as stills first** - far cheaper than a full render:
   `node render-video.mjs scene.html --stills 0,4.5,9 --width 1080 --height 1920`
   then look at every PNG in `stills/` with `view_image` on its path - never
   `take_screenshot`, which renders a web page and shows nothing for a file.
   Then run `review-scene.mjs` for the whole-film contact
   sheet - `review/contact.png` shows every beat in one image; fix the
   weakest cell and re-shoot until each beat reads right.
6. **Sound** - music comes from the user (see "Music" below): write
   `window.SFX` cues in the scene, then
   `node mix-audio.mjs --len 23 --music track.mp3 --music-start 0 --cues-from scene.html --out mix.wav`.
   `track.mp3` is the user's own music. With music,
   run `node detect-beats.mjs track.mp3 --start <the --music-start> -o beats.json` FIRST and snap
   every wipe, stamp, slam and style-change to `beats_sec` - an arbitrary
   timestamp reads as amateur where the same wipe on a beat reads as
   intentional. `reliable: false` means the track is unmetered: pace by
   its `energy` curve and never hard-cut to the imposed grid.
7. **Render the MP4:**
   `node render-video.mjs scene.html --out promo.mp4 --width 1080 --height 1920 --duration 23 --fps 30 --audio mix.wav`
   The renderer verifies the file itself: `verify promo.mp4: ok` is the
   bar. If it prints FAILED, fix and re-render - never hand over an
   unverified file.
8. **Watch it** with `watch_video` - the Video section of `visual-qa`
   lists what to look for. A render nobody watched is not done.
9. **Score it** - not optional for an ad:
   `node score-video.mjs promo.mp4 --beats beats.json [--vertical]`
   (a beats.json made with --start is on the film's clock; `--vertical` for
   phone/social ads). Below 9.0, every `fix` line names the seconds to
   rework: fix those beats in the scene, re-render, score again. Up to
   two rounds; if it still sits below 9, hand it over with the score and
   the remaining fix lines - never claim a score you did not measure.
   The score judges energy and craft from the pixels; it cannot judge
   honesty or taste, so the real-product and real-claims rules still
   come first - never fake a screen to raise a number.
   **An ad is not finished until the score is in the summary.** Write the
   measured figure ("score 8.2/10, fixes: 0:04 cut is late, 0:12 audio
   dips") - never "looks good". A film below 9 that was handed over anyway
   says so, with the remaining fix lines. A silent or near-silent soundtrack
   is a sound defect, not a style choice.

## Music - a built-in track by default

Every ad has a music bed. The user's own music always wins: if they name or
attach a track, use that. Otherwise use the brief's music slot - do not ask,
do not ship silence. `make-brief.mjs` fills it with the house track,
`geometric-motion.mp3`, for any film up to 44s; a longer film gets one of the
three 90s tracks at random, because the house track would end before the film:

| File | Feel | Tempo | Length |
|---|---|---|---|
| `music/geometric-motion.mp3` | motion-graphics bed - the default | ~108 BPM, loose grid | 45s |
| `music/boom-bap-90s.mp3` | 90s boom-bap, laid back, head-nod groove | ~81 BPM, steady grid | 90s |
| `music/beatbox-remix.mp3` | beatbox remix, punchier and busier | ~96 BPM, loose grid | 90s |
| `music/mic-check-freestyle.mp3` | modern freestyle rap beat, hard drums | ~89 BPM, loose grid | 90s |
| `music/funk-parade.mp3` | upbeat funk - only when the user picks it | ~112 BPM, loose grid | 68s |
| `music/jingle-funk.mp3` | upbeat funk for commercials - only when picked | ~112 BPM, loose grid | 66s |
| `music/strut-funk.mp3` | upbeat funk - only when picked | ~118 BPM, loose grid | 109s |
| `music/groovy-energetic.mp3` | groovy, energetic funk - only when picked | ~123 BPM, loose grid | 178s |

Save the brief's track with `use_skill` + `file` (`music/<track>`) - it is
written into `video/music/` and the result gives its path - then:

```
node detect-beats.mjs video/music/<track> --start <music_start> -o beats.json
node mix-audio.mjs --len 23 --music video/music/<track> --music-start <music_start> --cues-from scene.html --out mix.wav
```

- Every built-in track is played from its first hit, never from 0: the
  brief fills music_start from make-brief's TRACK_START (geometric-motion
  6.48s after its soft build, jingle-funk 11.09s past its jingle and the
  quiet bars, funk-parade 4.73s, beatbox-remix 1.88s, groovy-energetic
  1.08s, strut-funk 0.71s, boom-bap 0.08s, mic-check 0.02s). The film's
  first frame is then the song's first downbeat, the intro transition lands
  on it, and the mixer only de-clicks the start (no fade-in) so the hit is
  heard. The tracks run the table's length less that start; the mixer
  fades every bed out itself.
- A film longer than ~85s, or a request for original or different music:
  compose one with `make-bed.mjs` instead - `node make-bed.mjs --len 23
  --mood drive --out bed.wav` (`calm`, `drive` or `hype`; `--key` and
  `--seed` vary it). Its first bar is an intro and its last an outro.
- The bed is mixed through `mix-audio.mjs`, which normalises it and refuses
  a near-silent one. The finished MP4 must be stereo with the music audible
  under the effects: `watch_video` says "with sound", and a bed you cannot
  hear in the mix is a failed take, not a detail.
- Say in the summary which track the video uses (built-in, composed, or
  the user's own), so they can ask for another or bring their own.

## Voiceover - lines in the shots, recorded by the kit

Only when the user asks for a voice (the brief's voice slot is yes). Never
record or mix a voice by hand - finish-film does it, and check-brief fails a
voiced brief whose film has no mixed voice.

- `--set voice=yes --set narrator=male` (en-US-AndrewNeural, the default) or
  `narrator=female` (en-US-AriaNeural); any edge-tts voice name works too.
  "female voiceover" in the request sets it from the words.
- Write the lines into the FILM block: a `vo: "..."` on each shot the voice
  speaks over (darklight: on a card or phone item, `turnVo`, `close.vo`).
  A line starts just after its shot's cut and runs until the next vo line,
  so leave shots between lines silent when a line needs room. About 2 words
  per second of room; say only what the product really does.
- finish-film runs `make-voice.mjs`: it reads each line at the brief's
  speed (a faster film reads a little faster, never past +20%) and **stops
  with the words to cut** when a line is longer than its room. Shorten that
  line and run finish-film again - never speed the voice up instead.
- The voice is captioned: make-voice writes each word's spoken time to
  `vo.json` and to `vo.js` beside the scene, and every template shows the
  line in groups of up to four words, each word lighting in the accent as
  it is said (`M.captions`). Without `vo.js` the words are spread evenly.
  `captions: false` in the FILM block turns them off.
- `mix-audio.mjs --voice vo.wav` dips the music about 5 dB and the effects
  about 3 dB while the voice speaks, then levels the mix toward -14 LUFS. Its log
  is not a measurement of the film: score-video measures that.
- edge-tts needs the internet and Python with the edge-tts package
  (`pip install edge-tts`; `MOTION_PYTHON` names another Python). If it
  cannot be reached, tell the user the film has no voice yet - never ship a
  voiced brief without one.

## Presets

| Destination | Width | Height | FPS | Duration |
|---|---|---|---|---|
| TikTok / Reels / Shorts | 1080 | 1920 | 30 | 15-30s ad, 5-10s logo reveal |
| YouTube / landscape | 1920 | 1080 | 30 | 15-30s explainer, up to ~60s demo |
| Feed square | 1080 | 1080 | 30 | 6-15s |

Shorter is better: 5-10s for a logo reveal, 15-30s for an ad or explainer,
up to ~60s for a product demo. Cut the beat sheet before padding the
timeline.

## Requirements - check the tools once

The renderer finds its own tools, so check once before the first render and
say plainly what is missing. Never install anything without the user's yes.

- **A Chromium to draw frames** - the scripts find Chrome, then Edge
  (built into every Windows 10/11), so there is nothing to install.
  `--chrome <path>` or the `CHROME_PATH` env var overrides. "No Chrome or
  Edge found" means pass `--chrome`. Edge WebView2 does not work as a
  browser - never point `--chrome` at msedgewebview2.exe.
- **Node** - needed to run the renderer; it is there whenever the app's own
  helpers work. If `node` is not found, tell the user rather than guessing.
- **ffmpeg** - the one real gap. Every kit script searches PATH and the
  usual install spots (winget/scoop on Windows, Homebrew on macOS,
  /usr/bin and snap on Linux), so a PC that can already watch videos needs
  nothing. When it is missing, say so in one line and ask: "Making a video
  needs the free ffmpeg tool - may I install it?" Install only after they
  say yes - Windows: `winget install --id Gyan.FFmpeg -e --accept-source-agreements`;
  macOS: `brew install ffmpeg`; Linux: `sudo apt install ffmpeg` (or the
  distro's package) - then run the render again.
- `page error:` lines on stderr are bugs in the scene's JS - fix the
  scene, not the renderer.
- Frame correct at t=5 but wrong at t=5.001: `seek` reads the wall clock
  or accumulates state. Make it a pure function of t.

## Trailers for things already built

The same contract turns a `threejs-3d` or `game-2d` scene into a trailer:
wrap the existing scene so `seek(t)` positions the camera and actors from t
instead of from input or a clock, then render the flythrough.
