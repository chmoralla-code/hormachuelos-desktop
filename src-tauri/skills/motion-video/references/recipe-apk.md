# Recipe: an Android app (APK)

Use this for an app that runs on a phone. The film is the phone's own screen,
recorded with the phone's screen recorder while the taps and swipes run on
it. Nothing is drawn in the capture; the phone frame is added in the scene.

## Before anything: the phone

- The phone must answer as `device` in `adb devices`. Connect it with USB
  debugging on. No device means no take: say so, and ask.
- Read the screen size: `adb -s <serial> shell wm size`. Pass it as `--size`.
- **Ask before changing the phone's settings.** Demo mode (clean status bar)
  is a setting change; ask first, and put it back afterwards. Installing the
  APK is a file install on the user's phone; ask first too.
- The app must be open and in the state the shot is about. Dismiss permission
  prompts and onboarding as the user would - the take shows the real app.

## The fast path - screens, not a take

An ad of the app's screens (catalog, a price card, a checkout step) needs
stills, not a recording - the same route as a website (SKILL.md, "The fast
path"), with `capture-apk.mjs` in place of `capture-site.mjs`:

```
node video/capture-apk.mjs --serial <id> --run $run --name home
node video/capture-apk.mjs --serial <id> --run $run --name catalog --tap "Services" --find "Facebook Boosts"
node video/capture-apk.mjs --serial <id> --run $run --name pricing --scroll-to "Starting rate" --find "Starting rate"
```

Every step goes by the words on screen (uiautomator), never by pixels: `--tap`
presses the element that shows those words, `--scroll-to` swipes until they
appear, `--find` crops the card that holds them. Each capture also writes
`shots/<name>.words.json`, every text on that screen - read it for the next
`--tap` or `--find` instead of guessing. Then `site-promo.html` (its `phone`
layout) and `finish-film.mjs`, as for a website.

Record a take (below) only when the film must show the app moving: a swipe, a
transition, typing.

## The order (a recorded take)

1. **New run folder** `video/run-<id>/`.

2. **Inventory the app** from its own project, so the claims come from the
   manifest and its strings:
   `node inventory.mjs <project> --out video/run-<id>/inventory.json --brand "<app name>" --kind apk`
   It reads `AndroidManifest.xml` and `res/values/strings.xml`. A feature with
   no source in the code is not claimed in the film.

   Then the brief: `node make-brief.mjs --run video/run-<id> --prompt "<the user's message>" --inventory video/run-<id>/inventory.json --kind apk`
   (see SKILL.md, "The brief").

3. **Check the phone's foreground app** before the take:
   `adb -s <serial> shell dumpsys window windows | grep mCurrentFocus`.
   It must be the app's package. The recorder reads the same line into
   `take.json`, and the footage gate checks the app name against it.

4. **Write the script** as `video/run-<id>/actions.json` (see
   `actions.schema.json`). On a phone:
   - `click` is a tap, `dclick` is two taps, `drag` is a swipe, `scroll` is a
     short swipe (positive `n` swipes up the screen), `key` takes `back`,
     `home`, `enter`, `recent` or `menu`.
   - `hover` does not exist on a phone; the validator refuses it.
   - Coordinates are device pixels from the top-left of the screen - the
     `wm size` numbers, not a scaled screenshot's.
   - Typed text: letters, digits and spaces only in practice; `input text`
     cannot type everything. Keep typed text short and plain.

5. **Check the script without touching the phone:**
   `node run-actions.mjs video/run-<id>/actions.json --run video/run-<id> --backend adb --size <W>x<H> --inventory video/run-<id>/inventory.json --dry`

6. **Record:**
   `node record-take.mjs --run video/run-<id> --backend adb --serial <serial> --actions video/run-<id>/actions.json --size <W>x<H> --app "<package name>" --inventory video/run-<id>/inventory.json`
   - One take is at most 170 seconds, the phone recorder's own limit. Longer
     films are several takes, each in its own run folder.
   - The command stops the phone's recorder with SIGINT (so the file is
     complete), pulls the file, and deletes the copy on the phone.
   - The take is refused by the footage gate when it is frozen, black, or
     has no tone - the same rules as the desktop take.

7. **Watch the take**, and name the app and the screen state in frame.

8. **Scene, claims, render, score, retake** exactly as in
   `recipe-desktop.md` steps 8-9. The phone frame is a scene element around the
   take; it is never part of the recording.

## What this recipe does not do yet

- It has not been run on a phone in this kit's tests (there was no device
  connected when it was written). The tests cover the refusals, the command
  mapping and capture-apk's reading of a screen dump; the first real take
  is the test that counts.
- Apps that need a sign-in the user has not provided cannot be filmed.
