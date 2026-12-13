// Edge cases for the extension's speed changes, against a clean Chrome and a fake app on a private pipe.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import net from "node:net";
import http from "node:http";

const sp = process.argv[2];
const extPath = process.argv[3];
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;

const pages = {
  "/": `<title>Home</title><h1>Home</h1><a href="/next">Next page</a>`,
  "/next": `<title>Next</title><h1>Second page</h1><button>Back</button>`,
  "/spa": `<title>SPA</title><div id=app></div><script>addEventListener('DOMContentLoaded',()=>setTimeout(()=>{app.innerHTML=Array.from({length:30},(_,i)=>'<button>Item '+i+'</button>').join('')},1500))</script>`,
  "/late": `<title>Late</title><div id=app></div><script>addEventListener('DOMContentLoaded',()=>setTimeout(()=>{app.innerHTML=Array.from({length:12},(_,i)=>'<button>Late '+i+'</button>').join('')},400))</script>`,
  "/dialog": `<title>Dialog</title><button onclick="alert('hi')">Alert</button>`,
  "/slownav": `<title>Slow nav</title><button onclick="setTimeout(()=>location.href='/next',400)">Go</button>`,
  "/blank": `<title>Blank</title><a href="/next" target="_blank">Open new tab</a>`,
  "/login": `<title>Login</title><form action="/next"><input aria-label="User"><input type="password" aria-label="Password"></form>`,
  "/confirm": `<title>Confirm</title><button onclick="document.title = confirm('Delete everything?') ? 'yes' : 'no'">Delete</button>`,
  "/form": `<title>Form</title><form action="/next"><input aria-label="Name"><button>Save</button></form>`,
};
const server = http.createServer((req, res) => {
  const path = req.url.split("?")[0];
  res.writeHead(pages[path] ? 200 : 404, { "content-type": "text/html" });
  res.end(pages[path] || "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const frame = (obj) => { const body = Buffer.from(JSON.stringify(obj)); const head = Buffer.alloc(4); head.writeUInt32LE(body.length); return Buffer.concat([head, body]); };
let sock = null;
const waiters = new Map();
const appServer = net.createServer((s) => {
  sock = s;
  let buf = Buffer.alloc(0);
  s.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString());
      buf = buf.subarray(4 + len);
      if (msg.id !== undefined && waiters.has(msg.id)) waiters.get(msg.id)(msg);
    }
  });
});
await new Promise((r) => appServer.listen("\\\\.\\pipe\\hormachuelos-chrome-fakeapp", r));
let nextId = 1;
function ask(action, args = {}, session = "edge", limit = 45000) {
  const id = nextId++;
  const started = Date.now();
  return new Promise((resolve) => {
    waiters.set(id, (reply) => resolve({ ms: Date.now() - started, reply }));
    sock.write(frame({ id, session, action, args }));
    setTimeout(() => resolve({ ms: Date.now() - started, reply: { ok: false, error: `(harness) no answer in ${limit / 1000}s` } }), limit);
  });
}

const profile = mkdtempSync(join(sp, "cpipe-"));
const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", ...(process.env.MINIMIZE ? ["--start-minimized"] : []), "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: { ...process.env, USERNAME: "fakeapp" } },
);
const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
let cbuf = "";
const cw = new Map();
fromChrome.on("data", (c) => { cbuf += c.toString(); let i; while ((i = cbuf.indexOf("\0")) >= 0) { const m = JSON.parse(cbuf.slice(0, i)); cbuf = cbuf.slice(i + 1); if (m.id && cw.has(m.id)) cw.get(m.id)(m); } });
let cid = 1;
const cdp = (method, params = {}) => new Promise((resolve) => { const id = cid++; cw.set(id, resolve); toChrome.write(JSON.stringify({ id, method, params }) + "\0"); });

const line = (name, r) => {
  const res = r.reply.result || {};
  const p = res.page;
  const detail = r.reply.ok
    ? [res.url && `url=${res.url.replace(base, "")}`, p && `page{changed=${p.changed}${p.elements ? `, elements=${p.elements.length}` : ""}${p.url ? `, url=${p.url.replace(base, "")}` : ""}}`].filter(Boolean).join(" ")
    : `ERROR: ${r.reply.error}`;
  console.log(`${name.padEnd(34)} ${String(r.ms).padStart(6)} ms  ${detail}`);
};
const run = (key) => !only || only.has(key);

