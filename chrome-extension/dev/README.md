# Dev harnesses for the Chrome extension

None of this ships: `store/pack.mjs` zips only the files it lists. Every script needs Windows, Google Chrome 157 or newer, Node 22 or newer, and the app's native host registered (the app does that when it starts, or `hormachuelos --register-chrome-host`).

They start a clean Chrome in a temp profile, load the unpacked extension over a DevTools pipe (`Extensions.loadUnpacked`, which needs `--remote-debugging-pipe --enable-unsafe-extension-debugging`), and set `USERNAME=fakeapp` so the host connects to a fake app on a private pipe instead of the real HORMACHUELOS app. Nothing here touches the user's own Chrome or the running app.

| Script | What it checks | Run |
| --- | --- | --- |
| `actions-test.mjs` | every action against a page that writes down what it felt: clicks (left, right, middle, double, triple), typing and its key events, key presses and shortcuts, dropdown options, hover, scroll, drags and drag-and-drop, upload, frames, dialogs. Headless unless `HEADED=1`; `ONLY=click,type` runs some groups; exit code 1 on a failed check | `node actions-test.mjs <tempdir> [extension folder]` |
| `live-test.mjs` | open, click, press, screenshots (PNG against JPEG), page load with a slow image | `node live-test.mjs <tempdir> <extension folder>` |
| `edge-test.mjs` | late-rendering pages, dialogs, new tabs, errors, password guard, `submit` parsing, concurrency, YouTube | `node edge-test.mjs <tempdir> <extension folder> <cases>`; cases: `spa,nav,errors,concurrent,dialog,newtab,guards,youtube` |
| `panel-test.mjs` | the side panel's version label and update button | `node panel-test.mjs <tempdir> <extension folder>` |
| `host-probe.mjs` | starts the app exe the way Chrome starts its native host and prints what it says | `node host-probe.mjs <exe path>` |
| `chrome-pipe-test.mjs` | loads an extension into a clean Chrome and shows whether Chrome starts the native host | `node chrome-pipe-test.mjs <tempdir> <extension folder>` |
| `live-chrome.mjs` | nothing by itself: keeps a clean headless Chrome with the extension up, so the app's own live tests (`chrome::tests::live_*` in `src-tauri/src/chrome.rs`) run against it and not the user's Chrome | `node live-chrome.mjs <tempdir> <extension folder> [seconds]`, then `USERNAME=fakeapp cargo test --lib --no-default-features chrome::tests::live_site_test -- --ignored --nocapture` |

`<tempdir>` is any folder; each run makes a `cpipe-*` profile folder in it and can leave Chrome helper processes behind, so afterwards end the `chrome.exe` processes whose command line holds `cpipe-` and delete those folders. To compare with an older build, export it first: `git archive HEAD chrome-extension | tar -x -C <somewhere>` and pass that folder. `MINIMIZE=1` starts the test Chrome minimized.

The ids in the extension's own manifest `key` give the unpacked copy the id `ammkgoefdjdeogjdgjlnjplmafjoppdk`, which the host's `allowed_origins` already lists next to the store id.

Chrome starts a native host through `COMSPEC`. In a shell that does not set it, the host never starts and `connectNative` ends with "Failed to start native messaging host."; `live-chrome.mjs` fills it in, and the other scripts need it set.
