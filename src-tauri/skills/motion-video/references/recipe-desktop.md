# Recipe: desktop software on this PC

Use this for any program that runs on the PC: a desktop app, a terminal tool,
a game. Read `app-recording.md` for the window and permission rungs; this file
is the order of work and the commands. Every step below is a command or a
gate - do not improvise a different sequence.

## The fast path - screens, not a take

Most software ads show the program's screens, not someone using it. For
those, skip the take (steps 4-7 below):

1. Steps 1-3 below: run folder, inventory, brief, the program in front with
   `desktop_focus` (`maximize: true`).
2. `node video/capture-desktop.mjs --window "<title>" --run $run --name main --inventory $run/inventory.json --find "<words>"`
   - the window and one crop per panel, each found by the program's own
   control names (UI Automation). For another page or tab:
   `--name settings --click "Settings" --find "<words>"`. `--click` needs the
   control's exact name (`shots/<name>.words.json` lists them all) and only
   clicks a point the window owns - it never clicks into another program.
   Never click anything that sends, deletes, buys or changes the user's data.
3. Copy `site-promo.html`, fill `FILM` with those shots and the inventory's
   words, then `finish-film.mjs --draft` and `finish-film.mjs` (SKILL.md,
   "The fast path").

It refuses a minimized or covered window, and cannot read a program run as
administrator - say so and ask. Windows only; on macOS, record the take.
Record the take below when the film must show the program working: typing,
dragging, a result appearing.

## The order

1. **New run folder.** `video/run-<id>/` with an id the run has not used
   before (a timestamp is fine). Everything for this film goes inside it.

2. **Inventory the product.** The shot list may only show what the product
   really does.
   - With the source in the workspace:
     `node inventory.mjs <project> --out video/run-<id>/inventory.json --brand "<name>" --kind desktop`
   - Without source (an installed program): write `inventory.json` by hand
     from the program's own menus and screens, each feature with a source -
     the screenshot path is a valid source. Three features at least.

   Then the brief - the user's words kept, the gaps filled, two questions at
   most (see SKILL.md, "The brief"):
   `node make-brief.mjs --run video/run-<id> --prompt "<the user's message>" --inventory video/run-<id>/inventory.json --kind desktop`

3. **Get the product in front, on its own screen.**
   - `desktop_windows` - find the product's window and its state.
   - `desktop_focus {"window": "<app>", "maximize": true}` - then read the
     result: `covered_by_other: false` is the confirmation to film.
   - `take_screenshot {"target": "screen", "screen": "<n>"}` - look at it.
     Note the window's title exactly as `desktop_windows` shows it.
   - `desktop_screens` gives each screen's size, origin and scale. Use those
     numbers, not the picture's, for everything below.
   - Crop out the taskbar: `W:H:0:0` where H is the screen's height minus the
     taskbar's, in the screen's physical pixels (its size from
     `desktop_screens` times its scale, e.g. 1.25 on screen 1, 1.0 on
     screen 2). For screen 2 here, a 40px taskbar at scale 1.0 is `1920:1040:0:0`.

4. **Write the script** as `video/run-<id>/actions.json`, following
   `actions.schema.json`. Rules:
   - One shot per inventory feature you show; `feature` is its id (F1...).
   - Coordinates are in the screen's logical pixels (the size `desktop_screens`
     reports), measured from the screen's own top-left - not from the
     picture. The picture from `take_screenshot` is scaled down, so convert:
     `x = x_in_picture * screen_width / picture_width`, the same for y.
     `--origin` adds the screen's own position on the desktop.
   - Keep each shot short (5-8 seconds of action). Put a `wait` where the
     app needs to draw.
   - No steps that change the user's data, send messages, or open
     anything outside the product's own window.

5. **Check the script without touching the screen.**
   `node run-actions.mjs video/run-<id>/actions.json --run video/run-<id> --backend desktop --dry --inventory video/run-<id>/inventory.json --size <W>x<H>`
   A failure here names the step that is wrong. Fix the script; the take has
   not started.

6. **Record the take.** One command records, performs the script and runs the
   footage gate:
   `node record-take.mjs --run video/run-<id> --backend desktop --actions video/run-<id>/actions.json --app "<name>" --window-title "<title from desktop_windows>" --output-idx <n> --origin <x>,<y> --size <logical W>x<logical H> --crop <W>:<H>:0:0 --inventory video/run-<id>/inventory.json`
   - `--output-idx` is the screen's index for the recorder (screen 2 on this
     PC is `1`); `--origin` is that screen's top-left in pointer pixels
     (`1920,0` for screen 2 here).
   - `--python` picks the Python with pyautogui (the `HM_PYTHON` variable works
     too). It must be the one with pyautogui installed.
   - A run folder that already has a take is refused. Start a new run.
   - If the footage gate fails, the take is not usable. Record again - a new
     run folder - rather than cutting around it.

7. **Watch the take** with `watch_video`. Name the app in frame out loud. A
   failure state on screen (an error box, a login, a splash) means the take
   is wrong even if the gate passed.

8. **Build the scene** from the shots that passed, with each card's copy
   cited to the inventory. Then `check-claims.mjs` against the inventory.

9. **Render, check the brief, score, retake only what the score names.**
   `node check-brief.mjs <film>.mp4 --brief video/run-<id>/brief.json` first
   (shape, length, sound). Then score with
   `node score-video.mjs <film>.mp4 --require 9`. Below 9, run
   `node retake-plan.mjs video/run-<id>/score.json --shots <shots.json> --round <1|2>`
   and record again only the shots it lists, each in its own new run folder.
   After round 2, hand over with the score.

## What this recipe does not do

- It does not make a take of a product that cannot be captured - a login wall
  the user has not provided, a window that refuses focus. Say so and ask.
- The desktop backend is for one screen at a time. A window stretched across
  screens with different scaling is not filmed as one picture.
- The crop always starts at the screen's own top-left (`W:H:0:0`), and the
  script's coordinates assume the screen's scale is 1.0. On a screen scaled
  above 100% this recipe's coordinates are not checked against the recording;
  film that screen at 100% or say the take was not verified.
