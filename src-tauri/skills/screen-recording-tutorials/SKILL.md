---
name: screen-recording-tutorials
description: Edit screen recordings into clear tutorials and app demos - zoom in on what matters, highlight clicks, speed up waiting, cut mistakes, add step titles, chapters and captions.
---

# Screen recording tutorials and demos

A raw screen recording is too small to read and full of waiting. Zoom to the
action, skip the waiting, label the steps.

## Recording (when the AI records it)

For a demo of a web app the AI built, prefer a scripted, timed scene with
`motion-video` (it renders every frame cleanly) - and if the ask is to show
an existing site or app, capture the REAL one: its own screenshots inside
the scene, never a recreated mockup (`motion-video` - "Showing a real
website or app"). For a real recording of the user's screen, record at
1920x1080, 30 fps, with the mouse cursor visible and enlarged in the OS
settings - cursor highlighting cannot be added afterwards.

## Zoom in on an area

Zoom 2x toward the point (1400, 300) between 2 s and 6 s, easing in and out:
```
ffmpeg -i rec.mp4 -vf "zoompan=z='if(between(it,2,6),min(pzoom+0.04,2),max(pzoom-0.04,1))':x='1400-(1400/zoom)':y='300-(300/zoom)':d=1:s=1920x1080:fps=30" -c:a copy out.mp4
```
- `it` is the time in the input; `0.04` per frame is the zoom speed.
- Take the point from a frame (`ffmpeg -ss 3 -i rec.mp4 -frames:v 1 f.png`,
  then read the image) - where the click or text is.
- Zoom when the viewer must read something; zoom out when the context changes.

## Speed up the waiting

Loading, typing or uploading between 3 s and 9 s at 4x, the rest normal:
```
ffmpeg -i rec.mp4 -filter_complex "[0:v]trim=0:3,setpts=PTS-STARTPTS[v1];[0:v]trim=3:9,setpts=(PTS-STARTPTS)/4[v2];[0:v]trim=9,setpts=PTS-STARTPTS[v3];[0:a]atrim=0:3,asetpts=PTS-STARTPTS[a1];[0:a]atrim=3:9,asetpts=PTS-STARTPTS,atempo=2,atempo=2[a2];[0:a]atrim=9,asetpts=PTS-STARTPTS[a3];[v1][a1][v2][a2][v3][a3]concat=n=3:v=1:a=1[v][a]" -map "[v]" -map "[a]" out.mp4
```
Cut mistakes and dead ends entirely with the same trim + concat pattern.

## Highlight a click or field

A box around a button at the moment it is clicked:
`-vf "drawbox=x=1380:y=280:w=120:h=60:color=yellow@0.9:t=6:enable='between(t,2,3.5)'"`
Step titles ("Step 2 - Add a product") with `drawtext` at the top
(`video-editing`), shown for 2-3 s when the step starts.

## Voice, captions, chapters

- Narration: record it, or write the script and use edge-tts
  (`audio-for-video`); match each sentence to the step on screen.
- Captions: `captions-subtitles` (soft SRT for YouTube is fine for tutorials).
- Chapters for YouTube: put timestamps in the description, first one at
  0:00 - `0:00 Intro`, `0:35 Create an account`, ...

## Before you say it is done

`watch_video` the result: every piece of text the viewer must read is
readable at phone size, zooms are smooth and land on the right spot, no
long stretch without something happening, steps labelled in order.
