// Every action the extension offers, tried on a page that writes down what it
// felt: each click, key, hover, drag, scroll and file. The page's own record is
// the truth, not the extension's answer.
//
//   node actions-test.mjs <tempdir> [extension folder]
//
// HEADED=1 shows the Chrome window (default: headless). ONLY=click,type runs
// some groups. Exit code 1 when a check fails.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import net from "node:net";
import http from "node:http";

const sp = process.argv[2];
const extPath = process.argv[3] || "S:/H-O-R-M-A-C-H-U-E-L-O-S/chrome-extension";
const only = (process.env.ONLY || "").split(",").filter(Boolean);

const FRAME = `<title>Frame</title><body style="margin:0"><script>window.log=[];</script>
<button id=fb onclick="log.push('click:frame');parent.postMessage('frame-clicked','*')">Frame button</button>
<input id=fi aria-label="Frame field" oninput="parent.postMessage('frame-typed:'+this.value,'*')"></body>`;

const PAGE = (port) => `<!doctype html><title>Actions</title>
<style>
  body { font: 14px system-ui; margin: 0; padding: 0 12px 4000px; }
  header { position: sticky; top: 0; height: 48px; background: #dde; z-index: 5; }
  section { margin: 10px 0; }
  #menu .sub { display: none; } #menu:hover .sub { display: block; }
  #track { position: relative; width: 300px; height: 20px; background: #ccc; }
  #knob { position: absolute; left: 0; top: 0; width: 20px; height: 20px; background: #36c; }
  #src, #dst { display: inline-block; width: 120px; height: 50px; border: 1px solid #333; }
  #inner { height: 120px; width: 300px; overflow: auto; border: 1px solid #999; }
</style>
<script>
  window.log = [];
  const L = (what, detail) => log.push(detail === undefined ? what : what + ":" + detail);
  addEventListener("message", (e) => L("message", e.data));
</script>
<header>Sticky header</header>

<section><button id=b1 onclick="L('click','b1')" ondblclick="L('dblclick','b1')"
  oncontextmenu="L('contextmenu','b1');event.preventDefault()" onauxclick="L('auxclick','b1:'+event.button)"
  onmousedown="L('mousedown','b1:'+event.button+':'+event.detail)">Plain button</button>
  <a href="#anchor" id=a1 onclick="L('click','a1')">Anchor link</a>
  <span id=sp1 onclick="L('click','sp1')" style="cursor:pointer">Clickable span</span></section>

<section><p id=para ondblclick="L('dblclick','para:'+getSelection().toString())">Lorem <span id=word>ipsum</span> dolor sit amet</p></section>

<section>
  <input id=t1 aria-label="Name"><input id=t2 aria-label="Prefilled" value="hello world">
  <textarea id=ta aria-label="Notes"></textarea>
  <div id=ce contenteditable role=textbox aria-label="Editor" style="border:1px solid #999;min-height:24px;width:300px"></div>
  <input id=pw type=password aria-label="Password">
  <input id=num type=number aria-label="Amount">
  <input id=masked aria-label="Keys only">
</section>
<script>
  for (const id of ["t1", "t2", "ta", "ce", "masked"]) {
    const el = document.getElementById(id);
    el.counts = { keydown: 0, keyup: 0, keypress: 0, beforeinput: 0, input: 0, change: 0 };
    for (const type of Object.keys(el.counts)) el.addEventListener(type, () => el.counts[type]++);
  }
  // A field that builds its value from key presses alone (a masked input, a game).
  masked.heard = "";
  masked.addEventListener("keydown", (e) => { if (e.key.length === 1) masked.heard += e.key; });
  document.addEventListener("keydown", (e) => L("key", [e.ctrlKey && "Control", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Meta", e.key].filter(Boolean).join("+") + "/" + e.code + "/" + e.keyCode));
</script>

<section><form id=f onsubmit="L('submit', this.q.value); return false"><input name=q id=q aria-label="Query"><button>Go</button></form></section>

<section>
  <input type=checkbox id=cb aria-label="Agree" onchange="L('change','cb:'+this.checked)">
  <label for=cb2>Label check</label><input type=checkbox id=cb2 onchange="L('change','cb2:'+this.checked)">
  <input type=radio name=r id=r1 aria-label="Option A"><input type=radio name=r id=r2 aria-label="Option B" onchange="L('change','r2')">
  <select id=sel aria-label="Fruit" onchange="L('change','sel:'+this.value)"><option>Apple<option>Banana<option>Cherry</select>
</section>

<section>
  <div id=hov style="display:inline-block;padding:8px;background:#eef" onmouseenter="L('mouseenter','hov')" onmouseover="L('mouseover','hov')" onmousemove="L('mousemove','hov')">Hover target</div>
  <div id=menu style="display:inline-block;padding:8px;background:#fee">Hover menu<div class=sub><button id=subitem onclick="L('click','subitem')">Sub item</button></div></div>
  <span id=tip title="A tooltip">Has tooltip</span>
</section>

<section><div id=track><div id=knob></div></div><input type=range id=range min=0 max=100 value=0 style="width:300px" oninput="L('range',this.value)"></section>
<script>
  let grab = null;
  knob.addEventListener("mousedown", (e) => { grab = e.clientX - knob.offsetLeft; L("knob", "down"); });
  addEventListener("mousemove", (e) => { if (grab !== null) knob.style.left = Math.max(0, Math.min(280, e.clientX - grab)) + "px"; });
  addEventListener("mouseup", () => { if (grab !== null) { grab = null; L("knob", "up:" + knob.offsetLeft); } });
</script>

<section><div id=src draggable=true ondragstart="event.dataTransfer.setData('text/plain','cargo');L('dragstart')" ondragend="L('dragend')">Drag source</div>
  <div id=dst ondragover="event.preventDefault()" ondrop="event.preventDefault();L('drop',event.dataTransfer.getData('text/plain'))">Drop zone</div>
  <div id=ptr style="display:inline-block;width:120px;height:50px;background:#efe;touch-action:none"
    onpointerdown="L('pointerdown')" onpointerup="L('pointerup')">Pointer pad</div></section>

<section><input type=file id=file aria-label="Attachment" onchange="L('file',this.files[0].name+':'+this.files[0].size)"></section>

<section><div id=inner onscroll="this.moved=this.scrollTop"><div style="height:2000px">Inner scroll area</div></div></section>

<section><canvas id=cv width=200 height=100 style="background:#ffd" onclick="L('canvas',event.offsetX+','+event.offsetY)"></canvas></section>

<section><iframe id=fr1 src="/frame" width=300 height=60></iframe>
  <iframe id=fr2 src="http://localhost:${port}/frame" width=300 height=60></iframe></section>

<section><div id=host></div></section>
<script>
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = "<button>Shadow button</button>";
  root.querySelector("button").onclick = () => L("click", "shadow");
</script>

<section><div style="position:relative;height:40px"><button id=under onclick="L('click','under')">Covered button</button>
  <div id=cover style="position:absolute;inset:0;background:rgba(0,0,0,.2)" onclick="L('click','cover')"></div></div></section>

<section><button id=dlg onclick="L('alert','before');alert('Hello');L('alert','after')">Open alert</button>
  <a id=nt href="/frame" target=_blank>New tab link</a></section>

<section><details id=det1><summary id=sum1>FAQ question</summary><p>FAQ answer</p></details>
  <button id=theme-btn aria-pressed="false" aria-label="Switch to dark mode" onclick="const d=document.documentElement;const dark=d.getAttribute('data-theme')!=='dark';d.setAttribute('data-theme',dark?'dark':'light');this.setAttribute('aria-pressed',String(dark));this.setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');L('theme',dark?'dark':'light')">Theme</button></section>

<div style="height:2500px"></div>
<p id=farnote><strong>Peak hours count double.</strong> Words far down the page.</p>
<button id=far onclick="L('click','far')">Far button</button>
`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url.startsWith("/frame") ? FRAME : PAGE(server.address().port));
});
await new Promise((r) => server.listen(0, r));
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
/** One command to the extension: its result, or { error } when it refused. */
async function ask(action, args = {}) {
  const id = nextId++;
  const reply = await new Promise((resolve, reject) => {
    waiters.set(id, resolve);
    sock.write(frame({ id, session: "audit", action, args }));
    setTimeout(() => reject(new Error(`${action} timed out`)), 45000);
  });
  return reply.ok ? reply.result : { error: reply.error || JSON.stringify(reply) };
}
const js = async (expression) => (await ask("evaluate", { expression })).value;
const takeLog = () => js("(() => { const out = log.slice(); log.length = 0; return out; })()");

