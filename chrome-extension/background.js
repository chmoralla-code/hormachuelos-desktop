// HORMACHUELOS in Chrome: computer use in tabs the app opens here.
//
// The app talks to this worker through its native messaging host
// (com.hormachuelos.chrome), which is the app's own exe started by Chrome,
// or, when the extension is signed in to the account, through the account's
// cloud channel (cloud.js) while that host is not connected.
// Each request is {id, session, action, args}; each reply is {id, ok, result}
// or {id, ok: false, error}. A chat gets one tab of its own, always inside
// the "HORMACHUELOS" tab group, and nothing outside that group is touched.

import { captionQueue } from "./captions.js";
import { deviceCommands, nextMode } from "./devices.js";
import { keyEvents, typingEvents } from "./keys.js";
import { problemFrom, problemLog } from "./problems.js";
import { buildElements, elementsSignature, findByText, nodeForRef, tableFor } from "./refs.js";
import * as cloud from "./cloud.js";

const HOST = "com.hormachuelos.chrome";
const GROUP_TITLE = "HORMACHUELOS";
const COMMAND_TIMEOUT_MS = 20000;
const LOAD_TIMEOUT_MS = 30000;
const MAX_TEXT = 20000;

let port = null;
let retryMs = 1000;
let retryTimer = null;

/** tabId -> ref table for the document the tab shows now. */
const refTables = new Map();
/** Tabs the debugger is attached to. */
const attached = new Set();
/** Tabs with a JS dialog open (alert, confirm, prompt, beforeunload): tabId -> {type, message, defaultPrompt}. */
const dialogs = new Map();
/** Tabs whose user pressed Cancel on Chrome's debugging bar: left alone until a new browser_open. */
const userStopped = new Set();
/** Resolvers of steps waiting to see a dialog open on a tab. */
const dialogWaiters = new Map();
/** The newest tab each tab opened (a link with target=_blank, window.open): tabId -> {id, at}. */
const children = new Map();
/** Tabs being tested (opened with `check`): tabId -> their problems since the last report (problems.js). */
const logs = new Map();

// ----- The connection to the app ---------------------------------------------

/** The open side panels (sidepanel.js); each hears the app's messages for it. */
const panels = new Set();
/** Whether the app itself is there behind the host, as the host last said. */
let appOnline = false;

function connect() {
  if (port) return;
  clearTimeout(retryTimer);
  const next = chrome.runtime.connectNative(HOST);
  port = next;
  next.onMessage.addListener((message) => void onMessage(message));
  next.onDisconnect.addListener(() => {
    // Read it so Chrome does not report it as unchecked; the retry covers it.
    void chrome.runtime.lastError;
    if (port === next) port = null;
    appOnline = false;
    pushStatus();
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 60000);
  });
}

function setBadge(on) {
  chrome.action.setBadgeText({ text: on ? "ON" : "" }).catch(() => {});
  if (on) chrome.action.setBadgeBackgroundColor({ color: "#d97706" }).catch(() => {});
}

/** Whether the native host has the app behind it right now. */
function nativeOnline() {
  return Boolean(port) && appOnline;
}

/** Whether the app can be reached at all: the native host, else the cloud. */
function reachable() {
  return nativeOnline() || cloud.appOnline();
}

/** One message to the app, by the native host first. False when neither link is up. */
function toApp(message) {
  try {
    if (nativeOnline()) {
      port.postMessage(message);
      return true;
    }
  } catch {
    // The port closed under us; the cloud may still carry it.
  }
  return cloud.send(message);
}

function pushStatus() {
  setBadge(reachable());
  toPanels({ kind: "status", connected: reachable(), account: cloud.account() });
}

async function onMessage(message, reply = (body) => port?.postMessage(body)) {
  if (!message || typeof message !== "object") return;
  // The host says whether the app itself is there behind it.
  if (message.event === "app") {
    if (message.connected) retryMs = 1000;
    appOnline = Boolean(message.connected);
    pushStatus();
    return;
  }
  // The app's messages for the side panel carry no id: nothing waits on them.
  if (message.panel && typeof message.panel === "object") {
    toPanels(message.panel);
    return;
  }
  if (message.id === undefined) return;
  let answer;
  try {
    const result = await run(String(message.action || ""), String(message.session || ""), message.args || {});
    answer = { id: message.id, ok: true, result };
  } catch (error) {
    answer = { id: message.id, ok: false, error: String((error && error.message) || error) };
  }
  try {
    reply(answer);
  } catch {
    // The link closed while the action ran; the app gives up on its own.
  }
}

// The account's cloud link: a step there is answered there, to the app that sent it.
void cloud
  .startCloud({
    onFrame: (message, from) => void onMessage(message, (body) => cloud.send(body, from)),
    onChange: pushStatus,
  })
  .catch(() => pushStatus());

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
// Every wake of the worker connects too: Chrome stops an idle worker, and its
// retry timer with it, so a link that dropped (the app was closed, or ran
// elevated out of reach) came back only with Chrome's next start or the side
// panel. Any tab change wakes it (tabs.onUpdated below), and an open port
// keeps it awake from then on.
connect();
// The toolbar button (and its shortcut) opens the side panel, which connects at once.
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ----- The side panel -------------------------------------------------------------

chrome.runtime.onConnect.addListener((panel) => {
  // Only this extension's own panel page talks here: web pages cannot reach
  // the extension at all, and the panel is the one page that sends prompts.
  const page = chrome.runtime.getURL("sidepanel.html");
  if (panel.name !== "panel" || panel.sender?.id !== chrome.runtime.id || !String(panel.sender?.url || "").startsWith(page)) {
    panel.disconnect();
    return;
  }
  panels.add(panel);
  panel.onDisconnect.addListener(() => panels.delete(panel));
  panel.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return;
    // The account is the extension's own business, not the app's.
    if (message.kind === "account-sign-in") return void cloud.signIn();
    if (message.kind === "account-cancel") return cloud.cancelSignIn();
    if (message.kind === "account-sign-out") return void cloud.signOut();
    if (message.kind === "account-pair") return void cloud.pair(String(message.pub || ""));
    if (!toApp({ panel: message })) {
      panel.postMessage({ kind: "status", connected: false, account: cloud.account() });
      connect();
    }
  });
  connect();
  panel.postMessage({ kind: "status", connected: reachable(), account: cloud.account() });
});

