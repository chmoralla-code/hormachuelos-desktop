---
name: video-direction
description: Direct the generate_video tool - AI footage, animated photos, multi-shot sequences - with shot grammar, keyframe-first consistency and ffmpeg assembly. For videos built in code (text, logos, UI demos) use motion-video.
---

# Video direction - AI clips with generate_video

The failure mode to avoid is the everything-prompt: one long prompt asking
for a whole story produces morphing subjects and warped geometry. An AI clip
is ONE shot with ONE motion - sequences are assembled, not generated whole.

First check the tool exists: if `generate_video` is not among your tools it
is not enabled on this account - say so plainly to the user and never fake a
video some other way (a slideshow or GIF labeled as a video is a lie).

## Shot grammar - one shot per prompt

A prompt is: subject + one clear action + camera move + light + mood. One
primary motion per clip - every extra simultaneous motion multiplies the
morph/warping risk.

Good prompts:

- "A steaming cup of tsokolate on a wooden table, steam rising slowly,
  camera pushes in gently, warm morning window light, cozy"
- "A jeepney driving through rain on a Manila street at night, low tracking
  shot, neon signs reflecting off the wet road, cinematic"
- "A wave breaking over black volcanic sand, slow drone pull-back, overcast
  light, moody"

Bad prompts:

- "A montage of a city waking up, people commuting, then a product reveal
  with the price on screen" - three shots and in-frame text in one prompt.
- "The camera spins fast around a dancer while she transforms into a wolf"
  - fast spin plus a morph; both warp badly.

## Keyframe-first for consistency

Generate the exact first frame with `generate_image`, then pass it as
`image` and prompt only the motion ("the camera dollies in", "she turns and
smiles"). For a sequence, write the style paragraph once - lens, light,
palette, mood - and reuse it verbatim in every shot's prompt so the clips
cut together.

## Steer prompts away from what AI video does badly

- In-frame text - overlay captions in post with drawtext instead.
- Hands in close-up, and crowds.
- Fast spins, whips, snap zooms.
- Morphing between distinct objects (a car becoming a boat).

## Choices

- Aspect by destination: 9:16 for social vertical, 16:9 for web/landscape.
- Seconds: 6 covers a single beat; 8-10 only when the action needs it -
  longer clips drift and morph more.

## Multi-shot assembly

Storyboard 3-6 shots of 6-8s each, generate each one, then stitch with
ffmpeg - a concat of clean shots beats one long clip trying to do
everything:

```bash
ffmpeg -i s1.mp4 -i s2.mp4 -i s3.mp4 -filter_complex \
  "[0:v][1:v]xfade=transition=fade:duration=0.5:offset=5.5[v01]; \
   [v01][2:v]xfade=transition=fade:duration=0.5:offset=11[v]; \
   [0:a][1:a]acrossfade=d=0.5[a01]; [a01][2:a]acrossfade=d=0.5[a]" \
  -map "[v]" -map "[a]" -af loudnorm -c:v libx264 -crf 20 -pix_fmt yuv420p out.mp4
```

(xfade offset = the point in the joined timeline where the fade starts:
first cut at shot1 length minus the 0.5s fade, and so on. `loudnorm` here is
single-pass - run its two-pass form if exact loudness matters.) Burn
captions after stitching, over the joined video:

```bash
ffmpeg -i out.mp4 -vf "drawtext=text='Launch day':fontfile='C\\:/Windows/Fonts/arial.ttf':fontsize=64:fontcolor=white:x=(w-text_w)/2:y=h*0.72:box=1:boxcolor=black@0.5:boxborderw=24" -c:a copy captioned.mp4
```

## QA - watch every clip before it ships

`watch_video` every generated clip before using it: the contact sheet shows
morphs, frozen stretches and off-brand frames at a glance. A bad shot gets
regenerated, not shipped - the Video section of `visual-qa` has the full
checklist.
