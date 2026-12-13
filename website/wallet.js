// The account page's Balance and Boosting tabs.
//
// Both stay hidden until wallet_features() says they are on; any error there
// (the server side not deployed yet, a dropped connection) counts as "off", so
// the page then looks exactly as it did before. Money never moves here: a
// top-up is an order the database prices (create_topup_order), paid by QR Ph
// through paymongo-checkout like a plan, and credited by the webhook. Boosts
// are ordered in the app (/boost); this page only lists them.
// Contract: docs/superpowers/plans/2026-11-24-boosts-in-the-app.md, "As built".

import { supabase, SUPABASE_URL } from "./auth.js?v=7";

const CHECKOUT_URL = `${SUPABASE_URL}/functions/v1/paymongo-checkout`;
const HISTORY_PAGE = 20;
const ORDERS_PAGE = 20;
const QR_POLL_MS = 4000;
const ORDERS_POLL_MS = 30000;
const QR_LIFE_MS = 30 * 60_000;

const $ = (id) => document.getElementById(id);

const money = (n) =>
  "₱" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n) => (Number(n) < 0 ? "−" : "+") + money(Math.abs(Number(n)));
const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function say(node, text, good) {
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("is-good", Boolean(good));
}

/** The words the database raised, or a fallback when it said nothing useful. */
const errorWords = (error, fallback) => (error?.message && !/^(fetch|failed|network)/i.test(error.message) ? error.message : fallback);

let features = { balance: false, boosts: false, topup_min_php: 100, topup_max_php: 50000 };

// ── Balance ────────────────────────────────────────────────────────────────

const KIND_WORDS = {
  topup: "Top-up",
  boost_charge: "Boost",
  boost_refund: "Refund",
  boost_adjust: "Price difference returned",
  usage: "Usage",
  admin_adjust: "Adjustment",
};

let historyBefore = null;

async function loadSummary() {
  const { data, error } = await supabase.rpc("wallet_summary");
  if (error || !data) {
    $("wl-balance").textContent = "—";
    return null;
  }
  const balance = money(data.balance_php);
  $("wl-balance").textContent = balance;
  $("bo-balance").textContent = balance;
  paintPending(Array.isArray(data.pending_topups) ? data.pending_topups : []);
  return data;
}

function paintPending(rows) {
  // The one on screen right now is not "waiting" in a second place.
  const list = rows.filter((row) => row.id !== qr?.id);
  $("wl-pending").hidden = list.length === 0;
  $("wl-pending-list").replaceChildren(
    ...list.map((row) => {
      const li = el("li", "wl-line");
      const main = el("div", "wl-line-main");
      main.append(el("strong", "", money(row.amount_php)), el("span", "wl-sub", `${row.id} · ${when(row.created_at)}`));
      const again = el("button", "api-copy", "Show QR again");
      again.type = "button";
      again.addEventListener("click", () => void showQrAgain(row));
      li.append(main, again);
      return li;
    }),
  );
}

async function loadHistory(more) {
  const list = $("wl-history");
  if (!more) historyBefore = null;
  const { data, error } = await supabase.rpc("wallet_history", { p_limit: HISTORY_PAGE, p_before: historyBefore });
  if (error) {
    if (!more) list.replaceChildren(el("li", "wl-empty", "Could not load your history - refresh to try again."));
    return;
  }
  const rows = data ?? [];
  if (!more) list.replaceChildren();
  if (!more && rows.length === 0) list.append(el("li", "wl-empty", "Nothing here yet. Top up and it shows up here."));
  for (const row of rows) {
    const li = el("li", "wl-line");
    const main = el("div", "wl-line-main");
    main.append(el("strong", "", KIND_WORDS[row.kind] || "Other"));
    if (row.note) main.append(el("span", "wl-sub", row.note));
    main.append(el("span", "wl-sub", when(row.created_at)));
    const amount = el("strong", Number(row.amount_php) < 0 ? "wl-minus" : "wl-plus", signed(row.amount_php));
    li.append(main, amount);
    list.append(li);
  }
  if (rows.length) historyBefore = rows[rows.length - 1].id;
  $("wl-more").hidden = rows.length < HISTORY_PAGE;
}

