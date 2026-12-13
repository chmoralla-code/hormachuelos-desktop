// A clean headless Chrome with the unpacked extension, kept up for the app's own live tests
// (src-tauri/src/chrome.rs, `chrome::tests::live_*`). USERNAME=fakeapp for this Chrome only, so
// its native host meets the test binary's pipe and never the user's running app. Run the tests
// with the same name while this is up:
//
//   node live-chrome.mjs <tempdir> <extension folder> [seconds, default 180]
//   USERNAME=fakeapp cargo test --lib --no-default-features chrome::tests::live_site_test -- --ignored --nocapture
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

const [sp, extPath = "S:/H-O-R-M-A-C-H-U-E-L-O-S/chrome-extension", seconds = "180"] = process.argv.slice(2);
const profile = mkdtempSync(join(sp, "cpipe-"));
const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "--headless=new",
    "about:blank",
  ],
  {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    // Chrome starts a native host through COMSPEC and fails ("Failed to start native
    // messaging host.") without it; a shell started by a tool does not always set it.
    env: { ...process.env, USERNAME: "fakeapp", COMSPEC: process.env.COMSPEC || "C:\\Windows\\System32\\cmd.exe" },
  },
);
const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
let buffer = "";
const waiters = new Map();
fromChrome.on("data", (chunk) => {
  buffer += chunk.toString();
  let cut;
  while ((cut = buffer.indexOf("\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, cut));
    buffer = buffer.slice(cut + 1);
    if (message.id && waiters.has(message.id)) waiters.get(message.id)(message);
  }
});
let next = 1;
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = next++;
    waiters.set(id, resolve);
    toChrome.write(JSON.stringify({ id, method, params }) + "\0");
  });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await wait(3000);
const loaded = await send("Extensions.loadUnpacked", { path: extPath });
console.log("loadUnpacked:", JSON.stringify(loaded.result || loaded.error));
await wait(Number(seconds) * 1000);
chrome.kill();
await wait(500);
process.exit(0);
