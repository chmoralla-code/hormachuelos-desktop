---
name: short-form-reels
description: Turn videos into TikTok, Instagram Reels, Facebook Reels or YouTube Shorts - vertical 9:16 reframing, a hook in the first seconds, captions in the safe zone, fast pacing and the right length per platform.
---

# Short-form reels (TikTok, Reels, Shorts)

A reel is judged in the first 2 seconds and watched with the sound off half
the time. Build it for that: hook first, captions always, vertical frame,
nothing important under the app's buttons. Tools: `video-editing` for cuts,
`captions-subtitles` for captions, `audio-for-video` for sound,
`video-export-thumbnails` for the final file.

## Platform targets

| Platform | Size | Best length | Hard limit |
| --- | --- | --- | --- |
| TikTok | 1080x1920, 30 fps | 15-45 s | 10 min |
| Instagram / Facebook Reels | 1080x1920 | 15-30 s | 3 min (IG), 90 s plays best (FB) |
| YouTube Shorts | 1080x1920 | 20-50 s | 3 min |

## Safe zone (1080x1920)

Keep faces, text and products inside x 60-960, y 220-1500. The top ~220 px
(account name, search) and the bottom ~420 px (caption, music, buttons) and
the right ~120 px (like/comment/share) get covered.

## Reframe wide video to 9:16

- **Centre crop** (subject in the middle):
  `ffmpeg -i in.mp4 -vf "crop=ih*9/16:ih,scale=1080:1920,setsar=1" -c:a copy out.mp4`
- **Subject off-centre**: move the crop window - `crop=ih*9/16:ih:iw*0.25:0`
  (the third number is the left edge; look at a frame to choose it).
- **Keep the whole frame** (slides, screen recordings, group shots): blurred
  copy behind, full picture in the middle:
  ```
  ffmpeg -i in.mp4 -filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2,eq=brightness=-0.08[bg];[0:v]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1" -c:a copy out.mp4
  ```
  Use the empty space above and below for a title and captions.

## Structure that holds attention

1. **Hook, 0-2 s**: the most interesting moment or a bold line of text
   ("₱99 milk tea that tastes like ₱200"). Never a logo intro or "hi guys".
2. **Payoff in beats of 1-3 s**: a cut, zoom or new caption every 1-3 s.
   Remove every pause (`talking-head-podcast` cuts silences automatically).
3. **End with an action**: "Follow for part 2", "Order via link in bio", and
   a final frame that loops back to the start cleanly.

Turning a long video into several reels: transcribe it
(`captions-subtitles`), pick 20-45 s stretches that make sense alone and
start strong, cut each, reframe, caption.

## Captions and text

- Always burn captions in (`captions-subtitles`, default `--size 1080x1920`
  places them in the safe zone).
- A title at the top (y about 260-420) for the first 2-3 s works as the hook.
- Large text: at least 60 px tall on 1080x1920.

## Sound

Speech at about -14 LUFS, music under speech (ducked) - `audio-for-video`.
Trending sounds are added inside the TikTok/IG app, not baked in; say so if
the user wants one.

## Before you say it is done

`watch_video` the reel: the first frame alone explains why to keep watching,
nothing important sits in the covered zones, captions readable with the
sound off, no dead moments, the end loops or calls to action. `ffprobe`:
1080x1920, 30 fps, length within the platform's best range.