// ---- a clean Chrome with the extension loaded over a CDP pipe ----
const profile = mkdtempSync(join(sp, "cpipe-"));
const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--window-size=1100,800", ...(process.env.HEADED ? [] : ["--headless=new"]), "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: { ...process.env, USERNAME: "fakeapp", COMSPEC: process.env.COMSPEC || "C:\\Windows\\System32\\cmd.exe" } },
);
const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
let cbuf = "";
const cw = new Map();
fromChrome.on("data", (c) => { cbuf += c.toString(); let i; while ((i = cbuf.indexOf("\0")) >= 0) { const m = JSON.parse(cbuf.slice(0, i)); cbuf = cbuf.slice(i + 1); if (m.id && cw.has(m.id)) cw.get(m.id)(m); } });
let cid = 1;
const cdp = (method, params = {}) => new Promise((resolve) => { const id = cid++; cw.set(id, resolve); toChrome.write(JSON.stringify({ id, method, params }) + "\0"); });

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `   -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}
const has = (log, entry) => Array.isArray(log) && log.includes(entry);
const groups = {};
const group = (name, run) => (groups[name] = run);

group("click", async () => {
  let r = await ask("click", { text: "Plain button" });
  check("click by visible text", has(await takeLog(), "click:b1"), r);
  r = await ask("click", { selector: "#b1" });
  check("click by selector", has(await takeLog(), "click:b1"), r);
  const box = await js("(() => { const r = b1.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  r = await ask("click", box);
  check("click by x and y", has(await takeLog(), "click:b1"), r);
  const read = await ask("read", {});
  const ref = (name) => read.elements?.find((e) => e.name === name)?.ref;
  r = await ask("click", { ref: ref("Plain button") });
  check("click by ref from read", has(await takeLog(), "click:b1"), r.error || read.elements?.slice(0, 5));
  r = await ask("click", { selector: "#b1", clicks: 2 });
  let log = await takeLog();
  check("double click fires dblclick", has(log, "dblclick:b1") && log.filter((e) => e === "click:b1").length === 2, log);
  r = await ask("click", { selector: "#word", clicks: 2 });
  log = await takeLog();
  check("double click selects a word", log.some((e) => e.trim() === "dblclick:para:ipsum"), log);
  r = await ask("click", { selector: "#word", clicks: 3 });
  check("triple click selects the paragraph", (await js("getSelection().toString().trim()")) === "Lorem ipsum dolor sit amet", await js("getSelection().toString()"));
  await takeLog();
  r = await ask("click", { selector: "#b1", button: "right" });
  log = await takeLog();
  check("right click fires contextmenu", has(log, "contextmenu:b1") && !has(log, "click:b1"), log);
  r = await ask("click", { selector: "#b1", button: "middle" });
  log = await takeLog();
  check("middle click presses the middle button", has(log, "mousedown:b1:1:1"), log);
  r = await ask("click", { selector: "#b1" });
  check("the click after a middle click still lands", has(await takeLog(), "click:b1"), r);
  r = await ask("click", { text: "Anchor link" });
  check("click a link", has(await takeLog(), "click:a1") && (await js("location.hash")) === "#anchor", r);
  r = await ask("click", { text: "Clickable span" });
  check("click a plain element with a click handler", has(await takeLog(), "click:sp1"), r);
  r = await ask("click", { selector: "#cb" });
  check("click ticks a checkbox", has(await takeLog(), "change:cb:true"), r);
  r = await ask("click", { text: "Label check" });
  check("click a label ticks its checkbox", has(await takeLog(), "change:cb2:true"), r);
  r = await ask("click", { ref: ref("Option B") });
  check("click picks a radio button", has(await takeLog(), "change:r2"), r);
  r = await ask("click", { selector: "#far" });
  check("click an element far below scrolls to it first", has(await takeLog(), "click:far"), r);
  await js("scrollTo(0, 0)");
  r = await ask("click", { selector: "#cv" });
  log = await takeLog();
  check("click a canvas lands at its middle", has(log, "canvas:100,50"), log);
  r = await ask("click", { text: "Shadow button" });
  check("click a button inside shadow DOM", has(await takeLog(), "click:shadow"), r);
  r = await ask("click", { text: "Frame button" });
  check("click a button inside a same-site frame", has(await takeLog(), "message:frame-clicked"), r);
  r = await ask("click", { selector: "#under" });
  log = await takeLog();
  check("click on a covered button reaches what covers it (as a person's would)", has(log, "click:cover") && !has(log, "click:under"), log);
  r = await ask("click", { selector: "#nope" });
  check("click on nothing says so", /nothing on the page matches/.test(r.error || ""), r);
  r = await ask("click", { text: "No such words anywhere" });
  check("click on missing text says so", /nothing on the page shows/.test(r.error || ""), r);
});

group("frames", async () => {
  await js("fr2.scrollIntoView({ block: 'center' })");
  const read = await ask("read", { max: 300 });
  const names = (read.elements || []).map((e) => e.name);
  check("read lists the same-site frame's controls", names.includes("Frame field"), names);
  check("read says a frame from another site is on the page and how to use it", /1 embedded frame from another site/.test(read.note || ""), read.note);
  const sameSite = await ask("type", { text: "inside", ref: (read.elements || []).find((e) => e.name === "Frame field")?.ref });
  check("type into a same-site frame's field by ref", (await js("fr1.contentWindow.fi.value")) === "inside", sameSite);
  const words = await ask("text", {});
  check("text includes a same-site frame's words", /Frame button/.test(words.text || ""), words.error);
  const box = await js("(() => { const r = fr2.getBoundingClientRect(); return { x: r.left + 40, y: r.top + 12 }; })()");
  await takeLog();
  await ask("click", box);
  await new Promise((r) => setTimeout(r, 200));
  check("click by x and y reaches into an other-site frame", has(await takeLog(), "message:frame-clicked"));
  const field = await js("(() => { const r = fr2.getBoundingClientRect(); return { x: r.left + 180, y: r.top + 12 }; })()");
  const typed = await ask("type", { ...field, text: "across" });
  await new Promise((r) => setTimeout(r, 200));
  const log = await takeLog();
  check("type into an other-site frame's field", has(log, "message:frame-typed:across"), { typed, log });
});

group("type", async () => {
  let r = await ask("type", { selector: "#t1", text: "Hello World" });
  check("type into a field by selector", (await js("t1.value")) === "Hello World", r);
  const counts = await js("t1.counts");
  check("typing fires input events", counts.input > 0 && counts.beforeinput > 0, counts);
  check("typing fires key events (keydown, keyup)", counts.keydown > 0 && counts.keyup > 0, counts);
  r = await ask("type", { selector: "#masked", text: "abc" });
  check("a field that listens for key presses hears the typing", (await js("masked.heard")) === "abc", { heard: await js("masked.heard"), value: await js("masked.value") });
  r = await ask("type", { selector: "#t2", text: "X" });
  const t2 = await js("t2.value");
  check("typing into a filled field keeps what was there (adds at the click)", t2.includes("hello") && t2.includes("X"), t2);
  r = await ask("type", { selector: "#ta", text: "line one\nline two" });
  check("type two lines into a text area", (await js("ta.value")) === "line one\nline two", await js("ta.value"));
  r = await ask("type", { selector: "#ce", text: "rich text" });
  check("type into an editable area", (await js("ce.innerText.trim()")) === "rich text", await js("ce.innerText"));
  r = await ask("type", { selector: "#t1", text: " Ñandú 日本 🙂" });
  check("type accents, other scripts and emoji", (await js("t1.value")).endsWith(" Ñandú 日本 🙂"), await js("t1.value"));
  r = await ask("type", { selector: "#num", text: "42.5" });
  check("type into a number field", (await js("num.value")) === "42.5", await js("num.value"));
  await js("t1.focus()");
  r = await ask("type", { text: "!" });
  check("type with no target goes to the focused field", (await js("t1.value")).endsWith("!"), r);
  r = await ask("type", { selector: "#q", text: "find me", submit: true });
  check("type with submit sends the form", has(await takeLog(), "submit:find me"), r);
  await js("ta.value = ''");
  const long = "The quick brown fox jumps over the lazy dog. ".repeat(7).trim();
  const started = Date.now();
  r = await ask("type", { selector: "#ta", text: long });
  const took = Date.now() - started;
  check(`type ${long.length} characters key by key, whole and in order`, (await js("ta.value")) === long, await js("ta.value"));
  check(`and it takes under 6 s (took ${took} ms)`, took < 6000, took);
  await js("ta.value = ''");
  const huge = "0123456789".repeat(300);
  r = await ask("type", { selector: "#ta", text: huge });
  check("type 3000 characters at once", (await js("ta.value")) === huge, (await js("ta.value")).length);
  r = await ask("type", { selector: "#pw", text: "secret" });
  check("typing into a password field is refused", /password/.test(r.error || "") && (await js("pw.value")) === "", r);
  r = await ask("type", { selector: "#t1", text: "" });
  check("typing nothing says so", /needs text/.test(r.error || ""), r);
});

group("press", async () => {
  await js("t1.value = ''; t1.focus()");
  await takeLog();
  for (const key of ["a", "B", "7"]) await ask("press", { key });
  check("press single characters types them", (await js("t1.value")) === "aB7", await js("t1.value"));
  await js("t1.value = 'abcdef'; t1.focus(); t1.setSelectionRange(3, 3)");
  for (const key of [".", "'", "$", "-", "#", "%", "(", "!", "&", ","]) await ask("press", { key });
  check("press punctuation types it where the cursor is, moving nothing", (await js("t1.value")) === "abc.'$-#%(!&,def", await js("t1.value"));
  await js("t1.value = 'abcdef'; t1.focus(); t1.setSelectionRange(3, 3)");
  await ask("press", { key: "Backspace" });
  await ask("press", { key: "Delete" });
  check("Backspace and Delete remove one character each side", (await js("t1.value")) === "abef", await js("t1.value"));
  await ask("press", { key: "ArrowLeft" });
  await ask("press", { key: "x" });
  check("ArrowLeft moves the cursor", (await js("t1.value")) === "axbef", await js("t1.value"));
  await ask("press", { key: "Home" });
  await ask("press", { key: "1" });
  await ask("press", { key: "End" });
  await ask("press", { key: "9" });
  check("Home and End jump to the ends of the field", (await js("t1.value")) === "1axbef9", await js("t1.value"));
  await ask("press", { key: "Control+A" });
  await ask("press", { key: "Backspace" });
  check("Control+A then Backspace clears the field", (await js("t1.value")) === "", await js("t1.value"));
  await js("t1.value = 'one two three'; t1.focus(); t1.setSelectionRange(13, 13)");
  await ask("press", { key: "Control+Shift+ArrowLeft" });
  check("Control+Shift+ArrowLeft selects the last word", (await js("t1.value.slice(t1.selectionStart, t1.selectionEnd)")) === "three", await js("[t1.selectionStart, t1.selectionEnd]"));
  await js("t1.focus()");
  await ask("press", { key: "Tab" });
  check("Tab moves to the next field", (await js("document.activeElement.id")) === "t2", await js("document.activeElement.id"));
  await ask("press", { key: "Shift+Tab" });
  check("Shift+Tab moves back", (await js("document.activeElement.id")) === "t1", await js("document.activeElement.id"));
  await js("cb.checked = false; cb.focus()");
  await takeLog();
  await ask("press", { key: "Space" });
  check("Space ticks the focused checkbox", has(await takeLog(), "change:cb:true"));
  await js("b1.focus()");
  await ask("press", { key: "Enter" });
  check("Enter presses the focused button", has(await takeLog(), "click:b1"));
  await js("ta.value = 'a'; ta.focus(); ta.setSelectionRange(1, 1)");
  await ask("press", { key: "Enter" });
  await ask("press", { key: "b" });
  check("Enter in a text area starts a new line", (await js("ta.value")) === "a\nb", await js("JSON.stringify(ta.value)"));
  await js("sel.focus(); sel.selectedIndex = 0");
  await takeLog();
  await ask("press", { key: "ArrowDown" });
  check("ArrowDown changes a dropdown's choice", (await js("sel.value")) === "Banana", await js("sel.value"));
  await js("document.activeElement.blur(); scrollTo(0, 0)");
  await ask("press", { key: "PageDown" });
  await new Promise((r) => setTimeout(r, 400));
  const paged = await js("Math.round(scrollY)");
  check("PageDown scrolls the page", paged > 200, paged);
  await ask("press", { key: "End" });
  await new Promise((r) => setTimeout(r, 400));
  check("End jumps to the page's bottom", (await js("Math.round(scrollY + innerHeight)")) >= (await js("document.documentElement.scrollHeight")) - 5, await js("Math.round(scrollY)"));
  await ask("press", { key: "Home" });
  await new Promise((r) => setTimeout(r, 400));
  check("Home jumps back to the top", (await js("Math.round(scrollY)")) === 0, await js("Math.round(scrollY)"));
  await takeLog();
  await ask("press", { key: "F2" });
  await ask("press", { key: "Escape" });
  const log = await takeLog();
  check("F2 reaches the page as a real F2 key", has(log, "key:F2/F2/113"), log);
  check("Escape reaches the page", has(log, "key:Escape/Escape/27"), log);
  const r = await ask("press", { key: "" });
  check("pressing nothing says so", /needs a key/.test(r.error || ""), r);
});

group("select", async () => {
  await js("scrollTo(0, 0); sel.selectedIndex = 0");
  await takeLog();
  const opened = await ask("click", { selector: "#sel" });
  const read = await ask("read", { max: 300 });
  const option = (read.elements || []).find((e) => e.name === "Cherry");
  const picked = option ? await ask("click", { ref: option.ref }) : { error: "read lists no Cherry option" };
  check("pick a dropdown option by clicking it", (await js("sel.value")) === "Cherry", { opened, picked, value: await js("sel.value") });
  await ask("press", { key: "Escape" });
  await takeLog();
  const byText = await ask("click", { text: "Banana" });
  const log = await takeLog();
  check("pick a dropdown option by its text", (await js("sel.value")) === "Banana" && has(log, "change:sel:Banana"), { byText, log });
  check("and the answer says what was chosen", byText.chose === "Banana", byText);
  const after = await ask("click", { selector: "#b1" });
  check("clicks still land after choosing an option", has(await takeLog(), "click:b1"), after);
});

group("hover", async () => {
  await js("scrollTo(0, 0)");
  await takeLog();
  let r = await ask("hover", { selector: "#hov" });
  let log = await takeLog();
  check("hover fires mouseenter, mouseover and mousemove", has(log, "mouseenter:hov") && has(log, "mouseover:hov") && has(log, "mousemove:hov"), log);
  r = await ask("hover", { text: "Hover menu" });
  check("hover opens a menu that shows on hover", (await js("getComputedStyle(document.querySelector('#menu .sub')).display")) === "block", r);
  r = await ask("click", { text: "Sub item" });
  check("the opened menu's item can then be clicked", has(await takeLog(), "click:subitem"), r);
  const box = await js("(() => { const r = hov.getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; })()");
  r = await ask("hover", box);
  check("hover by x and y", has(await takeLog(), "mouseenter:hov"), r);
  r = await ask("hover", { selector: "#nope" });
  check("hover on nothing says so", /nothing on the page matches/.test(r.error || ""), r);
});

group("scroll", async () => {
  await js("scrollTo(0, 0)");
  let r = await ask("scroll", { dy: 500 });
  check("scroll down moves the page and reports how far", r.scrolled === 500 && (await js("Math.round(scrollY)")) === 500, r);
  r = await ask("scroll", { dy: -300 });
  check("scroll up", r.scrolled === -300 && (await js("Math.round(scrollY)")) === 200, r);
  r = await ask("scroll", {});
  check("scroll with no amount goes 400 down", r.scrolled === 400, r);
  await js("scrollTo(0, 0)");
  r = await ask("scroll", { dy: -200 });
  check("scroll up at the top reports 0", r.scrolled === 0, r);
  await js("inner.scrollIntoView({ block: 'center' })");
  const box = await js("(() => { const r = inner.getBoundingClientRect(); return { x: r.left + 50, y: r.top + 50 }; })()");
  const pageBefore = await js("Math.round(scrollY)");
  r = await ask("scroll", { ...box, dy: 300 });
  const innerTop = await js("inner.scrollTop");
  check("scroll over an inner scroll area moves that area", innerTop === 300 && (await js("Math.round(scrollY)")) === pageBefore, { r, innerTop });
  check("and the answer says it moved (not 0)", r.scrolled !== 0, r);
  const inView = (id) => js(`(() => { const b = ${id}.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()`);
  await js("scrollTo(0, 0)");
  r = await ask("scroll", { text: "Peak hours count double" });
  check("scroll to words brings them into the window in one step", (await inView("farnote")) && r.scrolled > 1000, r);
  await js("scrollTo(0, 0)");
  r = await ask("scroll", { selector: "#far" });
  check("scroll to a selector brings it into the window", (await inView("far")) && r.scrolled > 1000, r);
  r = await ask("scroll", { text: "words that are nowhere on it" });
  check("scroll to words the page lacks says so", /nothing on the page shows/.test(r.error || ""), r);
});

group("drag", async () => {
  await js("knob.scrollIntoView({ block: 'center' })");
  await takeLog();
  const from = await js("(() => { const r = knob.getBoundingClientRect(); return { x: r.left + 10, y: r.top + 10 }; })()");
  let r = await ask("drag", { selector: "#knob", toX: from.x + 150, toY: from.y });
  let log = await takeLog();
  check("drag a slider knob by mouse events", has(log, "knob:down") && has(log, "knob:up:150"), { r, log });
  const track = await js("(() => { const r = range.getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2, w: r.width }; })()");
  r = await ask("drag", { x: track.x, y: track.y, toX: track.x + track.w / 2, toY: track.y });
  const value = Number(await js("range.value"));
  check("drag a native range slider to its middle", value >= 40 && value <= 60, { r, value });
  await takeLog();
  r = await ask("drag", { selector: "#src", toSelector: "#dst" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  log = await takeLog();
  check("drag and drop a draggable element onto a drop zone", has(log, "dragstart") && has(log, "drop:cargo"), { r, log });
  await takeLog();
  const after = await ask("click", { selector: "#b1" });
  check("the mouse still works after a drag and drop", has(await takeLog(), "click:b1"), after);
  const pad = await js("(() => { const r = ptr.getBoundingClientRect(); return { x: r.left + 20, y: r.top + 25 }; })()");
  r = await ask("drag", { ...pad, toX: pad.x + 60, toY: pad.y });
  log = await takeLog();
  check("drag fires pointer events too", has(log, "pointerdown") && has(log, "pointerup"), log);
  r = await ask("drag", { selector: "#knob" });
  check("drag with no end says so", /needs toRef, toSelector, or toX and toY/.test(r.error || ""), r);
});

group("upload", async () => {
  const file = join(sp, "audit-upload.txt");
  writeFileSync(file, "twelve bytes");
  await takeLog();
  let r = await ask("upload", { selector: "#file", files: [file] });
  check("upload puts a file into the named file input", has(await takeLog(), "file:audit-upload.txt:12"), r);
  await js("file.value = ''");
  r = await ask("upload", { files: [file] });
  check("upload with no target uses the page's only file input", has(await takeLog(), "file:audit-upload.txt:12"), r);
  r = await ask("upload", { selector: "#b1", files: [file] });
  check("upload into something that is not a file input still finds the only one", r.count === 1 || /not a file input/.test(r.error || ""), r);
  r = await ask("upload", { files: [] });
  check("upload with no files says so", /at least one file/.test(r.error || ""), r);
});

group("look", async () => {
  await js("scrollTo(0, 0)");
  const png = await ask("screenshot", {});
  const bytes = Buffer.from(png.png || "", "base64");
  check("screenshot is a real PNG", bytes.subarray(1, 4).toString() === "PNG" && bytes.length > 5000, { bytes: bytes.length, error: png.error });
  const jpg = await ask("screenshot", { jpeg: true });
  check("screenshot as JPEG", Buffer.from(jpg.png || "", "base64").subarray(0, 3).toString("hex") === "ffd8ff", jpg.error);
  const read = await ask("read", { max: 300 });
  const names = (read.elements || []).map((e) => e.name);
  check("read lists buttons, fields, links and checkboxes", ["Plain button", "Name", "Anchor link", "Agree", "Fruit"].every((n) => names.includes(n)), names);
  const text = await ask("text", {});
  check("text gives the page's words", /Lorem ipsum dolor sit amet/.test(text.text || ""), text.error);
  const described = await ask("describe", { selector: "#t1" });
  check("describe tells what an element is", described.tag === "input" && /Name/.test(described.label || ""), described);
  const pw = await ask("describe", { selector: "#pw" });
  check("describe flags a password field", pw.password === true, pw);
});

group("dialog", async () => {
  await js("scrollTo(0, 0)");
  await takeLog().catch(() => {});
  let r = await ask("click", { text: "Open alert" });
  check("a click that opens an alert still answers", !r.error, r);
  r = await ask("click", { selector: "#b1" });
  check("with the alert open, other steps say a dialog is open", /dialog|alert/i.test(r.error || ""), r);
  r = await ask("press", { key: "Enter" });
  check("Enter closes the alert", r.dialog && r.dialog.handled === "accepted", r);
  r = await ask("click", { selector: "#b1" });
  const log = await takeLog();
  check("after the alert, clicks work again", has(log, "click:b1") && has(log, "alert:after"), { r, log });
});

group("updates", async () => {
  await js("scrollTo(0, 0)");
  const read = await ask("read", { max: 300 });
  const faq = (read.elements || []).find((e) => e.name === "FAQ question");
  const themeBtn = (read.elements || []).find((e) => e.name === "Switch to dark mode");
  const plain = (read.elements || []).find((e) => e.name === "Plain button");
  check("read lists <summary> as an element with expanded:false", Boolean(faq) && faq.expanded === false, { faq, sample: (read.elements || []).slice(-6) });
  check("read exposes pressed:false on toggle buttons only", Boolean(themeBtn) && themeBtn.pressed === false && plain && plain.pressed === undefined, { themeBtn, plain });

  let r = await ask("click", { text: "FAQ question" });
  const faqAfter = (r.page && r.page.elements || []).find((e) => e.name === "FAQ question");
  check("clicking <summary> returns open:true and flips page expanded state", r.open === true && r.page?.changed === true && faqAfter?.expanded === true, { r, faqAfter });

  r = await ask("click", { selector: "#theme-btn" });
  check(
    "clicking theme toggle returns labelAfter, pressed and theme",
    r.labelAfter === "Switch to light mode" && r.pressed === true && r.theme === "dark" && r.page?.changed === true,
    r,
  );

  r = await ask("sequence", {
    steps: [
      { action: "click", selector: "#theme-btn" },
      { action: "click", selector: "#sum1" },
      { action: "wait", ms: 10 },
    ],
  });
  check(
    "sequence runs 3 steps in one round-trip with post-click state",
    r.ok === true &&
      Array.isArray(r.steps) &&
      r.steps.length === 3 &&
      r.steps[0].result?.theme === "light" &&
      r.steps[0].result?.pressed === false &&
      r.steps[1].result?.open === false &&
      r.page?.changed === true,
    r,
  );

  const shot = await ask("screenshot", { jpeg: true });
  const bytes = Buffer.from(shot.png || "", "base64");
  check("direct CDP JPEG screenshot works", shot.format === "jpeg" && bytes.subarray(0, 3).toString("hex") === "ffd8ff", { format: shot.format, head: bytes.subarray(0, 4).toString("hex"), error: shot.error });
});

let failed = 0;
try {
  await new Promise((r) => setTimeout(r, 3000));
  const loaded = await cdp("Extensions.loadUnpacked", { path: extPath });
  if (!loaded.result) throw new Error("the extension did not load: " + JSON.stringify(loaded.error));
  for (let i = 0; i < 150 && !sock; i++) await new Promise((r) => setTimeout(r, 100));
  if (!sock) throw new Error("the native host never connected to the fake app");
  console.log("extension", (await ask("ping")).version, "in", process.env.HEADED ? "a visible" : "a headless", "Chrome");
  for (const [name, run] of Object.entries(groups)) {
    if (only.length && !only.includes(name)) continue;
    console.log(`\n== ${name}`);
    const opened = await ask("open", { url: base + "?" + name });
    if (opened.error) { check(`${name}: open the test page`, false, opened); continue; }
    try {
      await run();
    } catch (error) {
      check(`${name}: ran to the end`, false, error.message);
    }
  }
  failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
} catch (error) {
  console.log("STOPPED:", error.message);
  failed = 1;
} finally {
  chrome.kill();
  server.close();
  appServer.close();
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
}
