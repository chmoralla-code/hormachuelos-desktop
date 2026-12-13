---
name: video-editing
description: Edit existing video with ffmpeg - trim, cut, join, speed up or slow down, transitions, crop/resize, logo or watermark, picture-in-picture, text, freeze frames, fix shaky footage, swap audio.
---

# Video editing (existing footage)

For videos built from scratch in code use `motion-video`; for AI clips use
`video-direction`. This skill edits footage that already exists. Related:
`captions-subtitles`, `short-form-reels`, `audio-for-video`, `color-grading`,
`video-export-thumbnails`.

## Before editing

1. Look at the source: `watch_video` on it, and
   `ffprobe -v error -show_entries stream=codec_type,width,height,r_frame_rate,duration -of default=nw=1 in.mp4`
   - size, frame rate, length, whether it has audio.
2. Never overwrite the original. Write to a new name (`in-edit.mp4`), and keep
   intermediate files in an `edit/` folder.
3. Work in the video's own folder and use relative file names - on Windows a
   path like `C:\...` inside a filter breaks at the colon.
4. `ffmpeg` must be on PATH. If it is missing, ask before installing:
   Windows `winget install Gyan.FFmpeg`, macOS `brew install ffmpeg`, Linux
   `sudo apt install ffmpeg` - then open a new terminal.

## Recipes (all tested on ffmpeg 8)

Add `-v error -y` to keep the output quiet and overwrite your own outputs.

**Trim** - fast, but cuts snap to keyframes:
`ffmpeg -ss 2 -to 6 -i in.mp4 -c copy out.mp4`
Exact to the frame (re-encodes):
`ffmpeg -ss 2 -to 6 -i in.mp4 -c:v libx264 -crf 18 -preset fast -c:a aac out.mp4`

**Speed** - 2x (audio `atempo` takes 0.5-2.0 per step; chain for more, e.g. `atempo=2,atempo=2` = 4x):
`ffmpeg -i in.mp4 -filter_complex "[0:v]setpts=0.5*PTS[v];[0:a]atempo=2.0[a]" -map "[v]" -map "[a]" out.mp4`
Slow motion 0.5x: `setpts=2.0*PTS` and `atempo=0.5`.

**Join clips of different sizes/rates** - normalise every input first:
```
ffmpeg -i a.mp4 -i b.mp4 -filter_complex "[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0];[1:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v1];[0:a]aresample=48000,aformat=channel_layouts=stereo[a0];[1:a]aresample=48000,aformat=channel_layouts=stereo[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]" -map "[v]" -map "[a]" out.mp4
```
A clip with no audio track breaks `concat` - give it silence first
(`-f lavfi -i anullsrc=r=48000:cl=stereo -shortest`).

**Transition** between two clips (offset = first clip's length minus the fade):
`ffmpeg -i a.mp4 -i b.mp4 -filter_complex "[0:v][1:v]xfade=transition=fade:duration=0.5:offset=3.5,format=yuv420p[v];[0:a][1:a]acrossfade=d=0.5[a]" -map "[v]" -map "[a]" out.mp4`
Other transitions: `slideleft`, `wipeleft`, `circleopen`, `dissolve`,
`smoothleft`, `zoomin`. Keep them short (0.3-0.6 s) and use one style per video.

**Logo / watermark** (top right, 80% opacity):
`ffmpeg -i in.mp4 -i logo.png -filter_complex "[1:v]scale=220:-1,format=rgba,colorchannelmixer=aa=0.8[logo];[0:v][logo]overlay=W-w-40:40" -c:a copy out.mp4`

**Picture-in-picture** (bottom right, quarter size):
`ffmpeg -i main.mp4 -i cam.mp4 -filter_complex "[1:v]scale=iw/4:-1[pip];[0:v][pip]overlay=W-w-40:H-h-40:shortest=1" -map 0:a out.mp4`

**Text on screen** for a time window (Windows font path escaped like this):
`ffmpeg -i in.mp4 -vf "drawtext=fontfile='C\:/Windows/Fonts/arialbd.ttf':expansion=none:text='SALE 50% OFF':fontsize=96:fontcolor=white:borderw=6:bordercolor=black:x=(w-tw)/2:y=h*0.12:enable='between(t,1,5)'" -c:a copy out.mp4`
Keep `expansion=none`: without it a `%` stops the text from showing, with no
error. For animated or designed titles use `motion-video`
and overlay its render instead.

**Freeze the last frame** 2 s: `-vf "tpad=stop_mode=clone:stop_duration=2" -af "apad=pad_dur=2"`

**Fix shaky footage** - best (two passes):
`ffmpeg -i in.mp4 -vf "vidstabdetect=shakiness=6:result=transforms.trf" -f null -`
`ffmpeg -i in.mp4 -vf "vidstabtransform=input=transforms.trf:smoothing=20,unsharp=5:5:0.8:3:3:0.4" -c:a copy out.mp4`
Quick one-pass: `-vf deshake`.

**Replace the audio**: `ffmpeg -i in.mp4 -i music.mp3 -map 0:v -map 1:a -c:v copy -shortest out.mp4`
**Reverse**: `-vf reverse -af areverse` (short clips only - it holds the clip in memory).
**Crop / resize**: `-vf "crop=w:h:x:y"`, `-vf "scale=1280:-2"` (`-2` keeps an even height).

## Rules that keep edits clean

- Edit in one filter graph where you can - every extra re-encode loses quality.
  Final encode: see `video-export-thumbnails`.
- Cuts land on a natural beat: end of a sentence, a movement, a music beat -
  not mid-word.
- Keep the source frame rate unless the user asks otherwise.

## Before you say it is done

`watch_video` the result (window long videos with `start`/`end`) and check:
cuts land where intended, audio and lips stay in sync, no black or frozen
gaps, text readable and on screen long enough (at least 1.5 s), the length
is what was asked. Then `ffprobe` the output for size, rate and duration.