function toPanels(message) {
  for (const panel of panels) {
    try {
      panel.postMessage(message);
    } catch {
      panels.delete(panel);
    }
  }
}
// A dialog stops the page: every command to it waits for the dialog to be answered. So a
// dialog opening is noticed here, and steps race it instead of hanging behind it.
chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (method === "Page.javascriptDialogOpening") {
    dialogs.set(tabId, {
      type: params.type,
      message: String(params.message || "").slice(0, 300),
      defaultPrompt: params.defaultPrompt || "",
    });
    for (const wake of dialogWaiters.get(tabId) || []) wake();
    dialogWaiters.delete(tabId);
  } else if (method === "Page.javascriptDialogClosed") {
    dialogs.delete(tabId);
  } else {
    // A tab being tested: its console errors and failed requests are kept for the next page look.
    const log = logs.get(tabId);
    const problem = log && problemFrom(method, params);
    if (problem) log.add(problem);
  }
});
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId !== undefined) children.set(tab.openerTabId, { id: tab.id, at: Date.now() });
});
chrome.debugger.onDetach.addListener((source, reason) => {
  dialogs.delete(source.tabId);
  attached.delete(source.tabId);
  // The reporting went with the debugger; the next attach turns it on again (`applyMode`).
  logs.delete(source.tabId);
  // The user cancelled Chrome's debugging bar: the tab is not being driven now, and it stays
  // that way: the next command would otherwise just attach again and carry on against their wish.
  if (reason === "canceled_by_user") userStopped.add(source.tabId);
  if (outlined.has(source.tabId)) void hideOutline(source.tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  attached.delete(tabId);
  refTables.delete(tabId);
  lastSeen.delete(tabId);
  dialogs.delete(tabId);
  children.delete(tabId);
  logs.delete(tabId);
  void forgetMode(tabId);
  clearTimeout(outlined.get(tabId));
  outlined.delete(tabId);
  stopCaptions(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!outlined.has(tabId)) return;
  // A tab dragged out of the group is the user's again; a new page lost the glow with the old one.
  if (change.groupId !== undefined) void inOurGroup(tab).then((ours) => (ours ? undefined : hideOutline(tabId)));
  else if (change.status === "complete") void drawOutline(tabId);
});
connect();

// ----- Actions ---------------------------------------------------------------

async function run(action, session, args) {
  switch (action) {
    case "ping":
      return { version: chrome.runtime.getManifest().version };
    case "open":
    case "navigate": {
      const opened = await open(session, args);
      if (opened.loading) {
        opened.note = `The server is still answering for ${opened.loading}; the tab shows the old page. Call browser_read in a moment.`;
        delete opened.loading;
        return opened;
      }
      await showOutline(opened.tab);
      // The new page's first elements ride along, so the model need not spend a turn reading it.
      try {
        const page = await withTimeout(
          settleSparse(opened.tab, await snapshot(opened.tab, OBSERVE_MAX), OBSERVE_MAX),
          OBSERVE_LIMIT_MS,
          "the page look",
        );
        remember(opened.tab, page);
        opened.page = withProblems(opened.tab, {
          changed: true,
          elements: page.elements,
          total: page.total,
          ...(page.note && { note: page.note }),
        });
      } catch {
        // The open itself worked; the model can still call browser_read.
        opened.note = "The page opened but could not be read yet; call browser_read in a moment.";
      }
      return opened;
    }
  }
  const tab = await ownTab(session);
  if (action === "caption") {
    // The app's step narration, shown as plain text: "" says the run ended.
    const text = String(args.text || "").slice(0, 300);
    if (text) await showOutline(tab.id);
    captionFor(tab.id).push(text);
    return { shown: Boolean(text) };
  }
  if (userStopped.has(tab.id)) {
    throw new Error(
      "the user pressed Cancel on Chrome's debugging bar, so they want the AI to stop driving this tab; stop and ask them. browser_open starts again when they say so",
    );
  }
  // With a dialog open the page answers nothing, so say so at once: only the dialog's own
  // answer (press Enter or Escape) gets through, and `describe` tells the app what Enter would do.
  const dialog = dialogs.get(tab.id);
  if (dialog && action === "describe") return { tag: "dialog", dialog: true, label: dialog.message };
  if (dialog && action !== "press") throw new Error(dialogOpenMessage(dialog));
  // (Drawing the glow runs a script in the page, which a dialog would hold up too.)
  if (!dialog) await showOutline(tab.id);
  switch (action) {
    case "screenshot":
      return screenshot(tab, args);
    case "read":
      return read(tab, args);
    case "text":
      return pageText(tab);
    case "describe":
      return describe(tab.id, await byText(tab.id, args));
    case "click": {
      const startedAt = Date.now();
      return withPage(session, tab.id, await click(tab.id, await byText(tab.id, args)), startedAt);
    }
    case "type": {
      const startedAt = Date.now();
      const typed = await type(tab.id, args);
      // Typing alone changes nothing the model needs to see again; Enter after it may navigate.
      return args.submit === true ? withPage(session, tab.id, typed, startedAt) : typed;
    }
    case "press": {
      const startedAt = Date.now();
      return withPage(session, tab.id, await press(tab.id, args), startedAt);
    }
    case "scroll":
      return scroll(tab.id, args);
    case "hover":
      return hover(tab.id, await byText(tab.id, args));
    case "drag":
      return drag(tab.id, await byText(tab.id, args));
    case "upload":
      return upload(tab.id, await byText(tab.id, args));
    case "sequence":
      return sequence(session, tab.id, args);
    // dev-only:start The live tests in src-tauri/src/chrome.rs check pages with
    // this. store/pack.mjs cuts it: the store copy runs no code it did not ship with.
    case "evaluate":
      return { value: await evaluate(tab.id, String(args.expression || "")) };
    // dev-only:end
    default:
      throw new Error(`Chrome cannot "${action}"`);
  }
}

/** Chrome's own pages and the Web Store are never driven. */
function refused(url) {
  const text = String(url || "");
  if (text === "about:blank") return false;
  return (
    /^(chrome|chrome-extension|chrome-untrusted|chrome-search|devtools|edge|view-source|about):/i.test(text) ||
    /^https?:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)(\/|$)/i.test(text)
  );
}

async function sessionTabs() {
  const { tabs = {} } = await chrome.storage.session.get("tabs");
  return tabs;
}

async function rememberTab(session, tabId) {
  const tabs = await sessionTabs();
  tabs[session] = tabId;
  await chrome.storage.session.set({ tabs });
}

async function inOurGroup(tab) {
  if (tab.groupId === undefined || tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return false;
  try {
    return (await chrome.tabGroups.get(tab.groupId)).title === GROUP_TITLE;
  } catch {
    return false;
  }
}

/** The chat's own tab, refusing anything that is not ours to drive. */
async function ownTab(session) {
  const tabId = (await sessionTabs())[session];
  if (tabId === undefined) {
    throw new Error("no Chrome tab is open for this chat yet; open a page with browser_open and target chrome first");
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new Error("this chat's Chrome tab was closed; open the page again with browser_open");
  }
  if (!(await inOurGroup(tab))) {
    throw new Error(
      `this chat's tab is no longer in the ${GROUP_TITLE} tab group, so it is the user's again and is left alone; open a new one with browser_open`,
    );
  }
  if (refused(tab.url || tab.pendingUrl)) {
    throw new Error(`${tab.url || tab.pendingUrl} is a Chrome or Web Store page, which is never driven`);
  }
  return tab;
}

async function open(session, args) {
  const url = String(args.url || "").trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Chrome opens http(s) addresses only; a project file previews in the browser pane");
  }
  if (refused(url)) throw new Error(`${url} is a Chrome or Web Store page, which is never driven`);
  let tab = null;
  const known = (await sessionTabs())[session];
  if (known !== undefined) {
    try {
      const existing = await chrome.tabs.get(known);
      if (await inOurGroup(existing)) tab = existing;
    } catch {
      // Closed: a new tab below.
    }
  }
  const stored = tab ? await modeOf(tab.id) : undefined;
  // (Throws on a device there is none of, before anything opens.)
  const mode = nextMode(stored, args);
  if (stored || mode.device || mode.check) {
    // A site being tested. The device view and the checks go on before the page
    // loads, so its first request already says "phone" and its first error is
    // heard: a blank tab first, then the address. (A Chrome page left in the
    // chat's tab cannot be attached to, so that tab is not reused.)
    if (!tab || refused(tab.url)) {
      tab = await newTab("about:blank");
      await rememberTab(session, tab.id);
    }
    // An open dialog holds the page, and the commands below would wait behind it.
    if (dialogs.has(tab.id)) await cdp(tab.id, "Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
    const checked = logs.has(tab.id);
    await setMode(tab.id, mode);
    // Turning the checks on replays the old page's console, which is not this test's.
    if (!checked) logs.get(tab.id)?.take();
    tab = await chrome.tabs.update(tab.id, { url, active: true });
  } else if (tab) {
    tab = await chrome.tabs.update(tab.id, { url, active: true });
  } else {
    tab = await newTab(url);
    await rememberTab(session, tab.id);
  }
  refTables.delete(tab.id);
  lastSeen.delete(tab.id);
  // A new browser_open is the user's word to start again, and a stale dialog is gone with the old page.
  userStopped.delete(tab.id);
  dialogs.delete(tab.id);
  const done = await waitForLoad(tab.id);
  return {
    url: done.url,
    title: done.title,
    tab: done.id,
    // Said back so the app knows the view and the checks took: an extension from before them says neither.
    ...(mode.device && { device: mode.device }),
    ...(mode.check && { checking: true }),
    // Still waiting on the server: the tab shows the old page, and its elements are not the new page's.
    ...(done.pendingUrl && { loading: done.pendingUrl }),
  };
}

// ----- A tab's device view and checks -----------------------------------------------

/**
 * How a tab is shown and watched: {device?, check?} (devices.js `nextMode`).
 * Kept for Chrome's session, so a worker Chrome restarted, or a debugger that
 * let go of the tab, puts it back as it was (`attach`).
 */
async function modeOf(tabId) {
  const { modes = {} } = await chrome.storage.session.get("modes");
  return modes[tabId];
}

async function setMode(tabId, mode) {
  const { modes = {} } = await chrome.storage.session.get("modes");
  if (mode.device || mode.check) modes[tabId] = mode;
  else delete modes[tabId];
  await chrome.storage.session.set({ modes });
  // A tab the debugger is not on yet gets its mode as it attaches.
  if (attached.has(tabId)) await applyMode(tabId, mode);
  else await attach(tabId);
}

async function forgetMode(tabId) {
  try {
    const { modes = {} } = await chrome.storage.session.get("modes");
    if (!(tabId in modes)) return;
    delete modes[tabId];
    await chrome.storage.session.set({ modes });
  } catch {
    // The tab is gone either way; its id is never used again this session.
  }
}

/** Show the tab as its device, and turn its problem reports on or off. */
async function applyMode(tabId, mode) {
  for (const [method, params] of deviceCommands(mode.device, navigator.userAgent)) await cdp(tabId, method, params);
  if (mode.check) {
    if (!logs.has(tabId)) logs.set(tabId, problemLog());
    // Uncaught errors and console.error come from Runtime; failed requests and
    // the browser's own errors from Log. A site's bot check can notice Runtime's
    // reporting, so neither is on for a tab that is not being tested.
    // shortcut: a frame from another site reports to its own debugger session, which is not listened to; add Target.setAutoAttach when a tested page's embedded frames matter.
    await cdp(tabId, "Runtime.enable");
    await cdp(tabId, "Log.enable");
  } else if (logs.delete(tabId)) {
    await cdp(tabId, "Runtime.disable").catch(() => {});
    await cdp(tabId, "Log.disable").catch(() => {});
  }
}

/** The page look with the tab's new problems on it, while the tab is being tested. */
function withProblems(tabId, page) {
  const found = logs.get(tabId)?.take();
  return found ? { ...page, ...found } : page;
}

async function newTab(url) {
  let tab;
  try {
    tab = await chrome.tabs.create({ url, active: true });
  } catch {
    // No browser window is open: start one.
    const win = await chrome.windows.create({ url, focused: true });
    tab = win.tabs[0];
  }
  const [group] = await chrome.tabGroups.query({ windowId: tab.windowId, title: GROUP_TITLE });
  if (group) {
    await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] });
  } else {
    const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
    await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "orange" });
  }
  return chrome.tabs.get(tab.id);
}

