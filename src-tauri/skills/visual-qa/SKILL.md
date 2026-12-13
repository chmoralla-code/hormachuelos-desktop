---
name: visual-qa
description: Verify visual output looks right - pages, apps, games, docs, slides, images. Render and screenshot the result, walk the domain checklist, fix defects, re-check until it passes.
---

# Visual QA

Code review cannot see what a render looks like. The loop that catches what
code review can't:

**build → look → diagnose → fix → look again.**

"Looks done in the code" is not done. Every visual deliverable gets at least
one real look, and every defect found gets a second look after the fix.

## The loop

1. **Render it.** Take a screenshot at the deliverable's real sizes - a web
   page at phone width (375px) AND desktop (1280px); a game from the player's
   actual camera; a slide/doc at export size.
   - **`take_screenshot` is the invisible check** - it renders the page in a
     headless browser into a PNG and attaches the pixels for you to inspect.
     Pass `url` (a project path like `index.html` or `http://localhost:5173`),
     `width`/`height` (1280x800 desktop, 375x812 phone, taller for long
     pages), `delayMs` to let it settle. Nothing opens on the user's screen.
   - `browser_read` on a page already open in the pane also returns
     `pageErrors` - JS errors and failed loads worth fixing even when the
     picture looks fine.
   - `browser_screenshot` is only for when the page is already open in the
     visible pane and its live state (scroll, typed values) is what you need.
   - Never skip because "the code looks right".
2. **Compare against the domain checklist.** Each visual skill carries its
   own diagnosis table (`web-design`, `app-ui`, `threejs-3d`,
   `fix-errors-from-screenshot` for broken UIs). Walk it against the
   screenshot row by row - do not eyeball for a vibe.
3. **Name the defect before fixing.** "The hero is a centered block with a
   purple gradient" is actionable; "looks off" is not. Match the screenshot
   to a table row, apply that row's fix.
4. **Re-render after fixing.** Fixes spawn new defects - a lightened
   background can kill text contrast, a moved element can overflow. One fix
   does not end the loop; the passing screenshot does.
5. **Stop when the checklist passes**, not when you're tired of iterating.
   If the same defect survives two fixes, the diagnosis was wrong - pick a
   different table row or inspect the element directly.

## Video

Every video you produce gets watched, like every page gets screenshotted.

- `watch_video` on each clip - window it (`start`/`end`) for long videos.
  On the contact sheet look for: frozen or repeated frames, black gaps,
  morphing/warping (AI clips), text too fast or too small to read,
  off-brand frames.
- `ffprobe` the file to confirm resolution, fps, duration and audio match
  the intent:
  `ffprobe -v error -show_entries stream=codec_type,width,height,r_frame_rate,duration -of default=nw=1 out.mp4`
- ffmpeg detectors catch what a skim misses:
  - `ffmpeg -i out.mp4 -vf freezedetect=n=-60dB:d=0.5 -an -f null -` -
    frozen stretches.
  - same spot with `blackdetect=d=0.3:pix_th=0.10` - unintended black
    frames.
  - `volumedetect` or `ebur128` for loudness - aim near -14 LUFS when the
    video has audio.
- For `motion-video` renders the `--stills` check comes BEFORE the full
  render - catching a bad beat in a PNG costs seconds, in the MP4 it costs
  the whole render.

## Universal checklist (every visual, every domain)

- Content is real: no `Lorem ipsum`, no `undefined`/`null`/`NaN` rendered,
  no empty boxes, no placeholder text slots.
- Nothing overflows: no horizontal scrollbar, no clipped text, no element
  escaping its container or the viewport.
- Contrast: every text is readable on its actual background in the actual
  screenshot (not "the hex should be fine").
- Alignment: columns line up, nothing sits 2px off its neighbors, spacing
  is consistent within a section.
- Interactivity renders: buttons look clickable, the primary action is
  visually first, hover/focus states exist.
- Assets resolve: every image loads, every icon draws, fonts applied (check
  the actual glyphs - a fallback font means the link failed).
- The frame has a subject: the screenshot shows what the user asked for,
  not an empty corner of it - re-frame if the thing isn't visible.

## Rules that keep the loop honest

- **Look at the actual pixels.** Never diagnose from code alone and never
  claim verified without a render you inspected.
- **One pass of fixes per screenshot.** Batch every defect found in a pass
  into one edit round, then re-shoot - don't ping-pong one pixel at a time.
- **Cheaper checks still count.** DOM queries for overflow
  (`document.documentElement.scrollWidth > innerWidth`), console errors,
  failed network requests - run them alongside the visual look.
- **Capture the page's real state.** Full-page screenshots can show
  scroll-reveal sections still hidden: scroll to the bottom first, wait for
  transitions, then capture - or emulate `prefers-reduced-motion` when the
  tool supports it, which makes reveal states resolve instantly. Missing
  sections in a screenshot are usually this, not a layout bug.
- **State the limitation.** If you could not render (no browser tool, headless
  blocked), say so explicitly - "built but not visually verified" is honest
  status, not failure.
- **Restore what you touched.** Test data, forced states, and debug styling
  come back out before done.

## When to escalate

Two fix rounds that don't converge → step back: the problem is usually
upstream (wrong layout approach, wrong material/lighting model, a broken
asset) not the pixel you're patching. Re-read the domain skill's diagnosis
table and change the approach, not the value.
