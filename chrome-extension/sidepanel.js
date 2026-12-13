// The side panel: a task typed here runs in the HORMACHUELOS app on this PC,
// and its reply and steps show here as they happen. The background worker
// carries messages both ways through the app's native host; the app sends
// the same lean copy of the chat the phone gets (src/chrome-panel.ts).
import { ago, forgetTask, pageFor, rememberTask, splitPage, stepOf } from "./panel-model.js";

/** How long a sent prompt waits for the app before the panel says so. */
const ANSWER_MS = 10000;

const $ = (id) => document.getElementById(id);
const els = {
  offline: $("offline"),
  account: $("account"),
  accountText: $("account-text"),
  accountBtn: $("account-btn"),
  stream: $("stream"),
  welcome: $("welcome"),
  messages: $("messages"),
  banner: $("banner"),
  bannerText: $("banner-text"),
  confirm: $("confirm"),
  confirmTitle: $("confirm-title"),
  confirmTarget: $("confirm-target"),
  composer: $("composer"),
  pageChip: $("page-chip"),
  pageTitle: $("page-title"),
  pageAdd: $("page-add"),
  input: $("input"),
  hint: $("hint"),
  send: $("send"),
  sheet: $("sheet"),
  recent: $("recent"),
};

const state = {
  connected: false,
  /** The extension's own account (cloud.js): {state: "out"|"waiting"|"in", email, code, error}. */
  account: { state: "out" },
  /** The app's chat this panel shows; null for a new task. */
  threadId: null,
  scope: null,
  /** The last copy of that chat from the app. */
  thread: null,
  running: false,
  /** Waiting for the chat's first copy: the task was just opened. */
  loading: false,
  /** A prompt sent and not yet seen in a copy. */
  awaiting: null,
  /** A message sent while the task ran, waiting its turn in the app. */
  queued: null,
  confirm: null,
  /** The tab beside the panel, when it is a web page. */
  page: null,
  usePage: true,
  recent: [],
};

let port = null;
let windowId = null;

// ----- Talking to the app -----------------------------------------------------

function connectPort() {
  port = chrome.runtime.connect({ name: "panel" });
  port.onMessage.addListener(onApp);
  port.onDisconnect.addListener(() => {
    // The worker restarted; it comes straight back.
    port = null;
    state.connected = false;
    render();
    setTimeout(connectPort, 1000);
  });
}

function post(message) {
  try {
    port?.postMessage(message);
  } catch {
    // The port went; onDisconnect reconnects.
  }
}

function onApp(message) {
  switch (message?.kind) {
    case "status": {
      const was = state.connected;
      state.connected = Boolean(message.connected);
      if (message.account) state.account = message.account;
      // Back in touch: ask again for the task on screen.
      if (state.connected && !was && state.threadId) post({ kind: "open", threadId: state.threadId, scope: state.scope });
      break;
    }
    case "thread":
      onThread(message);
      break;
    case "queued":
      if (message.threadId === state.threadId) {
        state.queued = state.awaiting?.text ?? "";
        state.awaiting = null;
      }
      break;
    case "error":
      state.awaiting = null;
      state.loading = false;
      if (message.gone && message.gone === state.threadId) {
        state.recent = forgetTask(state.recent, message.gone);
        resetTask();
      }
      showBanner(message.text || "Something went wrong.");
      break;
    case "confirm":
      if (message.threadId === state.threadId) {
        state.confirm = { id: message.id, title: message.title, target: message.target };
      }
      break;
    case "confirm_done":
      if (state.confirm?.id === message.id) state.confirm = null;
      break;
    case "ask":
      if (message.threadId === state.threadId) showBanner("The AI has a question for you. Answer it in the HORMACHUELOS app.");
      break;
    default:
      return;
  }
  render();
  save();
}

function onThread(thread) {
  // A new task's first copy names the chat the app made for it.
  const adopting = !state.threadId && state.awaiting;
  if (thread.id !== state.threadId && !adopting) return;
  state.threadId = thread.id;
  state.scope = thread.scope;
  state.thread = thread;
  state.running = Boolean(thread.running);
  state.loading = false;
  state.awaiting = null;
  if (!state.running) state.confirm = null;
  if (state.queued !== null && lastUserText(thread).startsWith(state.queued)) state.queued = null;
  state.recent = rememberTask(state.recent, thread);
}

function lastUserText(thread) {
  const users = (thread.messages || []).filter((message) => message.role === "user");
  return users.length ? splitPage(users[users.length - 1].text).text : "";
}

// ----- Actions ----------------------------------------------------------------

