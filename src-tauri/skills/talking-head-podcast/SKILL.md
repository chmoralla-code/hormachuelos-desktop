---
name: talking-head-podcast
description: Edit talking videos and podcasts - cut silences and dead air automatically (jump cuts), tighten pacing, add B-roll over cuts, switch between two cameras, punch-in zooms, clean the voice.
---

# Talking head and podcast editing

The raw recording is mostly fine - it is the pauses, false starts and one
unchanging frame that lose viewers. Tighten it, then keep the eye moving.

## 1. Cut the silences

`assets/cut-silences.mjs` (open it with `use_skill` `file`, save it into the
project) finds pauses with ffmpeg and renders a tight version, audio and
video in sync:

```
node cut-silences.mjs talk.mp4 talk-tight.mp4 --dry     # see what it keeps first
node cut-silences.mjs talk.mp4 talk-tight.mp4
```

- `--min 0.6`: only pauses longer than this are cut (0.4 = punchy reels,
  0.8 = relaxed podcast).
- `--noise -32dB`: what counts as silence; a noisy room needs `-28dB`, a
  quiet one `-38dB`. If speech gets clipped, lower it.
- `--pad 0.15`: breathing room kept around each cut.

Then watch it: if cuts feel abrupt, raise `--pad`; if pauses remain, raise
`--noise` or lower `--min`.

## 2. Remove mistakes and fillers

Transcribe with word timings (`captions-subtitles`, `max_len=1`). Fillers
("uhm", "ah", "ano") and false starts show up with exact times; cut those
spans with `trim`/`atrim` + `concat` (see `video-editing`). Whisper often
leaves soft fillers out of the text, so also listen for them.

## 3. Hide the jump cuts

- **Punch-in**: alternate the framing on each cut - every other segment
  scaled in about 10-15%: `scale=iw*1.12:-2,crop=1920:1080` (adjust to the
  source size) - it reads as a second camera.
- **B-roll**: cover a cut with product shots or screen footage while the
  voice continues - here 3 s of `broll.mp4` over seconds 5-8:
  ```
  ffmpeg -i talk.mp4 -i broll.mp4 -filter_complex "[1:v]trim=0:3,setpts=PTS-STARTPTS+5/TB,scale=1920:1080[b];[0:v][b]overlay=enable='between(t,5,8)':eof_action=pass" -map 0:a out.mp4
  ```
  (`+5/TB` shifts the B-roll to start at 5 s; match `scale` to the video.)
- **Two cameras**: cut to whoever is talking; change angle every 4-10 s, never
  mid-word.

## 4. Sound and captions

Clean the voice and level it (`audio-for-video`: highpass + `afftdn`,
loudnorm -14 LUFS for social, -16 for podcasts). Add captions
(`captions-subtitles`) - most viewers watch muted.

## Podcast formats

- Full episode: keep natural pauses (`--min 1.0`), chapters at topic
  changes (`video-export-thumbnails`).
- Clips for social: 30-60 s stretches that stand alone, reframed vertical
  (`short-form-reels`).

## Before you say it is done

`watch_video` across the whole edit: no clipped first or last syllables,
no doubled words at cuts, pacing even, voice clean and level, captions in
sync.
