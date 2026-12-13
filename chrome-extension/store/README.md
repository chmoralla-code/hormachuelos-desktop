# Chrome Web Store: ready to upload, not uploaded

Publishing needs the owner's own Chrome Web Store developer account, so the upload is left to them. Everything else is here.

## 1. Build the package

```
node chrome-extension/store/pack.mjs
```

This writes `chrome-extension/store/dist/hormachuelos-chrome-<version>.zip` (ignored by git). The zip holds `manifest.json`, `background.js`, `refs.js` and `icons/`. The manifest's `key` field is left out, because the store refuses it and gives the item an id of its own. The same files always make the same zip.

Bump `version` in `manifest.json` before each new upload; the store refuses a version it has seen.

## 2. Upload a draft

1. Open the developer dashboard at https://chrome.google.com/webstore/devconsole. Sign in with the account that will own the listing (registering costs a one-time fee).
2. Choose **New item** and upload the zip.
3. Fill in the store listing, privacy practices and permission reasons from [LISTING.md](LISTING.md).
4. Host [PRIVACY.md](PRIVACY.md) at a public address, for example a page on the website, and paste that address as the privacy policy. Fill in the contact line first.
5. Add at least one screenshot (1280x800 or 640x400). A good one shows a HORMACHUELOS chat beside Chrome with the orange **HORMACHUELOS** tab group.

## 3. Let the store copy in, before it goes public

The dashboard shows the item's id (32 letters a-p) as soon as the first draft is uploaded. That id must be allowed by the app's native messaging host, or a store install cannot connect. Chrome would report "Access to the specified native messaging host is forbidden".

1. Add the id to `EXTENSION_IDS` in `src-tauri/src/chrome.rs`, next to the unpacked id:
   ```rust
   pub const EXTENSION_IDS: &[&str] = &[EXTENSION_ID, "<store id>"];
   ```
2. Ship an app release with it. Each release build rewrites the host manifest's `allowed_origins` when it starts (`chrome::register_on_start`), so users pick it up on their next launch.
3. Only then submit the store item for review and publishing.

To try a store install against a dev build before that release, run `hormachuelos --register-chrome-host <store id>`.

## What review will look at

- The `debugger` permission and `<all_urls>` usually mean an in-depth review. LISTING.md explains each one.
- While the extension drives a tab, Chrome shows its own "HORMACHUELOS started debugging this browser" bar. That is expected and cannot be hidden, so the listing says so.

## Releasing updates

The store forbids an extension from fetching or running code of its own, so there is no way to ship new behaviour past review: every update is a new version the store approved. What can be automated is everything around that.

**One command instead of the dashboard** (`publish.mjs` uses the store's API v2):

```
node chrome-extension/store/publish.mjs               # pack, upload, submit for review
node chrome-extension/store/publish.mjs --upload-only # upload a draft, submit it from the dashboard
node chrome-extension/store/publish.mjs --dry-run     # check the setup, call nothing
```

Bump `version` in `manifest.json` first; the store refuses a version it has seen. Review still happens (usually a few days, per the store). Once a version is approved, Chrome installs it on users' machines by itself, within hours.

**Users who want it now:** the side panel has an update button (the download arrow, next to the version). It asks Chrome to check at once; when an update is found the button turns green and a second click installs it (never while a task is running).

**One-time setup for `publish.mjs`** (from https://developer.chrome.com/docs/webstore/using-api):

1. In Google Cloud, make a project, enable the **Chrome Web Store API**, set up the OAuth consent screen (External, your own Google account as a test user) and create an OAuth client of type **Web application** with `https://developers.google.com/oauthplayground` as an authorized redirect URI.
2. Open the OAuth 2.0 Playground, tick "Use your own OAuth credentials" and enter that client id and secret, authorize the scope `https://www.googleapis.com/auth/chromewebstore` with the account that owns the listing, and exchange the code. Keep the **refresh token**. (A consent screen left in Testing makes Google expire the token after 7 days; publish the consent screen, or repeat this step.)
3. The account needs 2-step verification on. The **publisher id** is under Settings in the dashboard.
4. Put the four values in your own environment, never in the repo:
   `CWS_PUBLISHER_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`.

`publish.test.mjs` runs the whole flow (token, upload, wait, publish) against a local stand-in for the store: `node --test chrome-extension/store/publish.test.mjs`. It has not been run against the live store: the `fetchStatus` field it reads (`lastAsyncUploadState`) is the one thing taken from memory, not from the docs, so if a long upload ever reports odd states, read the dashboard.

