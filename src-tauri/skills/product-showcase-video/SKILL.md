---
name: product-showcase-video
description: Turn product photos into a promo video for online sellers - slow zoom and pan, smooth transitions, product name and price, music, vertical for Reels/TikTok or wide for Facebook and Shopee.
---

# Product showcase video

Online sellers have photos, not footage. Movement, price and a clear call to
action turn those photos into an ad. Two ways:

- **Quick slideshow** (this page): ffmpeg moves over each photo with titles
  and music - minutes to make.
- **Designed promo** (animated text, layouts, logo reveal): build it with
  `motion-video` and use the photos inside the scene.

## Plan

One product per shot, 2-4 s each; 15-30 s total for social. Order: best
photo first (the hook), details, price, call to action ("Order now - link in
bio", "Message us to order"). Square-ish photos work for both 9:16 and 16:9.
If photos are low-res or messy, `generate_image` can make clean backgrounds
or lifestyle scenes - never alter what the product looks like. And if the
"product" is a website or app, show the real site: real screenshots and a
real scroll, not a rebuilt mockup (`motion-video` - "Showing a real website
or app").

## Slideshow with slow zoom (vertical, 3 photos, 3 s each)

```
ffmpeg -loop 1 -t 3 -i p1.jpg -loop 1 -t 3 -i p2.jpg -loop 1 -t 3 -i p3.jpg -filter_complex "[0:v]scale=3840:-2,zoompan=z='min(zoom+0.0012,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,setsar=1[a];[1:v]scale=3840:-2,zoompan=z='if(eq(on,0),1.15,max(zoom-0.0012,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,setsar=1[b];[2:v]scale=3840:-2,zoompan=z='min(zoom+0.0012,1.15)':x='iw/2-(iw/zoom/2)':y='ih/3-(ih/zoom/3)':d=90:s=1080x1920:fps=30,setsar=1[c];[a][b]xfade=transition=slideleft:duration=0.5:offset=2.5[ab];[ab][c]xfade=transition=fade:duration=0.5:offset=5[v]" -map "[v]" -c:v libx264 -pix_fmt yuv420p slides.mp4
```
- `scale=3840:-2` before `zoompan` prevents jittery zooms.
- `d=90` = 3 s at 30 fps; each `xfade` offset = previous end minus 0.5.
- Alternate zoom in / zoom out between shots; `s=1920x1080` for wide.
- A photo whose shape does not fit the frame gets cropped by `zoompan` -
  put it on a blurred background first (`short-form-reels`).

## Price, name and music

```
ffmpeg -i slides.mp4 -i music.mp3 -filter_complex "[0:v]drawtext=fontfile='C\:/Windows/Fonts/arialbd.ttf':text='Classic Milk Tea':fontsize=84:fontcolor=white:borderw=5:bordercolor=black@0.7:x=(w-tw)/2:y=h*0.62:enable='between(t,0.3,2.6)',drawtext=fontfile='C\:/Windows/Fonts/arialbd.ttf':text='₱99 only':fontsize=110:fontcolor=0xFFE135:borderw=6:bordercolor=black@0.7:x=(w-tw)/2:y=h*0.70:enable='between(t,0.8,2.6)'[v];[1:a]atrim=0:7.5,afade=t=out:st=6.5:d=1[m]" -map "[v]" -map "[m]" -shortest final.mp4
```
- No music from the seller: use one of motion-video's built-in tracks,
  picked at random - `use_skill` with `{"name": "motion-video", "file":
  "music/boom-bap-90s.mp3"}` (or `beatbox-remix.mp3` /
  `mic-check-freestyle.mp3`) saves it into `video/music/` and returns the
  path. Say in the summary which track was used.
- The peso sign works with Arial Bold. For a `%` in the text, add
  `expansion=none:` before `text=` - otherwise that text silently does not
  show. The font
  path is Windows' - on macOS use `/System/Library/Fonts/Supplemental/Arial Bold.ttf`,
  on Linux a DejaVu or Liberation bold (`fc-list | grep -i bold` finds one).
- Keep text in the safe zone (vertical: y between 12% and 78% of the height).
- Add a voiceover (`audio-for-video`, edge-tts) for "₱99 lang!" style reads.

## Before you say it is done

`watch_video`: zooms smooth (no jitter), every product clearly visible,
price and name readable for at least 1.5 s, transitions clean, music fades
out at the end, length right for the platform. Export settings:
`video-export-thumbnails`.
