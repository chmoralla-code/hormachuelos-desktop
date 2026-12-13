# Filming a real desktop app - computer use + a live recording

This is how a software ad is made when the product is a real program on this
PC: a website, a native app, a game, a CLI in its terminal. The footage is
the real window, recorded live while the computer-use tools drive it. The
scene then frames that footage and adds camera, captions and sound.

Do not write your own PowerShell to find windows (Get-Process, Win32 rects,
`PrintWindow`). That is what goes wrong: it grabs a helper or hidden window,
it fights a minimized frame, and it burns minutes on a thing two app tools
answer. The app already has computer use - use it.

## The order (do not reorder)

1. **Find the window** with `desktop_windows` - not a shell script.
2. **Bring it up** with `desktop_focus` and `maximize: true`.
3. **Look at it** with `take_screenshot` target `screen`, and actually read
   the picture. A window can be "visible" and still be behind something.
4. **Start the recording** (ffmpeg, below) and wait out its ~2s start-up.
5. **Drive the app one action per screenshot**, desktop tools only.
6. **Stop the recording**, then pull frames and look at them.
7. **Build the scene** around the footage and render it.

## When the app is the project you are working in

If the software is the project open in this workspace (a Tauri, Electron or
web app with a dev server such as `localhost:1420`), there are two honest
sources of footage - pick one, do not fight the window for an hour:

- **The running desktop app** - the path below. Use it when the ad needs
  native parts (window chrome, tray, file dialogs, system features).
- **Its own frontend in the browser** - `browser_open` the dev server URL,
  drive it with `browser_click`/`browser_type`, and record with
  Playwright video (`references/site-tour.md`). Use it when the ad is about
  the UI itself; it is the same real interface and never minimizes.

Start the app with the project's own command (`npm run tauri dev`, as the
project says) in the background and wait for its window with
`desktop_wait` - never launch the built exe by hand alongside a dev copy.
Two copies of the same app is what made an earlier run look like "the
process refuses to close".

## 1-3. Find, raise, and look

```
desktop_windows                       -> every open window: title, app, screen,
                                         size (WxH), minimized, maximized,
                                         focused, covered_by_other, own
desktop_focus {"window": "the app", "maximize": true}
take_screenshot {"target": "screen"}
```

- Pick the window by app, then by the largest area that is not `own` (the
  software's own frame). A tiny helper window next to the real one is a
  wrapper or a splash - ignore it.
- If the right window is `minimized: true`, **do not try to move it**.
  `desktop_focus` restores a minimized window; that is what it is for. If it
  stays minimized after focus, `desktop_launch` the same target once - it
  brings the existing window forward instead of starting a second copy. If
  that also fails, the app has no usable window on this PC: say so and ask
  the user to open it, instead of relaunching the app under them.
  Relaunching loses the state the ad is meant to show.
- **"Windows won't let me move it" is not a diagnosis.** It is the thing
  that happens when you reach for `SetWindowPos`/`MoveWindow` on a window
  you have not restored first. The tools do not move windows to capture
  them; the recording films a whole screen, so the window only has to be
  maximized on it, never moved.
- **Do not investigate manifests or integrity levels.** `desktop_focus`
  already answers the one case where that matters: when it says "Windows
  refused to restore that window", the app runs as administrator and no
  tool may touch it. When the app is the user's own project (its source is
  in the workspace), build a filming copy that runs without admin: copy
  the project, set `requestedExecutionLevel level="asInvoker"` in the
  copy's manifest, and give the copy its own app identifier (for Tauri,
  `"identifier"` in `tauri.conf.json`, e.g. add `.film`) - then build it
  there. The new identifier gives the copy its own storage, so it opens
  clean and can never change the user's saved workspace, panes or settings.
  Never close, delete or rearrange the user's own panes or data to get a
  clean shot.
  Otherwise tell the user and ask them to click it on the taskbar
  - never spawn `taskkill`, `Get-CimInstance` or a `DllImport` of `user32`
  to force it. Every other case, `desktop_windows` states plainly (minimized,
  covered, gone) - read that answer and act on it.
- **Never `taskkill` the app being advertised.** Two copies fighting looks
  like "the process refuses to close"; the fix is `desktop_launch` on the
  right target, not killing the user's session and losing the state you
  were about to film.
- If the intended window is `covered_by_other: true`, something is over the
  middle of it, so a recording would film that instead. Focus it (the
  `desktop_focus` result reports the field again, so you can see it went
  `false`), minimize whatever is on top, or film a screen the user is not
  working on. Screen recording captures what is on the desk, not what is
  behind things. It reads `false` for a minimized window - there is nothing
  to be covered by until it is restored.
