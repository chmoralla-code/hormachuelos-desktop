// Start a clean Chrome with a CDP pipe, load the repo extension unpacked, and see if Chrome starts the native host.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

const sp = process.argv[2];
const profile = mkdtempSync(join(sp, "cpipe-"));
const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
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
const send = (method, params = {}, sessionId) =>
  new Promise((resolve) => {
    const id = next++;
    waiters.set(id, resolve);
    toChrome.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
  });
const hosts = () =>
  execSync("powershell -NoProfile -Command \"(Get-CimInstance Win32_Process -Filter \\\"Name='hormachuelos.exe'\\\" | ForEach-Object { $_.ProcessId.ToString() + ' parent=' + $_.ParentProcessId }) -join '; '\"")
    .toString()
    .trim();

await new Promise((r) => setTimeout(r, 4000));
console.log("loadUnpacked:", JSON.stringify(await send("Extensions.loadUnpacked", { path: process.argv[3] || "S:\\H-O-R-M-A-C-H-U-E-L-O-S\\chrome-extension" })));
await new Promise((r) => setTimeout(r, 8000));
console.log("hormachuelos processes after load:", hosts() || "(none)");
console.log("chrome pid:", chrome.pid);
chrome.kill();
await new Promise((r) => setTimeout(r, 1500));
process.exit(0);
