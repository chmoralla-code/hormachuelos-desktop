---
name: audio-for-video
description: Sound for videos - voiceover from text (English or Filipino voices), background music that dips under speech, noise removal, even loudness for social media, fades, and trimming silence.
---

# Audio for video

Viewers forgive soft video; they leave over bad sound. Clean speech, music
under it, and a loudness that matches other videos on the platform.

## Voiceover from text

Free Microsoft neural voices through `edge-tts` (needs internet):
- install once: `pip install edge-tts`
- run as a module - the `edge-tts` command is often not on PATH on Windows:
  `python -m edge_tts --voice en-US-AndrewNeural --text "Welcome to our store." --write-media vo.mp3`
- Voices: `en-US-AndrewNeural`, `en-US-AriaNeural`, `en-US-GuyNeural`,
  `en-US-JennyNeural`; Filipino: `fil-PH-AngeloNeural`, `fil-PH-BlessicaNeural`.
  List all: `python -m edge_tts --list-voices`.
- Pace: `--rate=+8%`, pitch `--pitch=-2Hz`. Write numbers and prices the way
  they should be read ("ninety-nine pesos").
- One file per line or scene makes timing to the picture easy; join them with
  `concat` (see `video-editing`) and gaps of `anullsrc` silence.

## Clean up recorded speech

`ffmpeg -i in.mp4 -af "highpass=f=80,afftdn=nf=-25" -c:v copy out.mp4`
(highpass removes rumble; `afftdn` lowers steady hiss and fan noise - raise
`nf` toward -20 for stronger cleaning, stop before voices sound watery).

## Music under speech (ducking)

Music drops automatically while someone talks:
```
ffmpeg -i video.mp4 -i music.mp3 -filter_complex "[1:a]volume=0.35,aformat=channel_layouts=stereo[m];[0:a]aformat=channel_layouts=stereo,asplit=2[v][key];[m][key]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=350[ducked];[v][ducked]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5[a]" -map 0:v -map "[a]" -c:v copy out.mp4
```
Music only, with fades, cut to the video's length (here 12 s):
`ffmpeg -i video.mp4 -i music.mp3 -filter_complex "[1:a]atrim=0:12,afade=t=in:d=1,afade=t=out:st=10.5:d=1.5,volume=0.6[m]" -map 0:v -map "[m]" -c:v copy out.mp4`

Use music the user owns or royalty-free music (YouTube Audio Library,
Pixabay Music). Never pull copyrighted songs into a client video; trending
TikTok sounds are added inside the app.

## Loudness

Social platforms: about **-14 LUFS**, peaks below -1.5 dB:
`ffmpeg -i in.mp4 -af "loudnorm=I=-14:TP=-1.5:LRA=11" -ar 48000 -c:v copy out.mp4`
Check: `ffmpeg -i out.mp4 -af ebur128 -f null -` (the summary's "I:" line).

## Silence

Trim dead air at the start and end:
`-af "silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_threshold=-45dB:stop_duration=0.8"`
To jump-cut pauses inside a talking video (video and audio together), use
the `talking-head-podcast` skill's `cut-silences.mjs`.

## Other

- Extract the audio: `ffmpeg -i in.mp4 -vn -c:a libmp3lame -q:a 2 out.mp3`
- Sound effects (whoosh on transitions, pop on text) at low volume, on the cut.
- Cut to music: find the beat by ear or the track's BPM (one beat =
  60/BPM s) and place cuts on beats.

## Before you say it is done

Listen through `watch_video`'s windows and check: speech clear over music,
no clipping or pumping, no sudden jumps in volume between clips, music ends
with a fade not a chop, loudness near -14 LUFS (`ebur128`).
