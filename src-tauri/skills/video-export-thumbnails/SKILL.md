---
name: video-export-thumbnails
description: Export videos with the right size and settings for Facebook, Instagram, TikTok, YouTube, Shopee or a website, hit a file-size limit, and make a thumbnail or cover image and a GIF preview.
---

# Export and thumbnails

The last step decides how the video looks after upload. Export once, from
the best source, in a format every platform accepts.

## The safe default (plays everywhere)

```
ffmpeg -i edit.mp4 -c:v libx264 -preset slow -crf 20 -profile:v high -pix_fmt yuv420p -c:a aac -b:a 160k -ar 48000 -movflags +faststart final.mp4
```
- H.264 + AAC in MP4, `yuv420p` (phones and browsers need it),
  `+faststart` so it starts playing before it fully downloads.
- `-crf` 18 = near lossless, 20 = default, 23 = smaller.

## Per platform

| Where | Size | Notes |
| --- | --- | --- |
| TikTok, Reels, Shorts | 1080x1920, 30 fps | under 60 s plays best |
| Facebook / Instagram feed | 1080x1350 (4:5) or 1080x1080 | 4:5 takes the most screen |
| YouTube | 1920x1080 (or 3840x2160), keep source fps | upload the highest quality |
| Shopee / Lazada product video | 1:1 or 3:4, 10-60 s | 30 MB limit on many listings |
| Website hero / background | 1280x720 or 1920x1080, no audio (`-an`), 5-15 s loop | aim under 3-5 MB |

Resize to a size: `-vf "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1"`
(or crop - see `short-form-reels`).

## Hit a file-size limit

Bitrate (kbit/s) = size in MB x 8192 / seconds - audio bitrate. For 30 MB
and 40 s with 128k audio: 30x8192/40 - 128 = about 6000k. Two passes hit it
precisely (Windows null output is `NUL`, elsewhere `/dev/null`):
```
ffmpeg -y -i edit.mp4 -c:v libx264 -b:v 6000k -pass 1 -passlogfile x2p -an -f mp4 NUL
ffmpeg -i edit.mp4 -c:v libx264 -b:v 6000k -pass 2 -passlogfile x2p -c:a aac -b:a 128k -movflags +faststart final.mp4
```

## Thumbnail / cover

- Best frame automatically: `ffmpeg -i final.mp4 -vf "thumbnail=150,scale=1280:720" -frames:v 1 thumb.jpg`
  (or pick a moment: `-ss 12 -frames:v 1`).
- Text on it: `drawtext` (see `video-editing`), 3-5 big words, high contrast,
  readable at phone size; a face or the product large in frame.
- A designed thumbnail (layout, cut-out, badges) is better made as an HTML
  page and screenshotted, or with `generate_image` - then check it at
  320 px wide.
- YouTube: 1280x720 JPG under 2 MB. Reels/TikTok cover: 1080x1920 with the
  title in the middle third.

## GIF preview

`ffmpeg -i clip.mp4 -vf "fps=12,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" preview.gif`
(keep it under ~6 s; for websites prefer a muted MP4 loop - far smaller).

## Before you say it is done

`ffprobe -v error -show_entries stream=codec_name,width,height,r_frame_rate,pix_fmt:format=duration,size -of default=nw=1 final.mp4`
- right codec (h264/aac), size, fps, `yuv420p`, duration and file size
within the limit. `watch_video` the final file once (the export can
introduce banding or sync drift), and look at the thumbnail at small size.