/** A navigation that never reports "loading" is a same-page one: stop waiting for it after this. */
const NAV_START_MS = 350;
/** A page still loading after this is usable as it is: the rest (ads, video) can keep coming. */
const READY_CAP_MS = 8000;
/** A beat after the DOM is ready, for the page's first scripts to draw. */
const SETTLE_MS = 60;

/** `document.readyState` of the tab's page, or "" when it cannot be asked yet (a page mid-commit, an error page). */
async function readyState(tabId) {
  try {
    const [frame] = await inPage({ target: { tabId }, func: () => document.readyState });
    return String((frame && frame.result) || "");
  } catch {
    return "";
  }
}

/**
 * Wait until the tab's page is usable: committed, with its DOM ready. The old
 * wait was for "complete", which on a heavy site (YouTube, Facebook) is seconds
 * of ads and trackers after the page can already be read and clicked.
 */
async function waitForLoad(tabId) {
  const started = Date.now();
  let sawLoading = false;
  let readySince = 0;
  while (Date.now() - started < LOAD_TIMEOUT_MS) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "loading") sawLoading = true;
    if (tab.status === "complete" && (sawLoading || Date.now() - started > NAV_START_MS)) return tab;
    // Committed (no address pending) and its DOM is ready: good enough to read and aim at.
    if (sawLoading && tab.status === "loading" && !tab.pendingUrl) {
      const state = await readyState(tabId);
      if (state === "interactive" || state === "complete") {
        readySince ||= Date.now();
        if (Date.now() - readySince >= SETTLE_MS) return chrome.tabs.get(tabId);
      } else {
        readySince = 0;
      }
      if (Date.now() - started > READY_CAP_MS) return chrome.tabs.get(tabId);
    }
    await sleep(sawLoading ? 35 : 50);
  }
  return chrome.tabs.get(tabId);
}

/** JPEG quality of a screenshot: the model reads text and layout fine at this, in a fraction of PNG's bytes. */
const SHOT_QUALITY = 65;

async function screenshot(tab, args = {}) {
  // A tab that is not on show paints nothing, so it comes to the front first.
  await cdp(tab.id, "Page.bringToFront");
  // The ring is for the user; the picture is the page alone.
  await outline(tab.id, "hide");
  // JPEG when the app asks (it reads either): about a fifth of PNG's size and
  // quicker to encode, which is most of what a screenshot costs. An app that
  // does not ask gets PNG, as before. The `png` key keeps its name for both, so
  // an older app still finds the picture.
  const jpeg = args.jpeg === true;
  let shot;
  let ratio;
  try {
    // The capture is in device pixels; clicks are aimed in CSS pixels. The app
    // scales the picture down by this ratio so the two always agree. Asking
    // while the capture runs saves a round trip.
    [shot, ratio] = await Promise.all([
      cdp(
        tab.id,
        "Page.captureScreenshot",
        jpeg ? { format: "jpeg", quality: SHOT_QUALITY, optimizeForSpeed: true } : { format: "png" },
      ),
      evaluate(tab.id, "devicePixelRatio"),
    ]);
  } finally {
    await outline(tab.id, "on");
  }
  return { png: shot.data, format: jpeg ? "jpeg" : "png", scale: Number(ratio) || 1, url: tab.url, title: tab.title };
}

async function refTable(tabId) {
  const { frameTree } = await cdp(tabId, "Page.getFrameTree");
  const table = tableFor(refTables.get(tabId), frameTree.frame.loaderId);
  refTables.set(tabId, table);
  return table;
}

/** At most this many embedded frames are read: a page of ads must not slow every step. */
const FRAMES_MAX = 20;

/**
 * The page's accessibility nodes: the main document's, then those of each
 * embedded frame that lives in the page's own process (a frame from the same
 * site). Chrome answers for one document at a time, so a button inside a
 * frame was never listed and never found by its text.
 */
async function axNodes(tabId) {
  const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree");
  const { frameTree } = await cdp(tabId, "Page.getFrameTree");
  const frames = [];
  const walk = (tree) => {
    for (const child of tree.childFrames || []) {
      frames.push(child.frame.id);
      walk(child);
    }
  };
  walk(frameTree);
  let all = nodes;
  for (const frameId of frames.slice(0, FRAMES_MAX)) {
    // A frame that went away, or one Chrome keeps in another process, has nothing to give here.
    const inner = await cdp(tabId, "Accessibility.getFullAXTree", { frameId }).catch(() => null);
    if (inner && inner.nodes) all = all.concat(inner.nodes);
  }
  return all;
}

/** Runs in the page: how many frames from another site show on it (their inside cannot be listed). */
function otherSiteFrames() {
  let count = 0;
  for (const frame of document.querySelectorAll("iframe")) {
    const box = frame.getBoundingClientRect();
    if (box.width < 40 || box.height < 20 || getComputedStyle(frame).visibility === "hidden") continue;
    let readable = false;
    try {
      readable = Boolean(frame.contentDocument);
    } catch {
      // Another origin: not ours to read.
    }
    if (!readable) count += 1;
  }
  return count;
}

async function read(tab, args) {
  const max = Math.min(Math.max(Number(args.max) || 150, 10), 400);
  const page = await snapshot(tab, max);
  remember(tab.id, page);
  const hidden = await evaluate(tab.id, `(${otherSiteFrames})()`).catch(() => 0);
  if (hidden) {
    const frames = hidden === 1 ? "1 embedded frame from another site is" : `${hidden} embedded frames from another site are`;
    const note = `${frames} on this page, and what is inside may not be listed here; to use it, take a screenshot and click or type by x and y`;
    page.note = page.note ? `${page.note} ${note}` : note;
  }
  return withProblems(tab.id, page);
}

// ----- The page after a step -------------------------------------------------------

/** How many elements an after-step summary lists: enough to aim the next step, far fewer than a full read. */
const OBSERVE_MAX = 60;
/** The last page each tab showed the model: its address and a fingerprint of its elements. */
const lastSeen = new Map();

/** The tab's page now: its current address and title, and its elements with refs. */
async function snapshot(tab, max) {
  const id = typeof tab === "number" ? tab : tab.id;
  const current = await chrome.tabs.get(id);
  const table = await refTable(id);
  const { elements, total } = buildElements(await axNodes(id), table, max);
  return { url: current.url, title: current.title, elements, total };
}

/**
 * What `changed` compares: the first elements and how many there are in all.
 * A modal or "load more" result added at the end of a long page changes only
 * the total, never the first 60.
 */
function pageSignature(page) {
  return `${page.total}\n${elementsSignature(page.elements.slice(0, OBSERVE_MAX))}`;
}

function remember(tabId, page) {
  lastSeen.set(tabId, { url: page.url, signature: pageSignature(page) });
}

/**
 * The page after a step, so the model does not spend a turn on browser_read:
 * its address and title always, and the elements (with fresh refs) when
 * something changed. A step that navigates is waited for; one that redraws the
 * page in place (a single-page app) gets a second look a moment later.
 */
async function observe(tabId) {
  await sleep(45);
  const dialog = dialogs.get(tabId);
  if (dialog) {
    const tab = await chrome.tabs.get(tabId);
    return {
      url: tab.url,
      title: tab.title,
      changed: null,
      dialog: { type: dialog.type, message: dialog.message },
      note: dialogOpenMessage(dialog),
    };
  }
  if ((await chrome.tabs.get(tabId)).status === "loading") await waitForLoad(tabId);
  const before = lastSeen.get(tabId);
  let page = await snapshot(tabId, OBSERVE_MAX);
  let signature = pageSignature(page);
  const same = () => Boolean(before) && before.url === page.url && before.signature === signature;
  if (same()) {
    await sleep(130);
    // A click handler that sets location a beat late starts its navigation only now.
    if ((await chrome.tabs.get(tabId)).status === "loading") await waitForLoad(tabId);
    page = await snapshot(tabId, OBSERVE_MAX);
    signature = pageSignature(page);
  }
  const changed = !same();
  if (changed) {
    page = await settleSparse(tabId, page, OBSERVE_MAX);
    signature = pageSignature(page);
  }
  lastSeen.set(tabId, { url: page.url, signature });
  return changed
    ? { url: page.url, title: page.title, changed: true, elements: page.elements, total: page.total, ...(page.note && { note: page.note }) }
    : { url: page.url, title: page.title, changed: false };
}

/** What the model is told about an open dialog: only its own answer gets through. */
function dialogOpenMessage(dialog) {
  const article = /^[aeiou]/i.test(dialog.type) ? "an" : "a";
  return `${article} ${dialog.type} dialog is open on the page ("${dialog.message}"); press Enter to accept it or Escape to cancel it, then carry on`;
}

/** Fewer elements than this reads as a page that has not drawn yet. */
const SPARSE_BELOW = 3;

