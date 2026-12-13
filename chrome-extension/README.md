# HORMACHUELOS for Chrome

Lets HORMACHUELOS computer use work in the user's own Chrome. The browser tools take `target: "chrome"`; the app sends each action through its native messaging host (`com.hormachuelos.chrome`, the app's own exe) to this extension, which drives the chat's tab with `chrome.debugger`.

- Each chat gets one tab, always inside the **HORMACHUELOS** tab group. A tab dragged out of the group is left alone.
- Chrome's own pages (`chrome://` and similar) and the Web Store are refused.
- `read` lists elements from `Accessibility.getFullAXTree` with refs (`e12`) that stay the same until the page navigates (`refs.js`). Click, hover and drag also aim by visible `text`, matched against the same tree (`findByText`).
- The side panel shows the version and has an update button (`requestUpdateCheck`, then `reload` to install, never mid-task). Updates themselves are new store versions: see `store/README.md`, "Releasing updates" (`store/publish.mjs` uploads and submits from the command line).
- Speed (0.2.2): `open` waits for the DOM, not for every ad and tracker (`waitForLoad`, 8 s cap). `open`, `click`, `press` and `type` with `submit` return `page` (address and title, plus up to 60 elements with fresh refs when the page changed: `observe`), so the model skips a `read` turn. `screenshot` takes `jpeg: true` (quality 70) and returns it under the same `png` key with `format: "jpeg"`; the app turns it into a PNG at CSS size.
- `upload` puts files from the PC into the page's file input with `DOM.setFileInputFiles`, so Chrome's own picker never opens. Below Full access every upload waits for the user's yes.
- `click` takes `button` (left, right, middle) and `clicks` (1 to 3); `press` takes shortcuts such as `Control+A` or `Shift+Tab`, sent with their modifiers held down (`keys.js`).
- Site testing (0.3.1): `open` takes `device` (the pane's preset ids: `iphone`, `pixel`, `ipad` and the rest in `devices.js`; `desktop` takes it back) and `check`. A device sets the tab's screen size, touch and browser identity before the page loads (`Emulation.*`), so the first request already says phone. With `check` on, the tab's uncaught errors and `console.error` calls (`Runtime`) and its failed requests and the browser's own errors (`Log`) are kept in `problems.js`, and what is new rides on the page look of `open`, `read`, `click`, `press` and a submitted `type` as `page.problems` (each once, with a `count`; `problemsLeftOut` past 30). Both stay with the tab from page to page, follow it into a tab a click opens, and are kept in session storage so a restarted worker puts them back. `open` says `device` and `checking` back, which is how the app tells an extension from before them. Neither Runtime nor Log is on for a tab that is not being tested: a site's bot check can notice Runtime's reporting. Requests the user's ad blocker stopped and errors from other extensions are left out.
- A password field refuses typing. Clicks or Enter presses (Control+Enter too) that send, submit, pay or delete wait for the user's yes in the app below Full access (`chrome::commit_need`); at Full access nothing asks.
- The toolbar button shows **ON** while the app is connected. Clicking it (or Alt+Shift+H) opens the **side panel** (`sidepanel.html`): type a task and the app runs it as a desk chat, so approvals ask in the app and in the panel; the panel shows the chat's steps live, with Stop, New task and Recent tasks. The tab you are on goes along as a line under the task unless you remove it. Panel messages travel as `{panel: ...}` frames with no id over the same native port; the app emits them as the `chrome-panel` event and answers with the `chrome_panel` command (`src/chrome-panel.ts`). The panel needs app 0.2.105 or later; an older app never answers, and the panel says so after 10 s. While the app runs elevated (full desktop control), the panel takes no tasks and says why: any program of the user's can reach the pipe, which lets medium-integrity Chrome in, so an elevated app taking tasks from it would be a way past UAC. The app's own browser steps still reach Chrome.

## Try it unpacked

1. The host is registered for this user each time a release build of the app starts (`chrome::register_on_start`), so no installer step is needed. It writes the host manifest pointing at that copy and, on Windows, `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.hormachuelos.chrome`. On a Mac the manifest goes in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`, on Linux in `~/.config/google-chrome/NativeMessagingHosts`, and an AppImage registers the image itself. Nothing is rewritten when it already says the same. A dev build never registers itself on start; to point Chrome at one on purpose:
   `hormachuelos --register-chrome-host [extra-extension-id]`
2. In Chrome, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick this folder. The `key` in `manifest.json` fixes the id at `ammkgoefdjdeogjdgjlnjplmafjoppdk`, which the host manifest allows.
3. Run the app (a build with `chrome.rs`). The button turns ON.

To undo the registration on Windows: `reg delete HKCU\Software\Google\Chrome\NativeMessagingHosts\com.hormachuelos.chrome /f`.

## Tests

- Ref mapping, shortcuts, the panel's model, device views and the problem log: `node --test chrome-extension/*.test.mjs`
- Framing, commit rules and schemas: `cargo test --lib chrome::` in `src-tauri`
- Live, in a real Chrome with the extension loaded and the host registered: `cargo test --lib chrome::tests::live -- --ignored --nocapture`

## Not done yet

- Web Store publishing, which needs the owner's developer account. The package, listing text and privacy policy draft are ready in [`store/`](store/README.md), with the step that adds the store's id to `EXTENSION_IDS` in `src-tauri/src/chrome.rs`.