try {
  await new Promise((r) => setTimeout(r, 3000));
  await cdp("Extensions.loadUnpacked", { path: extPath });
  for (let i = 0; i < 100 && !sock; i++) await new Promise((r) => setTimeout(r, 100));
  if (!sock) throw new Error("no host");

  if (run("spa")) {
    line("open /late (renders at +400ms)", await ask("open", { url: base + "/late" }));
    line("open /spa (renders at +1500ms)", await ask("open", { url: base + "/spa" }));
    const again = await ask("read", {});
    console.log(`   a read right after sees ${again.reply.result?.elements?.length} elements`);
  }
  if (run("nav")) {
    await ask("open", { url: base + "/slownav" });
    line("click Go (navigates after 400ms)", await ask("click", { text: "Go" }));
    await ask("open", { url: base + "/blank" });
    line("click link target=_blank", await ask("click", { text: "Open new tab" }));
    await ask("open", { url: base + "/form" });
    await ask("click", { text: "Name" });
    line("type 'x' with submit (form posts)", await ask("type", { text: "x", submit: true }));
  }
  if (run("errors")) {
    await ask("open", { url: base + "/" });
    line("click stale ref e999", await ask("click", { ref: "e999" }));
    line("click text not on page", await ask("click", { text: "Nothing like this" }));
    line("open chrome://version", await ask("open", { url: "chrome://version" }));
    line("open ftp://x", await ask("open", { url: "ftp://example.com" }));
    await ask("open", { url: base + "/login" });
    await ask("click", { text: "Password" });
    line("type into password field", await ask("type", { text: "hunter2" }));
    line("read on a session with no tab", await ask("read", {}, "never-opened"));
  }
  if (run("concurrent")) {
    await ask("open", { url: base + "/" });
    const started = Date.now();
    const [a, b, c] = await Promise.all([ask("screenshot", { jpeg: true }), ask("read", {}), ask("text", {})]);
    console.log(`3 concurrent requests (screenshot, read, text): ${Date.now() - started} ms, ok=${[a, b, c].map((r) => r.reply.ok).join("/")}`);
  }
  if (run("dialog")) {
    await ask("open", { url: base + "/dialog" });
    line("click Alert (opens a JS dialog)", await ask("click", { text: "Alert" }, "edge", 60000));
    line("read while the dialog is open", await ask("read", {}, "edge", 60000));
    line("describe while it is open", await ask("describe", {}, "edge", 60000));
    line("press Enter (accept the alert)", await ask("press", { key: "Enter" }, "edge", 60000));
    line("read after the dialog", await ask("read", {}, "edge", 60000));
    await ask("open", { url: base + "/confirm" });
    await ask("click", { text: "Delete" }, "edge", 60000);
    const no = await ask("press", { key: "Escape" }, "edge", 60000);
    line("press Escape (cancel the confirm)", no);
    console.log(`   page title now: ${JSON.stringify((await ask("read", {})).reply.result?.title)} (no = cancelled)`);
    await ask("click", { text: "Delete" }, "edge", 60000);
    await ask("press", { key: "Enter" }, "edge", 60000);
    console.log(`   after Enter: ${JSON.stringify((await ask("read", {})).reply.result?.title)} (yes = accepted)`);
  }
  if (run("newtab")) {
    await ask("open", { url: base + "/blank" });
    const r = await ask("click", { text: "Open new tab" });
    line("click link target=_blank", r);
    console.log(`   openedNewTab=${r.reply.result?.page?.openedNewTab} note=${JSON.stringify(r.reply.result?.page?.note)}`);
    line("read afterwards (the new tab)", await ask("read", {}));
  }
  if (run("guards")) {
    await ask("open", { url: base + "/login" });
    await ask("click", { text: "Password" });
    const focus = await ask("evaluate", { expression: "document.hasFocus()" });
    console.log(`document.hasFocus() in this window: ${JSON.stringify(focus.reply.result?.value)}`);
    const d = await ask("describe", {});
    console.log(`describe focused field: tag=${d.reply.result?.tag} password=${d.reply.result?.password}`);
    line("type into the password field", await ask("type", { text: "hunter2" }));
    line("press 'a' in the password field", await ask("press", { key: "a" }));
    await ask("open", { url: base + "/form" });
    await ask("click", { text: "Name" });
    line("type submit:\"false\" (a string)", await ask("type", { text: "x", submit: "false" }));
    const where = await ask("read", {});
    console.log(`   still on: ${where.reply.result?.url.replace(base, "")} (/form = no Enter was pressed)`);
  }
  if (run("youtube")) {
    line("open youtube.com", await ask("open", { url: "https://www.youtube.com/" }));
    const r = await ask("read", {});
    console.log(`   a read right after sees ${r.reply.result?.elements?.length} elements (total ${r.reply.result?.total})`);
    await new Promise((x) => setTimeout(x, 2500));
    const r2 = await ask("read", {});
    console.log(`   2.5 s later: ${r2.reply.result?.elements?.length} elements (total ${r2.reply.result?.total})`);
  }
} catch (error) {
  console.log("FAILED:", error.message);
} finally {
  chrome.kill();
  server.close();
  appServer.close();
  setTimeout(() => process.exit(0), 500);
}
