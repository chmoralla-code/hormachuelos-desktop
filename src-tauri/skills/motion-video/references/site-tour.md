# Site tour - filming the real product

The strongest ad is the real product moving. This pattern films a real site
or app inside a device frame, with a camera that pushes into each feature,
captions in the site's own words, and sound effects synced to the moments
they really happened. It out-classes a synthetic motion comp because every
pixel is the product itself.

## 1. Record the session for real

Drive the live page with playwright-core like a visitor, logging every beat:

```js
// record.mjs sketch
import { chromium } from "playwright-core";
const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
const beats = [];           // { name, t (ms), tEnd, focus:{x,y,w,h}, cue:[{t,kind,pos}] }
await page.goto(URL);
// video must keep real time: start a screen-record OR capture stills and
// synthesize motion later. Simplest reliable route: record with
// page.video or screencast; cursor moves are scripted so they read on film.
```

Two ways to capture the footage, both deterministic enough:

- **Playwright video** (`recordVideo` on the context): real-time capture,
  cursor path scripted via `page.mouse.move` in small steps so the pointer
  reads as deliberate. Log timestamps of each interaction into `beats/tour.json`
  (name, start/end ms, the DOM box it happened in via `el.boundingBox()`).
- **Stills + synthesized moves**: a `fullPage` or per-beat PNG per feature,
  then `M.push()` camera moves inside the scene instead of recorded video.
  Cheaper and crisper; real scrolling motion comes from translating the tall
  PNG in `seek(t)`.

Dismiss gates first (modals, splash, cookie banners) - click through or set
the dismissal flag, then verify the recording shows the page, not the gate.

Hide what floats over every page before each shot: chat bubbles and support
widgets, "back to top" buttons, sticky promo bars. Inject one stylesheet
(`position: fixed` elements that are not the site header get
`visibility: hidden`) rather than chasing each widget by name.

Frame each shot by scrolling its section into view (`el.scrollIntoView()`
on the section's heading or its text), never by a guessed pixel offset, and
compare the files when done: two shots with the same bytes or the same top
are one shot taken twice - retake the second before building anything on it.

## 2. Build the scene

- Put the recording in `M.phone()` or `M.browser()` - a framed device on a
  designed backdrop reads as an ad; full-bleed capture reads as a screengrab.
- `M.push(focus, zoom, recW, recH, viewW, viewH)` gives the camera transform
  for each beat: push 1.4-2.4x into the feature's bounding box, blend between
  targets over ~0.75s (`M.camLerp` + `M.ease.inOutCubic`), then add a slow
  3% drift while held so a static shot never freezes.
- Captions come from the site's own copy. Numbers, names, prices: only what
  the product actually says.
- The `<video>` inside the scene is driven by `vid.currentTime = SYNC + t` in
  `seek(t)` - never autoplay. SYNC is the offset where the tour's t=0 falls
  inside the recorded file; measure it once and write it down.

## 3. Sound that lands

- Every recorded interaction becomes a cue in `beats/tour.json` (`kind`:
  click / hover / key / stamp / scratch; `pos` for stereo pan).
- `mix-audio.mjs` mixes the music bed (cut in at its drop, faded at head and
  tail) with synthesized effects at those exact cue times - the click you
  hear is the click you see.
- Keys typed during the session become per-keystroke `key` cues.
- Music ducks briefly under dense cue moments so taps stay audible; the
  built-in limiter keeps the master under clipping.

## 4. Render + verify

`node render-video.mjs scene.html --out tour.mp4 --width 1080 --height 1920 --duration 61 --fps 30 --audio mix.wav`

Then `watch_video` the result - the check list in the SKILL applies.