/** Whole pesos inside the server's range, or the words saying why not. */
function checkAmount(raw) {
  const min = features.topup_min_php ?? 100;
  const max = features.topup_max_php ?? 50000;
  const amount = Number(raw);
  if (!String(raw).trim() || !Number.isFinite(amount)) return { error: "Type an amount first." };
  if (!Number.isInteger(amount)) return { error: "Use whole pesos, no centavos." };
  if (amount < min || amount > max) {
    return { error: `Top up between ₱${min.toLocaleString("en-PH")} and ₱${max.toLocaleString("en-PH")}.` };
  }
  return { amount };
}

let topupBusy = false;

async function startTopup(raw) {
  const msg = $("wl-topup-msg");
  const { amount, error } = checkAmount(raw);
  if (error) return say(msg, error);
  if (topupBusy) return;
  topupBusy = true;
  $("wl-done").hidden = true;
  $("wl-pay").disabled = true;
  say(msg, "Making your QR code…", true);
  try {
    const { data, error: rpcError } = await supabase.rpc("create_topup_order", { p_amount_php: amount });
    if (rpcError || !data?.id) return say(msg, errorWords(rpcError, "Could not start the top-up. Please try again."));
    const ok = await makeQr(data.id, data.amount_php ?? amount);
    if (ok) say(msg, "");
  } finally {
    topupBusy = false;
    $("wl-pay").disabled = false;
  }
}

/** The wallet or bank picked to pay with; QuickPay makes the QR for it. */
let channel = "qrph";
const CHANNEL_NAMES = {
  qrph: "any bank or e-wallet app",
  gcash: "GCash",
  maya: "Maya",
  gotyme: "GoTyme",
  grabpay: "GrabPay",
  shopeepay: "ShopeePay",
  banks: "your bank app",
};

/** POST to paymongo-checkout with the user's own sign-in. */
async function checkout(action, orderId) {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) return { ok: false, answer: { error: "Please sign in again." } };
  const res = await fetch(CHECKOUT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action, order_id: orderId, channel }),
  });
  return { ok: res.ok, answer: await res.json().catch(() => ({})) };
}

/** Asks for a fresh QR code for a pending top-up and shows it. */
async function makeQr(id, amount) {
  const msg = qr ? $("wl-qr-msg") : $("wl-topup-msg");
  try {
    const { ok, answer } = await checkout("create", id);
    // No QR code means QuickPay's own page: the buyer picks GCash or Maya there
    // and is sent back to this page.
    if (ok && !answer.qr_image_url && answer.checkout_url) {
      location.href = answer.checkout_url;
      return true;
    }
    if (!ok || !answer.qr_image_url) {
      say(msg, answer.error || "Could not make the QR code. Please try again.");
      return false;
    }
    showQr({ id, amount: answer.amount_php ?? amount, image: answer.qr_image_url, expiresAt: answer.expires_at, channel: answer.channel || channel, deeplink: answer.deeplink });
    return true;
  } catch {
    say(msg, "Can't reach the server - check your connection and try again.");
    return false;
  }
}

/** A pending top-up from earlier: its live QR (or payment page) if still open, else a new one. */
async function showQrAgain(row) {
  say($("wl-topup-msg"), "Finding your QR code…", true);
  try {
    const { ok, answer } = await checkout("verify", row.id);
    if (ok && answer.status === "approved") return paid(row.id, row.amount_php);
    if (ok && !answer.qr_image_url && answer.checkout_url) {
      location.href = answer.checkout_url;
      return;
    }
    if (ok && answer.qr_image_url) {
      say($("wl-topup-msg"), "");
      // shortcut: verify gives no expiry, so count from when the top-up was made; "Make a new QR code" covers a code that outlives it.
      return showQr({ id: row.id, amount: row.amount_php, image: answer.qr_image_url, expiresAt: new Date(new Date(row.created_at).getTime() + QR_LIFE_MS).toISOString(), channel: answer.channel, deeplink: answer.deeplink });
    }
  } catch {
    return say($("wl-topup-msg"), "Can't reach the server - check your connection and try again.");
  }
  if (await makeQr(row.id, row.amount_php)) say($("wl-topup-msg"), "");
}