/**
 * A page that lists nothing, or next to nothing, has probably not drawn yet (a
 * single-page app fills in after the DOM is ready). Look again for a moment: up
 * to 2.5 s for an empty page, one quick look for a nearly empty one. Still
 * empty after that, the result says so rather than letting "no elements"
 * read as the page's truth.
 */
async function settleSparse(tabId, page, max) {
  if (page.total >= SPARSE_BELOW) return page;
  const until = Date.now() + (page.total === 0 ? 1600 : 450);
  let previous = pageSignature(page);
  while (Date.now() < until) {
    await sleep(150);
    const next = await snapshot(tabId, max);
    const signature = pageSignature(next);
    const grew = next.total >= SPARSE_BELOW;
    const steady = next.total > 0 && signature === previous;
    page = next;
    previous = signature;
    if (grew || steady) break;
  }
  if (page.total === 0) {
    page.note = "The page lists nothing yet. It may still be loading: call browser_read again in a moment.";
  }
  return page;
}

/** How long the page look may take: a busy page must not hold up the step that already worked. */
const OBSERVE_LIMIT_MS = 7000;

/**
 * A step's result with the page after it; the result alone when the page cannot
 * be looked at. A click that opens a new tab (a link with target=_blank, a
 * popup) moves the chat to that tab, and the page shown is the new one.
 */
async function withPage(session, tabId, result, startedAt) {
  const state = { openedNewTab: false };
  try {
    return { ...result, page: await withTimeout(observeStep(session, tabId, startedAt, state), OBSERVE_LIMIT_MS, "the page look") };
  } catch (error) {
    const reason = String((error && error.message) || error);
    const timedOut = /did not answer within/.test(reason);
    // The step itself worked; say what could not be seen, so a missing `page` is never read as "nothing changed".
    return {
      ...result,
      page: {
        changed: null,
        ...(state.openedNewTab && { openedNewTab: true }),
        note: `${state.openedNewTab ? "A new tab opened and is now the page you drive. " : ""}${
          timedOut
            ? "The page did not answer in time: it may be busy, still loading or showing a dialog."
            : `The page could not be read after this step (${reason}).`
        } Call browser_read to look again.`,
      },
    };
  }
}

async function observeStep(session, tabId, startedAt, state) {
  const child = children.get(tabId);
  if (child && child.at >= startedAt && (await followChild(session, tabId, child.id))) {
    state.openedNewTab = true;
    const page = await observe(child.id);
    return withProblems(child.id, {
      ...page,
      openedNewTab: true,
      note: page.note || "A new tab opened and is now the page you drive.",
    });
  }
  return withProblems(tabId, await observe(tabId));
}