function submit() {
  const text = els.input.value.trim();
  if (state.running && !text) {
    post({ kind: "stop", threadId: state.threadId });
    return;
  }
  if (!text || !state.connected || state.awaiting) return;
  const page = state.usePage ? state.page : null;
  post({ kind: "prompt", text, threadId: state.threadId, scope: state.scope, page });
  state.awaiting = { text, page, at: Date.now() };
  els.input.value = "";
  autoGrow();
  hideBanner();
  const sent = state.awaiting;
  setTimeout(() => {
    if (state.awaiting !== sent) return;
    state.awaiting = null;
    showBanner("The app did not answer. Update HORMACHUELOS to the latest version, then try again.");
    render();
  }, ANSWER_MS);
  render();
}

function resetTask() {
  state.threadId = null;
  state.scope = null;
  state.thread = null;
  state.running = false;
  state.loading = false;
  state.awaiting = null;
  state.queued = null;
  state.confirm = null;
}

function startNew() {
  resetTask();
  post({ kind: "new" });
  hideBanner();
  render();
  save();
  els.input.focus();
}

function openTask(item) {
  resetTask();
  state.threadId = item.id;
  state.scope = item.scope;
  state.loading = true;
  post({ kind: "open", threadId: item.id, scope: item.scope });
  closeRecent();
  hideBanner();
  render();
  save();
}

function answer(allow, remember) {
  if (!state.confirm) return;
  post({ kind: "confirm", id: state.confirm.id, allow, remember });
  state.confirm = null;
  render();
}

// ----- Drawing ----------------------------------------------------------------

function render() {
  els.offline.hidden = state.connected;
  renderAccount();
  const messages = state.thread?.messages || [];
  els.welcome.hidden = messages.length > 0 || Boolean(state.awaiting) || state.loading;
  renderMessages(messages);
  els.confirm.hidden = !state.confirm;
  if (state.confirm) {
    els.confirmTitle.textContent = state.confirm.title || "A step in your Chrome";
    els.confirmTarget.textContent = state.confirm.target || "";
  }
  renderComposer();
}

function renderMessages(messages) {
  const stick = els.stream.scrollHeight - els.stream.scrollTop - els.stream.clientHeight < 80;
  const nodes = messages.map(messageNode);
  if (state.awaiting) nodes.push(userNode(state.awaiting.text, state.awaiting.page), workingNode());
  else if (state.loading) nodes.push(workingNode());
  else if (state.running && !runningStepIn(messages[messages.length - 1])) nodes.push(workingNode());
  if (state.queued) {
    const queued = userNode(state.queued, null);
    queued.classList.add("queued");
    queued.append(textEl("div", "from-page", "Queued: it goes next"));
    nodes.push(queued);
  }
  els.messages.replaceChildren(...nodes);
  if (stick) els.stream.scrollTop = els.stream.scrollHeight;
}

function runningStepIn(message) {
  if (!message || message.role !== "assistant") return false;
  return (message.segments || []).some((segment) => stepOf(segment)?.status === "running");
}

function messageNode(message) {
  if (message.role === "user") {
    const { text, page } = splitPage(message.text);
    return userNode(text, page);
  }
  if (message.role !== "assistant") return textEl("div", "msg system", message.text || "");
  const node = el("div", "msg reply");
  let steps = null;
  let wroteText = false;
  for (const segment of message.segments || []) {
    const part = stepOf(segment);
    if (!part) continue;
    if (part.kind === "step") {
      if (!steps) node.append((steps = el("div", "steps")));
      steps.append(stepNode(part));
      continue;
    }
    steps = null;
    if (part.kind === "note") node.append(textEl("p", "note", part.text));
    else if (part.text.trim()) {
      node.append(...prose(part.text));
      wroteText = true;
    }
  }
  if (!wroteText && message.text?.trim()) node.append(...prose(message.text));
  return node;
}

function userNode(text, page) {
  const node = el("div", "msg user");
  node.append(textEl("div", "bubble", text));
  if (page) node.append(textEl("div", "from-page", `From ${page.title || page.url}`));
  return node;
}

function workingNode() {
  const node = el("div", "working");
  node.setAttribute("aria-label", "Working");
  node.append(el("i"), el("i"), el("i"));
  return node;
}

const MARKS = { ok: "M4 10.5l3.5 3.5L16 6", error: "M5 5l10 10M15 5L5 15" };

function stepNode(step) {
  const status = step.status === "running" ? "running" : step.status === "error" || step.status === "failed" ? "error" : "ok";
  const node = el("div", `step ${status}`);
  const mark = el("span", "mark");
  if (MARKS[status]) mark.append(svgPath(MARKS[status]));
  node.append(mark, textEl("span", "label", step.label));
  if (step.count > 1) node.append(textEl("span", "count", `(${step.count})`));
  return node;
}