- Read the screenshot. Name the control you are about to use and confirm you
  can see it. Never drive from what the window "probably" shows.

## 4. Record it for real

Record with `ffmpeg` and **`ddagrab`** (Windows Desktop Duplication). It
captures the screen's real pixels at any display scaling. Record with
`draw_mouse=0`: ddagrab's own pointer can come out with a white box behind
it. Log where the pointer goes during each take instead, and draw a clean
one in the scene with `M.pointer` (section 7). Do not use `gdigrab`: on a screen set to 125% or
150% it records shrunken "logical" pixels, so every word comes out soft, and
it leaves the pointer out.

One line (the app's shell is PowerShell, where `\` does not continue a line):

```
ffmpeg -y -f lavfi -i "ddagrab=output_idx=1:framerate=30:draw_mouse=0" -t 20 -vf "hwdownload,format=bgra" -c:v libx264 -preset ultrafast -crf 16 -pix_fmt yuv420p take1.mp4
```

- **`output_idx` picks the screen** (0 is usually the main one). Prefer a
  screen the user is not working on: maximize the app there with
  `desktop_focus`, and the recording is the app edge to edge, with nothing
  of the user's own screen in it. Take a 1-second test take of each index
  and read its frame to know which is which.
- `desktop_screens` gives each screen two sizes: `size` is the logical desktop
  (what Windows lays out at, shrunk by the display's scaling) and `pixels` is
  what a recording of that monitor actually captures. **Read `pixels`** - that
  is the recording's size, and on a 125% or 150% display the two differ.
  `ddagrab` still needs no scale arithmetic of its own.
- To leave the taskbar (clock, weather, notifications) out, crop it on the
  same command: add `crop=iw:ih-48:0:0` after `format=bgra` - read the real
  taskbar height off the test frame first. The taskbar height is in the
  recorded (physical) pixels, so measure it on the take, not in a screenshot
  of the logical desktop.
- **Short takes, one per feature.** Start a take, do one thing, let `-t`
  end it, start the next. A take is 8-20 seconds; the film never needs a
  speed ramp to hide waiting.
- Run each take **in the background** (`run_command` with `background:
  true`) and act once it has started. Let `-t` end it - a killed MP4 has no
  index. When a take may need stopping early, write `take1.mkv` instead (a
  cut MKV still plays) and remux it afterwards.
- `-crf 16` keeps UI text sharp. The final encode happens once, in
  `render-video.mjs`.
- `ddagrab` records **no audio**; the sound is built in the scene step.
- Then `watch_video` the take before building anything.

## 5. Drive it honestly

| Goal | Use |
|---|---|
| Press a named control | `desktop_click` with `element` (no coordinates, works behind windows) |
| Press by position | `take_screenshot` -> read -> `desktop_click` with `x`,`y` |
| Type | `desktop_type` (`element` first to focus the field) |
| Keys / shortcuts | `desktop_keys` |
| Hover a menu | `desktop_move` |
| Scroll | `desktop_scroll` |
| Wait for a page or state | `desktop_wait` (`window`, `change`, or `ms`) |
| A scripted pointer path | `desktop_draw` with the whole point list |

Rules that keep the footage usable:

- **Look again after the window moves.** Maximizing, moving it to another
  screen (`win+shift+right`) or restoring it changes every position in
  it. Take a fresh `take_screenshot` (and a fresh `desktop_find`) before
  the next click - coordinates read before the move land on the wrong
  control.
- **One screenshot, one action.** Look after anything that changes the
  screen. A wrong click is a real click on the user's PC.
- Move slowly and deliberately - the moves are the film. Stay on the beat:
  the recording is real time, so a 1.5s pause reads as a 1.5s pause.
- The software's own window is off limits; a click over it is refused.
  That is why the app is filmed out-of-process on the desktop.
- Anything irreversible (buy, send, delete) is not a demo beat. Use a test
  account or stop before the commit button.
- Log each interaction as it happens: `{name, start_ms, end_ms, box}`. The
  times are wall-clock offsets from recording start - the sound cues and the
  camera pushes are built from them.

## 6. Look at the recording before building anything

```
watch_video {"path": "rec.mp4"}
```

Read the contact sheet. Check it shows the real app, in focus, not a splash,
not a gate, not a black frame. Common failures and their cause:

| What you see | Cause | Fix |
|---|---|---|
| Black or empty frames | window minimized, or a coverage window on top | focus it, look, record again |
| Wrong app / helper window | picked a wrapper window | pick by app + area in `desktop_windows` |
| Soft, blurry text | recorded with gdigrab on a scaled screen | record with ddagrab |
| White box behind the pointer | recorded with `draw_mouse=1` | record with `draw_mouse=0` and draw the pointer in the scene |
| No pointer in the scene | the drawn pointer was not added | `take-track.mjs`, then `M.pointer(rec, TRACK)` |
| Text too small | recorded the whole screen | record the window rect, or push the camera in the scene |

## 7. Build the scene around it

The scene stays deterministic - the recording is played by time, not by the
browser. The pointer and the camera come from the take's own log, not from
guesses: run

```
node video/take-track.mjs --run video/run-<id>       # writes video/run-<id>/track.js
```

It puts every logged step on the take's clock (seconds into `take.mp4`) and
into the recording's pixels, and adds the auto camera: push in on each click
or hover, hold while the next target is still mid-frame, pan to one further
off, pull back out for a scroll or drag and after 1.2s of nothing. A step can
set its own `"zoom": 1.5`, or `"zoom": false` to stay out. The push never goes
past 2.2x, or 2x the recording's pixels (`--out-w` is the film's width), so
text stays sharp.

```html
<div class="stage"><div class="view">
  <div class="rec"><video src="take.mp4" muted playsinline preload="auto"></video></div>
</div></div>
<script src="motion.js"></script>
<script src="track.js"></script>
<script>
// .rec holds the video at its recorded size (TRACK.rec). The camera
// transforms .rec, and the drawn pointer lives inside it, so one transform
// moves both and the pointer stays on the button it is pressing. Shortcut
// keycaps go on .view, outside the zoom.
const view = document.querySelector(".view");
const rec = document.querySelector(".rec");
const v = rec.querySelector("video");
const ptr = M.pointer(rec, TRACK, { style: "mac", color: "#7c5cff", hud: view });
window.ready = v.play().then(() => v.pause());
window.seek = (t) => {
  const tt = SYNC + t;               // SYNC = where the tour starts in take.mp4
  v.currentTime = tt;
  const cam = M.zoomAt(TRACK, tt);
  rec.style.transform = M.push(cam, cam.zoom, ...TRACK.rec, W, H).transform;
  ptr.at(tt, cam.zoom);              // one size on screen at any zoom
};
</script>
```

`render-video.mjs` already settles every `<video>` before each frame, so a
seeked frame is presented, never a stale one.

- **Camera**: `M.zoomAt(TRACK, t)` is the auto camera. To frame a beat by
  hand instead, `M.push` into its box and `M.camLerp` with
  `M.ease.inOutCubic` over ~0.75s; add a slow 3% drift so a held shot is
  never frozen.
- **Pointer**: the capture has no cursor; `M.pointer` draws one from the
  log. It glides between targets on a slight arc with a small overshoot,
  fades in on its first move and out after 2s idle. Over a click or hover
  target it turns to a hand, grows a little and gets a halo; a press
  squashes it and sends out a ring (two for a double click); a drag leaves
  a trail; typing shows an I-beam with a soft glow at the field; a
  shortcut shows its keycaps low on the frame. On a phone take
  (`device: "adb"`) it is a finger dot on each tap, with no travel between.
  Styles: `mac`, `windows`, `dot`, `brand` (filled in `color`), and the
  stickers `watermelon`, `plane`, `red`, `cheese`, `pixel`, `wand`, `dart`,
  `rocket`, `pen` (flat, outlined, each ringing in its own colour unless
  `color` is given; a sticker keeps its shape over a target). Pick one that
  fits the product's look: a sticker for a playful app or game, `mac` or
  `windows` for a tool. `size` is in recording pixels (default 2.2% of its
  width, 2.8% for a sticker). `M.pointerState(TRACK, t)`
  returns the same state as numbers, for a custom drawing.

- **Frame it**: `M.browser()` for a web app, a plain window chrome for a
  desktop app. Full-bleed capture reads as a screengrab, not an ad.
- **Captions** come from the product's own words - labels and values you
  read on screen, never invented ones.

Mix sound from the same log: `mix-audio.mjs` with the music bed plus a
`click`/`key` cue at each logged interaction, so the click you hear is the
click you see.

## Before rendering

Run `check-scene.mjs`. It proves `seek(t)` is deterministic; a scene that
drives the `<video>` from `setInterval` or `requestAnimationFrame` will fail
here, which is correct - set `currentTime` from `t` only.

Then render, `watch_video` the result, `score-video.mjs` it, and fix what the
score names. A recording that is blurry, off-window, or missing the product
is not fixed in the scene - record it again.

## Android apps (APK) - record on the phone or emulator

An APK is filmed on a device, not on the desktop: the phone's own recorder
captures its real pixels at full resolution, and adb drives it with no
window to find. Run each line with `run_command`.

```
adb devices                                         # one device listed, state "device"
adb install -r app.apk                              # only if it is not installed yet
adb shell settings put system show_touches 0        # off: the scene draws each tap from the log
adb shell monkey -p com.example.app 1               # open the app
adb exec-out screencap -p > look.png                # look before every tap
adb shell screenrecord --bit-rate 12000000 --time-limit 20 /sdcard/take1.mp4
adb shell input tap 540 1600                        # coordinates from look.png
adb shell input text "hello"
adb shell input swipe 540 1800 540 600 400          # scroll
adb pull /sdcard/take1.mp4
```

- Start `screenrecord` in the background, act, and let `--time-limit` end
  it (max 180s per take). For longer takes use `scrcpy --record take.mp4`
  when scrcpy is installed.
- Same discipline as the desktop: read `look.png`, one tap, look again.
  Coordinates are the phone's real pixels, exactly as in the screenshot.
- Same gates: no error toast, no permission dialog left open, no personal
  notifications (turn on Do Not Disturb), nothing frozen.
- In the scene, put the take in `M.phone()` and push the camera into each
  tap the same way as a desktop recording.

## Two traps that look like shortcuts

- **`os error 740` is the admin case.** A `desktop_launch` that returns
  `os error 740` is saying, in its own words, that the program's manifest
  demands administrator and this copy does not have it, so no tool here can
  drive that window. Read the message - it names the next step. When the
  program's source is in the workspace, build the filming copy
  (`asInvoker`, above) and launch that; otherwise stop and tell the user.
  Do not retry the launch and do not fall back to anything else.
  A UAC prompt appearing is the same case from the other side: the user is
  being asked to elevate, and an elevated window is just as undriveable.
- **Never reuse an old recording without gating it first.** An earlier
  take lying in the project (`live.mkv`, `live_fixed.mp4`, a previous
  run's footage) is not "good news" - it is usually the very capture that
  produced the video the user is unhappy with. Run every gate below on it
  first; if it fails one (a missing duration, soft text, an error on
  screen), record fresh. A remake built from the same failed footage
  inherits every one of its faults.

## Gates a recording must pass before it becomes a video

These are measured, not judged by eye. A recording that fails one is
re-recorded; editing cannot repair it.

1. **Sharp source pixels.** Record with `ddagrab`, never `gdigrab` (which
   shrinks the frame on a scaled screen - the failure that reads as "bad
   quality" everywhere). Crop a frame of the first test take and read the
   smallest text at 1:1 before driving the tour.
2. **Not truncated.** Stopping ffmpeg early leaves an MP4 without its index.
   Let `-t` end the take; when you must stop early, record to `.mkv` (a cut
   MKV still plays) and remux it to MP4 afterwards. A capture whose
   `ffprobe` `format=duration` is missing is a killed write: re-record.
3. **Few encode generations.** Each re-encode softens text again. Record
   once at the take command's `-crf 16` (see the recording command above),
   cut with stream copy where possible, and let `render-video.mjs` do the
   single final encode at its own `-crf 20`. Two generations total: the take,
   then the film.
4. **Loudness.** The delivered file needs roughly -14 LUFS integrated
   (`ffmpeg -af ebur128`). A bed mixed at a low `volume=` reads as silence
   on laptop speakers - measure, do not trust how it sounded in the editor.
5. **No app errors on screen.** Look at the contact sheet at every beat. A
   red error toast, "could not find X", "would not dock", an empty state or a
   menu left open is a failed take. Drive the app to a working state first;
   if it cannot reach one, stop and tell the user instead of filming it.
6. **Motion in every beat.** A beat that holds the same pixels for more than
   about 2 seconds is dead air. The camera push or the cursor must be moving;
   if the product itself is idle, cut the beat, do not slow it down to fill.
7. **Nothing personal in frame.** Clock, weather, account names, file paths
   with a username, notifications and chat previews: hide the taskbar, size
   the window to cover the tray, and use a demo account or a clean path.
8. **Real time, not speed ramps.** Recording at 30 fps and then `setpts`
   speeding it up makes the few actions snap and the waits still feel long.
   Instead record only the moments that matter: start the capture, act,
   stop, start the next. Each beat is then short by construction.
