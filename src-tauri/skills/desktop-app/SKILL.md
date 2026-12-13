---
name: desktop-app
description: Build and test a desktop app for Windows/Mac/Linux — Tauri vs Electron vs native, window/tray/menu, packaging, auto-update, and testing without taking over the screen. Use for any desktop app request.
---

# Desktop App

A desktop app succeeds or fails on the parts the user never sees until they break: the installer, the first-launch path, the window behaving like a real app. A web page in a frame is not a desktop app — it becomes one when it owns a proper window, a proper bundle, and a proper update story.

## Pick the shell before writing code

| Need | Pick | Why |
|---|---|---|
| Web UI + small bundle + low RAM | **Tauri 2** | Uses the OS WebView (no bundled Chromium), ~10MB installers, Rust core |
| Web UI + guaranteed identical rendering + heavy Node ecosystem | **Electron** | Bundled Chromium — same pixels everywhere, but ~150MB and heavy RAM |
| Maximum native integration, no web UI | **Native** (C# WinUI/WPF on Windows, Swift on macOS) | Full platform API access |
| No UI at all | **CLI tool** — see `project-scaffold` | A window nobody needs is weight nobody wants |

Default to Tauri for a new app unless the request names Electron or needs a Chromium-only API (e.g. WebHID quirks, extension APIs). Never start both.

## The skeleton that works (Tauri 2 + Vite + TypeScript)

```
my-app/
├─ package.json
├─ vite.config.ts
├─ index.html
├─ src/                 # frontend — any framework or none
└─ src-tauri/
   ├─ Cargo.toml
   ├─ tauri.conf.json
   ├─ capabilities/default.json   # the permission grant — required
   └─ src/main.rs
```

- Scaffold: `npm create tauri-app@latest my-app -- --template vanilla-ts` then `npm i`. Pick `vanilla-ts`, `react-ts`, or `vue-ts` — matching whatever UI the request implies.
- `tauri.conf.json` minimum sane edits: `productName` (what shows in the title bar/Start Menu), `identifier` (reverse-DNS, e.g. `com.example.myapp` — never leave `com.tauri.dev`), `app.windows[0]` width/height (1280×800 default, `minWidth`/`minHeight` ~960×600), `bundle.icon` set.
- `capabilities/default.json` must exist and grant only what's used — an empty file means every plugin call fails at runtime with a confusing error. Add permissions per plugin (`"core:event:default"`, `"shell:allow-open"`, etc.).
- Dev loop: `npx tauri dev`. Build: `npx tauri build` → installer lands in `src-tauri/target/release/bundle/` (`.msi`/`.exe` on Windows, `.dmg` on Mac, `.AppImage`/`.deb` on Linux).

## Behave like a desktop app, not a tab

These are what make it feel native instead of a website in a box:

- **Window**: set a real `title`; honor OS conventions (on Windows keep native chrome unless the design demands custom — a custom titlebar must still implement drag regions `data-tauri-drag-region`, min/max/close, and double-click maximize).
- **Single instance**: most utilities should refuse a second copy — plugin `tauri-plugin-single-instance`, focus the existing window on relaunch.
- **Close behavior**: decide explicitly — exit vs minimize-to-tray. Chat/music/daemon apps → tray (plugin `tauri-plugin-tray-icon` + hide window on close). Editors/tools → exit.
- **State storage**: never `localStorage` for settings that must survive — use `tauri-plugin-store` (JSON in app data dir) or `tauri-plugin-sql`. `localStorage` is tied to the WebView and can be wiped by OS cleanup.
- **OS integration** where the request implies it: notifications (`tauri-plugin-notification`), file dialogs (`tauri-plugin-dialog` — the WebView has no native picker), shell open links/files (`tauri-plugin-shell` `open()` — `window.open` does nothing useful in a shell app), clipboard (`tauri-plugin-clipboard-manager`), global shortcuts (`tauri-plugin-global-shortcut`).
- **Menu bar** on Mac is mandatory-feeling (app name, Quit). On Windows it's optional — skip it unless the app needs it; a hamburger menu in-UI is more natural there.
- **Splash/first paint**: the WebView takes a moment — give `index.html` a loading state matching the window background color so first launch never flashes white.

## Frontend still needs a design skill

The UI inside the window follows the same rules as web work: invoke `app-ui` for data-dense apps, `web-design` for anything marketing-flavored, `visual-qa` to screenshot-check before shipping. A desktop app with a generic UI is still generic.

## Test it without taking over the screen

Screenshots and clicks by position are the slowest, costliest and flakiest way to test: every look is a picture, a button that moved a few pixels is missed, the user's mouse is taken, and a stray click can do something real. Go down this list and stop at the first step that answers the question. Never test by clicking around in the window you yourself run in.

1. **Its own tests.** `cargo test` in `src-tauri/`, `npm test` or `node --test` for the front end — seconds, free, and they catch broken logic (not looks). A Rust suite that only passes on Linux (paths, shells) runs in WSL: `wsl -- bash -lc "cd /mnt/c/<path> && cargo test"`.
2. **A stage page for a look-only change.** A tiny HTML page in a scratch folder (never shipped) that imports the app's real CSS and the real component or render function with sample content. Serve it with the project's Vite (`npx vite <folder> --port 5224`, run_command background, waitFor `Local:`), `browser_open` it, `browser_read` for pageErrors, and `take_screenshot` at 375 and 1280 wide, light and dark. No app window needed.
3. **The whole front end in the browser.** `npm run dev` (Vite alone, not `tauri dev`), background with waitFor `Local:`, then `browser_open` the address. Calls into the native side (`invoke`) fail here — stub them on the stage page, or read pageErrors knowing which ones that explains.
4. **The real app through its developer port** — buttons pressed and the screen read as text, the user's mouse untouched.
   - A single-instance app hands a second launch to the copy already installed. Give the dev build its own `identifier` (e.g. `com.example.myapp.dev`) or close the installed app first.
   - Windows, Tauri (WebView2): `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"; npx tauri dev`, run_command background. Electron: `npx electron . --remote-debugging-port=9333`.
   - Then a short Node script (Node 22+ has `WebSocket` built in): GET `http://127.0.0.1:9333/json`, take the `type: "page"` entry's `webSocketDebuggerUrl`, send `Runtime.evaluate` with `{ expression, awaitPromise: true, returnByValue: true }`. Click with `document.querySelector("…").click()`, read with `document.body.innerText`, call a Tauri command with `window.__TAURI_INTERNALS__.invoke("name", { … })`. `Page.captureScreenshot` returns a picture of that window alone.
   - Stop the app when done. On Windows a leftover `msedgewebview2.exe` can hold the port; end it before the next start.
   - Mac (WKWebView) and Linux (WebKitGTK) have no such port: steps 1–3, then step 5.
5. **The real window by its controls** (full-potential computer use, and only when the user asked you to use the screen; otherwise its first step waits for their yes): `desktop_find` lists the window's buttons and fields in words, `desktop_click` / `desktop_type` with `element` press them — no screenshot, no coordinates.
6. **Pictures and clicks by position, last** — also only when asked, and only for what nothing above reaches: the installer, the tray icon, system permission pop-ups, how it looks.

Prove it from files where you can: the app's log, its saved data, a written output file show exactly what happened, more cheaply than a screenshot. Finish by saying what you ran, what you saw, and what you could not check.

## Ship it

- **Icons**: generate one 1024×1024 PNG, then `npx tauri icon icon.png` — it produces every size and `icon.icns`/`.ico` for you.
- **Windows installer**: `tauri build` makes an NSIS `.exe` + `.msi`. Unsigned shows a SmartScreen warning — expected and honest; document it ("click More info → Run anyway") rather than pretending it's fine.
- **Auto-update**: `tauri-plugin-updater` + a signing key (`tauri signer generate`) + a `latest.json` on any static host. Wire it only if the app will actually get updates — a dead updater is worse than none.
- **Before delivering**: build the installer, install it fresh, launch from the Start Menu/desktop icon — not from `tauri dev`. First launch is where config paths, icons, and permissions break.

## Diagnosis

| Symptom | Cause | Fix |
|---|---|---|
| Plugin call errors at runtime | `capabilities/default.json` missing the permission | Add the plugin's permission entry, rebuild |
| White flash then content | WebView paint lag | Set window `backgroundColor`/`index.html` bg to match app theme |
| Settings lost between runs | `localStorage` wiped by WebView cache cleanup | Move to `tauri-plugin-store` |
| `window.open` does nothing | Shell apps have no browser | `tauri-plugin-shell` `open()` |
| Second launch opens a second app | No single-instance guard | `tauri-plugin-single-instance` |
| App looks like a webpage | Browser chrome habits carried over | Set title, remove scroll-bars-on-body, handle resize/orientation, use OS-appropriate patterns |