// The QR on screen, its countdown and its payment check (the steps checkout.js runs for plans).
let qr = null;
let qrTick = 0;
let qrPoll = 0;
let qrChecking = false;

function stopQrTimers() {
  window.clearInterval(qrTick);
  window.clearInterval(qrPoll);
  qrTick = qrPoll = 0;
}

function showQr(next) {
  stopQrTimers();
  qr = { id: next.id, amount: next.amount, expiresMs: next.expiresAt ? new Date(next.expiresAt).getTime() : Date.now() + QR_LIFE_MS };
  $("wl-topup").hidden = true;
  $("wl-qr").hidden = false;
  $("wl-qr-ref").textContent = next.id;
  $("wl-qr-amount").textContent = money(next.amount);
  $("wl-qr-img").src = next.image;
  $("wl-qr-sub").textContent = `Scan with ${CHANNEL_NAMES[next.channel] || CHANNEL_NAMES.qrph}`;
  // On a phone the wallet can open straight to this payment.
  const open = $("wl-qr-open");
  const link = /^[a-z][a-z0-9+.-]*:/i.test(next.deeplink || "") && !/^javascript:/i.test(next.deeplink) ? next.deeplink : "";
  open.hidden = !link || !matchMedia("(pointer: coarse)").matches;
  open.href = link || "#";
  open.textContent = `Open ${next.channel && next.channel !== "qrph" && next.channel !== "banks" ? CHANNEL_NAMES[next.channel] : "app"}`;
  $("wl-qr-frame").classList.remove("is-expired");
  setQrStatus("is-wait", "Waiting for payment");
  say($("wl-qr-msg"), "");
  $("wl-qr-check").hidden = false;
  $("wl-qr-new").hidden = true;
  $("wl-pending").hidden = true;
  if (!tickQr()) return;
  qrTick = window.setInterval(tickQr, 1000);
  qrPoll = window.setInterval(() => void verifyQr(false), QR_POLL_MS);
  $("wl-qr").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function setQrStatus(kind, text) {
  const pill = $("wl-qr-status");
  pill.className = `wl-pill ${kind}`;
  pill.textContent = text;
}

function tickQr() {
  if (!qr) return false;
  const left = Math.max(0, Math.ceil((qr.expiresMs - Date.now()) / 1000));
  if (left <= 0) {
    expireQr();
    return false;
  }
  $("wl-qr-timer").textContent = `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return true;
}

function expireQr() {
  stopQrTimers();
  setQrStatus("is-off", "Expired");
  $("wl-qr-timer").textContent = "Expired";
  $("wl-qr-frame").classList.add("is-expired");
  say($("wl-qr-msg"), "This QR code expired. Make a new one below.");
  $("wl-qr-check").hidden = true;
  $("wl-qr-new").hidden = false;
}

async function verifyQr(manual) {
  if (!qr || qrChecking) return;
  qrChecking = true;
  const button = $("wl-qr-check");
  if (manual) {
    button.disabled = true;
    button.textContent = "Checking…";
  }
  try {
    const { ok, answer } = await checkout("verify", qr.id);
    if (!ok) {
      if (manual) say($("wl-qr-msg"), answer.error || "Could not check the payment yet.");
      return;
    }
    if (answer.status === "approved") return paid(qr.id, answer.amount_php ?? qr.amount);
    if (answer.status === "expired" || answer.status === "cancelled") return expireQr();
    if (manual) say($("wl-qr-msg"), "Not received yet. If you just paid, give it a few seconds - it confirms by itself.");
  } catch {
    if (manual) say($("wl-qr-msg"), "Can't reach the server - check your connection and try again.");
  } finally {
    qrChecking = false;
    button.disabled = false;
    button.textContent = "I've paid - check now";
  }
}

function closeQr() {
  stopQrTimers();
  qr = null;
  $("wl-qr").hidden = true;
  $("wl-topup").hidden = false;
}

async function paid(id, amount) {
  closeQr();
  const done = $("wl-done");
  done.textContent = `Payment received: ${money(amount)} is now in your Balance.`;
  done.hidden = false;
  await Promise.all([loadSummary(), loadHistory(false)]);
}

function wireBalance() {
  const input = $("wl-amount");
  for (const chip of document.querySelectorAll("#wl-topup [data-amount]")) {
    chip.addEventListener("click", () => {
      input.value = chip.dataset.amount;
      void startTopup(chip.dataset.amount);
    });
  }
  $("wl-pay").addEventListener("click", () => void startTopup(input.value));
  for (const tile of document.querySelectorAll("#wl-topup [data-channel]")) {
    tile.addEventListener("click", () => {
      channel = tile.dataset.channel || "qrph";
      for (const other of document.querySelectorAll("#wl-topup [data-channel]")) {
        other.classList.toggle("on", other === tile);
        other.setAttribute("aria-checked", String(other === tile));
      }
    });
  }
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void startTopup(input.value);
  });
  $("wl-more").addEventListener("click", () => void loadHistory(true));
  $("wl-qr-check").addEventListener("click", () => void verifyQr(true));
  $("wl-qr-close").addEventListener("click", () => {
    closeQr();
    void loadSummary();
  });
  $("wl-qr-new").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      if (qr) await makeQr(qr.id, qr.amount);
    } finally {
      button.disabled = false;
    }
  });
  const min = features.topup_min_php ?? 100;
  const max = features.topup_max_php ?? 50000;
  input.min = String(min);
  input.max = String(max);
  $("wl-amount-label").textContent = `Or type an amount (₱${min.toLocaleString("en-PH")} to ₱${max.toLocaleString("en-PH")})`;
}

// ── Boosting ───────────────────────────────────────────────────────────────

const STATUS_WORDS = {
  placing: "Sending",
  pending: "Queued",
  processing: "In progress",
  completed: "Completed",
  cancelled: "Cancelled - refunded",
  failed: "Not placed - refunded",
};
const ACTIVE = new Set(["placing", "pending", "processing"]);
const PLATFORM_WORDS = { tiktok: "TikTok", youtube: "YouTube", facebook: "Facebook", instagram: "Instagram", twitter: "X", x: "X" };

const platformWords = (p) => PLATFORM_WORDS[String(p || "").toLowerCase()] || (p ? p[0].toUpperCase() + p.slice(1) : "");
const shortLink = (link) => {
  const bare = String(link || "").replace(/^https?:\/\/(www\.)?/i, "");
  return bare.length > 40 ? bare.slice(0, 39) + "…" : bare;
};

let filter = "all";
let search = "";
let ordersShown = 0;
let ordersTotal = 0;
let ordersPoll = 0;
let anyActive = false;
let shownOrder = null;

async function loadBoostSummary() {
  const { data, error } = await supabase.rpc("boost_summary");
  if (error || !data) return;
  $("bo-active").textContent = String(data.active ?? 0);
  $("bo-completed").textContent = String(data.completed_month ?? 0);
  $("bo-spent").textContent = money(data.spent_month_php);
  $("bo-refunded").textContent = money(data.refunded_month_php);
  anyActive = Number(data.active) > 0;
}

let ordersAsk = 0;

async function loadOrders(more) {
  const list = $("bo-list");
  const ask = ++ordersAsk;
  const offset = more ? ordersShown : 0;
  const { data, error } = await supabase.rpc("boost_orders_list", {
    p_filter: filter,
    p_search: search,
    p_limit: ORDERS_PAGE,
    p_offset: offset,
  });
  if (ask !== ordersAsk) return; // a newer filter or search already answered
  if (error) {
    if (!more) list.replaceChildren(el("li", "wl-empty", "Could not load your boosts - refresh to try again."));
    return;
  }
  const rows = data ?? [];
  if (!more) {
    list.replaceChildren();
    ordersShown = 0;
  }
  if (!more && rows.length === 0) {
    const empty = filter === "all" && !search ? "No boosts yet. Type /boost in the app's chat to order one." : "No boosts match.";
    list.append(el("li", "wl-empty", empty));
  }
  for (const row of rows) list.append(orderRow(row));
  ordersShown += rows.length;
  ordersTotal = rows.length ? Number(rows[0].total) : ordersShown;
  $("bo-more").hidden = ordersShown >= ordersTotal;
  if (rows.some((row) => ACTIVE.has(row.status))) anyActive = true;
}

function safeLink(link) {
  // Only web links become clickable: a stored "javascript:" never runs.
  if (!/^https?:\/\//i.test(String(link || ""))) return el("span", "wl-sub", shortLink(link));
  const a = el("a", "wl-link", shortLink(link));
  a.href = link;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function pill(status) {
  const kind = status === "completed" ? "is-done" : ACTIVE.has(status) ? "is-wait" : "is-off";
  return el("span", `wl-pill ${kind}`, STATUS_WORDS[status] || status);
}

function orderRow(row) {
  const li = el("li", "wl-line wl-order");
  const main = el("div", "wl-line-main");
  main.append(el("strong", "", `${platformWords(row.platform)} · ${row.service_title || ""}`));
  const meta = el("span", "wl-sub");
  meta.append(safeLink(row.link), ` · ${Number(row.quantity || 0).toLocaleString("en-PH")} · ${when(row.created_at)}`);
  main.append(meta);
  const side = el("div", "wl-line-side");
  side.append(el("strong", "", money(row.amount_php)), pill(row.status));
  if (Number(row.refunded_php) > 0) side.append(el("span", "wl-plus wl-small", `Refunded ${money(row.refunded_php)}`));
  const details = el("button", "api-copy wl-small-btn", "Details");
  details.type = "button";
  details.setAttribute("aria-label", `Details for ${row.id}`);
  details.addEventListener("click", () => openOrder(row));
  side.append(details);
  li.append(main, side);
  // The whole row opens the details too, except its link.
  li.addEventListener("click", (event) => {
    if (!event.target.closest("a, button")) openOrder(row);
  });
  return li;
}

/** Paid -> Sent -> In progress -> Completed, or -> Refunded when it stopped. */
function steps(status) {
  if (status === "failed") return ["Paid", "Refunded"].map((name) => ({ name, done: true }));
  if (status === "cancelled") return ["Paid", "Sent", "Refunded"].map((name) => ({ name, done: true }));
  // How many steps it has reached; the last of them is where it is now ("Sending" is still on Sent).
  const reached = { placing: 1, pending: 2, processing: 3, completed: 4 }[status] ?? 1;
  const nowAt = status === "completed" ? -1 : status === "placing" ? 1 : reached - 1;
  return ["Paid", "Sent", "In progress", "Completed"].map((name, i) => ({ name, done: i < reached, now: i === nowAt }));
}

function openOrder(row) {
  shownOrder = row;
  $("bo-d-title").textContent = `${platformWords(row.platform)} · ${row.service_title || "Boost"}`;
  $("bo-d-sub").textContent =
    `${Number(row.quantity || 0).toLocaleString("en-PH")} for ${money(row.amount_php)} · ${STATUS_WORDS[row.status] || row.status} · ${when(row.created_at)}` +
    (Number(row.refunded_php) > 0 ? ` · ${money(row.refunded_php)} back to your Balance` : "");
  $("bo-d-steps").replaceChildren(
    ...steps(row.status).map((step) => {
      const li = el("li", step.done ? "is-done" : "", step.name);
      if (step.now) li.setAttribute("aria-current", "step");
      return li;
    }),
  );
  $("bo-d-id").textContent = row.id;
  $("bo-d-note").value = "";
  say($("bo-d-msg"), row.problem_at ? `You reported a problem on ${when(row.problem_at)}: "${row.problem_note || ""}"` : "");
  const dialog = $("bo-dialog");
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

async function sendReport() {
  const note = $("bo-d-note").value.trim();
  const msg = $("bo-d-msg");
  if (!shownOrder) return;
  if (!note) return say(msg, "Say what went wrong first.");
  const button = $("bo-d-send");
  button.disabled = true;
  try {
    const { error } = await supabase.rpc("boost_report_problem", { p_order_id: shownOrder.id, p_note: note });
    if (error) return say(msg, errorWords(error, "Could not send it. Please try again."));
    $("bo-d-note").value = "";
    say(msg, "Thanks - we got your report and will get back to you.", true);
    void loadOrders(false);
  } finally {
    button.disabled = false;
  }
}

function wireBoosting() {
  $("bo-topup").addEventListener("click", () => $("atab-balance").click());
  for (const chip of document.querySelectorAll("#boosting [data-filter]")) {
    chip.addEventListener("click", () => {
      filter = chip.dataset.filter;
      for (const other of document.querySelectorAll("#boosting [data-filter]")) {
        other.setAttribute("aria-pressed", String(other === chip));
      }
      void loadOrders(false);
    });
  }
  let typing = 0;
  $("bo-search").addEventListener("input", (event) => {
    window.clearTimeout(typing);
    typing = window.setTimeout(() => {
      search = event.target.value.trim();
      void loadOrders(false);
    }, 300);
  });
  $("bo-more").addEventListener("click", () => void loadOrders(true));
  $("bo-d-close").addEventListener("click", () => {
    const dialog = $("bo-dialog");
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  });
  $("bo-d-send").addEventListener("click", () => void sendReport());
  $("bo-d-copy").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText($("bo-d-id").textContent);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy failed";
    }
    window.setTimeout(() => (button.textContent = "Copy"), 1600);
  });
  $("bo-d-again").addEventListener("click", () =>
    say($("bo-d-msg"), "To order again, open the HORMACHUELOS app and type /boost in the chat.", true),
  );
  // While an order is moving, keep the list fresh - only while someone is looking.
  ordersPoll = window.setInterval(() => {
    if (!anyActive || document.hidden || $("apane-boosting").hidden || $("bo-dialog").open) return;
    anyActive = false;
    void loadBoostSummary();
    void loadOrders(false);
  }, ORDERS_POLL_MS);
}

// ── switching on ───────────────────────────────────────────────────────────

/** Falls back to Usage when a remembered tab is one that is not on. */
function leaveIfShown(name) {
  if (!$(`apane-${name}`).hidden) $("atab-usage").click();
}

async function start() {
  const { data: auth } = await supabase.auth.getSession();
  if (auth?.session) {
    try {
      const { data, error } = await supabase.rpc("wallet_features");
      if (!error && data && typeof data === "object") features = { ...features, ...data };
    } catch {
      // Not deployed or offline: both stay off.
    }
  }

  if (!features.balance) leaveIfShown("balance");
  if (!features.boosts) leaveIfShown("boosting");
  if (!features.balance && !features.boosts) return;

  if (features.balance) {
    $("atab-balance").hidden = false;
    wireBalance();
    void loadHistory(false);
  }
  if (features.boosts) {
    $("atab-boosting").hidden = false;
    wireBoosting();
    void loadBoostSummary();
    void loadOrders(false);
  }
  // Boosting's "Top up" needs the Balance tab; without it the button goes.
  if (!features.balance) $("bo-topup").hidden = true;
  void loadSummary();

  if (location.hash === "#balance" && features.balance) $("atab-balance").click();
  if (location.hash === "#boosting" && features.boosts) $("atab-boosting").click();

  // Coming back to the page: check a showing QR at once, and refresh the numbers.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (qr) void verifyQr(false);
    else void loadSummary();
  });
}

void start();
