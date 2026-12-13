---
name: color-grading
description: Fix and style the colors of a video - too dark, washed out, too blue or yellow, mismatched clips - and give it a look (warm, clean, cinematic, black and white, a LUT) consistently across every clip.
---

# Color grading

First correct (make it look true), then grade (give it a mood), and apply the
same settings to every clip so the video looks like one piece.

## Look first

Take a frame and look at it: `ffmpeg -ss 3 -i in.mp4 -frames:v 1 frame.png`,
then read the image. Name the problem before touching anything: too dark,
too bright, flat/grey, too blue (cold), too orange (warm), oversaturated.
Compare the same frame before and after every change.

## Correct

- Brightness, contrast, saturation, midtones in one step:
  `-vf "eq=contrast=1.08:brightness=0.03:saturation=1.15:gamma=1.02"`
  Small numbers: contrast 1.0-1.2, brightness -0.05..0.08, saturation 0.9-1.3,
  gamma 0.9-1.2 (above 1 lifts dark areas).
- Too blue or too orange: `colortemperature=temperature=5200` (lower =
  warmer/orange, higher = cooler/blue; 6500 is neutral).
- Flat footage, automatic levels: `normalize=blackpt=black:whitept=white:smoothing=30`
  (smoothing stops flicker between frames).

## Looks

- **Warm and inviting** (food, lifestyle): `colortemperature=temperature=5200,eq=saturation=1.1`
- **Clean and bright** (products, real estate): `eq=contrast=1.05:brightness=0.04:saturation=1.08,unsharp=5:5:0.5`
- **Cinematic** (teal shadows, warm highlights, soft contrast, vignette):
  `curves=preset=medium_contrast,colorbalance=rs=0.04:bs=-0.04:rh=-0.03:bh=0.05,eq=saturation=0.92,vignette=PI/5`
- **Black and white**: `hue=s=0,curves=preset=strong_contrast`
- **A LUT file** the user has (`.cube`): `lut3d=file=look.cube` (relative path).
  Apply corrections before the LUT, and blend a strong LUT down with
  `split[a][b];[b]lut3d=file=look.cube[g];[a][g]blend=all_mode=normal:all_opacity=0.6`.

Apply: `ffmpeg -i in.mp4 -vf "<filters>" -c:a copy out.mp4`

## Matching clips

Grade one hero clip, then apply the same filter string to every clip; if one
clip is darker or warmer, add a small `eq`/`colortemperature` correction to
that clip only, before the shared look. Check them side by side:
`ffmpeg -ss 2 -i a.mp4 -ss 2 -i b.mp4 -filter_complex "[0:v]scale=-2:540[a];[1:v]scale=-2:540[b];[a][b]hstack" -frames:v 1 compare.png`

## Rules

- Skin must look like skin - check faces after every change.
- Subtle beats strong: viewers should feel the look, not notice the filter.
- Do not crush blacks or blow out whites where detail matters (products, text).

## Before you say it is done

Look at before/after frames from the start, middle and end of each clip:
consistent between clips, natural skin, no banding in skies, no flicker
from automatic levels.