/** A reply's text as paragraphs and lists, with **bold** and `code` - built from text nodes only. */
function prose(text) {
  const blocks = String(text).replace(/\r/g, "").split(/\n{2,}/);
  const out = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((line) => line.trim());
    if (!lines.length) continue;
    if (lines.every((line) => /^\s*([-*•]|\d+[.)])\s+/.test(line))) {
      const list = el(/^\s*\d/.test(lines[0]) ? "ol" : "ul");
      for (const line of lines) {
        const item = el("li");
        inline(item, line.replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
        list.append(item);
      }
      out.push(list);
      continue;
    }
    const para = el("p");
    lines.forEach((line, index) => {
      if (index) para.append(el("br"));
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      if (heading) para.append(textEl("strong", "", heading[1]));
      else inline(para, line);
    });
    out.push(para);
  }
  return out;
}

function inline(parent, line) {
  for (const piece of line.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
    if (!piece) continue;
    if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) parent.append(textEl("strong", "", piece.slice(2, -2)));
    else if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) parent.append(textEl("code", "", piece.slice(1, -1)));
    else parent.append(document.createTextNode(piece));
  }
}

function renderComposer() {
  const text = els.input.value.trim();
  const stop = state.running && !text;
  els.send.classList.toggle("stop", stop);
  els.send.title = stop ? "Stop" : "Send";
  els.send.setAttribute("aria-label", els.send.title);
  els.send.disabled = !state.connected || (!stop && (!text || Boolean(state.awaiting)));
  els.input.disabled = !state.connected;
  els.composer.classList.toggle("running", state.running || Boolean(state.awaiting));
  els.hint.textContent = !state.connected
    ? "Waiting for the app"
    : state.running
      ? text
        ? "Enter to send it next"
        : "Working - Stop ends it"
      : "Enter to send, Shift+Enter for a new line";
  const page = state.page;
  els.pageChip.hidden = !(page && state.usePage);
  els.pageAdd.hidden = !(page && !state.usePage);
  if (page) {
    els.pageTitle.textContent = page.title;
    els.pageChip.title = page.url;
  }
}

function showBanner(text) {
  els.bannerText.textContent = text;
  els.banner.hidden = false;
}

function hideBanner() {
  els.banner.hidden = true;
}

function openRecent() {
  const now = Date.now();
  els.recent.replaceChildren(
    ...state.recent.map((item) => {
      const button = el("button", item.id === state.threadId ? "current" : "");
      button.type = "button";
      button.append(textEl("span", "title", item.title), textEl("span", "when", ago(item.updatedMs, now)));
      button.addEventListener("click", () => openTask(item));
      const row = el("li");
      row.append(button);
      return row;
    }),
  );
  els.sheet.hidden = false;
  els.recent.querySelector("button")?.focus();
}

function closeRecent() {
  els.sheet.hidden = true;
}

