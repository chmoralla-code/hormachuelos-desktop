---
name: captions-subtitles
description: Add captions or subtitles to a video - speech to text (English, Tagalog, Taglish) with word timings, an SRT file, and bold word-by-word TikTok/Reels-style captions burned onto the video.
---

# Captions and subtitles

Speech-to-text runs inside ffmpeg (its `whisper` filter, ffmpeg 8+), with
word-level timings, then `assets/captions.mjs` turns the words into a plain
SRT file and styled pop captions. Everything runs on the PC - no upload, no
API key.

## 1. Check the tools

- `ffmpeg -hide_banner -h filter=whisper` must print the filter's options. If
  it says unknown filter, ffmpeg is older than 8: `winget upgrade Gyan.FFmpeg`
  (or `winget install Gyan.FFmpeg`), then open a new terminal.
- A whisper model file, downloaded once into the project's `.whisper` folder:
  - `ggml-base.bin` (148 MB) - fast, good for clear English:
    `curl -L -o .whisper/ggml-base.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin`
  - `ggml-small.bin` (488 MB) - noticeably better for Tagalog and Taglish:
    same URL ending `ggml-small.bin`.
  Tell the user the size before downloading.

## 2. Transcribe with word timings

Run from the video's folder with relative paths (a `C:` inside the filter
breaks it):

```
ffmpeg -i in.mp4 -vn -af "whisper=model=.whisper/ggml-base.bin:language=en:queue=20:max_len=1:destination=words.srt:format=srt" -f null -
```

- `max_len=1` gives one word per entry with its own start and end - that is
  what makes word-by-word captions possible.
- `language`: `en`, `tl` (Tagalog), or `auto` for Taglish/unknown.
- `queue=20` gives whisper 20 s of context - more accurate than the default.
- For a sentence-level transcript, drop `max_len=1` (`destination=talk.srt`).
- Read `words.srt` and fix obvious mistakes (brand names, prices, Tagalog
  words) before styling - whisper writes what it hears.

## 3. Make the captions

```
node <skill>/assets/captions.mjs words.srt --size 1080x1920 --upper --out captions
```

This writes `captions.srt` (sentence lines, for YouTube/Facebook uploads and
players) and `captions.ass` (styled: 2-3 words at a time, the spoken word
highlighted, a small pop-in, placed above the app buttons). Open the script
with `use_skill` `file` = `assets/captions.mjs` and save it into the project
first. Options: `--size` must match the video, `--words 2` for faster
pacing, `--highlight 00E5FF`, `--color FFFFFF`, `--font "Montserrat Black"`
(must be installed), `--pos mid` for centred captions.

## 4. Burn them in, or attach them

Burned in (always visible - what TikTok/Reels/FB feeds need):
`ffmpeg -i in.mp4 -vf "ass=captions.ass" -c:a copy out.mp4`

Soft subtitles (viewer can turn them off; YouTube, players):
`ffmpeg -i in.mp4 -i captions.srt -c copy -c:s mov_text -metadata:s:s:0 language=eng out.mp4`
- or just upload `captions.srt` next to the video.

Plain subtitle look instead of pop captions:
`ffmpeg -i in.mp4 -vf "subtitles=captions.srt:force_style='Fontname=Arial,Fontsize=22,Bold=1,Outline=2,MarginV=40'" -c:a copy out.mp4`

## Style rules

- At most 2 lines, about 32 characters per line on vertical video, 42 on wide.
- On screen long enough to read: at least about 0.7 s per group.
- High contrast: white or yellow text, black outline. Keep the spoken-word
  highlight to one color.
- Vertical video: captions in the lower third but above the bottom 20%
  (likes, caption, buttons cover it) - the script's default.
- Taglish: keep the speaker's words; do not translate unless asked.

## Before you say it is done

`watch_video` the captioned video at a few windows: captions match the
speech in time (not early or late), nothing is cut off at the edges, no
caption covers the speaker's face or on-screen text, spelling of names and
prices is right.
