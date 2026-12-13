# Motion principles

The renderer makes every frame correct. This file is what makes the frames
feel right. Amateur motion is linear, everything at once, with no aftermath;
professional motion decelerates in, staggers, overshoots a little, and
settles.

## Easing - never linear

Linear motion reads as robotic; the only linears allowed are loops and
marquees. Concrete curves for `cubic-bezier()` or their code equivalents:

| Job | Feel | cubic-bezier |
|---|---|---|
| Entrances - elements arriving | fast start, long settle ("easeOutExpo") | (0.16, 1, 0.3, 1) |
| Exits - elements leaving | accelerates away | (0.7, 0, 0.84, 0) |
| Moves inside the scene | ease in-out | (0.65, 0, 0.35, 1) |
| Anticipation - wind-up before a big move | back ease | (0.36, 0, 0.66, -0.56) |
| Landings - playful settles | overshoot | (0.34, 1.56, 0.64, 1) |

## Durations

- Micro-interactions (ticks, blinks, small pops): 120-200ms.
- Element entrances: 300-500ms.
- Scene transitions: 400-800ms.
- Nothing important under ~120ms - it reads as a pop, not a move.

## Stagger

Children of one parent enter 40-80ms apart, never all at once. The stagger
IS the polish: five items at 60ms intervals reads designed; five items on
the same frame reads as a screenshot.

## Anticipation and follow-through

- Big moves get a small wind-up first: a card about to fly right dips a few
  px left (~8-12% of the travel) over ~150ms before launching.
- Landings overshoot slightly, then settle: the aftermath takes 100-300ms
  after the main action ends.
- Secondary motion sells weight: when the hero lands, its shadow squashes
  and the caption arrives 60-100ms late.

## Fake camera

- Parallax: 3+ layers translating at different rates (back ~0.3x, mid ~0.6x,
  front 1x) sells a camera move in pure 2D.
- Slow pans and zooms keep stills alive: a Ken Burns push is only a ~3-8%
  scale change over the whole shot - more reads as a zoom, not a drift.

## Rhythm

- Cut on the music beat: beat = 60/BPM seconds; cuts land on the beat or
  the half-beat.
- Cut on action, not stillness - the eye follows the moving thing across
  the cut; a freeze just before a cut reads as a stall.

## Text on screen

- Hold text long enough to read aloud twice. A line that takes 2s to read
  stays ~4s.
- Keep type inside the central ~80% of the frame (safe area).
- On 9:16 vertical keep text out of the bottom ~25% - platform UI
  (captions, buttons, progress bar) covers it.

## Motion blur

Fast moves strobe without blur: draw the moving element at 2-4 sub-steps of
the frame blended together (seek can compute t - 1/(2*fps), t, t + 1/(2*fps)
inside the scene), or smear with a CSS `blur()`/directional shadow for the
duration of the fast move.

## Loops

A loop's first frame must equal its last frame: animate the loop parameter
through a full cycle so `seek(0)` produces the same picture as
`seek(duration)`.
