// End-to-end check of the extension's speed changes: a clean Chrome with the unpacked extension,
// a fake app on a private pipe (USERNAME=fakeapp), and a local page with a deliberately slow image.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import net from "node:net";
import http from "node:http";

const sp = process.argv[2];
const extPath = process.argv[3] || "S:/H-O-R-M-A-C-H-U-E-L-O-S/chrome-extension";

// ---- a page with a slow subresource ----
const server = http.createServer((req, res) => {
  if (req.url === "/slow.png") {
    setTimeout(() => { res.writeHead(200, { "content-type": "image/png" }); res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")); }, 6000);
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  if (req.url.startsWith("/busy")) {
    const cards = Array.from({ length: 24 }, (_, i) => `<div style="display:inline-block;width:150px;height:110px;margin:8px;border-radius:12px;background:linear-gradient(${i * 15}deg,hsl(${i * 15},80%,55%),hsl(${i * 15 + 90},70%,35%));box-shadow:0 6px 18px rgba(0,0,0,.35);color:#fff;font:600 14px system-ui;padding:10px;box-sizing:border-box">Card ${i}<br><small>Lorem ipsum dolor sit amet</small></div>`).join("");
    res.end(`<title>Busy</title><body style="margin:0;background:radial-gradient(circle at 30% 20%,#223,#000)"><h1 style="color:#fff;font:700 28px system-ui;padding:12px">Busy page</h1>${cards}</body>`);
  } else if (req.url.startsWith("/next")) {
    res.end("<title>Next</title><h1>Second page</h1><button>Back</button>");
  } else {
    res.end(`<title>Live</title><h1>First page</h1><input type=search aria-label="Search"><button>Search</button>
      <p><a href="/next">Next page</a></p><img src="/slow.png" width=1 height=1>`);
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

// ---- the fake app, on the pipe the host will look for ----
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
async function ask(action, args = {}) {
  const id = nextId++;
  const started = Date.now();
  const reply = await new Promise((resolve, reject) => {
    waiters.set(id, resolve);
    sock.write(frame({ id, session: "live", action, args }));
    setTimeout(() => reject(new Error(`${action} timed out`)), 45000);
  });
  return { ms: Date.now() - started, reply };
}

// ---- a clean Chrome with the extension loaded over a CDP pipe ----
const profile = mkdtempSync(join(sp, "cpipe-"));
const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: { ...process.env, USERNAME: "fakeapp" } },
);
const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
let cbuf = "";
const cw = new Map();
fromChrome.on("data", (c) => { cbuf += c.toString(); let i; while ((i = cbuf.indexOf("\0")) >= 0) { const m = JSON.parse(cbuf.slice(0, i)); cbuf = cbuf.slice(i + 1); if (m.id && cw.has(m.id)) cw.get(m.id)(m); } });
let cid = 1;
const cdp = (method, params = {}) => new Promise((resolve) => { const id = cid++; cw.set(id, resolve); toChrome.write(JSON.stringify({ id, method, params }) + "\0"); });

const summary = (r) => {
  const p = r.reply.result?.page;
  return `${String(r.ms).padStart(5)} ms  ok=${r.reply.ok}` + (p ? `  page{changed=${p.changed}, url=${p.url ?? r.reply.result.url}, elements=${p.elements?.length ?? "-"}}` : "");
};
try {
  await new Promise((r) => setTimeout(r, 3000));
  console.log("loadUnpacked:", JSON.stringify((await cdp("Extensions.loadUnpacked", { path: extPath })).result));
  for (let i = 0; i < 100 && !sock; i++) await new Promise((r) => setTimeout(r, 100));
  console.log("host connected to the fake app:", Boolean(sock));
  if (!sock) throw new Error("no host");

  const open = await ask("open", { url: base });
  console.log("open (page has a 6 s image):", summary(open));
  console.log("   elements:", JSON.stringify(open.reply.result.page?.elements?.map((e) => `${e.ref} ${e.role} ${e.name}`)));

  const click = await ask("click", { text: "Next page" });
  console.log("click 'Next page':           ", summary(click));
  console.log("   elements:", JSON.stringify(click.reply.result.page?.elements?.map((e) => `${e.ref} ${e.role} ${e.name}`)));

  const press = await ask("press", { key: "Escape" });
  console.log("press Escape (nothing new):  ", summary(press));

  const busy = await ask("open", { url: base + "busy" });
  console.log("open busy page:              ", summary(busy));
  const png = await ask("screenshot", {});
  const jpg = await ask("screenshot", { jpeg: true });
  const size = (r) => Buffer.from(r.reply.result.png, "base64").length;
  console.log(`screenshot png : ${png.ms} ms, ${size(png)} bytes, format=${png.reply.result.format}`);
  console.log(`screenshot jpeg: ${jpg.ms} ms, ${size(jpg)} bytes, format=${jpg.reply.result.format}, magic=${Buffer.from(jpg.reply.result.png, "base64").subarray(0, 3).toString("hex")}`);
} catch (error) {
  console.log("FAILED:", error.message);
} finally {
  chrome.kill();
  server.close();
  appServer.close();
  setTimeout(() => process.exit(0), 500);
}
