# The default ad shape - what to build when the prompt is thin

A request like "make me a motion video for this website / app / APK /
software" carries no choreography. Do not invent a structure from
scratch - fill this recipe. It is the shape that produces flagship work;
anything the user did specify overrides the matching slot.

Five beats, ~20-26s at 1080x1920:

## 1. Cold open (0-2.5s)

Black. A single line types itself on in monospace (`M.typewriter`) - the
product's own tagline, or "this is not a mockup." for product films. Then
the first real frame slams in with `outBack` and a `stamp` cue.

Rules: one line, never two. The slam is the first loud moment.

## 2. The real product (2.5-7s)

The captured product inside the frame that fits its habitat - `M.browser`
for sites and desktop software, `M.phone` for apps/APKs. The camera
starts wide and pushes in (`M.push` + `M.camLerp`) onto the single
strongest feature - the thing a visitor would pay for. One pulse ring
or callout may mark it.

Rules: real pixels only, never a redrawn look-alike. The push takes ~3s;
faster reads nervous, slower reads sleepy.

### Filling the slots per subject

The arc is constant; only capture and framing change with the subject:

| Subject | Capture | Frame | Proof beat shows |
|---|---|---|---|
| Website / web app | Live URL or the project's dev server, per `site-tour.md` | `M.browser` | the strongest feature, real flow |
| Desktop software | A ddagrab recording of the real window (see app-recording.md) | window chrome | real panels, real transcript |
| Android APK / mobile app | Emulator/device screenshots or a screen recording | `M.phone` | real screens; listing copy for claims |
| iOS app | Simulator/device captures | `M.phone` | real screens |
| Game | Real gameplay capture inside a frame | none or HUD | a playable beat, controls |
| CLI / API / dev tool | Real terminal capture or transcript | terminal chrome | real command + real output |
| Brand / logo only | The mark itself | none | the mark redrawn - the worlds beat IS the film (logo-reveal arc) |
| Product with no software | Real collateral: site, docs, store listing | `M.browser`/`M.phone` | real collateral close-ups |

Whatever the subject, the rule holds: capture the real thing or say why
not - never a fabricated stand-in.

## 3. Proof (7-13s)

Two or three pushes or panes that answer "what does it do" - real
screenshots, a recorded session inside a frame, or earlier renders playing
inside `M.phone` frames flying in with `outExpo` from opposite sides.

Rules: every caption is the site's own copy or a claim the site actually
makes. Serif italic captions (`Georgia`, ~60px) on a dark field read as
editorial and survive any footage.

## 4. One idea, many worlds (13-19s)

The signature move: the brand name or central idea redrawn in 3-5
contrasting systems from `design-systems.md`, hard wipes between them -
no crossfades. When nobody names systems, pick for maximum contrast:
one dark/technical (blueprint, neon dark, terminal), one editorial/print
(editorial serif, swiss), one painted or loud (ink wash, halftone comic,
retro platformer). End the reel on the product's OWN look.

Rules: the subject stays identical; only palette, type and finish change.
Each world gets ~1.4-1.8s - enough to register, not enough to settle.
`whoosh` on every wipe. The seams between ALL five beats follow
`film-grammar.md` - cut-the-curve in the film's current, a concrete
carrier across every cut, and never a dead frame.

## 5. The stamp (19-26s)

Slam back to the product's own field. Name huge and tight, one promise
line in mono (`talk . build . film . ship`-style, real copy only), then a
small accent mark lands rotated with `stamp` - a checkmark, a seal, the
site's logo glyph. `chime` under it.

Rules: the name settles by ~1s before the mark lands. Leave 0.8s of held
frame at the end - the last image should breathe.

## What separates a 6 from a 9

A clean ad that follows the arc but holds each beat still scores about 3-6
on `score-video.mjs`. These are what the 9s do - build them in from the
first draft, not as a fix round:

- **Frame 1 moves.** No still title card: the first frame is already in
  motion - a phone flying in, a counter racing, a hard cut on the downbeat.
- **The product fills the screen.** A phone at 12% of the frame is a
  thumbnail. Push until the screen detail is readable - at 1080x1920 the
  phone is at least ~70% of the frame height, and pushes go further in, to
  the price, the button, the number that sells.
- **Nothing holds still.** Every second carries motion: a slow push, a
  drifting layer, a scroll of the real page, a counter. A beat that only
  fades in and sits is dead air even if it is short.
- **Shots of 0.6-2.2s, cut on beats.** Four services are not four 3s
  slides - they are a montage, one beat each, alternating sides and
  scales (wide, close, close-up of the price).
- **Kinetic type.** Words land with the drums - scale-in, stamp, split
  letters - and the layout changes beat to beat.
- **One signature moment.** The many-worlds reel, a 3D phone turn, or a
  counter that races to the real number. One per film.
- **Sound on every cut.** Whoosh on moves, tick or stamp on landings, a
  riser into the reveal, the drop on the logo.
- **Vertical for phone and social** (1080x1920), captions inside the safe
  area (top 250px and bottom 400px stay clear of UI).
- **Nothing sliced by the frame.** A screenshot pushed so far that its
  headline reads "OOST YOUR SOCIAL MEDI" is broken, not bold. Put the page
  in a device mockup with a margin, or crop to one part that fits whole.
- **Show the real product, not a tinted one.** A colour wash over the
  screenshot fades the very thing being sold - colour the background and
  the type, keep the screen at full contrast.
- **Change the composition, not just the colour.** Nineteen shots of
  "screenshot on top, title card below" in different tints is one shot.
  Rotate: device mockup, full-bleed close-up, split, type-only stat,
  side-by-side. `score-video` caps a one-layout film at 8.5.

## Sync

When a music file is attached, find its grid before placing anything:
`node detect-beats.mjs track.mp3 -o beats.json` gives `beats_sec` to snap
to — the drop or first strong downbeat anchors `beat 1`'s slam, and every
wipe in beat 4 lands on a real beat. A wipe at an arbitrary timestamp
reads as amateur; the same wipe on a beat reads as intentional.
`--music-start` cuts the bed in at its first hit (or the drop) rather than
the intro; give detect-beats the same value as `--start` so `beats_sec` is on
the film's clock.

## Review loop (not optional)

1. `--stills` at every beat boundary, looked at one by one.
2. Fix framing/typography, re-shoot until each beat reads.
3. Render, `verify` must print `ok`, then `watch_video` on the MP4 -
   scrub the weakest beat and fix that beat specifically, not the
   whole film.
4. `score-video.mjs` must reach 9.0 - its fix lines point at the seconds
   to rework.