function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(els.input.scrollHeight, 180)}px`;
}

function el(tag, className = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function textEl(tag, className, text) {
  const node = el(tag, className);
  node.textContent = text;
  return node;
}

function svgPath(d) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

// ----- The tab beside the panel ---------------------------------------------------

async function refreshPage() {
  try {
    const query = windowId === null ? { active: true, lastFocusedWindow: true } : { active: true, windowId };
    const [tab] = await chrome.tabs.query(query);
    const page = pageFor(tab);
    // A different page rides along again, even after the last one was taken off.
    if (page?.url !== state.page?.url) state.usePage = true;
    state.page = page;
  } catch {
    state.page = null;
  }
  renderComposer();
}

// ----- Saved between openings ---------------------------------------------------

function renderAccount() {
  const { account } = state;
  els.accountText.classList.toggle("error", account.state === "out" && Boolean(account.error));
  els.accountBtn.classList.toggle("primary", account.state === "out");
  if (account.state === "in" && account.pair?.step === "confirm") {
    els.accountText.replaceChildren(
      `Pair with ${account.pair.name}? Code `,
      textEl("strong", "", account.pair.code),
      ". Pair only if the app shows this same code.",
    );
    els.accountBtn.textContent = "Pair";
    els.accountBtn.classList.add("primary");
  } else if (account.state === "in" && account.pair?.step === "waiting") {
    els.accountText.replaceChildren("Now approve code ", textEl("strong", "", account.pair.code), ` in the HORMACHUELOS app on ${account.pair.name}.`);
    els.accountBtn.textContent = "Ask again";
  } else if (account.state === "in") {
    els.accountText.replaceChildren("Signed in as ", textEl("strong", "", account.email || "your account"));
    els.accountBtn.textContent = "Sign out";
  } else if (account.state === "waiting") {
    els.accountText.replaceChildren("Approve code ", textEl("strong", "", account.code || ""), " on hormachuelos.com");
    els.accountBtn.textContent = "Cancel";
  } else {
    els.accountText.textContent = account.error || "Sign in so this Chrome reaches the app even when it does not connect on this PC.";
    els.accountBtn.textContent = "Sign in";
  }
}

els.accountBtn.addEventListener("click", () => {
  const { account } = state;
  if (account.state === "in" && account.pair) return post({ kind: "account-pair", pub: account.pair.pub });
  const kind = { in: "account-sign-out", waiting: "account-cancel" }[account.state] || "account-sign-in";
  post({ kind });
});

function save() {
  chrome.storage.local
    .set({ panelTask: { threadId: state.threadId, scope: state.scope }, panelRecent: state.recent })
    .catch(() => {});
}

async function restore() {
  const saved = await chrome.storage.local.get(["panelTask", "panelRecent"]).catch(() => ({}));
  state.recent = Array.isArray(saved.panelRecent) ? saved.panelRecent : [];
  if (saved.panelTask?.threadId) {
    state.threadId = saved.panelTask.threadId;
    state.scope = saved.panelTask.scope ?? null;
    state.loading = true;
  }
}

// ----- Wiring -------------------------------------------------------------------

els.composer.addEventListener("submit", (event) => {
  event.preventDefault();
  submit();
});
els.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submit();
  }
});
els.input.addEventListener("input", () => {
  autoGrow();
  renderComposer();
});
for (const idea of document.querySelectorAll(".idea")) {
  idea.addEventListener("click", () => {
    els.input.value = idea.textContent;
    autoGrow();
    renderComposer();
    els.input.focus();
  });
}
// ----- Updating -----------------------------------------------------------------------
// The Web Store forbids an extension fetching code for itself, so an update is always a new
// version the store approved. Chrome installs those on its own every few hours; this button
// asks for one now, then installs it with a reload (never while a task is running).

/** The version of an update Chrome has downloaded and that waits for a reload, once there is one. */
let updateReady = null;

function markUpdateReady(version) {
  updateReady = version || "new";
  $("update-btn").classList.add("ready");
  $("update-btn").title = `Install the update (v${updateReady})`;
}

async function updateClick() {
  const button = $("update-btn");
  const current = chrome.runtime.getManifest().version;
  if (updateReady) {
    if (state.running) {
      showBanner(`Update v${updateReady} is ready. Installing it now would stop the running task: click again when it is done.`);
      return;
    }
    showBanner(`Installing v${updateReady}...`);
    setTimeout(() => chrome.runtime.reload(), 400);
    return;
  }
  button.disabled = true;
  showBanner(`Checking for an update (this is v${current})...`);
  try {
    const reply = await chrome.runtime.requestUpdateCheck();
    const status = Array.isArray(reply) ? reply[0] : reply?.status;
    const version = Array.isArray(reply) ? reply[1]?.version : reply?.version;
    if (status === "update_available") {
      markUpdateReady(version);
      showBanner(`Update v${version} is ready. Click the update button again to install it.`);
    } else if (status === "throttled") {
      showBanner(`Chrome checked a moment ago. Try again in a few minutes (this is v${current}).`);
    } else {
      showBanner(`You have the latest version (v${current}).`);
    }
  } catch (error) {
    showBanner(`Could not check for an update: ${error?.message || error}`);
  } finally {
    button.disabled = false;
  }
}
$("ver").textContent = `v${chrome.runtime.getManifest().version}`;
$("update-btn").addEventListener("click", () => void updateClick());
// Chrome fetched an update by itself while the panel was open.
chrome.runtime.onUpdateAvailable.addListener((details) => {
  markUpdateReady(details?.version);
  showBanner(`Update v${updateReady} is ready. Click the update button to install it.`);
});

$("new-btn").addEventListener("click", startNew);
$("recent-btn").addEventListener("click", openRecent);
$("sheet-close").addEventListener("click", closeRecent);
els.sheet.addEventListener("click", (event) => {
  if (event.target === els.sheet) closeRecent();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !els.sheet.hidden) closeRecent();
});
$("banner-close").addEventListener("click", hideBanner);
$("page-remove").addEventListener("click", () => {
  state.usePage = false;
  renderComposer();
});
els.pageAdd.addEventListener("click", () => {
  state.usePage = true;
  renderComposer();
});
$("allow-once").addEventListener("click", () => answer(true, false));
$("allow-chat").addEventListener("click", () => answer(true, true));
$("deny").addEventListener("click", () => answer(false, false));

chrome.tabs.onActivated.addListener(refreshPage);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (tab.active && (change.url || change.title || change.status === "complete")) void refreshPage();
});
chrome.windows.onFocusChanged.addListener(() => void refreshPage());

(async () => {
  try {
    windowId = (await chrome.windows.getCurrent()).id ?? null;
  } catch {
    windowId = null;
  }
  await restore();
  render();
  void refreshPage();
  connectPort();
  els.input.focus();
})();
