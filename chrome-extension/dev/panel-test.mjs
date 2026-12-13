// Loads the unpacked extension in a clean Chrome and exercises the side panel's update button.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

const sp = process.argv[2];
const extPath = process.argv[3];
const profile = mkdtempSync(join(sp, "cpipe-"));
const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: { ...process.env, USERNAME: "panelprobe" } },
);
const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
let buf = "";
const waiters = new Map();
fromChrome.on("data", (c) => {
  buf += c.toString();
  let i;
  while ((i = buf.indexOf("\0")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id && waiters.has(m.id)) waiters.get(m.id)(m);
  }
});
let id = 1;
const send = (method, params = {}, sessionId) =>
  new Promise((resolve) => {
    const n = id++;
    waiters.set(n, resolve);
    toChrome.write(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await sleep(3000);
  const loaded = await send("Extensions.loadUnpacked", { path: extPath });
  const extId = loaded.result.id;
  console.log("extension id:", extId);
  const target = await send("Target.createTarget", { url: `chrome-extension://${extId}/sidepanel.html` });
  const attach = await send("Target.attachToTarget", { targetId: target.result.targetId, flatten: true });
  const session = attach.result.sessionId;
  await sleep(1500);
  const evalIn = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session)).result?.result?.value;
  console.log("version label :", JSON.stringify(await evalIn("document.getElementById('ver').textContent")));
  console.log("button title  :", JSON.stringify(await evalIn("document.getElementById('update-btn').title")));
  await evalIn("document.getElementById('update-btn').click()");
  await sleep(1500);
  console.log("banner shown  :", await evalIn("!document.getElementById('banner').hidden"));
  console.log("banner text   :", JSON.stringify(await evalIn("document.getElementById('banner-text').textContent")));
  console.log("button enabled:", await evalIn("!document.getElementById('update-btn').disabled"));
  // An update Chrome downloaded: the button turns into "install".
  await evalIn("chrome.runtime.onUpdateAvailable.hasListeners && chrome.runtime.onUpdateAvailable.hasListeners()");
  const marked = await evalIn("(markUpdateReady('9.9.9'), document.getElementById('update-btn').className + ' | ' + document.getElementById('update-btn').title)").catch(() => "n/a (module scope)");
  console.log("ready state   :", JSON.stringify(marked));
} catch (error) {
  console.log("FAILED:", error.message);
} finally {
  chrome.kill();
  setTimeout(() => process.exit(0), 500);
}