/** Make a tab the step opened this chat's own (inside the HORMACHUELOS group); false when it is not ours to drive. */
async function followChild(session, openerId, childId) {
  try {
    let child = await chrome.tabs.get(childId);
    if (!(await inOurGroup(child))) {
      const opener = await chrome.tabs.get(openerId);
      if (opener.groupId === undefined || opener.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return false;
      await chrome.tabs.group({ groupId: opener.groupId, tabIds: [childId] });
      child = await chrome.tabs.get(childId);
    }
    if (refused(child.url || child.pendingUrl)) return false;
    await rememberTab(session, childId);
    refTables.delete(childId);
    lastSeen.delete(childId);
    children.delete(openerId);
    // The new tab is part of the same test: the same device view and checks.
    const mode = await modeOf(openerId);
    if (mode) await setMode(childId, mode).catch(() => {});
    // (Its load is waited for by the look that follows, which is time-capped; waiting here is not.)
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs in the page: its words, then those of each same-site frame. A frame's
 * words are not in the page's own innerText, so they are read from inside it.
 */
function wordsInPage() {
  const parts = [document.body ? document.body.innerText : ""];
  for (const frame of document.querySelectorAll("iframe")) {
    try {
      const body = frame.contentDocument && frame.contentDocument.body;
      if (body && body.innerText.trim()) parts.push(body.innerText);
    } catch {
      // Another origin: not ours to read.
    }
  }
  return parts.join(String.fromCharCode(10));
}

async function pageText(tab) {
  const full = String((await evaluate(tab.id, `(${wordsInPage})()`)) || "");
  return { url: tab.url, title: tab.title, text: full.slice(0, MAX_TEXT), truncated: full.length > MAX_TEXT };
}

function hasTarget(args) {
  return Boolean(args.ref) || Boolean(args.selector) || (typeof args.x === "number" && typeof args.y === "number");
}

/**
 * Aiming by visible text: `text` becomes the ref of what shows it (refs.js
 * `findByText`), so the rest aims by ref. A ref, selector or x/y given too
 * wins. `browser_type` never comes here: its text is what gets typed.
 */
async function byText(tabId, args) {
  const text = typeof args.text === "string" ? args.text.trim() : "";
  if (!text || hasTarget(args)) return args;
  const table = await refTable(tabId);
  const ref = findByText(await axNodes(tabId), table, text);
  if (!ref) throw new Error(`nothing on the page shows "${text}"; call browser_read and aim by ref`);
  return { ...args, ref };
}

/** Where to aim: a ref from read, a CSS selector, or x/y in CSS pixels. */
async function point(tabId, args) {
  if (args.ref) {
    const backendNodeId = nodeForRef(await refTable(tabId), args.ref);
    if (!backendNodeId) throw new Error(`${args.ref} is not on this page any more; call browser_read again for fresh refs`);
    await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
    const { quads } = await cdp(tabId, "DOM.getContentQuads", { backendNodeId }).catch(() => ({ quads: [] }));
    if (!quads || !quads.length) throw new Error(`${args.ref} has no visible box to aim at`);
    const q = quads[0];
    return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4, backendNodeId };
  }
  if (typeof args.selector === "string" && args.selector.trim()) {
    const box = await evaluate(
      tabId,
      `(() => { const el = document.querySelector(${JSON.stringify(args.selector)}); if (!el) return null;
        el.scrollIntoView({ block: "center", inline: "center" }); const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
    if (!box) throw new Error(`nothing on the page matches ${args.selector}`);
    return box;
  }
  if (typeof args.x === "number" && typeof args.y === "number") return { x: args.x, y: args.y };
  throw new Error("name the element with a ref from browser_read, a selector, or x and y");
}

async function describe(tabId, args) {
  if (!hasTarget(args)) return focused(tabId);
  if (args.ref) {
    const backendNodeId = nodeForRef(await refTable(tabId), args.ref);
    if (!backendNodeId) throw new Error(`${args.ref} is not on this page any more`);
    const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId });
    const reply = await cdp(tabId, "Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: `function () { return (${describeInPage})(this, false); }`,
      returnByValue: true,
    });
    return reply.result.value;
  }
  const target = args.selector
    ? `document.querySelector(${JSON.stringify(args.selector)})`
    : `document.elementFromPoint(${Number(args.x)}, ${Number(args.y)})`;
  return evaluate(tabId, `(${describeInPage})(${target}, false)`);
}

/** The focused element, looking inside every frame (a login box is often an iframe of its own). */
async function focused(tabId) {
  try {
    const frames = await inPage({
      target: { tabId, allFrames: true },
      func: describeInPage,
      args: [null, true],
    });
    const hit = frames.map((frame) => frame.result).find((result) => result && !result.frame && result.tag);
    if (hit) return hit;
  } catch {
    // A frame that cannot be scripted: the main frame alone below.
  }
  return (await evaluate(tabId, `(${describeInPage})(null, true)`)) || { tag: "body" };
}

/** The `buttons` mask each mouse button holds down while pressed. */
const BUTTON_MASKS = { left: 1, right: 2, middle: 4 };

/** Read compact pre/post-click toggle, label, and theme state without blocking on dialogs or navigations. */
async function readClickState(tabId, objectId, selector, spot) {
  if (dialogs.has(tabId)) return null;
  if (objectId) {
    const reply = await raceDialog(
      tabId,
      cdp(tabId, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: `function () { return (${clickStateInPage})(this); }`,
        returnByValue: true,
      }),
      350,
    );
    return (reply && reply.result && reply.result.value) || null;
  }
  const target =
    typeof selector === "string" && selector.trim()
      ? `document.querySelector(${JSON.stringify(selector)})`
      : `document.elementFromPoint(${Number(spot.x)}, ${Number(spot.y)})`;
  const reply = await raceDialog(
    tabId,
    cdp(tabId, "Runtime.evaluate", { expression: `(${clickStateInPage})(${target})`, returnByValue: true }),
    350,
  );
  return (reply && reply.result && reply.result.value) || null;
}

async function click(tabId, args, opts = {}) {
  const button = String(args.button || "left").toLowerCase();
  if (!BUTTON_MASKS[button]) throw new Error(`browser_click takes button left, right or middle, not ${args.button}`);
  const clicks = Math.min(3, Math.max(1, Math.round(Number(args.clicks) || 1)));
  if (args.ref && button === "left") {
    const chosen = await chooseOption(tabId, args.ref);
    if (chosen) return chosen;
  }
  const spot = await point(tabId, args);
  const probe = button === "left" && opts.probe !== false;
  const resolved =
    probe && spot.backendNodeId
      ? await raceDialog(tabId, cdp(tabId, "DOM.resolveNode", { backendNodeId: spot.backendNodeId }), 300)
      : null;
  const objectId = resolved && resolved.object && resolved.object.objectId;
  let before = null;
  let after = null;
  try {
    if (probe) before = await readClickState(tabId, objectId, args.selector, spot);
    if (opts.fast) {
      void pointTo(tabId, spot.x, spot.y);
    } else {
      await pointTo(tabId, spot.x, spot.y);
    }
    await mouse(tabId, "mouseMoved", spot.x, spot.y, 0);
    // A double click is two presses, the second counted as 2: that count is what fires dblclick (3 selects a paragraph).
    for (let count = 1; count <= clicks; count++) {
      await mouse(tabId, "mousePressed", spot.x, spot.y, BUTTON_MASKS[button], button, count);
      void pointTo(tabId, spot.x, spot.y, true);
      await mouse(tabId, "mouseReleased", spot.x, spot.y, 0, button, count);
    }
    // A middle click on anything but a link starts Chrome's autoscroll (the round arrows
    // icon), and the next click is spent ending it. A tap of Shift ends it now; a page
    // not autoscrolling sees a Shift tap, which means nothing by itself.
    if (button === "middle") await pressKey(tabId, "Shift");
    await sleep(opts.fast ? 15 : 30);
    if (probe && !dialogs.has(tabId)) after = await readClickState(tabId, objectId, args.selector, spot);
  } finally {
    if (objectId && !dialogs.has(tabId)) void cdp(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
  }
  return {
    clicked: args.ref || args.selector || "point",
    at: { x: Math.round(spot.x), y: Math.round(spot.y) },
    ...(button !== "left" && { button }),
    ...(clicks > 1 && { clicks }),
    ...(after && before && after.label && after.label !== before.label && { labelAfter: after.label }),
    ...(after && after.expanded !== undefined && { expanded: after.expanded }),
    ...(after && after.pressed !== undefined && { pressed: after.pressed }),
    ...(after && after.checked !== undefined && { checked: after.checked }),
    ...(after && after.open !== undefined && { open: after.open }),
    ...(after && before && after.theme && after.theme !== before.theme && { theme: after.theme }),
  };
}

/**
 * A dropdown's own option (an <option> in a <select>) has no box to click: the
 * list a person sees is drawn by Chrome outside the page. So the option is
 * chosen in the page, with the input and change events a person's pick fires.
 * Null for anything else, which is clicked the usual way.
 */
async function chooseOption(tabId, ref) {
  const backendNodeId = nodeForRef(await refTable(tabId), ref);
  if (!backendNodeId) return null;
  const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId }).catch(() => ({}));
  if (!object || !object.objectId) return null;
  const reply = await cdp(tabId, "Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: `function () {
      if (this.tagName !== "OPTION") return null;
      const select = this.closest("select");
      if (!select) return null;
      const label = (this.label || this.textContent || "").trim();
      if (this.disabled || select.disabled) return { refused: label };
      const was = this.selected;
      if (select.multiple) this.selected = !was;
      else this.selected = true;
      if (select.multiple || !was) {
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return { chose: label, selected: this.selected };
    }`,
    returnByValue: true,
  });
  const result = reply.result && reply.result.value;
  if (!result) return null;
  if (result.refused !== undefined) throw new Error(`the option "${result.refused}" is switched off and cannot be chosen`);
  return { clicked: ref, chose: result.chose, ...(result.selected ? {} : { selected: false }) };
}

const PASSWORD_REFUSED =
  "the focused field takes a password, and passwords are never typed for the user; ask them to type it themselves, then carry on";

async function type(tabId, args, opts = {}) {
  const text = String(args.text || "");
  if (!text) throw new Error("browser_type needs text to type");
  if (hasTarget(args)) await click(tabId, args, { ...opts, probe: false });
  const field = await focused(tabId);
  if (field.password) throw new Error(PASSWORD_REFUSED);
  await typeText(tabId, text);
  if (args.submit === true) await pressKey(tabId, "Enter");
  return { typed: text.length > 60 ? `${text.slice(0, 60)}...` : text, into: field.label || field.tag || "the focused element" };
}

/** Longer text than this goes in at once, as a paste does: key by key it would hold the step for too long. */
const TYPE_KEYS_MAX = 1000;
/** Pipeline this many key events (24 chars) over CDP before awaiting so typing does not pay one IPC hop per key. */
const TYPE_CHUNK = 48;

/**
 * Type `text` as a person does: a key down and up for each character, so a
 * page that listens for keys (a search box that suggests, a field that formats
 * as you type, a Send button that wakes on a key) hears them. What no key
 * prints goes in as text, in runs.
 */
async function typeText(tabId, text) {
  if ([...text].length > TYPE_KEYS_MAX) return cdp(tabId, "Input.insertText", { text });
  // Ensure the debugger is attached once before pipelining so concurrent commands never race attach().
  if (!attached.has(tabId)) await attach(tabId);
  let run = "";
  let pending = [];
  const flushKeys = async () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    batch.forEach((p) => p.catch(() => {}));
    await unlessDialog(tabId, Promise.all(batch));
  };
  const flushRun = async () => {
    if (!run) return;
    const chunk = run;
    run = "";
    if (!dialogs.has(tabId)) await unlessDialog(tabId, cdp(tabId, "Input.insertText", { text: chunk }));
  };
  for (const char of text) {
    if (dialogs.has(tabId)) return;
    const events = typingEvents(char);
    if (!events) {
      await flushKeys();
      run += char;
      continue;
    }
    await flushRun();
    for (const event of events) pending.push(cdp(tabId, "Input.dispatchKeyEvent", event));
    if (pending.length >= TYPE_CHUNK) await flushKeys();
  }
  await flushKeys();
  await flushRun();
}

async function press(tabId, args) {
  const key = String(args.key || "").trim();
  if (!key) throw new Error("browser_press needs a key such as Enter or ArrowRight");
  // A dialog takes the answer, not the page: Enter accepts it, Escape cancels it.
  const dialog = dialogs.get(tabId);
  if (dialog) {
    if (key !== "Enter" && key !== "Escape") throw new Error(dialogOpenMessage(dialog));
    try {
      await cdp(tabId, "Page.handleJavaScriptDialog", { accept: key === "Enter", promptText: dialog.defaultPrompt });
    } finally {
      // Answered, or gone already: either way it must not wedge every later step.
      dialogs.delete(tabId);
    }
    return {
      pressed: key,
      dialog: { type: dialog.type, message: dialog.message, handled: key === "Enter" ? "accepted" : "dismissed" },
    };
  }
  // A single character is typed text: a password field takes none, from here or from browser_type.
  if ([...key].length === 1 && (await focused(tabId)).password) throw new Error(PASSWORD_REFUSED);
  await pressKey(tabId, key);
  return { pressed: key };
}

async function scroll(tabId, args, opts = {}) {
  // Words, a selector or a ref: bring that element to the middle of the window in one step,
  // instead of a guessed distance and another look.
  if (["text", "selector", "ref"].some((key) => typeof args[key] === "string" && args[key].trim())) {
    const before = await evaluate(tabId, "Math.round(scrollY)");
    const spot = await point(tabId, await byText(tabId, args));
    if (opts.fast) void pointTo(tabId, spot.x, spot.y);
    else await pointTo(tabId, spot.x, spot.y);
    const y = await evaluate(tabId, "Math.round(scrollY)");
    return { scrolledTo: args.ref || args.selector || args.text, scrolled: y - before, y };
  }
  const dy = typeof args.dy === "number" ? args.dy : 400;
  const spot =
    typeof args.x === "number" && typeof args.y === "number"
      ? { x: args.x, y: args.y }
      : await evaluate(tabId, "({ x: innerWidth / 2, y: innerHeight / 2 })");
  if (opts.fast) void pointTo(tabId, spot.x, spot.y);
  else await pointTo(tabId, spot.x, spot.y);
  // The wheel moves whatever scrolls under the pointer: the page, or a list or panel inside it.
  const offsets = `(() => { const tops = []; for (let el = document.elementFromPoint(${Number(spot.x)}, ${Number(spot.y)}); el; el = el.parentElement) tops.push(Math.round(el.scrollTop)); tops.push(Math.round(scrollY)); return tops; })()`;
  const before = await evaluate(tabId, offsets);
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseWheel", x: spot.x, y: spot.y, deltaX: 0, deltaY: dy });
  await sleep(opts.fast ? 35 : 90);
  const after = await evaluate(tabId, offsets);
  const y = after[after.length - 1];
  const page = y - before[before.length - 1];
  if (page || before.length !== after.length) return { scrolled: page, y };
  const inner = after.findIndex((top, index) => top !== before[index]);
  return inner < 0 ? { scrolled: 0, y } : { scrolled: after[inner] - before[inner], y, within: "a scrolling area inside the page" };
}

async function hover(tabId, args, opts = {}) {
  const spot = await point(tabId, args);
  if (opts.fast) void pointTo(tabId, spot.x, spot.y);
  else await pointTo(tabId, spot.x, spot.y);
  await mouse(tabId, "mouseMoved", spot.x, spot.y, 0);
  return { hovered: args.ref || args.selector || "point", at: { x: Math.round(spot.x), y: Math.round(spot.y) } };
}

async function drag(tabId, args) {
  const from = await point(tabId, args);
  let to;
  if (args.toRef || args.toSelector) to = await point(tabId, { ref: args.toRef, selector: args.toSelector });
  else if (typeof args.toX === "number" && typeof args.toY === "number") to = { x: args.toX, y: args.toY };
  else throw new Error("browser_drag needs toRef, toSelector, or toX and toY");
  await pointTo(tabId, from.x, from.y);
  await mouse(tabId, "mouseMoved", from.x, from.y, 0);
  await mouse(tabId, "mousePressed", from.x, from.y, 1);
  // The drawn pointer glides to the drop over about as long as the moves below take.
  void outline(tabId, "point", { x: to.x, y: to.y });
  for (let step = 1; step <= 6; step += 1) {
    const t = step / 6;
    await mouse(tabId, "mouseMoved", from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 1);
    await sleep(14);
  }
  await mouse(tabId, "mouseReleased", to.x, to.y, 0);
  return { dragged: { x: Math.round(from.x), y: Math.round(from.y) }, to: { x: Math.round(to.x), y: Math.round(to.y) } };
}

/**
 * Execute up to 12 predictable steps in one round-trip, observing the page once at the end
 * so fresh refs and page state return without per-step observe overhead.
 */
async function sequence(session, tabId, args) {
  const steps = Array.isArray(args && args.steps) ? args.steps : null;
  if (!steps || steps.length === 0) throw new Error("browser_sequence needs a non-empty 'steps' array");
  if (steps.length > 12) throw new Error("browser_sequence supports at most 12 steps per call");
  const startedAt = Date.now();
  const completed = [];
  let activeTabId = tabId;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] || {};
    const act = String(step.action || "").trim();
    const openDialog = dialogs.get(activeTabId);
    if (openDialog && act !== "press") throw new Error(dialogOpenMessage(openDialog));
    const stepStart = Date.now();
    let res;
    try {
      switch (act) {
        case "click":
          res = await click(activeTabId, await byText(activeTabId, step), { fast: true });
          break;
        case "type":
          res = await type(activeTabId, step, { fast: true });
          break;
        case "press":
          res = await press(activeTabId, step);
          break;
        case "scroll":
          res = await scroll(activeTabId, step, { fast: true });
          break;
        case "hover":
          res = await hover(activeTabId, await byText(activeTabId, step), { fast: true });
          break;
        case "wait": {
          const ms = Math.min(5000, Math.max(0, Math.round(Number(step.ms) || 0)));
          if (ms > 0) await sleep(ms);
          res = { waitedMs: ms };
          break;
        }
        default:
          throw new Error(`step ${i + 1} has unknown action '${act}'; use click, type, press, scroll, hover or wait`);
      }
    } catch (err) {
      const msg = (err && err.message) || String(err);
      throw new Error(`step ${i + 1} (${act || "unknown"}) failed after ${completed.length} completed step(s): ${msg}`);
    }
    completed.push({ action: act, result: res });
    if (i + 1 < steps.length && (act === "click" || act === "press" || (act === "type" && step.submit === true))) {
      const child = children.get(activeTabId);
      if (child && child.at >= stepStart && (await followChild(session, activeTabId, child.id))) {
        activeTabId = child.id;
      }
      if ((await chrome.tabs.get(activeTabId)).status === "loading") await waitForLoad(activeTabId);
    }
  }
  return withPage(
    session,
    activeTabId,
    { ok: true, did: `ran ${completed.length} step(s)`, steps: completed },
    startedAt,
  );
}

/**
 * Put files from the PC into the page's file input, as if chosen by hand: the
 * page's own change event carries them on. Nothing is clicked, so Chrome's
 * file picker never opens. The input is the one named (or a label's, or one
 * inside it), else the page's only one; the app has already checked the
 * files and the user's yes.
 */
async function upload(tabId, args) {
  const files = Array.isArray(args.files) ? args.files.map(String).filter(Boolean) : [];
  if (!files.length) throw new Error("browser_upload needs at least one file path");
  let named = "null";
  let handle = null;
  if (args.ref) {
    const backendNodeId = nodeForRef(await refTable(tabId), args.ref);
    if (!backendNodeId) throw new Error(`${args.ref} is not on this page any more; call browser_read again for fresh refs`);
    handle = (await cdp(tabId, "DOM.resolveNode", { backendNodeId })).object.objectId;
  } else if (typeof args.selector === "string" && args.selector.trim()) {
    named = `document.querySelector(${JSON.stringify(args.selector)})`;
  }
  const found = handle
    ? await cdp(tabId, "Runtime.callFunctionOn", { objectId: handle, functionDeclaration: `function () { return (${fileInputFor})(this, true); }` })
    : await cdp(tabId, "Runtime.evaluate", { expression: `(${fileInputFor})(${named}, ${named !== "null"})` });
  const input = found.result;
  if (!input || !input.objectId || input.subtype === "null") {
    throw new Error(
      handle || named !== "null"
        ? "that is not a file input, and the page has no single file input to use instead; name the file input itself"
        : "this page has no file input to fill; a page that asks for files another way cannot be given them, so say plainly that the upload could not be done",
    );
  }
  await cdp(tabId, "DOM.setFileInputFiles", { files, objectId: input.objectId });
  return { attached: files.map((file) => file.split(/[\\/]/).pop()), count: files.length };
}

/** Runs in the page: the file input `el` stands for, else the page's only usable one. */
function fileInputFor(el, wasNamed) {
  const isFile = (node) => node && node.tagName === "INPUT" && node.type === "file" && !node.disabled;
  if (el) {
    if (isFile(el)) return el;
    if (el.tagName === "LABEL" && isFile(el.control)) return el.control;
    const inner = el.querySelector && el.querySelector('input[type="file"]:not([disabled])');
    if (inner) return inner;
  } else if (wasNamed) {
    return null;
  }
  const all = Array.from(document.querySelectorAll('input[type="file"]')).filter(isFile);
  return all.length === 1 || !el ? all[0] || null : null;
}

// ----- The outline -------------------------------------------------------------
// While the app works in a tab, a soft gradient glow runs round its edge, so
// the user sees which tab is being driven, and the app's step narration shows
// in the top-right corner, as on the app's own computer-use frame. The app's
// "caption" "" at a run's end takes both away; a quiet spell does too, for a
// run that never says it ended (the app closed mid-run).
const OUTLINE_IDLE_MS = 30000;
/** After a run's last caption has faded, the glow goes this much later. */
const OUTLINE_END_MS = 600;
/** tabId -> the timer that takes the glow off. */
const outlined = new Map();
/** tabId -> its caption queue (captions.js). */
const captions = new Map();

async function outline(tabId, mode, data = "") {
  try {
    const [frame] = await inPage({ target: { tabId }, func: outlineInPage, args: [mode, data] });
    return frame && frame.result;
  } catch {
    // A page that cannot be scripted (an error page, a PDF) goes without.
    return false;
  }
}

/** The glow on, and on a page that has just been made, the caption that was up. */
async function drawOutline(tabId) {
  if ((await outline(tabId, "on")) !== "created") return;
  const line = captions.has(tabId) ? captions.get(tabId).current() : "";
  if (line) await outline(tabId, "caption", line);
}

async function showOutline(tabId) {
  clearTimeout(outlined.get(tabId));
  outlined.set(tabId, setTimeout(() => void hideOutline(tabId), OUTLINE_IDLE_MS));
  await drawOutline(tabId);
}

function hideOutline(tabId) {
  clearTimeout(outlined.get(tabId));
  outlined.delete(tabId);
  stopCaptions(tabId);
  return outline(tabId, "off");
}

function captionFor(tabId) {
  if (!captions.has(tabId)) {
    const queue = captionQueue(
      (text) => void outline(tabId, "caption", text),
      () => {
        captions.delete(tabId);
        // The run ended: the glow goes once its last line has faded, unless a new step brings it back first.
        if (!outlined.has(tabId)) return;
        clearTimeout(outlined.get(tabId));
        outlined.set(tabId, setTimeout(() => void hideOutline(tabId), OUTLINE_END_MS));
      },
    );
    captions.set(tabId, queue);
  }
  return captions.get(tabId);
}

function stopCaptions(tabId) {
  if (!captions.has(tabId)) return;
  captions.get(tabId).stop();
  captions.delete(tabId);
}

/** How long the drawn pointer takes to glide to a new spot (its CSS transition). */
const POINTER_GLIDE_MS = 75;

/**
 * The drawn pointer to x, y, as in the app's browser pane: it glides there, and
 * the input waits out the glide so the picture matches where it lands. `click`
 * plays the press ripple there instead.
 */
async function pointTo(tabId, x, y, click = false) {
  const placed = await outline(tabId, "point", { x, y, click });
  // "first" appears in place, false is a page that cannot be drawn on: no glide to wait for.
  if (placed === true && !click) await sleep(POINTER_GLIDE_MS);
}

// ----- Input primitives ------------------------------------------------------

function mouse(tabId, type, x, y, buttons, button = "left", clickCount = 1) {
  const pressing = type === "mousePressed" || type === "mouseReleased";
  const sent = cdp(tabId, "Input.dispatchMouseEvent", {
    type,
    x,
    y,
    // A move with a button held is a drag: without the button named, Chrome moves a
            // native slider nowhere and never starts a drag-and-drop.
    button: type === "mouseMoved" && !buttons ? "none" : button,
    buttons,
    clickCount: pressing ? clickCount : 0,
  });
  // A click can open a dialog, and the page answers nothing until it is closed.
  return pressing ? unlessDialog(tabId, sent) : sent;
}

/** One key or a shortcut such as Control+A, as the key events a real press makes. */
async function pressKey(tabId, combo) {
  for (const event of keyEvents(combo)) await unlessDialog(tabId, cdp(tabId, "Input.dispatchKeyEvent", event));
  await sleep(30);
}

/**
 * Wait for `promise` (a command to the page), or for a dialog to open on the tab,
 * whichever is first: the command that opened the dialog never answers until
 * the dialog is closed, and the step must not hang behind it for 20 s.
 */
async function unlessDialog(tabId, promise) {
  promise.catch(() => {});
  if (dialogs.has(tabId)) return;
  let wake;
  const opened = new Promise((resolve) => {
    wake = resolve;
  });
  dialogWaiters.set(tabId, [...(dialogWaiters.get(tabId) || []), wake]);
  try {
    await Promise.race([promise, opened]);
  } finally {
    dialogWaiters.set(
      tabId,
      (dialogWaiters.get(tabId) || []).filter((item) => item !== wake),
    );
  }
}

/** Resolve `promise` unless a JS dialog opens or `timeoutMs` elapses first. */
async function raceDialog(tabId, promise, timeoutMs = 400) {
  if (dialogs.has(tabId)) return null;
  let wake;
  let timer;
  const stop = new Promise((resolve) => {
    wake = () => resolve(null);
    timer = setTimeout(wake, timeoutMs);
  });
  dialogWaiters.set(tabId, [...(dialogWaiters.get(tabId) || []), wake]);
  try {
    const safe = promise.catch(() => null);
    return await Promise.race([safe, stop]);
  } finally {
    clearTimeout(timer);
    dialogWaiters.set(
      tabId,
      (dialogWaiters.get(tabId) || []).filter((item) => item !== wake),
    );
  }
}

// ----- DevTools protocol -----------------------------------------------------

async function attach(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    // Still ours from before this worker restarted: let go and take it again.
    // Anyone else's (DevTools open on the tab) refuses the detach as well.
    try {
      await chrome.debugger.detach({ tabId });
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch {
      throw new Error(`could not take control of the tab (${error.message}); close DevTools on it and try again`);
    }
  }
  attached.add(tabId);
  // The Page domain is what reports a dialog opening.
  await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
  // A page in a window that is not in front answers document.hasFocus() with false, and
  // the password and Enter checks read the focused field through it: so the page is told it is focused.
  await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  // A tab being tested goes back to its device view and its checks: both went with the last debugger.
  const mode = await modeOf(tabId);
  if (mode) await applyMode(tabId, mode);
}

async function cdp(tabId, method, params = {}) {
  if (!attached.has(tabId)) await attach(tabId);
  return withTimeout(chrome.debugger.sendCommand({ tabId }, method, params), COMMAND_TIMEOUT_MS, method);
}

async function evaluate(tabId, expression) {
  const reply = await cdp(tabId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) {
    const details = reply.exceptionDetails;
    throw new Error((details.exception && details.exception.description) || details.text || "the page script failed");
  }
  return reply.result.value;
}

/** How long a script run in the page may take: a frozen page or a dialog must not hold a step for the app's whole 45 s. */
const SCRIPT_TIMEOUT_MS = 3000;

/** `chrome.scripting.executeScript`, answering within `SCRIPT_TIMEOUT_MS`. */
function inPage(options) {
  return withTimeout(chrome.scripting.executeScript(options), SCRIPT_TIMEOUT_MS, "the page script");
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ----- In the page -------------------------------------------------------------

/**
 * Runs in the page (scripting.executeScript), so it must not use anything
 * outside itself: the glow round the edge of the tab and the caption in its
 * top-right corner. "on" adds or shows them (answering "created" when it had
 * to make them), "hide" hides them and resolves once a frame without them has
 * painted (for a screenshot), "caption" puts the text `data` up in the corner
 * ("" fades it), "point" glides the drawn pointer to `data` {x, y} (answering
 * "first" when it appears there instead), with the press ripple when
 * `data.click`, and "off" takes everything away. None of it takes a click or
 * shows in the accessibility tree, so reading and aiming see the page alone.
 */
function outlineInPage(mode, data) {
  const text = typeof data === "string" ? data : "";
  const TAG = "hormachuelos-outline";
  let host = document.querySelector(TAG);
  // Made by an earlier copy of the extension: its parts are out of reach, so it is made again.
  if (host && !host.hormachuelos) {
    host.remove();
    host = null;
  }
  if (mode === "off") {
    if (host) host.remove();
    return true;
  }
  if (!host && (mode === "hide" || (mode === "caption" && !text))) return true;
  let created = false;
  if (!host) {
    created = true;
    // A tag of its own, so no page rule for div or span reaches it; what is
    // inside sits in a closed shadow root, out of the page's styles. Styles go
    // through the CSSOM, which a page's CSP does not block.
    host = document.createElement(TAG);
    host.setAttribute("aria-hidden", "true");
    const fixed = {
      position: "fixed",
      inset: "0",
      overflow: "hidden",
      "z-index": "2147483647",
      "pointer-events": "none",
      display: "block",
      margin: "0",
      padding: "0",
      border: "0",
      background: "none",
      opacity: "1",
    };
    for (const [name, value] of Object.entries(fixed)) host.style.setProperty(name, value, "important");
    const root = host.attachShadow({ mode: "closed" });
    // A wide band cut out of a spinning conic gradient, then blurred: colour
    // strong at the tab's edge that fades softly into the page. The band
    // reaches 72px past the edge, so the blur stays strong right at it.
    const soft = document.createElement("div");
    soft.style.cssText = "position:absolute;inset:-72px;filter:blur(36px);";
    const band = document.createElement("div");
    band.style.cssText =
      "position:absolute;inset:0;padding:108px;overflow:hidden;" +
      "-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);" +
      "-webkit-mask-composite:xor;mask-composite:exclude;";
    const spin = document.createElement("div");
    spin.style.cssText =
      "position:absolute;left:50%;top:50%;width:calc(150vmax + 300px);height:calc(150vmax + 300px);" +
      "margin:calc(-75vmax - 150px) 0 0 calc(-75vmax - 150px);" +
      "background:conic-gradient(#f59e0b,#ef4444,#d946ef,#6366f1,#06b6d4,#f59e0b);";
    band.append(spin);
    soft.append(band);
    // The caption card, drawn like the app's own (overlay.html #caption): dark
    // glass with a turning gradient edge, a pulsing dot, words fading in.
    const card = document.createElement("div");
    card.className = "cap";
    const dot = document.createElement("div");
    dot.className = "dot";
    const line = document.createElement("div");
    line.className = "line";
    card.append(dot, line);
    // The pointer, as the app's browser pane and desktop frame draw it: a white
    // arrow, the frosted ring that follows it, and a ripple for each press.
    const svgNs = "http://www.w3.org/2000/svg";
    const arrow = document.createElement("div");
    arrow.className = "arrow";
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("width", "66");
    svg.setAttribute("height", "66");
    svg.setAttribute("viewBox", "0 0 22 22");
    const path = document.createElementNS(svgNs, "path");
    path.setAttribute("d", "M5 3l14 8-6 1.3L9.7 19z");
    path.setAttribute("fill", "#ffffff");
    path.setAttribute("stroke", "#282828");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    arrow.append(svg);
    const halo = document.createElement("div");
    halo.className = "halo";
    const ripple = document.createElement("div");
    ripple.className = "ripple";
    root.append(soft, card, ripple, halo, arrow);
    try {
      CSS.registerProperty({ name: "--hormachuelos-turn", syntax: "<angle>", inherits: false, initialValue: "0deg" });
    } catch {
      // Already registered by an earlier copy, or no Houdini: the edge stands still.
    }
    const css = `
      .cap { position: absolute; top: 24px; right: 24px; display: flex; align-items: flex-start; gap: 12px;
        box-sizing: border-box; max-width: min(460px, max(38vw, 280px)); padding: 13px 18px 14px 15px;
        border-radius: 16px; background: linear-gradient(135deg, rgba(245, 158, 11, 0.18), transparent 58%), rgba(10, 12, 17, 0.88);
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.04), 0 0 26px rgba(239, 68, 68, 0.32), 0 16px 38px rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(12px) saturate(140%); color: #fff; text-align: left; direction: ltr; white-space: normal;
        font: 500 16px/1.45 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; letter-spacing: 0.005em;
        opacity: 0; transform: translateY(-8px) scale(0.98); transform-origin: top right;
        transition: opacity 0.3s ease, transform 0.3s cubic-bezier(0.22, 0.61, 0.36, 1); }
      .cap.on { opacity: 1; transform: none; }
      .cap::before { content: ""; position: absolute; inset: 0; padding: 1.5px; border-radius: inherit;
        background: conic-gradient(from var(--hormachuelos-turn, 0deg), #f59e0b, #ffd29a, #d946ef, transparent 70%, #f59e0b);
        -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
        -webkit-mask-composite: xor; mask-composite: exclude; animation: turn 4s linear infinite; }
      .dot { position: relative; flex: none; width: 11px; height: 11px; margin-top: 6px; border-radius: 50%;
        background: radial-gradient(circle at 35% 30%, #ffd29a, #f59e0b 55%, #ef4444);
        box-shadow: 0 0 10px rgba(245, 158, 11, 0.5), 0 0 3px #f59e0b; animation: dot 1.6s ease-in-out infinite; }
      .dot::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; border: 1.5px solid #f59e0b;
        opacity: 0; animation: ring 1.6s ease-out infinite; }
      .line { text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55); display: -webkit-box; -webkit-line-clamp: 4;
        -webkit-box-orient: vertical; overflow: hidden; }
      .w { opacity: 0; animation: word 0.32s ease-out forwards; }
      .arrow { position: absolute; left: 0; top: 0; width: 66px; height: 66px; display: none;
        transition: transform 0.075s ease-out; will-change: transform; filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.35)); }
      .halo { position: absolute; left: 0; top: 0; width: 26px; height: 26px; margin: -13px 0 0 -13px; display: none;
        box-sizing: border-box; border: 2px solid rgba(255, 255, 255, 0.8); border-radius: 50%;
        box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12), inset 0 0 0 2px rgba(255, 255, 255, 0.65), inset 0 0 22px rgba(40, 40, 40, 0.3);
        transition: transform 0.075s ease-out; will-change: transform; }
      .ripple { position: absolute; left: 0; top: 0; width: 60px; height: 60px; margin: -30px 0 0 -30px; opacity: 0;
        box-sizing: border-box; border: 6px solid rgba(255, 255, 255, 0.9); border-radius: 50%;
        box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.16), inset 0 0 0 1.5px rgba(0, 0, 0, 0.16); }
      @keyframes turn { to { --hormachuelos-turn: 360deg; } }
      @keyframes word { from { opacity: 0; filter: blur(4px); } to { opacity: 1; filter: none; } }
      @keyframes dot { 50% { transform: scale(1.18); } }
      @keyframes ring { from { opacity: 0.8; transform: scale(0.6); } to { opacity: 0; transform: scale(1.9); } }
      @media (prefers-reduced-motion: reduce) {
        .cap::before, .dot, .dot::after { animation: none; }
        .w { animation: none; opacity: 1; }
        .arrow, .halo { transition: none; }
      }`;
    try {
      // A constructed sheet: a page's CSP has no say over it, as it would over a <style>.
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement("style");
      style.textContent = css;
      root.append(style);
    }
    host.hormachuelos = { card, line, arrow, halo, ripple };
    document.documentElement.append(host);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      spin.animate([{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }], { duration: 8000, iterations: Infinity });
      soft.animate([{ opacity: 0.7 }, { opacity: 1 }, { opacity: 0.7 }], {
        duration: 2400,
        iterations: Infinity,
        easing: "ease-in-out",
      });
    }
  }
  if (mode === "point") {
    const { arrow, halo, ripple } = host.hormachuelos;
    const x = Number(data && data.x);
    const y = Number(data && data.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    // The first time it shows, it appears in place rather than flying in from the corner.
    const first = arrow.style.display !== "block";
    if (first) arrow.style.transition = halo.style.transition = "none";
    // The arrow's tip sits 15x9 px inside the 66 px picture of it.
    arrow.style.transform = `translate(${x - 15}px, ${y - 9}px)`;
    halo.style.transform = `translate(${x}px, ${y}px)`;
    arrow.style.display = halo.style.display = "block";
    if (first) {
      void arrow.offsetWidth;
      arrow.style.transition = halo.style.transition = "";
    }
    if (data.click) {
      ripple.style.left = `${x}px`;
      ripple.style.top = `${y}px`;
      ripple.animate(
        [
          { transform: "scale(.35)", opacity: 0.9 },
          { transform: "scale(2.8)", opacity: 0 },
        ],
        { duration: 620, easing: "cubic-bezier(.22,.61,.36,1)" },
      );
    }
    return first ? "first" : true;
  }
  if (mode === "caption") {
    const { card, line } = host.hormachuelos;
    if (!text) {
      card.classList.remove("on");
      return true;
    }
    // Each word its own span, fading in a moment after the one before: a line reads as spoken.
    const words = String(text).split(/\s+/).filter(Boolean);
    const nodes = [];
    words.forEach((word, index) => {
      const span = document.createElement("span");
      span.className = "w";
      span.textContent = word;
      span.style.animationDelay = `${Math.min(index, 40) * 45}ms`;
      nodes.push(span);
      if (index < words.length - 1) nodes.push(document.createTextNode(" "));
    });
    line.replaceChildren(...nodes);
    card.classList.add("on");
    return true;
  }
  host.style.setProperty("visibility", mode === "hide" ? "hidden" : "visible", "important");
  if (mode !== "hide") return created ? "created" : true;
  // A hidden tab never runs animation frames, so a timer caps the wait.
  return new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
    setTimeout(() => done(true), 150);
  });
}

// Runs inside the page (Runtime.callFunctionOn, Runtime.evaluate and
// scripting.executeScript), so it must not use anything outside itself.
// With `focusedOnly`, it describes this frame's focused element instead.
function describeInPage(target, focusedOnly) {
  const flat = (value) => String(value || "").replace(/\s+/g, " ").trim().slice(0, 120);
  let el = target;
  if (focusedOnly) {
    if (!document.hasFocus()) return null;
    el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el || el === document.body) return { tag: "body" };
    // Focus inside a child frame: that frame answers for itself.
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") return { frame: true };
  }
  while (el && el.nodeType !== 1) el = el.parentNode;
  if (!el) return { tag: "" };
  const hit =
    el.closest(
      "button, a[href], input, select, textarea, summary, label, [contenteditable=''], [contenteditable=true], " +
        "[role=button], [role=link], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=switch], [role=radio]",
    ) || el;
  const tag = hit.tagName.toLowerCase();
  const type = (hit.getAttribute("type") || "").toLowerCase();
  const role = (hit.getAttribute("role") || "").toLowerCase();
  const typed = tag === "input" && !["button", "submit", "reset", "image"].includes(type);
  const label = flat(
    hit.getAttribute("aria-label") ||
      (tag === "input" ? (typed ? hit.getAttribute("placeholder") || hit.name : hit.value) : "") ||
      hit.innerText ||
      hit.getAttribute("title") ||
      hit.getAttribute("alt"),
  );
  const form = hit.form || hit.closest("form");
  const search =
    type === "search" ||
    role === "searchbox" ||
    (!!form && (form.getAttribute("role") === "search" || !!form.querySelector("input[type=search]")));
  let submitLabel = "";
  if (form) {
    const button = form.querySelector("button[type=submit], input[type=submit], button:not([type])");
    if (button) submitLabel = flat(button.getAttribute("aria-label") || button.value || button.innerText);
  }
  const submits =
    !!form && (type === "submit" || type === "image" || (tag === "button" && !hit.getAttribute("type")));
  const autocomplete = (hit.getAttribute("autocomplete") || "").toLowerCase();
  return {
    tag,
    type,
    role,
    label,
    inForm: !!form,
    search,
    submits,
    submitLabel,
    editable: hit.isContentEditable || tag === "textarea",
    typed,
    password: type === "password" || /current-password|new-password|one-time-code/.test(autocomplete),
  };
}

// Runs inside the page, so it must not reference anything outside itself.
function clickStateInPage(target) {
  let el = target;
  while (el && el.nodeType !== 1) el = el.parentNode;
  if (!el || !el.isConnected) return null;
  const hit =
    (el.closest &&
      el.closest(
        "button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]",
      )) ||
    el;
  const tag = (hit.tagName || "").toLowerCase();
  const label = String(
    hit.getAttribute("aria-label") ||
      hit.getAttribute("placeholder") ||
      hit.getAttribute("title") ||
      hit.textContent ||
      "",
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const doc = hit.ownerDocument || document;
  const theme = (doc.documentElement && doc.documentElement.getAttribute("data-theme")) || "";
  const out = { label, theme };
  const expanded = hit.getAttribute("aria-expanded");
  if (expanded === "true" || expanded === "false") out.expanded = expanded === "true";
  const pressed = hit.getAttribute("aria-pressed");
  if (pressed === "true" || pressed === "false") out.pressed = pressed === "true";
  const checked = hit.getAttribute("aria-checked");
  if (checked === "true" || checked === "false") {
    out.checked = checked === "true";
  } else if (tag === "input") {
    const type = (hit.getAttribute("type") || "").toLowerCase();
    if (type === "checkbox" || type === "radio") out.checked = Boolean(hit.checked);
  }
  if (tag === "summary" && hit.closest) {
    const details = hit.closest("details");
    if (details) out.open = Boolean(details.open);
  }
  return out;
}
